import type { DataflowQuery } from '../dataflow.js';

// Keep this entry point independent of the compiler and safe for IPC validation.
export function isDataflowQuery(input: unknown): input is DataflowQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as DataflowQuery;
  return (
    q.type === 'dataflow' &&
    typeof q.path === 'string' &&
    q.path.length <= 4096 &&
    !/[\x00-\x1f\\:]/.test(q.path) &&
    q.path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    (q.line === undefined || (Number.isSafeInteger(q.line) && q.line > 0 && q.line <= 2_000_000))
  );
}
