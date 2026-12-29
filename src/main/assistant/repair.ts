import {
  attemptLimit,
  repairMessages,
  scopeKey,
  type DiagnosisRequest,
  type RepairLog,
  type RepairRetry,
} from '../../shared/diagnosis.js';
import { probeLimit } from '../../shared/verification.js';
import {
  parseDiagnosis,
  prepareDiagnosis,
  stagePlan,
  trialFiles,
  unchanged,
  type StagingResult,
} from './diagnosis.js';
import { completion } from './provider.js';
import type { Repositories } from './repositories.js';
import { baseline, verify } from './verify.js';

// A developer may test unchanged selected files without granting edit access,
// configuring a model, staging a proposal or authorizing a future verification.
export async function testOriginal(
  repos: Repositories,
  request: DiagnosisRequest,
  signal: AbortSignal,
): Promise<StagingResult> {
  const probe = request.baselineProbe;
  if (
    request.connection !== undefined ||
    request.repair !== undefined ||
    request.replacements !== undefined ||
    typeof probe !== 'string' ||
    !probe.trim() ||
    probe.length > probeLimit
  )
    throw new Error('Choose just a local regression probe.');
  const prepared = await prepareDiagnosis(repos, { ...request, replacements: [] }, signal);
  const { snapshots, packages } = prepared;
  const files = snapshots.map(({ scope, original }) => ({
    path: scopeKey(scope),
    before: original,
    after: original,
  }));
  const outcome = await baseline(
    files,
    probe,
    signal,
    packages,
    files.map((f) => f.path),
  );
  signal.throwIfAborted();
  unchanged(repos, prepared);
  return { response: { summary: outcome.message, evidence: [], checks: [], baseline: outcome } };
}

// The model never selects verification code, test commands, targets or a new
// scope. Every proposal is applied to the same local, immutable originals.
export async function repair(
  repos: Repositories,
  request: DiagnosisRequest,
  signal: AbortSignal,
): Promise<StagingResult> {
  const { repair: options, connection, report } = request;
  if (
    !connection ||
    request.replacements !== undefined ||
    !options ||
    typeof options.probe !== 'string' ||
    !options.probe.trim() ||
    options.probe.length > probeLimit ||
    !Number.isSafeInteger(options.attempts) ||
    options.attempts < 1 ||
    options.attempts > attemptLimit
  )
    throw new Error('Choose a model, a fixed regression check and 1–3 attempts.');
  const { probe, attempts, guard } = options;
  if (
    guard !== undefined &&
    (typeof guard !== 'string' ||
      !guard.trim() ||
      guard.includes('\0') ||
      guard.length > probeLimit ||
      guard.trim() === probe.trim())
  )
    throw new Error('Provide a distinct local check for known-good behavior.');
  const prepared = await prepareDiagnosis(repos, request, signal);
  const { files, snapshots, packages, url } = prepared;
  const editable = files.filter((f) => f.editable).map(scopeKey);
  if (!url || !editable.length) throw new Error('Allow edits in at least one excerpt.');
  const originals = snapshots.map(({ scope, original }) => ({
    path: scopeKey(scope),
    before: original,
    after: original,
  }));
  const original = await baseline(originals, probe, signal, packages, editable);
  signal.throwIfAborted();
  unchanged(repos, prepared);
  const log: RepairLog = { baseline: original, attempts: [] };
  if (original.status !== 'failed')
    return {
      response: {
        summary:
          original.status === 'passed'
            ? 'The original already passes this check. Reproduce the failure with a different assertion.'
            : 'The check could not reproduce the bug. Inspect the original result and revise the check.',
        notice: 'No model request was sent.',
        evidence: [],
        checks: [],
        repair: log,
      },
    };
  if (guard) {
    const control = await baseline(originals, guard, signal, packages, editable);
    signal.throwIfAborted();
    unchanged(repos, prepared);
    log.guard = { original: control.status };
    if (control.status !== 'passed') {
      return {
        response: {
          summary:
            'The private check must pass on the original. Test a known-good case before asking for repairs.',
          notice: 'No model request was sent.',
          evidence: [],
          checks: [],
          repair: log,
        },
      };
    }
  }
  let retry: RepairRetry | undefined;
  const seen = new Set<string>();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal.throwIfAborted();
    const raw = await completion(url, connection, repairMessages(report, files, probe, retry), signal, () =>
      unchanged(repos, prepared),
    );
    signal.throwIfAborted();
    const { response, edits } = parseDiagnosis(raw, files);
    response.repair = log;
    const { trial } = stagePlan(repos, prepared, response, edits);
    if (!trial) {
      response.notice ??= 'The model did not propose a change. No edits were staged.';
      log.attempts.push({
        files: [],
        outcome: { status: 'error', message: response.notice, diagnostics: [] },
      });
      return { response };
    }
    const targets = edits.map((e) => scopeKey(files[e.index]));
    const staged = trial.changes
      .map(({ after }, i) => [targets[i], after])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const fingerprint = JSON.stringify(staged);
    if (seen.has(fingerprint)) {
      delete response.plan;
      response.notice = 'The model repeated a previous proposal. Stopped without staging edits.';
      log.attempts.push({
        files: targets,
        outcome: { status: 'error', message: response.notice, diagnostics: [] },
      });
      return { response };
    }
    seen.add(fingerprint);
    const result = await verify(trialFiles(repos, trial), probe, signal, packages);
    signal.throwIfAborted();
    trialFiles(repos, trial);
    if (result.before.status !== 'failed' || result.before.message !== original.message) {
      delete response.plan;
      response.notice = 'The failure changed when rechecked. Stopped without staging edits.';
      log.attempts.push({ files: targets, outcome: result.before });
      return { response };
    }
    log.attempts.push({ files: targets, outcome: result.after });
    if (result.after.coverageLost) {
      delete response.plan;
      response.notice = result.after.message;
      return { response };
    }
    if (result.after.status === 'passed') {
      // The holdout gets a fresh guest. Do not send its input, diagnostics,
      // or a retry signal to a provider after a failed private check.
      if (guard) {
        const control = await verify(trialFiles(repos, trial), guard, signal, packages);
        signal.throwIfAborted();
        trialFiles(repos, trial);
        log.guard = { original: control.before.status, proposal: control.after.status };
        if (control.before.status !== 'passed' || control.after.status !== 'passed') {
          delete response.plan;
          response.notice =
            'The public probe passed, but the private check failed or could not run. Stopped without staging edits.';
          return { response };
        }
        trial.fixedGuard = guard;
      }
      trial.fixedProbe = probe;
      trial.verified = true;
      log.verified = result;
      return { response, trial };
    }
    if (attempt === attempts) {
      delete response.plan;
      response.notice = 'Attempt limit reached. No proposal passed the check. No edits were staged.';
      return { response };
    }
    // Compiler diagnostics, execution messages, file contents outside the
    // approved excerpts and absolute paths must never enter provider feedback.
    const next = edits
      .map(({ index, before, after }) => ({ index, before, after }))
      .sort((a, b) => a.index - b.index);
    retry = { status: result.after.status === 'failed' ? 'failed' : 'error', edits: next };
  }
  throw new Error('Invalid attempt count.');
}
