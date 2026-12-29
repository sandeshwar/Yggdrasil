import { posix } from 'node:path';
import {
  isReviewProofQuery,
  type ArchitectureProof,
  type CheckoutProof,
  type ImpactSite,
  type ReviewProofQuery,
  type ReviewProofResult,
  type RevisionLink,
  type RevisionStats,
} from '../../shared/reviewProof.js';
import { validRef, validReviewPath, type ReviewFile } from '../../shared/review.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import { sourceLines } from '../../shared/sourceLines.js';
import type { WorkspaceIndex } from '../core/index.js';
import { analyze, builtins, createResolver, languageFor, type Dependency } from '../languages/index.js';
import { HASH, included, reader, resolve } from './gitReader.js';

type Git = ReturnType<typeof reader>;
type Focus = Pick<ReviewFile, 'path' | 'oldPath'>;
type Tree = Map<string, { id: string; bytes: number }>;
type Facts = Map<string, Dependency[]>;
const malformed = 'Unexpected Git objects. Reload the comparison.';
const config = /^(?:tsconfig\.json|jsconfig\.json|package\.json|go\.mod|Cargo\.toml|composer\.json)$/;
const supportsLinks = new Set(builtins.filter((p) => p.analyze && p.createResolver).map((p) => p.name));
const page = 100;
const kib = 1024;

function checkout(
  git: Git,
  index: WorkspaceIndex,
  q: Extract<ReviewProofQuery, { kind: 'checkout' }>,
): CheckoutProof {
  const reject = (reason: string): CheckoutProof => ({
    kind: 'checkout',
    head: q.head,
    match: false,
    reason,
  });
  const wrongHead =
    'Open a checkout at the loaded PR head ' + q.head.slice(0, 10) + ' and refresh the index.';
  if (resolve(git, 'HEAD', 'checkout') !== q.head) return reject(wrongHead);
  // A GitHub path starts at the repository root. Never reinterpret that path
  // inside a nested workspace which happens to have the same filename.
  const prefix = git(['rev-parse', '--show-prefix'], wrongHead).replace(/\r?\n$/, '');
  if (!q.path.startsWith(prefix) || !included(q.path))
    return reject('This path is outside the open workspace or excluded.');
  const path = q.path.slice(prefix.length);
  if (!index.contains(path))
    return reject('No file at this path in the current index. Check the repository and revision.');
  const item = git(['ls-tree', '-z', q.head, '--', path], malformed);
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(item);
  if (!match || !HASH.test(match[1]) || match[2] !== path)
    return reject('No matching regular file in the PR head.');
  const text = git(['cat-file', 'blob', match[1]], 'Cannot verify the selected Git blob.');
  if (resolve(git, 'HEAD', 'checkout') !== q.head) return reject(wrongHead);
  let local: string;
  try {
    local = index.readSource(path);
  } catch {
    return reject('This file changed since indexing. Refresh the index before following this link.');
  }
  if (local.replace(/\r\n/g, '\n') !== text.replace(/\r\n/g, '\n'))
    return reject('The selected file differs from the PR head. Save local work and open a clean copy.');
  if (q.line > sourceLines(text)(text.length)) return reject('This line is unavailable in the PR head.');
  return { kind: 'checkout', head: q.head, match: true, path };
}

function inventory(git: Git, id: string, dir?: string) {
  const raw = git(
    ['ls-tree', '-r', '-l', '-z', id, '--', dir ? dir + '/' : '.'],
    'Cannot load this Git inventory. Open a smaller committed folder.',
  );
  const result: Tree = new Map();
  let partial = false;
  for (const row of raw.split('\0')) {
    if (!row) continue;
    const match = /^(\d{6}) (blob|commit) ([0-9a-f]+) +(-|\d+)\t([\s\S]+)$/.exec(row);
    if (!match || !HASH.test(match[3])) throw new Error(malformed);
    if (!validReviewPath(match[5])) {
      partial = true;
      continue;
    }
    if (
      !['100644', '100755'].includes(match[1]) ||
      !included(match[5]) ||
      (dir && !match[5].startsWith(dir + '/'))
    )
      continue;
    result.set(match[5], { id: match[3], bytes: Number(match[4]) });
  }
  return { tree: result, partial };
}

