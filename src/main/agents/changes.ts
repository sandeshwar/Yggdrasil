import type { ReviewResult } from '../../shared/review.js';
import { committedPage } from './committed.js';
import { GitBinaryError } from '../analysis/gitReader.js';
import { reviewArchitecture } from '../analysis/reviewProof.js';
import {
  changePageSize,
  working,
  workingAgentLimit,
  WorkingVerificationTimeout,
} from '../analysis/working.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { ChangeRequest } from './tools.js';
import { readEvidence, type EvidenceResult } from '../../shared/evidence/read.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import { defaultBytes, Scope } from '../../shared/evidence/scope.js';

function workingPage(root: string, index: WorkspaceIndex, q: ChangeRequest) {
  if (q.scope === 'committed') throw new Error('INVALID_ARGUMENT');
  const { scope, dir = '', path, offset = 0 } = q;
  const capture = (recheck?: string) =>
    working(
      root,
      index,
      { type: 'working', scope, dir },
      {
        limit: workingAgentLimit,
        focus: path,
        offset,
        recheck: recheck !== undefined,
        expectedComparison: recheck ?? q.expectedComparison,
      },
    );
  const { snapshot, skipped, truncated, conflicts, files } = capture();
  return {
    comparison: snapshot,
    skipped,
    truncated,
    conflicts,
    total: files.length,
    files: path ? files.filter((f) => f.path === path) : files.slice(offset, offset + changePageSize),
    open: () => {
      if (!path) return;
      const result = working(root, index, { type: 'working', scope, dir, path, snapshot });
      return result.patch ?? result.files.find((file) => file.path === path && file.binary);
    },
    current: () => capture(snapshot).snapshot === snapshot,
  };
}

