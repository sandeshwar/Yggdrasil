import { looksLikeTest } from './reports/index.js';

/** Keep matching tests and benchmarks accessible after same-named source symbols. */
export function symbolPathRank(path: string) {
  return Number(looksLikeTest(path) || /(?:^|\/)(?:__benchmarks__|benchmarks?)\/|\.bench\./i.test(path));
}
