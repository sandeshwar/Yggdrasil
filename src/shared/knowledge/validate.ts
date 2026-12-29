import { validIndexedPath, optionalLine } from '../indexValidation.js';
import type { KnowledgeQuery } from '../knowledge.js';

export function isKnowledgeQuery(value: unknown): value is KnowledgeQuery {
  if (!value || typeof value !== 'object') return false;
  const q = value as KnowledgeQuery;
  const within = (n: number | undefined, max: number) =>
    n === undefined || (Number.isSafeInteger(n) && n >= 1 && n <= max);
  return (
    q.type === 'knowledge' &&
    validIndexedPath(q.path) &&
    optionalLine(q.line) &&
    within(q.depth, 4) &&
    (q.semantic === undefined || typeof q.semantic === 'boolean') &&
    (q.direction === undefined || q.direction === 'in' || q.direction === 'out') &&
    (q.symbol === undefined || (typeof q.symbol === 'string' && q.symbol.length <= 4200 && !!q.symbol))
  );
}
