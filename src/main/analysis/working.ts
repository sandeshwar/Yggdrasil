import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { checkedPath } from '../core/files.js';
import type { WorkspaceIndex } from '../core/index.js';
import { isWorkingQuery, type WorkingQuery, type WorkingResult } from '../../shared/working.js';
import { HASH, included, reader, type ReadGit } from './gitReader.js';
import { markIndexed, parseDiff, patch, type Entry } from './review.js';
import { compare } from './compare.js';

const stale = 'The checkout or staging area changed. Reload changes and select the file again.';
const unavailable = 'Open a local Git worktree to inspect staged or unstaged changes.';
const filesLimit = 1000;
const byteLimit = 64 * 1024 * 1024;

type Scan = {
  inventory: string;
  entries: Entry[];
  skipped: number;
  conflicts: number;
  truncated: boolean;
  selectedText?: string;
};
type Snapshot = { report: WorkingResult; entries: Entry[] };
const snapshots = new WeakMap<WorkspaceIndex, Snapshot>();

function scope(q: WorkingQuery) {
  return q.path ?? (q.dir ? q.dir + '/' : '.');
}

function staged(git: ReadGit, q: WorkingQuery): Scan {
  // --cached inspects trees and the Git index. Never use git status,
  // diff-files or git diff against disk: they can execute clean filters.
  const raw = git(
    [
      'diff',
      '--cached',
      '--ita-invisible-in-index',
      '--raw',
      '--numstat',
      '-z',
      '--no-abbrev',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=all',
      '--no-color',
      '--no-renames',
      '--diff-filter=ADMT',
      '--relative',
      '--',
      scope(q),
    ],
    'Cannot read staged changes. Check the Git index and try a smaller folder.',
  );
  const changes = parseDiff(raw);
  const eligible = changes.filter((change) => change.allowed);
  const unmerged = git(['ls-files', '--unmerged', '-z', '--', scope(q)], unavailable);
  const conflicts = new Set(
    unmerged
      .split('\0')
      .filter(Boolean)
      .map((line) => line.slice(line.indexOf('\t') + 1)),
  );
  return {
    inventory: createHash('sha256').update(raw).update(unmerged).digest('hex'),
    entries: eligible.slice(0, filesLimit),
    skipped: changes.length - eligible.length,
    conflicts: conflicts.size,
    truncated: eligible.length > filesLimit,
  };
}

type PathRecord = { path: string; previous: string; mode: string; omitted: boolean; conflict: boolean };
function parseRecord(row: string): PathRecord {
  if (row.startsWith('? '))
    return { path: row.slice(2), previous: '', mode: '', omitted: false, conflict: false };
  const match = /^([a-zA-Z]) ([0-7]{6}) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/.exec(row);
  if (!match || !HASH.test(match[3])) throw new Error('Unexpected Git index record.');
  const [, tag, mode, previous, stage, path] = match;
  return {
    path,
    previous,
    mode,
    omitted: tag !== 'H' || !['100644', '100755'].includes(mode),
    conflict: stage !== '0',
  };
}

// Distinguish a missing tracked path from an ignored, unreadable or
// redirected one. Never follow a symlink to decide whether a file is gone.
function missing(root: string, path: string) {
  let parent = root;
  const parts = path.split('/');
  for (const [i, part] of parts.entries()) {
    parent = join(parent, part);
    const info = lstatSync(parent, { throwIfNoEntry: false });
    if (!info) return true;
    if (info.isSymbolicLink()) return false;
    // A directory at the leaf or a file blocking a parent removes the tracked file.
    if (i === parts.length - 1) return info.isDirectory();
    if (!info.isDirectory()) return info.isFile();
  }
  return false;
}

function objectId(text: string, previous: string) {
  const hash = createHash(previous.length === 40 ? 'sha1' : 'sha256');
  return hash
    .update('blob ' + Buffer.byteLength(text) + '\0')
    .update(text)
    .digest('hex');
}

function observe(root: string, index: WorkspaceIndex, record: PathRecord, budget: { bytes: number }) {
  const { path, previous, mode } = record;
  if (!index.contains(path)) {
    if (previous && missing(root, path)) return { status: 'D' as const, current: '', modeChanged: false };
    throw new Error('Outside the readable index.');
  }
  const text = index.readSource(path);
  budget.bytes += Buffer.byteLength(text);
  const modeChanged =
    !!mode &&
    process.platform !== 'win32' &&
    !!(lstatSync(checkedPath(root, path)).mode & 0o100) !== (mode === '100755');
  const current = objectId(text, previous);
  // The index supplies UTF-8 text without BOM. Accept common checkout
  // transformations without asking Git to run any configured filters.
  if (!modeChanged && previous) {
    if (current === previous) return;
    const lf = text.replace(/\r\n/g, '\n');
    if (
      (text !== lf && objectId(lf, previous) === previous) ||
      objectId('\uFEFF' + text, previous) === previous ||
      (text !== lf && objectId('\uFEFF' + lf, previous) === previous)
    )
      return;
  }
  return { status: previous ? ('M' as const) : ('A' as const), current, modeChanged, text };
}