function snapshots(git: Git, before: Tree, after: Tree) {
  const all = new Set([...before.keys(), ...after.keys()]);
  const changed = new Set([...all].filter((path) => before.get(path)?.id !== after.get(path)?.id));
  const configs: string[] = [],
    priority: string[] = [],
    rest: string[] = [];
  for (const path of all) {
    if (config.test(posix.basename(path))) configs.push(path);
    else if (supportsLinks.has(languageFor(path))) (changed.has(path) ? priority : rest).push(path);
  }
  const selected: string[] = [];
  const bodies = new Map<string, string>();
  const ids = new Set<string>();
  let total = 0,
    partial = false;
  let batch: string[] = [],
    bytes = 0;
  function flush() {
    if (!batch.length) return;
    for (const [id, text] of git.blobs(batch)) bodies.set(id, text);
    batch = [];
    bytes = 0;
  }
  // Budget both sides of each path together. An omitted file must not look
  // like an import appeared or disappeared between snapshots.
  for (const path of [...configs, ...priority, ...rest]) {
    const pair = [before.get(path), after.get(path)].filter((item) => item !== undefined);
    const size = pair.reduce((n, item) => n + item.bytes, 0);
    if (
      selected.length >= 512 ||
      total + size > 4 * 1024 * kib ||
      pair.some((item) => item.bytes > 256 * kib)
    ) {
      if (config.test(posix.basename(path)))
        throw new Error('Manifest budget exceeded. Open a smaller committed folder.');
      partial = true;
      continue;
    }
    selected.push(path);
    total += size;
    for (const item of pair) {
      if (ids.has(item.id)) continue;
      if (bytes + item.bytes > 800 * kib || batch.length >= 256) flush();
      bytes += item.bytes;
      batch.push(item.id);
      ids.add(item.id);
    }
  }
  flush();
  const prior: Facts = new Map(),
    current: Facts = new Map();
  const content = (tree: Tree, path: string) => bodies.get(tree.get(path)?.id ?? '');
  let remaining = 16000;
  for (const path of selected) {
    const old = content(before, path),
      next = content(after, path);
    if (config.test(posix.basename(path))) {
      if ((old === undefined && before.has(path)) || (next === undefined && after.has(path)))
        throw new Error('Cannot read a committed resolver manifest.');
      continue;
    }
    if ((old === undefined && before.has(path)) || (next === undefined && after.has(path))) {
      partial = true;
      continue;
    }
    try {
      const a = old === undefined ? undefined : analyze(path, old).imports;
      const b = next === undefined ? undefined : next === old ? a : analyze(path, next).imports;
      const cost = (a?.length ?? 0) + (b?.length ?? 0);
      if (cost > remaining) {
        partial = true;
        continue;
      }
      remaining -= cost;
      if (a) prior.set(path, a);
      if (b) current.set(path, b);
    } catch {
      partial = true;
    }
  }
  return { prior, current, content, changed, partial };
}

