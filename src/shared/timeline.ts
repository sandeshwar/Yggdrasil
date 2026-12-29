import { validRef } from './review.js';

export type TimelineQuery = { type: 'timeline'; head?: string; limit?: number };
export function isTimelineQuery(input: unknown): input is TimelineQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as TimelineQuery;
  return (
    q.type === 'timeline' &&
    (q.head === undefined || validRef(q.head)) &&
    (q.limit === undefined || (Number.isSafeInteger(q.limit) && q.limit >= 1 && q.limit <= 100))
  );
}
export interface TimelineFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
  boundary?: 'A' | 'D';
}
export interface TimelineCommit {
  hash: string;
  parent: string;
  subject: string;
  author: string;
  date: string;
  additions: number;
  deletions: number;
  files: TimelineFile[];
}
export interface TimelineResult {
  head: string;
  commits: TimelineCommit[];
  skipped: number;
  truncated: boolean;
  reducedWindow: boolean;
  shallow: boolean;
}