// Intent-to-add entries share the empty blob ID with tracked empty files.
// Ask Git for the paths it would actually stage against the empty tree.
// --cached keeps this independent of working-tree filters, including on
// unborn branches. Only run the extra inventory for an empty-blob candidate.
function stagedPaths(git: ReadGit, q: WorkingQuery, hashLength: number) {
  const emptyTree = createHash(hashLength === 40 ? 'sha1' : 'sha256')
    .update('tree 0\0')
    .digest('hex');
  return new Set(
    git(
      [
        'diff',
        '--cached',
        '--ita-invisible-in-index',
        '--name-only',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--relative',
        '-z',
        emptyTree,
        '--',
        scope(q),
      ],
      'Cannot distinguish intent-to-add files. Choose a smaller folder.',
    ).split('\0'),
  );
}

function unstaged(git: ReadGit, root: string, index: WorkspaceIndex, q: WorkingQuery): Scan {
  const inventory = git(
    ['ls-files', '--stage', '--others', '--exclude-standard', '-v', '-z', '--', scope(q)],
    'Cannot read the staging area. Choose a smaller folder.',
  );
  const rows = inventory.split('\0');
  const entries: Entry[] = [];
  const conflicts = new Set<string>();
  const budget = { bytes: 0 };
  const deadline = performance.now() + 3500;
  let stagedFiles: Set<string> | undefined;
  let emptyBlob: string | undefined;
  let skipped = 0,
    truncated = false,
    selectedText: string | undefined;
  for (const row of rows) {
    if (!row) continue;
    if (entries.length >= filesLimit || budget.bytes >= byteLimit || performance.now() > deadline) {
      truncated = true;
      break;
    }
    const record = parseRecord(row);
    const { path } = record;
    if (record.conflict) {
      conflicts.add(path);
      continue;
    }
    if (record.omitted || !included(path)) {
      skipped++;
      continue;
    }
    const untracked = !record.previous;
    // An intent entry that disappeared from disk is still a deletion of
    // the empty index blob. Only a present file needs the addition override.
    if (
      !untracked &&
      record.previous === (emptyBlob ??= objectId('', record.previous)) &&
      index.contains(path)
    ) {
      stagedFiles ??= stagedPaths(git, q, record.previous.length);
      if (!stagedFiles.has(path)) {
        record.previous = '';
        record.mode = '';
      }
    }
    const { previous } = record;
    let observed;
    try {
      observed = observe(root, index, record, budget);
    } catch {
      skipped++;
      continue;
    }
    if (!observed) continue;
    const { status, current, text, modeChanged } = observed;
    const file: Entry['file'] = {
      path,
      status,
      additions: 0,
      deletions: 0,
      binary: false,
      indexed: false,
      modeChanged,
      countPending: true,
      ...(untracked ? { untracked: true } : {}),
    };
    entries.push({ file, previous, current, allowed: true });
    if (q.path) {
      if (q.path === path) selectedText = text;
      continue;
    }
    // A large refactor should still list files quickly. Compute remaining
    // counts on demand when the user opens a patch.
    if (entries.length <= 20 && performance.now() < deadline - 1000) {
      try {
        const prior = previous ? git(['cat-file', 'blob', previous], 'The staged file is unavailable.') : '';
        const delta = compare(prior, text ?? '');
        file.additions = delta.additions;
        file.deletions = delta.deletions;
        file.countPending = false;
      } catch {
        // Unavailable local blob, binary comparison or diff budget reached.
      }
    }
  }
  return {
    inventory: createHash('sha256').update(inventory).digest('hex'),
    entries,
    skipped,
    truncated,
    conflicts: conflicts.size,
    selectedText,
  };
}

function identity({ file, previous, current }: Entry) {
  return [file.path, file.status, previous, current, file.modeChanged, !!file.untracked];
}

export function working(root: string, index: WorkspaceIndex, q: WorkingQuery): WorkingResult {
  if (!isWorkingQuery(q)) throw new Error('Invalid local review request.');
  const prior = snapshots.get(index);
  const expected = q.path ? prior?.entries.find((entry) => entry.file.path === q.path) : undefined;
  if (
    q.path &&
    (!expected ||
      !prior ||
      prior.report.snapshot !== q.snapshot ||
      q.scope !== prior.report.scope ||
      q.dir !== prior.report.dir)
  )
    throw new Error(stale);
  const git = reader(root);
  if (git(['rev-parse', '--is-inside-work-tree'], unavailable).trim() !== 'true')
    throw new Error(unavailable);
  const { inventory, entries, skipped, truncated, conflicts, selectedText } =
    q.scope === 'staged' ? staged(git, q) : unstaged(git, root, index, q);
  for (const entry of entries) markIndexed(index, entry.file);
  if (q.path) {
    // Resolve again by literal path. Never trust object IDs from the renderer
    // or pair an old list entry with a newly staged or externally edited file.
    const actual = entries.find((entry) => entry.file.path === q.path);
    if (
      !prior ||
      !actual ||
      !expected ||
      JSON.stringify(identity(actual)) !== JSON.stringify(identity(expected))
    )
      throw new Error(stale);
    return { ...prior.report, patch: patch(git, index, actual, selectedText) };
  }
  // A conflict or a change outside the visible prefix can leave every
  // displayed row unchanged. Pin the full Git inventory without exposing it.
  const snapshot = createHash('sha256')
    .update(JSON.stringify([q.scope, q.dir, inventory, skipped, conflicts, truncated, entries.map(identity)]))
    .digest('hex');
  const report: WorkingResult = {
    scope: q.scope,
    dir: q.dir,
    snapshot,
    files: entries.map((entry) => entry.file),
    skipped,
    truncated,
    conflicts,
  };
  snapshots.set(index, { report, entries });
  return report;
}
