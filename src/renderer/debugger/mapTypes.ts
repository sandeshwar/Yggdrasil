import type { Hit } from '../../shared/platform';
import { RESULT_LIMIT } from '../../shared/platform';

export type MappedPoint = { path: string; line: number; column: number };
export type MapRequest =
  | { kind: 'load'; file: File; script: string }
  | { kind: 'lookup'; key: number; line: number; column: number };
export type MapResponse =
  | { kind: 'ready' }
  | { kind: 'point'; key: number; point?: MappedPoint }
  | { kind: 'error'; message: string };
export const maxMapBytes = 4 * 1024 * 1024;

// A path from a source map is a label, never a file system location. Match
// whole trailing components in the index. A capped page cannot prove uniqueness.
export function uniqueOriginal(path: string, hits: Hit[]) {
  if (hits.length >= RESULT_LIMIT) return;
  const matches = hits.filter(
    (h) => h.path === path || path.endsWith('/' + h.path) || h.path.endsWith('/' + path),
  );
  if (matches.length === 1) return matches[0].path;
}
