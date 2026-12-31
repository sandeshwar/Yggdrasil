import { EXCLUDED_DIRS, EXCLUDED_FILE } from './exclusions.js';
import type { Comparison } from './platform.js';

export interface ReviewQuery {
  type: 'review';
  base?: string;
  head?: string;
  /** Relative path from a comparison. Omitting this returns only the summary. */
  path?: string;
}

export interface ReviewFile {
  path: string;
  oldPath?: string;
  status: 'A' | 'D' | 'M' | 'R' | 'T';
  additions: number;
  deletions: number;
  binary: boolean;
  indexed: boolean;
  modeChanged: boolean;
  untracked?: boolean;
  countPending?: boolean;
  /** Current checkout, capped at 25 for summary ordering. */
  directImporters?: number;
}

export interface ReviewEvidence {
  kind: 'definition' | 'import';
  change: 'added' | 'removed';
  name: string;
  line: number;
}

export interface ContractChange {
  kind: 'Export' | 'Route' | 'Table' | 'Column' | 'Publisher' | 'Subscriber';
  change: 'added' | 'removed' | 'changed';
  name: string;
  line: number;
  detail?: string;
}

export interface ReviewResult {
  /** All three identifiers are full immutable object IDs. */
  base: string;
  head: string;
  mergeBase: string;
  refs: string[];
  files: ReviewFile[];
  skipped: number;
  truncated: boolean;
  patch?: Comparison & {
    path: string;
    /** Only a matching indexed copy supports exact line jumps. */
    matchesWorkspace: boolean;
    evidence: ReviewEvidence[];
    contracts?: ContractChange[];
    contractsLimited?: boolean;
    evidenceTruncated: boolean;
    evidenceUnavailable: boolean;
    dependents: number;
    dependentsTruncated: boolean;
    tests: string[];
  };
}

export function validRef(ref: unknown): ref is string {
  return (
    typeof ref === 'string' &&
    ref.length <= 256 &&
    /^[\p{L}\p{N}_][\p{L}\p{N}._/-]*(?:~[0-9]{1,5})?$/u.test(ref) &&
    !ref.includes('..') &&
    !ref.includes('//') &&
    !ref.endsWith('/')
  );
}

export function validReviewPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 4096 &&
    !/[\x00-\x1f\x7f\\:\uFFFD\u202A-\u202E\u2066-\u2069]/.test(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

export function includedReviewPath(path: string) {
  if (!validReviewPath(path)) return false;
  const parts = path.split('/');
  return !EXCLUDED_FILE.test(parts.pop()!) && !parts.some((name) => EXCLUDED_DIRS.has(name));
}

/** The folder that keeps a path out of the index, such as a tracked build or vendor folder. */
export function skippedFolder(path: string) {
  if (!validReviewPath(path)) return;
  const parts = path.split('/').slice(0, -1);
  const at = parts.findIndex((name) => EXCLUDED_DIRS.has(name));
  return at < 0 ? undefined : parts.slice(0, at + 1).join('/');
}

export function isReviewQuery(input: unknown): input is ReviewQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as ReviewQuery;
  return (
    q.type === 'review' &&
    (q.base === undefined || validRef(q.base)) &&
    (q.head === undefined || validRef(q.head)) &&
    (q.path === undefined || validReviewPath(q.path))
  );
}
