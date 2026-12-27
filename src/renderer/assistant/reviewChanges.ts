import type { Reference } from '../../shared/assistant';
import type { Inspection } from '../../shared/inspection';
import type { Platform, Workspace } from '../../shared/platform';
import { looksLikeTest } from '../../shared/reports';

type Changes = NonNullable<Workspace['changes']>;
type Check = Reference & {
  reason: 'Added' | 'Modified' | 'Imported a removed file';
  report?: Inspection;
  label: string;
  rank: number;
};
export type ChangeReview = {
  checks: Check[];
  omitted: number;
  notice: number;
};
const sample = 12;

function assess(path: string, reason: Check['reason'], report: Inspection): Check {
  const issue = report.issues.find((issue) => issue.title === 'Unresolved import') ?? report.issues[0];
  const line = issue?.line ?? report.duplicates[0]?.line ?? 1;
  let label = 'No local flags';
  let rank = 0;
  if (issue) {
    label = issue.title;
    rank = issue.title === 'Unresolved import' ? 6 : 4;
  } else if (report.cycle.length) {
    label = 'Import cycle';
    rank = 5;
  } else if (report.duplicates.length) {
    label = 'Repeated block';
    rank = 4;
  } else if (reason === 'Imported a removed file') {
    label = 'Check the replacement';
    rank = 3;
  } else if (report.direct >= 10 || report.reachable >= 30) {
    label = 'Check downstream impact';
    rank = 2;
  } else if (
    !report.tests.length &&
    !report.truncated &&
    !looksLikeTest(path) &&
    /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|php|cpp|cc|c|swift)$/i.test(path) &&
    !/\.d\.[cm]?ts$/i.test(path)
  ) {
    label = 'No linked test found';
    rank = 1;
  }
  return { path, reason, report, label, line, rank };
}

// Interleave edits with former importers so a mass rename cannot drown out
// all surviving callers. Ask for one bounded inspection at a time. This also
// gives interactive queries priority between files.
export async function reviewChanges(
  api: Pick<Platform, 'query'>,
  changes: Changes,
  signal: AbortSignal,
): Promise<ChangeReview> {
  const queue = new Map<string, Check['reason']>();
  const removed = new Set(changes.removed);
  const affected = changes.affected ?? [];
  for (let i = 0; i < Math.max(affected.length, changes.modified.length, changes.added.length); i++) {
    for (const [path, reason] of [
      [affected[i], 'Imported a removed file'],
      [changes.modified[i], 'Modified'],
      [changes.added[i], 'Added'],
    ] as const) {
      if (path && !removed.has(path) && (!queue.has(path) || reason === 'Imported a removed file'))
        queue.set(path, reason);
    }
  }
  const checks: Check[] = [];
  const deadline = performance.now() + 1800;
  for (const [path, reason] of queue) {
    if (checks.length >= sample || performance.now() >= deadline) break;
    signal.throwIfAborted();
    try {
      const report = await api.query({ type: 'inspect', path });
      checks.push(assess(path, reason, report));
    } catch {
      checks.push({ path, reason, line: 1, rank: 0, label: 'Inspection unavailable' });
    }
    signal.throwIfAborted();
  }
  checks.sort((a, b) => b.rank - a.rank || (b.report?.reachable ?? 0) - (a.report?.reachable ?? 0));
  return {
    checks,
    omitted: queue.size - checks.length,
    notice: checks.filter((item) => item.rank).length || Number(removed.size > 0),
  };
}

export type Lead = Reference & { question: string };
export function lead(check: Check): Lead {
  const { path, label, line, rank } = check;
  const subject = rank ? label : 'Review the change';
  const question = subject + ' in ' + path + '. Trace callers and identify tests to run.';
  return { path, line, question: question.replace(/\s+/g, ' ').slice(0, 256) };
}
