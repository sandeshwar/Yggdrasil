import { validIndexedPath, optionalLine } from '../indexValidation.js';
import type { DataflowQuery } from '../dataflow.js';

// Keep this entry point independent of the compiler and safe for IPC validation.
export function isDataflowQuery(input: unknown): input is DataflowQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as DataflowQuery;
  return q.type === 'dataflow' && validIndexedPath(q.path) && optionalLine(q.line);
}
