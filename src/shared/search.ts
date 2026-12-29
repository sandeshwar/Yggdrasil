import { looksLikeTest } from './reports/index.js';

// The default reason is a failed file read. Hitting the verification
// limit provides no evidence that the next file is stale.
export type IncompleteSearch = (path: string, reason?: 'limit') => void;

// Unicode ignore-case matching uses simple case folding (including both forms
// of Greek sigma) and reports offsets in the original, unmodified source.
export function literalPattern(query: string) {
  return new RegExp(query.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'iu');
}

/** Keep matching tests and benchmarks accessible after same-named source symbols. */
export function symbolPathRank(path: string) {
  return Number(looksLikeTest(path) || /(?:^|\/)(?:__benchmarks__|benchmarks?)\/|\.bench\./i.test(path));
}
