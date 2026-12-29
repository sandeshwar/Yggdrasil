import { randomUUID } from 'node:crypto';
import { isBuiltin } from 'node:module';
import { checkGenerations, pinRepositories } from './snapshot.js';
import type { RepoInfo } from '../../shared/repositories.js';
import {
  diagnosisBody,
  instructions,
  scopeKey,
  scopeLimit,
  scopeLength,
  type Diagnosis,
  type DiagnosisRequest,
  type Scope,
} from '../../shared/diagnosis.js';
import { validate } from '../validation.js';
import { readText } from '../core/files.js';
import { completion, parseAnswer, parseProposal, validateRequest, type Proposal } from './provider.js';
import { prepareEdit, verifyChanges, type Change } from './edits.js';
import type { Repositories } from './repositories.js';
import type { Session } from '../session.js';
import type { VerificationFile } from '../../shared/verification.js';

type Snapshot = { scope: Scope; session: Session; original: string; relativeImports: Map<string, string> };
export type Batch = {
  id: string;
  changes: Change[];
  aliases: string[];
  sessionRoot: string;
  checkRevision?: () => void;
};
export type Trial = Batch & {
  snapshots: Snapshot[];
  checkRevision: () => void;
  verified: boolean;
  fixedProbe?: string;
  fixedGuard?: string;
  suiteFailed?: boolean;
  packages: Record<string, string>;
};
export type Replacement = Proposal & { index: number };

function checkScope(f: Scope) {
  if (
    !f ||
    typeof f.repo !== 'string' ||
    !/^r[0-9]{1,8}$/.test(f.repo) ||
    typeof f.editable !== 'boolean' ||
    typeof f.text !== 'string' ||
    f.text.length > scopeLength ||
    !f.text.trim() ||
    f.text.includes('\r')
  )
    throw new Error('Invalid excerpt.');
  const count = f.text.split('\n').length;
  if (count > 120) throw new Error('Select at most 120 lines per file.');
  validate({ type: 'source', path: f.path, start: f.start, count });
}
function checkedEdits(items: unknown, files: Scope[], kind: 'fragment' | 'revision'): Replacement[] {
  if (!Array.isArray(items) || items.length > 5) throw new Error('Expected at most five proposed edits.');
  const used = new Set<number>();
  return items.map((item) => {
    if (!item || !Number.isInteger(item.index) || !files[item.index]?.editable || used.has(item.index))
      throw new Error('A proposed edit targeted a read-only, unknown or repeated file.');
    used.add(item.index);
    const proposal = parseProposal(item, kind);
    if (!proposal) throw new Error('An edit is incomplete, too large or unsafe.');
    return { ...proposal, index: item.index };
  });
}
export function parseDiagnosis(raw: string, files: Scope[]): { response: Diagnosis; edits: Replacement[] } {
  if (!raw.trim() || raw.length > 64000) throw new Error('Missing or oversized diagnosis.');
  let obj;
  try {
    obj = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    return {
      response: { summary: raw, evidence: [], checks: [], notice: 'The model returned text only.' },
      edits: [],
    };
  }
  if (typeof obj?.summary !== 'string' || !obj.summary.trim())
    throw new Error('Expected a diagnosis with a summary.');
  const result = parseAnswer(
    JSON.stringify({ answer: 'evidence', findings: obj.evidence, verification: obj.checks }),
  );
  const response: Diagnosis = {
    summary: obj.summary,
    checks: result.verification ?? [],
    evidence: result.findings.filter((f) => {
      const ref = files.find((x) => scopeKey(x) === f.path);
      return ref && f.line >= ref.start && f.line < ref.start + ref.text.split('\n').length;
    }),
  };
  try {
    return { response, edits: checkedEdits(obj.edits ?? [], files, 'fragment') };
  } catch (error) {
    response.notice = String((error as Error).message) + ' No edits staged.';
    return { response, edits: [] };
  }
}

function packageMap(listed: RepoInfo[]) {
  const packages = Object.create(null) as Record<string, string>;
  for (const item of listed) {
    if (
      item.packageName &&
      !isBuiltin(item.packageName) &&
      item.verificationEntry &&
      listed.filter((r) => r.packageName === item.packageName).length === 1
    )
      packages[item.packageName] = item.alias + '/' + item.verificationEntry;
  }
  return packages;
}

export function unchanged(
  repos: Repositories,
  { snapshots, checkRevision }: Pick<Trial, 'snapshots' | 'checkRevision'>,
) {
  checkRevision();
  for (const { scope, original, session } of snapshots) {
    if (repos.resolve(scope.repo) !== session || readText(session.root, scope.path) !== original)
      throw new Error('A selected file changed. Refresh the index and start a new diagnosis.');
  }
}
export function trialFiles(repos: Repositories, trial: Trial): VerificationFile[] {
  unchanged(repos, trial);
  verifyChanges(trial.changes);
  return verificationFiles(trial.snapshots, trial.changes);
}

export function verificationFiles(snapshots: Snapshot[], changes: Change[] = []): VerificationFile[] {
  return snapshots.map(({ scope, original, session, relativeImports }) => {
    const change = changes.find((c) => c.file === scope.path && c.root === session.root);
    return {
      path: scopeKey(scope),
      before: original,
      after: change ? change.after.replace(/^\uFEFF/, '') : original,
      relativeImports,
    };
  });
}

