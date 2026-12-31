import type { Hit, SearchMode } from '../platform.js';
import { trace } from '../traversal.js';
import { context } from './context.js';
import { bytes, defaultBytes, Scope, type EvidenceIndex } from './scope.js';
import { rankTests } from './tests.js';

export type EvidenceRequest =
  | { type: 'tests'; path: string; symbol?: string; focus?: string; limit?: number }
  | {
      type: 'context';
      task: string;
      path?: string;
      line?: number;
      focus?: string;
      includeSource?: boolean;
      maxBytes?: number;
    }
  | { type: 'search'; mode: SearchMode | 'semantic'; query: string }
  | { type: 'impact'; path: string; symbol?: string; excludeTypes?: boolean }
  | { type: 'trace'; from: string; to: string; excludeTypes?: boolean };

export type EvidenceResult = {
  data: Record<string, unknown>;
  partial: boolean;
  truncated: boolean;
  reasons: string[];
};

function match(mode: SearchMode | 'semantic', { path, line, kind, label }: Hit) {
  const item = { path, line, kind: /^[\w +#.-]{1,64}$/.test(kind) ? kind : mode };
  if (
    (mode === 'symbols' || kind === 'definition') &&
    /^[\p{L}\p{M}\p{N}$_#.]+$/u.test(label) &&
    label.length <= 256
  )
    return { ...item, name: label };
  if (mode === 'text' || (mode === 'semantic' && kind === 'text')) {
    const text = label.slice(0, 440).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
    return { ...item, text };
  }
  return item;
}

export function readEvidence(
  index: EvidenceIndex,
  q: EvidenceRequest,
  source: boolean,
  check: () => void,
): EvidenceResult {
  const scope = new Scope(index, source && (q.type !== 'context' || !!q.includeSource), check);
  switch (q.type) {
    case 'search': {
      if (q.mode === 'semantic') {
        const { mode } = q;
        const hits = scope.find(q.query, 20).filter((hit) => scope.validLocation(hit.path, hit.line));
        return scope.result(
          { mode, basis: source ? 'source' : 'names' },
          hits.map((hit) => match(mode, hit)),
        );
      }
      const { mode } = q;
      const { hits, candidates, lowerBound } = scope.search(mode, q.query);
      return scope.result(
        { mode, ...(lowerBound ? { lowerBound } : {}) },
        hits.map((hit) => match(mode, hit)),
        candidates,
      );
    }
    case 'impact': {
      if (q.symbol !== undefined) {
        const { names, affected } = scope.uses(q.path, q.symbol, q.excludeTypes);
        if (affected.length > 50) scope.limit('selection_limit', false);
        const items = affected
          .slice(0, 50)
          .filter((item) => scope.validLocation(item.path, item.line))
          .map(({ path, depth, line, symbols, wholeFile }) => ({
            path,
            depth,
            line,
            ...(symbols.length ? { usedIn: symbols.slice(0, 6) } : {}),
            ...(wholeFile ? { wholeFile } : {}),
          }));
        return scope.result(
          {
            path: q.path,
            symbol: q.symbol,
            declarations: names,
            excludeTypes: !!q.excludeTypes,
            direct: affected.filter((item) => item.depth === 1).length,
            reachable: affected.length,
            ...scope.gaps([q.path]),
          },
          items,
          affected.length,
        );
      }
      scope.detail(q.path);
      const { affected, cycle, truncated } = scope.impact(q.path, q.excludeTypes);
      if (affected.length > 50) scope.limit('selection_limit', false);
      // A partial loop is not a cycle. Keep the count if the complete proof
      // would crowd out the dependents.
      const includeCycle = bytes(cycle) <= defaultBytes / 2;
      if (!includeCycle) scope.limit('byte_limit', false);
      return scope.result(
        {
          path: q.path,
          excludeTypes: !!q.excludeTypes,
          direct: affected.filter((item) => item.depth === 1).length,
          reachable: affected.length,
          ...(truncated ? { lowerBound: true } : {}),
          cycleLength: cycle.length,
          ...(includeCycle ? { cycle } : {}),
          ...scope.gaps([q.path]),
        },
        affected.slice(0, 50),
        affected.length,
      );
    }
    case 'trace': {
      scope.detail(q.from);
      scope.detail(q.to);
      const route = trace(scope, q.from, q.to, undefined, q.excludeTypes);
      if (route.truncated) scope.limit('graph_limit');
      return scope.result(
        {
          from: q.from,
          to: q.to,
          excludeTypes: !!q.excludeTypes,
          found: route.path.length > 0,
        },
        route.path.map((path) => ({ path })),
      );
    }
    case 'tests': {
      const detail = scope.detail(q.path);
      if (detail.truncated) scope.limit('detail_limit');
      const { affected, truncated } =
        q.symbol === undefined ? scope.impact(q.path) : scope.uses(q.path, q.symbol);
      const hits = source && q.focus ? scope.search('text', q.focus).hits : [];
      const tests = rankTests(affected, detail.dependents, hits);
      const limit = Math.min(10, q.limit ?? 10);
      const items = [];
      for (const item of tests) {
        if (items.length === limit) {
          scope.limit('selection_limit', false);
          break;
        }
        if (scope.validLocation(item.path, item.line)) items.push(item);
      }
      return scope.result(
        {
          path: q.path,
          ...(q.symbol === undefined ? {} : { symbol: q.symbol }),
          ...(truncated ? { lowerBound: true } : {}),
          ...scope.gaps([q.path]),
        },
        items,
        tests.length,
      );
    }
    case 'context':
      if (q.includeSource && !source) throw new Error('OUT_OF_SCOPE');
      return context(scope, q);
  }
}