// Pin Git independently. A staging change can leave every indexed file unchanged.
export function changes(
  root: string,
  index: WorkspaceIndex,
  q: ChangeRequest,
  check: () => void,
): EvidenceResult {
  let list;
  try {
    list =
      q.scope === 'committed' ? committedPage(root, index, q, changePageSize) : workingPage(root, index, q);
  } catch (error) {
    if (error instanceof WorkingVerificationTimeout) throw new Error('BUSY');
    // Never replace evidence pinned to a specific Git state with another
    // comparison. A standalone file question can still use the local graph.
    if (q.expectedComparison) throw new Error('STALE_SNAPSHOT');
    if (!q.path) throw new Error('UNAVAILABLE');
    const result = readEvidence(index, { type: 'impact', path: q.path }, false, check);
    result.partial = true;
    result.reasons.push('git_unavailable');
    result.data.fallback = 'impact';
    return result;
  }
  const { comparison, files, total } = list;
  const checkComparison = () => {
    try {
      if (list.current()) return;
    } catch (error) {
      if (error instanceof WorkingVerificationTimeout) throw new Error('BUSY');
      // Lost history or an unreadable staging area cannot validate the pin.
    }
    throw new Error('STALE_SNAPSHOT');
  };
  if (q.expectedComparison && q.expectedComparison !== comparison) throw new Error('STALE_SNAPSHOT');
  const scope = new Scope(index, false, check);
  if (list.skipped) scope.incomplete('skipped_paths');
  if ('conflicts' in list && list.conflicts) scope.incomplete('conflicts');
  if (list.truncated) scope.limit('git_limit');
  const offset = q.offset ?? 0;
  if ((q.path || offset) && !files.length) throw new Error(list.truncated ? 'TOO_LARGE' : 'OUT_OF_SCOPE');
  const optional: unknown[][] = [];
  const data: Record<string, unknown> = {
    scope: q.scope,
    comparison,
    skipped: list.skipped,
    total,
    ...(q.dir && { dir: q.dir }),
    // Reserve the largest continuation value before applying the byte cap.
    ...(!q.path && { offset, nextOffset: total }),
    ...('head' in list
      ? { base: list.base, head: list.head, mergeBase: list.mergeBase }
      : { conflicts: list.conflicts }),
  };
  const candidates = q.path ? files.length : total;
  if (offset || candidates > changePageSize) scope.limit('selection_limit', false);
  const items = files.map((file) => {
    const { path, oldPath, status, binary, untracked, modeChanged, indexed, countPending } = file;
    const info = {
      path,
      oldPath,
      status,
      binary,
      untracked,
      modeChanged,
      indexed,
      ...(countPending ? { countPending } : { additions: file.additions, deletions: file.deletions }),
    };
    if (!q.path || binary) return info;
    const binaryInfo = () => ({ ...info, binary: true, countPending: false, additions: 0, deletions: 0 });
    let patch: ReviewResult['patch'];
    try {
      const opened = list.open();
      if (opened && 'binary' in opened) return binaryInfo();
      patch = opened;
    } catch (error) {
      if (error instanceof GitBinaryError) return binaryInfo();
      if (error instanceof WorkingVerificationTimeout) throw new Error('BUSY');
      checkComparison();
      scope.incomplete('patch_unavailable');
    }
    check();
    // No diff rows or raw contract text. Keep current graph hints separate from revision evidence.
    const current = indexed && status !== 'D' ? scope.impact(path) : undefined;
    const tests = current?.affected.filter((item) => looksLikeTest(item.path));
    if (tests && tests.length > 10) scope.limit('selection_limit', false);
    const currentCheckout = current && {
      dependents: current.affected.length,
      tests: tests?.slice(0, 10).map((t) => t.path),
    };
    if (currentCheckout?.tests) optional.push(currentCheckout.tests);
    if (!patch) return { ...info, currentCheckout };
    if (patch.evidenceUnavailable) scope.incomplete('evidence_unavailable');
    if (patch.evidenceTruncated || patch.contractsLimited || patch.truncated) scope.limit('patch_limit');
    const evidence = patch.evidence.slice(0, 12),
      contracts = (patch.contracts ?? [])
        .slice(0, 8)
        .map(({ kind, change, name, line }) => ({ kind, change, name, line }));
    optional.push(evidence, contracts);
    if (patch.evidence.length > 12 || (patch.contracts?.length ?? 0) > 8)
      scope.limit('selection_limit', false);
    return {
      ...info,
      additions: patch.additions,
      deletions: patch.deletions,
      countPending: false,
      matchesWorkspace: patch.matchesWorkspace,
      evidence,
      contracts,
      currentCheckout,
    };
  });
  if (q.architecture && 'head' in list) {
    check();
    try {
      const proof = reviewArchitecture(
        root,
        list.mergeBase,
        list.head,
        q.dir,
        true,
        q.path ? files[0] : undefined,
      );
      if (proof.partial) scope.incomplete('historical_graph_partial');
      const affected = proof.impact;
      if (affected.length > 20) scope.limit('selection_limit', false);
      const impact = affected.slice(0, 20);
      optional.push(impact);
      data.historical = {
        before: proof.before,
        after: proof.after,
        added: proof.added,
        removed: proof.removed,
        impact,
      };
    } catch {
      scope.incomplete('historical_graph_unavailable');
    }
  }
  check();
  checkComparison();
  // A long nested citation can crowd out the only requested file. Prefer
  // one complete file summary and the counts over optional evidence tails.
  // Leave space for the protocol envelope, UUID and monitor health reason.
  for (;;) {
    try {
      const result = scope.result(data, items, candidates, defaultBytes - 128);
      if (!q.path) {
        const end = offset + Number(result.data.returned);
        if (end < total) result.data.nextOffset = end;
        else delete result.data.nextOffset;
      }
      return result;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'TOO_LARGE')) throw error;
      while (optional.length && !optional[optional.length - 1].length) optional.pop();
      if (!optional.length) throw error;
      optional[optional.length - 1].pop();
      scope.limit('byte_limit', false);
    }
  }
}
