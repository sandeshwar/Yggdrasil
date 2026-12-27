import type { KnowledgeQuery } from '../knowledge.js';

export function isKnowledgeQuery(value: unknown): value is KnowledgeQuery {
  if (!value || typeof value !== 'object') return false;
  const q = value as KnowledgeQuery;
  const within = (n: number | undefined, max: number) =>
    n === undefined || (Number.isSafeInteger(n) && n >= 1 && n <= max);
  return (
    q.type === 'knowledge' &&
    typeof q.path === 'string' &&
    q.path.length <= 4096 &&
    !/[\x00-\x1f\\:]/.test(q.path) &&
    q.path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    within(q.line, 2_000_000) &&
    within(q.depth, 4) &&
    (q.semantic === undefined || typeof q.semantic === 'boolean') &&
    (q.direction === undefined || q.direction === 'in' || q.direction === 'out') &&
    (q.symbol === undefined || (typeof q.symbol === 'string' && q.symbol.length <= 4200 && !!q.symbol))
  );
}
