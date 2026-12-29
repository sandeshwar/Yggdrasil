import { EXCLUDED_DIRS } from './exclusions.js';
import { validRef, validReviewPath } from './review.js';

export interface EvolutionQuery {
  type: 'evolution';
  head?: string;
  dir?: string;
  limit?: number;
}
export function validEvolutionDir(dir: unknown): dir is string {
  return (
    dir === '' ||
    (validReviewPath(dir) && !dir.split('/').some((name) => EXCLUDED_DIRS.has(name.toLowerCase())))
  );
}
export function isEvolutionQuery(input: unknown): input is EvolutionQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as EvolutionQuery;
  return (
    q.type === 'evolution' &&
    (q.head === undefined || validRef(q.head)) &&
    (q.dir === undefined || validEvolutionDir(q.dir)) &&
    (q.limit === undefined || (Number.isSafeInteger(q.limit) && q.limit >= 1 && q.limit <= 100))
  );
}

export interface EvolutionFile {
  path: string;
  oldPath?: string;
  status: 'A' | 'M' | 'R' | 'D';
  additions: number;
  deletions: number;
  kind: 'text' | 'binary' | 'boundary';
}
export interface EvolutionCommit {
  hash: string;
  parent: string;
  date: string;
  author: string;
  subject: string;
  files: EvolutionFile[];
}

export interface EvolutionResult {
  head: string;
  dir: string;
  // Oldest to newest on the resolved first-parent history.
  commits: EvolutionCommit[];
  // Null means the snapshot exceeded its budget. The heatmap still
  // covers recorded activity but cannot infer unchanged files.
  tip: string[] | null;
  skipped: number;
  shallow: boolean;
  truncated: boolean;
  reducedWindow: boolean;
}
