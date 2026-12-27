import { validReviewPath, type ReviewResult } from './review.js';

export type WorkingScope = 'staged' | 'unstaged';
type Selection = { path?: undefined; snapshot?: undefined } | { path: string; snapshot: string };

export type WorkingQuery = { type: 'working'; scope: WorkingScope; dir: string } & Selection;

export type WorkingResult = Pick<ReviewResult, 'files' | 'skipped' | 'truncated' | 'patch'> & {
  scope: WorkingScope;
  dir: string;
  snapshot: string;
  conflicts: number;
};

export function isWorkingQuery(input: unknown): input is WorkingQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as Partial<WorkingQuery>;
  return (
    q.type === 'working' &&
    (q.scope === 'staged' || q.scope === 'unstaged') &&
    (q.dir === '' || validReviewPath(q.dir)) &&
    (q.path === undefined
      ? q.snapshot === undefined
      : validReviewPath(q.path) &&
        (!q.dir || q.path.startsWith(q.dir + '/')) &&
        typeof q.snapshot === 'string' &&
        /^[0-9a-f]{64}$/.test(q.snapshot))
  );
}
