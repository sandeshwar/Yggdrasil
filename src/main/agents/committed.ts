import { createHash } from 'node:crypto';
import { reader, type ReadGit } from '../analysis/gitReader.js';
import {
  committedDiff,
  countPage,
  patch,
  resolveComparison,
  type Entry,
  type RevisionPair,
} from '../analysis/review.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { ChangeRequest } from './tools.js';

type Listing = {
  key: string;
  comparison: string;
  entries: Entry[];
  skipped: number;
  truncated: boolean;
};

// The bounded raw listing belongs to immutable trees. Never cache a ref
// resolution, an index membership decision or a mutable working-tree scan.
const listings = new WeakMap<WorkspaceIndex, Listing>();

function identity({ base, head, mergeBase }: RevisionPair, dir: string) {
  return JSON.stringify([base, head, mergeBase, dir]);
}

function listing(git: ReadGit, index: WorkspaceIndex, pair: RevisionPair, dir: string) {
  const key = identity(pair, dir);
  const cached = listings.get(index);
  if (cached?.key === key) return cached;
  const { raw, changes, truncated } = committedDiff(git, pair, [dir ? dir + '/' : '.']);
  // Bind the order and rename pairings to the pin, even if another folder
  // evicts this listing. Hash once on a cache miss, never on each page.
  const comparison = createHash('sha256')
    .update(key)
    .update(truncated ? 'partial' : 'full')
    .update(raw)
    .digest('hex');
  const entries = changes.filter((entry) => entry.allowed);
  const result = { key, comparison, entries, skipped: changes.length - entries.length, truncated };
  listings.set(index, result);
  return result;
}

export function committedPage(root: string, index: WorkspaceIndex, q: ChangeRequest, pageSize: number) {
  const git = reader(root);
  const pair = resolveComparison(git, q);
  const dir = q.dir ?? '';
  const { key, entries, comparison, skipped, truncated } = listing(git, index, pair, dir);
  const offset = q.offset ?? 0;
  const page = q.path
    ? entries.filter((e) => e.file.path === q.path)
    : entries.slice(offset, offset + pageSize);
  // Keep the cached inventory independent of the page's count budget.
  const selected = page.map((entry) => ({
    ...entry,
    file: { ...entry.file, indexed: index.contains(entry.file.path) },
  }));
  countPage(git, selected);
  return {
    ...pair,
    comparison,
    skipped,
    truncated,
    total: entries.length,
    files: selected.map(({ file }) => file),
    open: () => patch(git, index, selected[0]),
    // A moving branch (including the default HEAD) must still invalidate
    // the response. Rechecking the IDs avoids another full diff.
    current: () => identity(resolveComparison(reader(root), q), dir) === key,
  };
}
