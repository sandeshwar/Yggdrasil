import { defaultBytes, Scope } from '../../shared/evidence/scope.js';
import type { EvidenceResult } from '../../shared/evidence/read.js';
import { affected } from '../analysis/affected.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { AffectedRequest } from './tools.js';

/** The whole change in one bounded reply. Tests come first when space is short. */
export function affectedEvidence(
  root: string,
  index: WorkspaceIndex,
  q: AffectedRequest,
  check: () => void,
): EvidenceResult {
  let report;
  try {
    report = affected(root, index, q);
  } catch (error) {
    // The file changed after indexing, or Git has no comparable history.
    if (error instanceof Error && error.message.startsWith('File has changed'))
      throw new Error('STALE_SNAPSHOT');
    throw new Error('UNAVAILABLE');
  }
  for (let limit = 40; ; limit = Math.floor(limit / 2)) {
    const scope = new Scope(index, false, check);
    if (report.truncated) scope.limit('graph_limit');
    if (report.gaps?.possible.length) scope.incomplete('unresolved_imports');
    if (report.untraced.length) scope.incomplete('untraced_changes');
    const take = <T>(items: T[], count: number) => {
      if (items.length > count) scope.limit('selection_limit', false);
      return items.slice(0, count);
    };
    const data = {
      base: report.base,
      mergeBase: report.mergeBase,
      counts: {
        changed: report.changed.length,
        affected: report.affected.length,
        tests: report.tests.length,
        broken: report.broken.length,
      },
      tests: take(report.tests, limit).map(({ path, depth, uncertain }) => ({
        path,
        depth,
        ...(uncertain ? { uncertain } : {}),
      })),
      broken: take(report.broken, limit),
      changed: take(report.changed, limit).map(({ path, status, symbols, unchanged }) => ({
        path,
        status,
        ...(symbols ? { symbols: symbols.slice(0, 8) } : {}),
        ...(unchanged ? { unchanged } : {}),
      })),
      untraced: take(report.untraced, Math.ceil(limit / 2)),
      ...(report.gaps ? { unresolved: report.gaps } : {}),
    };
    const items = take(report.affected, limit).map(({ path, depth, line, symbols, wholeFile }) => ({
      path,
      depth,
      line,
      ...(symbols.length ? { usedIn: symbols.slice(0, 4).map((s) => s.name) } : {}),
      ...(wholeFile ? { wholeFile } : {}),
    }));
    try {
      return scope.result(data, items, report.affected.length, defaultBytes - 128);
    } catch (error) {
      if (!(error instanceof Error && error.message === 'TOO_LARGE') || limit < 2) throw error;
    }
  }
}