function graph(tree: Tree, facts: Facts, sample: ReturnType<typeof snapshots>, focus?: string) {
  const resolveLink = createResolver([...tree.keys()], (path) => sample.content(tree, path));
  const links = new Map<string, RevisionLink>();
  const incoming = new Map<string, RevisionLink[]>();
  let unresolved = 0;
  for (const [source, imports] of facts) {
    for (const dep of imports) {
      const target = resolveLink(source, dep.specifier, dep.member);
      if (!target) {
        unresolved++;
        continue;
      }
      // Track distinct directed type and value links. Moving an import down a
      // line or repeating a binding does not change architecture.
      const key = [source, target, dep.typeOnly ? 'type' : 'value'].join('\0');
      if (links.has(key)) continue;
      const edge = { source, target, line: dep.line, typeOnly: !!dep.typeOnly };
      links.set(key, edge);
      const existing = incoming.get(target) ?? [];
      existing.push(edge);
      incoming.set(target, existing);
    }
  }
  const sites = new Map<string, NonNullable<ImpactSite['before']>>();
  // A multi-source traversal keeps only the nearest changed origin. For a
  // single file, start there so shared and transitive callers survive.
  const roots = focus ? new Set([focus]) : sample.changed;
  const queue = [...roots].filter((path) => tree.has(path));
  let tests = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const via = queue[cursor],
      parent = sites.get(via);
    for (const { source, line } of incoming.get(via) ?? []) {
      if (roots.has(source) || sites.has(source)) continue;
      sites.set(source, { via, line, depth: (parent?.depth ?? 0) + 1, origin: parent?.origin ?? via });
      if (looksLikeTest(source)) tests++;
      queue.push(source);
    }
  }
  const stats: RevisionStats = {
    files: tree.size,
    analyzed: facts.size,
    links: links.size,
    unresolved,
    affected: sites.size,
    tests,
  };
  return { links, sites, stats };
}

function architecture(
  git: Git,
  mergeBase: string,
  head: string,
  dir?: string,
  focus?: Focus,
): ArchitectureProof {
  const { tree: baseTree, partial: basePartial } = inventory(git, mergeBase, dir),
    { tree: headTree, partial: headPartial } = inventory(git, head, dir);
  if (dir && !baseTree.size && !headTree.size)
    throw new Error('No eligible files in this folder at either revision. Check the relative path.');
  const sample = snapshots(git, baseTree, headTree);
  const before = graph(baseTree, sample.prior, sample, focus?.oldPath ?? focus?.path);
  const after = graph(headTree, sample.current, sample, focus?.path);
  const added = [...after.links].filter(([key]) => !before.links.has(key));
  const removed = [...before.links].filter(([key]) => !after.links.has(key));
  const changes: ArchitectureProof['changes'] = [
    ...removed.slice(0, page).map(([, edge]) => ({ ...edge, change: 'removed' as const })),
    ...added.slice(0, page).map(([, edge]) => ({ ...edge, change: 'added' as const })),
  ];
  const impact = [...new Set([...before.sites.keys(), ...after.sites.keys()])]
    .map((path) => ({
      path,
      test: looksLikeTest(path),
      before: before.sites.get(path),
      after: after.sites.get(path),
    }))
    .sort((a, b) => Number(b.test) - Number(a.test) || a.path.localeCompare(b.path));
  return {
    kind: 'architecture',
    mergeBase,
    head,
    dir,
    before: before.stats,
    after: after.stats,
    added: added.length,
    removed: removed.length,
    changes,
    impact: impact.slice(0, page),
    partial:
      basePartial ||
      headPartial ||
      sample.partial ||
      added.length > page ||
      removed.length > page ||
      impact.length > page,
  };
}

// The CLI resolves human-readable refs without scanning the working tree.
// A UI request must still describe the exact two commits it displayed.
export function reviewArchitecture(
  root: string,
  base = 'HEAD~1',
  head = 'HEAD',
  dir?: string,
  pinned = false,
  focus?: Focus,
): ArchitectureProof {
  if (!validRef(base) || !validRef(head) || (dir !== undefined && !validReviewPath(dir)))
    throw new Error('Use a local base and head with an optional workspace-relative folder.');
  const git = reader(root);
  const from = resolve(git, base, 'base'),
    to = resolve(git, head, 'head');
  const error = 'Reload the comparison with related local commits and a single merge base.';
  const ancestor = git(['merge-base', '--all', from, to], error).trim();
  if (!HASH.test(ancestor) || (pinned && (ancestor !== base || from !== base || to !== head)))
    throw new Error(error);
  return architecture(git, ancestor, to, dir, focus);
}

export function reviewProof(root: string, index: WorkspaceIndex, q: ReviewProofQuery): ReviewProofResult {
  if (!isReviewProofQuery(q)) throw new Error('Invalid review evidence request.');
  if (q.kind === 'checkout') return checkout(reader(root), index, q);
  return reviewArchitecture(root, q.mergeBase, q.head, q.dir, true);
}
