import { defaultBytes, Scope } from '../../shared/evidence/scope.js';
import type { EvidenceResult } from '../../shared/evidence/read.js';
import { sentinel } from '../analysis/sentinel.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { Access, SentinelRequest } from './tools.js';

/**
 * Proactive anti-reinvention, contract drift, and Git co-change twin analysis.
 * Private Auri repository memory notes are never exposed to coding agents.
 */
export function sentinelEvidence(
  root: string,
  index: WorkspaceIndex,
  access: Access,
  q: SentinelRequest,
  check: () => void,
): EvidenceResult {
  if (q.paths?.length) {
    for (const p of q.paths) {
      if (!index.contains(p)) throw new Error('NOT_FOUND');
    }
  }
  if (!access.git && !q.paths?.length) {
    const scope = new Scope(index, true, check);
    scope.incomplete('git_disabled');
    return scope.result(
      {
        targets: [],
        counts: { reinventions: 0, twins: 0, contracts: 0 },
        twins: [],
        contracts: [],
      },
      [],
      0,
      defaultBytes - 128,
    );
  }
  let report;
  try {
    report = sentinel(
      root,
      index,
      { type: 'sentinel', paths: q.paths, base: access.git ? q.base : undefined },
      { git: access.git, memory: false, budgetMs: 1800, check },
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'BUSY') throw error;
    if (error instanceof Error && error.message.startsWith('File has changed'))
      throw new Error('STALE_SNAPSHOT');
    throw new Error('UNAVAILABLE');
  }
  check();
  for (let limit = 24; ; limit = Math.floor(limit / 2)) {
    const scope = new Scope(index, true, check);
    if (report.partial && !report.reasons.length) scope.incomplete('sentinel_partial');
    for (const reason of report.reasons) scope.incomplete(reason);
    const take = <T>(items: T[], count: number) => {
      if (items.length > count) scope.limit('selection_limit', false);
      return items.slice(0, count);
    };
    const verifiedContracts = report.contracts.filter((c) => scope.validLocation(c.path, c.line));
    const verifiedReinventions = report.reinventions.filter(
      (hit) =>
        scope.validLocation(hit.path, hit.line) && scope.validLocation(hit.existingPath, hit.existingLine),
    );
    const data = {
      targets: take(report.targets, limit),
      counts: {
        reinventions: verifiedReinventions.length,
        twins: report.twins.length,
        contracts: verifiedContracts.length,
      },
      contracts: take(verifiedContracts, limit),
      twins: take(report.twins, limit),
    };
    const items = take(verifiedReinventions, limit).map((hit) => ({
      path: hit.path,
      symbol: hit.symbol,
      line: hit.line,
      kind: hit.kind,
      existingPath: hit.existingPath,
      existingSymbol: hit.existingSymbol,
      existingLine: hit.existingLine,
      existingKind: hit.existingKind,
      similarity: hit.similarity,
      basis: hit.basis,
      reason: hit.reason,
      ...(hit.sharedTerms.length ? { sharedTerms: hit.sharedTerms } : {}),
    }));
    try {
      return scope.result(data, items, verifiedReinventions.length, defaultBytes - 128);
    } catch (error) {
      if (!(error instanceof Error && error.message === 'TOO_LARGE') || limit < 2) throw error;
    }
  }
}
