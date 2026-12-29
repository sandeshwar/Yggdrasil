import { createHash } from 'node:crypto';
import { review } from '../analysis/review.js';
import { reviewArchitecture } from '../analysis/reviewProof.js';
import { working } from '../analysis/working.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { ChangeRequest } from './tools.js';
import { readEvidence, type EvidenceResult } from '../../shared/evidence/read.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import { Scope } from '../../shared/evidence/scope.js';

// Pin Git independently. A staging change can leave every indexed file unchanged.
export function changes(
  root: string,
  index: WorkspaceIndex,
  q: ChangeRequest,
  check: () => void,
): EvidenceResult {
  const capture = () =>
    q.scope === 'committed'
      ? review(root, index, { type: 'review', base: q.base, head: q.head })
      : working(root, index, { type: 'working', scope: q.scope, dir: '' });
  const identity = (data: ReturnType<typeof capture>) =>
    'snapshot' in data
      ? data.snapshot
      : createHash('sha256')
          .update(JSON.stringify([data.base, data.head, data.mergeBase]))
          .digest('hex');
  let list;
  try {
    list = capture();
  } catch {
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
  const comparison = identity(list);
  if (q.expectedComparison && q.expectedComparison !== comparison) throw new Error('STALE_SNAPSHOT');
  const scope = new Scope(index, false, check);
  if (list.skipped) scope.incomplete('skipped_paths');
  if ('conflicts' in list && list.conflicts) scope.incomplete('conflicts');
  if (list.truncated) scope.limit('git_limit');
  const files = q.path ? list.files.filter((f) => f.path === q.path) : list.files;
  if (q.path && !files.length) throw new Error('OUT_OF_SCOPE');
  const data: Record<string, unknown> = {
    scope: q.scope,
    comparison,
    skipped: list.skipped,
    total: list.files.length,
    ...('head' in list
      ? { base: list.base, head: list.head, mergeBase: list.mergeBase }
      : { conflicts: list.conflicts }),
  };
  if (files.length > 50) scope.limit('selection_limit', false);
  const items = files.slice(0, 50).map((file) => {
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
    let patch;
    try {
      patch = (
        'head' in list
          ? review(root, index, { type: 'review', base: list.base, head: list.head, path })
          : working(root, index, {
              type: 'working',
              scope: list.scope,
              path,
              dir: '',
              snapshot: list.snapshot,
            })
      ).patch;
    } catch {
      if (identity(capture()) !== comparison) throw new Error('STALE_SNAPSHOT');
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
    if (!patch) return { ...info, currentCheckout };
    if (patch.evidenceUnavailable) scope.incomplete('evidence_unavailable');
    if (patch.evidenceTruncated || patch.contractsLimited || patch.truncated) scope.limit('patch_limit');
    const evidence = patch.evidence.slice(0, 12),
      contracts = (patch.contracts ?? []).slice(0, 8);
    if (patch.evidence.length > 12 || (patch.contracts?.length ?? 0) > 8)
      scope.limit('selection_limit', false);
    return {
      ...info,
      additions: patch.additions,
      deletions: patch.deletions,
      countPending: false,
      matchesWorkspace: patch.matchesWorkspace,
      evidence,
      contracts: contracts.map(({ kind, change, name, line }) => ({ kind, change, name, line })),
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
        undefined,
        true,
        q.path ? files[0] : undefined,
      );
      if (proof.partial) scope.incomplete('historical_graph_partial');
      const affected = proof.impact;
      if (affected.length > 20) scope.limit('selection_limit', false);
      data.historical = {
        before: proof.before,
        after: proof.after,
        added: proof.added,
        removed: proof.removed,
        impact: affected.slice(0, 20),
      };
    } catch {
      scope.incomplete('historical_graph_unavailable');
    }
  }
  check();
  if (identity(capture()) !== comparison) throw new Error('STALE_SNAPSHOT');
  return scope.result(data, items, files.length);
}
