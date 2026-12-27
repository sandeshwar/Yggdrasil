import { classifyFailure, mapFrames, parseIncident, type FrameMap } from '../../shared/incident';
import type { Platform, Workspace } from '../../shared/platform';
import type { Reference } from '../../shared/assistant';
import { looksLikeTest } from '../../shared/reports';
import { research, type ResearchResult, type Trail } from './agent';

export type Incident = {
  stackText: string;
  ci: boolean;
};
export type FailureReport = ResearchResult & {
  incident: {
    locations: FrameMap;
    label: string;
    recent: Trail[];
    checks: Trail[];
    ci?: Reference;
  };
};
type Options = {
  log: string;
  ci?: Reference;
  history: boolean;
  changes?: Workspace['changes'];
};
type Index = Pick<Platform, 'query'>;

async function nearbyChanges(
  index: Index,
  target: Reference,
  signal: AbortSignal,
  warnings: string[],
): Promise<Trail | undefined> {
  const { path, line } = target;
  try {
    const revisions = await index.query({ type: 'history', path });
    // The most recent snapshot detects local edits. The previous one also
    // covers changes introduced by the most recent commit affecting this file.
    for (const [i, revision] of revisions.slice(0, 2).entries()) {
      signal.throwIfAborted();
      const patch = await index.query({ type: 'compare', path, revision: revision.hash });
      signal.throwIfAborted();
      if (patch.truncated) warnings.push('Only a partial comparison was available for ' + path + '.');
      const nearest = patch.rows
        .filter((row) => row.type === 'add' && row.after && Math.abs(row.after - line) <= 3)
        .sort((a, b) => Math.abs(a.after! - line) - Math.abs(b.after! - line))[0];
      if (nearest) {
        return {
          path,
          line: nearest.after!,
          text:
            'Line added or changed since ' +
            revision.hash.slice(0, 8) +
            (i
              ? '. Includes the latest file commit and local edits.'
              : ', the latest local commit touching this file.'),
        };
      }
    }
  } catch {
    signal.throwIfAborted();
    warnings.push('Could not compare recent revisions of ' + path + '.');
  }
}

export async function traceFailure(
  index: Index,
  { log, ci, history, changes }: Options,
  signal: AbortSignal,
  progress: (step: string) => void,
): Promise<FailureReport> {
  if (!ci && !log.trim()) throw new Error('Paste a stack trace, error message or failed build output.');
  signal.throwIfAborted();
  const firstStep = 'Matching reported locations against the current index';
  progress(firstStep);
  const parsed = parseIncident(log);
  const locations = await mapFrames(index, parsed, signal);
  signal.throwIfAborted();
  const anchors = locations.frames.map(({ path, line, kind, row }) => ({
    path,
    line,
    why: kind + ' · input line ' + row,
  }));
  if (ci) anchors.unshift({ ...ci, why: 'CI annotation · current checkout' });
  // This query is local. It must never become an implicit model prompt or
  // diagnosis report as error messages can include credentials and user data.
  const terms = anchors.slice(0, 3).map((a) => a.path.split('/').pop()!.split('.')[0]);
  const query = [parsed.query, ...terms].join(' ').trim().slice(0, 256);
  const { label, check } = classifyFailure(parsed.query);
  const question =
    'Assess the likely cause of this ' +
    label.toLowerCase() +
    ' using the selected source. Cite the relevant lines, explain uncertainty and propose a regression test.';
  const result = query
    ? await research(index, query, undefined, [], signal, progress, anchors)
    : ({
        question,
        summary: '',
        steps: [],
        trail: [],
        warnings: [],
        evidence: [],
        memories: [],
      } as ResearchResult);
  result.question = question;
  result.steps.unshift(firstStep);
  if (locations.limited) result.warnings.push('Some long input lines or additional frames were left out.');
  const recent: Trail[] = [];
  const checks: Trail[] = [];
  const source = result.evidence.filter((item) => !item.test);
  const primary = source[0] ?? result.evidence[0];
  const mapped = anchors.find((a) => a.path === primary?.path && a.line === primary.line);
  if (primary) {
    const step = 'Checking recent changes and planning a reproduction';
    progress(step);
    result.steps.push(step);
    for (const item of (source.length ? source : [primary]).slice(0, 2)) {
      signal.throwIfAborted();
      const edit = history ? await nearbyChanges(index, item, signal, result.warnings) : undefined;
      signal.throwIfAborted();
      if (edit) recent.push(edit);
      else if (changes && (changes.added.includes(item.path) || changes.modified.includes(item.path)))
        recent.push({
          path: item.path,
          line: item.line,
          text: 'File changed in the latest index update. Check whether this line was affected.',
        });
    }
    const target = { path: primary.path, line: primary.line };
    checks.push({ ...target, text: check });
    const caller = anchors.find((a) => a.path !== target.path && !looksLikeTest(a.path));
    if (caller)
      checks.push({
        path: caller.path,
        line: caller.line,
        text: 'Check the values crossing this second reported location. Confirm that both frames belong to the same failing request.',
      });
    const test = result.evidence.find((item) => item.test);
    if (test)
      checks.push({
        path: test.path,
        line: test.line,
        text: 'Reproduce with this test or a nearby case. Confirm the failure before changing code, then rerun the same check.',
      });
    else
      checks.push({
        ...target,
        text: 'Add a focused regression test here. Check both the failing input and a known good input.',
      });
    result.summary =
      (mapped ? 'Reported location' : 'Inferred from local search and static structure') +
      ' · ' +
      target.path +
      ' L' +
      target.line +
      '. ' +
      (mapped
        ? 'Verify that your checkout matches the failing revision.'
        : 'Confirm this lead against the failing build before editing.');
  } else {
    result.summary =
      'No reliable lead. Include a project-relative location with a valid line or a distinctive error message.';
  }
  return { ...result, incident: { locations, label, recent, checks, ci } };
}