export async function prepareDiagnosis(repos: Repositories, request: DiagnosisRequest, signal: AbortSignal) {
  const primary = repos.resolve('r0');
  if (!request || request.workspace !== primary.project.id || primary.project.id === 'demo')
    throw new Error('Open a local project first.');
  const { files, report, connection, replacements } = request;
  if (
    !Array.isArray(files) ||
    files.length < 1 ||
    files.length > scopeLimit ||
    typeof report !== 'string' ||
    report.length > 8000 ||
    !report.trim()
  )
    throw new Error('Provide a bug report and 1–8 source excerpts.');
  if (!!connection === !!replacements) throw new Error('Select either a local draft or a model request.');
  files.forEach(checkScope);
  const { listed, checkRevision } = pinRepositories(repos, ['r0', ...files.map((f) => f.repo)]);
  const packages = packageMap(listed);
  const snapshots: Snapshot[] = [];
  let size = 0;
  for (const scope of files) {
    signal.throwIfAborted();
    const session = repos.resolve(scope.repo);
    if (snapshots.some((x) => x.session === session && x.scope.path === scope.path))
      throw new Error('Select one excerpt per file.');
    const lines = await repos.source(scope.repo, scope.path, scope.start, scope.text.split('\n').length);
    const original = readText(session.root, scope.path);
    if (
      lines.join('\n') !== scope.text ||
      original
        .split(/\r\n?|\n/)
        .slice(scope.start - 1, scope.start - 1 + lines.length)
        .join('\n') !== scope.text
    )
      throw new Error('Excerpt changed. Refresh and select it again.');
    size += Buffer.byteLength(original);
    if (size > 1024 * 1024) throw new Error('The selected files exceed the 1 MiB verification budget.');
    // An omitted dependency must not redirect an import to a selected sibling.
    // Keep only selected ES module edges, pinned to the same revision as the source.
    const relativeImports = new Map<string, string>();
    const local = files.filter((file) => file.repo === scope.repo);
    if (local.length > 1) {
      const detail = await repos.detail(scope.repo, scope.path);
      for (const { specifier, target, loader } of detail.imports) {
        if (loader === 'require' || !specifier.startsWith('.')) continue;
        const selected = local.find((file) => file.path === target);
        if (selected) relativeImports.set(specifier, scopeKey(selected));
      }
    }
    snapshots.push({ scope, session, original, relativeImports });
  }
  signal.throwIfAborted();
  unchanged(repos, { snapshots, checkRevision });
  const url =
    connection &&
    validateRequest({
      workspace: request.workspace,
      provider: connection.provider,
      endpoint: connection.endpoint,
      key: connection.key,
      model: connection.model,
      prompt: report,
      evidence: '{}',
      path: files[0].path,
      start: 1,
      excerpt: '',
    });
  async function recheck() {
    await checkGenerations(primary, snapshots);
    signal.throwIfAborted();
    unchanged(repos, { snapshots, checkRevision });
  }
  return { primary, files, snapshots, packages, url, checkRevision, recheck };
}
export type Prepared = Awaited<ReturnType<typeof prepareDiagnosis>>;
export type StagingResult = { response: Diagnosis; trial?: Trial };

export async function stageDiagnosis(
  repos: Repositories,
  request: DiagnosisRequest,
  signal: AbortSignal,
): Promise<StagingResult> {
  if (request?.repair !== undefined) throw new Error('Use the repair workflow.');
  const prepared = await prepareDiagnosis(repos, request, signal);
  const { files, url } = prepared;
  const { report, connection, replacements } = request;
  let response: Diagnosis;
  let edits: Replacement[];
  if (connection && url) {
    signal.throwIfAborted();
    const raw = await completion(
      url,
      connection,
      [
        { role: 'system', content: instructions },
        { role: 'user', content: JSON.stringify(diagnosisBody(report, files)) },
      ],
      signal,
      prepared.recheck,
    );
    signal.throwIfAborted();
    ({ response, edits } = parseDiagnosis(raw, files));
  } else {
    if (!Array.isArray(replacements) || !replacements.length || replacements.length > 5)
      throw new Error('Provide 1–5 local revisions.');
    edits = checkedEdits(
      replacements.map((x) => ({
        index: x.index,
        before: files[x.index]?.text,
        after: x.text,
        reason: 'Local revision',
      })),
      files,
      'revision',
    );
    response = {
      summary: 'Local revisions ready for comparison. No model contacted.',
      checks: [],
      evidence: [],
    };
  }
  const staged = await stagePlan(prepared, response, edits);
  if (!connection && !staged.trial) staged.response.summary = 'No model contacted.';
  return staged;
}

export async function stagePlan(
  prepared: Prepared,
  response: Diagnosis,
  edits: Replacement[],
): Promise<StagingResult> {
  const { primary, files, snapshots, packages } = prepared;
  await prepared.recheck();
  if (!edits.length) return { response };
  try {
    const staged = edits.map((edit) => {
      const { session, scope, original } = snapshots[edit.index];
      return prepareEdit(session.root, scope.path, scope.text, scope.start, edit, original);
    });
    const id = randomUUID();
    response.plan = {
      id,
      changes: staged.map(({ suggestion }, i) => ({
        path: scopeKey(files[edits[i].index]),
        revision: files[edits[i].index].text.replace(edits[i].before, () =>
          edits[i].after.replace(/\r\n?/g, '\n'),
        ),
        reason: suggestion.reason,
        diff: suggestion.diff,
      })),
    };
    return {
      response,
      trial: {
        id,
        sessionRoot: primary.root,
        checkRevision: prepared.checkRevision,
        snapshots,
        verified: false,
        packages,
        changes: staged.map((s) => s.change),
        aliases: edits.map((e) => files[e.index].repo),
      },
    };
  } catch (error) {
    delete response.plan;
    response.notice = (error as Error).message + ' No edits staged.';
    return { response };
  }
}
