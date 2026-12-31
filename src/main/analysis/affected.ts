import type { AffectedQuery, AffectedResult, ChangedFile } from '../../shared/affected.js';
import { includedReviewPath, skippedFolder } from '../../shared/review.js';
import { rankTests } from '../../shared/evidence/tests.js';
import { symbolImpact, type Seed } from '../../shared/symbolImpact.js';
import { gapsFor, type Unresolved } from '../../shared/unresolved.js';
import type { WorkspaceIndex } from '../core/index.js';
import { isResolverConfig } from '../languages/index.js';
import { changedDeclarations, comparable, isScript } from '../languages/changes.js';
import { reader } from './gitReader.js';
import { readDiff, resolveComparison } from './review.js';
import { skippedEdits, unstagedEntries } from './working.js';

const FILES = 500;
type Change = ChangedFile & { before?: string };

/**
 * Everything between the merge base and the files on disk, whether committed,
 * staged, unstaged or untracked. The index describes the files on disk, so
 * its links match the new side of the comparison.
 */
function collect(root: string, index: WorkspaceIndex, base = 'HEAD') {
  const git = reader(root);
  const pair = resolveComparison(git, { base });
  const { changes, truncated } = readDiff(
    git,
    ['--cached', '--find-renames=60%', '-l200', pair.mergeBase, '--', '.'],
    'Cannot compare the staging area with the merge base.',
  );
  const files = new Map<string, Change>();
  const edits = skippedEdits(root);
  const skipped = new Set(edits.paths);
  const untraced: AffectedResult['untraced'] = [];
  for (const { file, previous, allowed } of changes) {
    const { path, oldPath, status } = file;
    if (!allowed) {
      const hidden = [path, oldPath ?? path].filter(skippedFolder);
      hidden.forEach((item) => skipped.add(item));
      if (hidden.length) continue;
      // Links and submodules have no source. A lock file is left out by name.
      if (includedReviewPath(path)) untraced.push({ path, reason: 'unindexed' });
      else if (path.endsWith('.lock')) untraced.push({ path, reason: 'config' });
      continue;
    }
    files.set(path, { path, oldPath, status, before: status === 'A' ? undefined : previous });
  }
  const disk = unstagedEntries(root, index);
  for (const { file, previous } of disk.entries) {
    const known = files.get(file.path);
    if (known?.status === 'A' && file.status === 'D') files.delete(file.path);
    else if (known) known.status = file.status === 'D' ? 'D' : known.status === 'D' ? 'M' : known.status;
    else
      files.set(file.path, {
        path: file.path,
        status: file.status,
        before: file.status === 'A' ? undefined : previous,
      });
  }
  const folders = new Map<string, number>();
  for (const path of skipped) {
    const folder = skippedFolder(path)!;
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  for (const [path, count] of [...folders].sort())
    untraced.push({ path, reason: 'skipped_folder', files: count });
  return {
    git,
    pair,
    files,
    skipped,
    untraced,
    truncated: truncated || disk.truncated || edits.truncated,
  };
}

export function affected(root: string, index: WorkspaceIndex, q: AffectedQuery): AffectedResult {
  const { git, pair, files, skipped, untraced, truncated } = collect(root, index, q.base);
  const all = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  const selected = all.slice(0, FILES);
  let limited = truncated || all.length > FILES;
  const ids = selected.filter((item) => item.before && comparable(item.path)).map((item) => item.before!);
  const { text } = git.pageBlobs([...new Set(ids)]);
  const seeds: Seed[] = [];
  const removed: string[] = [];
  const changed = selected.map((item): ChangedFile => {
    const { path, oldPath, status, before } = item;
    const result: ChangedFile = { path, ...(oldPath ? { oldPath } : {}), status };
    if (status === 'D') removed.push(path);
    if (oldPath) removed.push(oldPath);
    if (isResolverConfig(path)) untraced.push({ path, reason: 'config' });
    if (status === 'D') return result;
    if (!index.contains(path)) {
      untraced.push({ path, reason: 'unindexed' });
      return result;
    }
    const seed: Seed = { path };
    const previous = before && text.get(before);
    if (previous !== undefined && previous !== '') {
      const delta = changedDeclarations(oldPath ?? path, previous, path, index.readSource(path));
      if (delta) {
        const { names, exports, effects, declarations } = delta;
        Object.assign(seed, { names, exports, effects });
        result.symbols = [...new Set([...declarations, ...exports])].filter((n) => /^[\w$]+$/.test(n));
        if (!names.length && !exports.length && !effects) {
          result.unchanged = true;
          return result;
        }
      }
    }
    if (!isResolverConfig(path) && !isScript(path) && !index.neighbors(path, 'in', 1).length)
      untraced.push({ path, reason: 'no_imports' });
    seeds.push(seed);
    return result;
  });
  // Resolve every import as if the old files were still there. This follows
  // the same aliases, packages and language rules as the index itself.
  const gone = new Set(removed);
  const listed = new Set(selected.map((item) => item.path));
  const broken: Unresolved[] = [];
  const failing = new Map<string, number>();
  const linked = new Set<string>();
  for (const { path, line, specifier, to, target } of index.importsLeadingTo([...removed, ...skipped])) {
    linked.add(to);
    if (gone.has(to)) {
      if (target === undefined) broken.push({ path, line, specifier });
      // A changed file that took over the import is compared on its own.
      else if (listed.has(target)) continue;
    } else if (target !== undefined) continue;
    seeds.push({ path });
    if (!failing.has(path)) failing.set(path, line);
  }
  for (const path of removed)
    if (!isScript(path) && !isResolverConfig(path) && !linked.has(path))
      untraced.push({ path, reason: 'no_imports' });
  // A changed test needs to run even if nothing it imports has changed.
  const start = changed
    .filter((item) => item.status !== 'D' && (!item.unchanged || failing.has(item.path)))
    .map((item) => ({ path: item.path, depth: 0, line: 1, from: item.path }));
  for (const path of listed) failing.delete(path);
  const graph = symbolImpact(index, seeds);
  const reachedFiles: AffectedResult['affected'] = [
    ...Array.from(failing, ([path, line]) => ({
      path,
      depth: 1,
      line,
      symbols: [],
      from: path,
      wholeFile: true as const,
    })),
    ...graph.affected,
  ].sort((a, b) => a.depth - b.depth);
  limited ||= graph.truncated;
  // Changed files that use other changed files are already listed as changed.
  const reached = [...start, ...reachedFiles];
  const source = new Map(reached.map((item) => [item.path, item.from]));
  const tests = rankTests(reached, reached, []).map(({ path, depth, line, uncertain }) => ({
    path,
    depth,
    line,
    from: source.get(path)!,
    ...(uncertain ? { uncertain: true as const } : {}),
  }));
  const gaps = gapsFor(
    index,
    [...changed, ...reachedFiles].map((item) => item.path),
  );
  return {
    base: pair.base,
    head: pair.head,
    mergeBase: pair.mergeBase,
    changed,
    affected: reachedFiles,
    tests,
    broken,
    untraced,
    ...(gaps ? { gaps } : {}),
    truncated: limited,
  };
}
