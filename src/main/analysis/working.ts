import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkedPath } from '../core/files.js';
import type { WorkspaceIndex } from '../core/index.js';
import { skippedFolder } from '../../shared/review.js';
import { isWorkingQuery, type WorkingQuery, type WorkingResult } from '../../shared/working.js';
import { GitBinaryError, HASH, included, reader, type ReadGit } from './gitReader.js';
import { countPage, markIndexed, parseDiff, rawDiffFlags, readDiff, patch, type Entry } from './review.js';
import { compare } from './compare.js';

const stale = 'The checkout or staging area changed. Reload changes and select the file again.';
const unavailable = 'Open a local Git worktree to inspect staged or unstaged changes.';
const filesLimit = 1000;
export const workingAgentLimit = 100000;
export const changePageSize = 50;
const byteLimit = 64 * 1024 * 1024;

type Git = ReturnType<typeof reader>;
type Options = {
  limit?: number;
  focus?: string;
  offset?: number;
  recheck?: boolean;
  expectedComparison?: string;
};
type Selection = Options & { limit: number };
type Scan = {
  inventory: string;
  entries: Entry[];
  skipped: number;
  conflicts: number;
  truncated: boolean;
  selectedText?: string;
  sourceLimit?: number;
  supplement?: Entry;
};
type Snapshot = { report: WorkingResult; entries: Entry[]; selection: Selection; supplement?: Entry };
const snapshots = new WeakMap<WorkspaceIndex, Snapshot>();

// Paged agent requests can interleave. Remember only recent source cutoffs,
// never source text or a substitute for re-reading the whole Git inventory.
const sourceLimits = new WeakMap<WorkspaceIndex, Map<string, number>>();

export class WorkingVerificationTimeout extends Error {
  constructor() {
    super('Could not verify the previous scan in time. Reload changes in a smaller folder.');
  }
}

function scope(q: WorkingQuery) {
  return q.dir ? q.dir + '/' : '.';
}

function keep(entries: Entry[], entry: Entry, { limit, focus }: Selection) {
  if (entries.length < limit) {
    entries.push(entry);
    return true;
  }
  if (entry.file.path === focus) entries[limit - 1] = entry;
  return false;
}

function page(entries: Entry[], { focus, offset }: Selection) {
  if (focus) return entries.filter((entry) => entry.file.path === focus);
  return offset === undefined ? entries : entries.slice(offset, offset + changePageSize);
}

const cached = ['--cached', '--ita-invisible-in-index', '--no-renames', '--diff-filter=ADMT'];
const stagedError = 'Cannot read staged changes. Check the Git index and try a smaller folder.';

function staged(git: Git, q: WorkingQuery, selection: Selection): Scan {
  // --cached inspects trees and the Git index. Never use git status,
  // diff-files or git diff against disk: they can execute clean filters.
  const entries: Entry[] = [];
  let skipped = 0,
    truncated = false,
    header = '';
  const raw = git.inventory(
    ['diff', ...rawDiffFlags, ...cached, '--', scope(q)],
    stagedError,
    q.path || selection.recheck
      ? undefined
      : (field) => {
          // With renames disabled each raw header has exactly one path.
          if (!header) {
            if (!field.startsWith(':')) throw new Error(stagedError);
            header = field;
            return;
          }
          const [entry] = parseDiff(header + '\0' + field + '\0');
          header = '';
          if (!entry.allowed) skipped++;
          else if (!keep(entries, entry, selection)) truncated = true;
        },
  );
  if (header) throw new Error(stagedError);
  // Git emits the stages for a conflicted path consecutively.
  let conflicts = 0,
    previousConflict: string | undefined;
  const unmerged = git.inventory(
    ['ls-files', '--unmerged', '-v', '-z', '--', scope(q)],
    stagedError,
    q.path || selection.recheck
      ? undefined
      : (row) => {
          const record = parseRecord(row);
          if (!record.conflict) throw new Error(stagedError);
          if (record.path !== previousConflict) conflicts++;
          previousConflict = record.path;
        },
  );
  if (q.path) {
    const result = readDiff(git, [...cached, '--', q.path], stagedError);
    entries.push(...result.changes.filter((entry) => entry.allowed && entry.file.path === q.path));
  } else if (!selection.recheck) {
    const selected = page(entries, selection);
    if (selected.length <= filesLimit) countPage(git, selected);
  }
  return { inventory: raw + unmerged, entries, skipped, conflicts, truncated };
}

type PathRecord = {
  path: string;
  previous: string;
  mode: string;
  omitted: boolean;
  conflict: boolean;
  intent?: boolean;
};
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

function objectId(text: string | Buffer, previous: string) {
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
function stagedPaths(git: ReadGit, paths: string[], hashLength: number) {
  const emptyTree = createHash(hashLength === 40 ? 'sha1' : 'sha256')
    .update('tree 0\0')
    .digest('hex');
  const raw = git(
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
      ...paths,
    ],
    'Cannot distinguish intent-to-add files. Choose a smaller folder.',
  );
  // This is a membership test. Only a successful, complete read can
  // establish that a candidate was absent.
  if (raw && !raw.endsWith('\0')) throw new Error(unavailable);
  const staged = new Set(raw ? raw.slice(0, -1).split('\0') : []);
  const requested = new Set(paths);
  for (const path of staged) if (!requested.has(path)) throw new Error(unavailable);
  return staged;
}

function indexInventory(
  git: Git,
  index: WorkspaceIndex,
  pathspec: string,
  visit?: (record: PathRecord) => void,
) {
  // ls-files gives intent-to-add and tracked empty files the same ID.
  // Bind these distinctions to the pin even outside the source scan window.
  const intents = createHash('sha256');
  let emptyBlob: string | undefined;
  let pending: PathRecord[] = [],
    candidates: PathRecord[] = [],
    bytes = 0;
  let incomplete = false;
  function flush() {
    if (candidates.length) {
      let staged: Set<string> | undefined;
      try {
        staged = stagedPaths(
          git,
          candidates.map((record) => record.path),
          candidates[0].previous.length,
        );
      } catch {
        incomplete = true;
      }
      for (const record of candidates) {
        if (!staged) record.omitted = true;
        else record.intent = !staged.has(record.path);
        intents.update(record.omitted ? '?' : record.intent ? '1' : '0');
      }
    }
    if (visit) for (const record of pending) visit(record);
    pending = [];
    candidates = [];
    bytes = 0;
  }
  const digest = git.inventory(
    ['ls-files', '--stage', '--others', '--exclude-standard', '-v', '-z', '--', pathspec],
    'Cannot read the staging area. Choose a smaller folder.',
    (row) => {
      const record = parseRecord(row);
      if (
        !record.conflict &&
        !record.omitted &&
        record.previous &&
        record.previous === (emptyBlob ??= objectId('', record.previous)) &&
        included(record.path) &&
        index.contains(record.path)
      ) {
        // Bound both argument count and command length, including quoting.
        const size = Buffer.byteLength(record.path) + 3;
        if (bytes + size > 12000) flush();
        bytes += size;
        candidates.push(record);
      }
      pending.push(record);
      if (pending.length >= 256) flush();
    },
  );
  flush();
  return { inventory: digest + intents.digest('hex'), incomplete };
}

function unstaged(
  git: Git,
  root: string,
  index: WorkspaceIndex,
  q: WorkingQuery,
  selection: Selection,
  replay?: number,
): Scan {
  const entries: Entry[] = [];
  const budget = { bytes: 0 };
  const observations = createHash('sha256');
  const deadline = performance.now() + 3500;
  let conflicts = 0,
    previousConflict: string | undefined;
  let skipped = 0,
    truncated = false,
    selectedText: string | undefined,
    supplement: Entry | undefined;
  let scanned = 0,
    covered = 0,
    stopped = false;
  function atLimit() {
    if (covered === replay || scanned >= workingAgentLimit || budget.bytes >= byteLimit) return true;
    if (performance.now() <= deadline) return false;
    if (replay !== undefined) throw new WorkingVerificationTimeout();
    return true;
  }
  function inspect(record: PathRecord, literal = false) {
    const { path } = record;
    if (literal && path !== q.path) return;
    if (record.conflict) {
      if (path !== previousConflict) conflicts++;
      previousConflict = path;
      return;
    }
    if (record.omitted || !included(path)) {
      skipped++;
      return;
    }
    if (!literal) {
      // Count all attempts, including clean files and failed stamp checks.
      // Replays must stop at the same boundary even if counts are deferred.
      if (!stopped && atLimit()) {
        observations.update(JSON.stringify(['limit', covered]));
        stopped = true;
        truncated = true;
      }
      // One explicitly requested, indexed file may use its own source
      // allowance. It still goes through the ordinary stamp and mode checks.
      if (!stopped) covered++;
      else if (path !== selection.focus) return;
    }
    const untracked = !record.previous;
    // An intent entry that disappeared from disk is still a deletion of
    // the empty index blob. Only a present file needs the addition override.
    if (record.intent) {
      record.previous = '';
      record.mode = '';
    }
    const { previous } = record;
    let observed;
    try {
      observed = observe(root, index, record, budget);
    } catch {
      skipped++;
      // The workspace watcher may not have advanced the generation yet.
      // Invalidate a previous observation as soon as its stamp fails.
      if (!literal && !stopped) observations.update(JSON.stringify(['skipped', path]));
      return;
    }
    if (!observed) return;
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
    const entry = { file, previous, current, allowed: true };
    if (literal) {
      entries.push(entry);
      selectedText = text;
      return;
    }
    // Check a supplementary selection separately. Neither its success nor
    // its failure should change the pin for the ordinary scan.
    if (!stopped) {
      observations.update(JSON.stringify(identity(entry)));
      scanned++;
    } else supplement = entry;
    if (q.path || selection.recheck) return;
    if (!keep(entries, entry, selection)) truncated = true;
    // A large refactor should still list files quickly. Compute remaining
    // counts on demand when the user opens a patch.
    const wantsCounts = selection.focus ? path === selection.focus : scanned <= 20 && !selection.offset;
    if (wantsCounts && performance.now() < deadline - 1000) {
      try {
        const prior = previous ? git(['cat-file', 'blob', previous], 'The staged file is unavailable.') : '';
        const delta = compare(prior, text ?? '');
        file.additions = delta.additions;
        file.deletions = delta.deletions;
        file.countPending = false;
      } catch (error) {
        if (error instanceof GitBinaryError) {
          file.binary = true;
          file.countPending = false;
        }
        // Other failures leave counts pending for a later patch request.
      }
    }
  }
  const { inventory, incomplete } = indexInventory(git, index, scope(q), inspect);
  if (q.path) indexInventory(git, index, q.path, (record) => inspect(record, true));
  return {
    inventory: inventory + observations.digest('hex'),
    entries,
    skipped,
    truncated: truncated || incomplete,
    conflicts,
    selectedText,
    sourceLimit: stopped ? covered : undefined,
    supplement,
  };
}

function identity({ file, previous, current }: Entry) {
  return [file.path, file.status, previous, current, file.modeChanged, !!file.untracked];
}

function same(a: Entry, b: Entry) {
  return JSON.stringify(identity(a)) === JSON.stringify(identity(b));
}

export function working(
  root: string,
  index: WorkspaceIndex,
  q: WorkingQuery,
  options: Options = {},
): WorkingResult {
  const { focus, offset, limit = filesLimit, recheck } = options;
  if (
    !isWorkingQuery(q) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) ||
    (focus !== undefined &&
      (!included(focus) || (q.dir && !focus.startsWith(q.dir + '/')) || (q.path && q.path !== focus)))
  )
    throw new Error('Invalid local review request.');
  const prior = snapshots.get(index);
  const selection =
    q.path && prior ? prior.selection : { focus, offset, limit: Math.min(limit, workingAgentLimit), recheck };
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
  const updated = index.summary().updated;
  const pin =
    q.snapshot ??
    options.expectedComparison ??
    (recheck && prior?.report.scope === q.scope && prior.report.dir === q.dir
      ? prior.report.snapshot
      : undefined);
  const replay = pin ? (sourceLimits.get(index)?.get(pin) ?? Infinity) : undefined;
  const { inventory, entries, skipped, truncated, conflicts, selectedText, sourceLimit, supplement } =
    q.scope === 'staged' ? staged(git, q, selection) : unstaged(git, root, index, q, selection, replay);
  // Keep the pin independent of presentation limits, focus and optional
  // counts. The index generation binds all stamp-checked workspace reads.
  const snapshot = createHash('sha256')
    .update(JSON.stringify([q.scope, q.dir, inventory, updated]))
    .digest('hex');
  if (q.path) {
    // Resolve again by literal path. Never trust object IDs from the renderer
    // or pair an old list entry with a newly staged or externally edited file.
    const actual = entries.find((entry) => entry.file.path === q.path);
    if (!prior || !actual || !expected || snapshot !== q.snapshot || !same(actual, expected))
      throw new Error(stale);
    // The literal read verifies identity without recomputing counts.
    if (expected.file.binary) actual.file.binary = true;
    markIndexed(index, actual.file);
    try {
      return { ...prior.report, patch: patch(git, index, actual, selectedText) };
    } catch (error) {
      if (!(error instanceof GitBinaryError)) throw error;
      // Deferred counts can make this the first read of the index blob.
      // Return the corrected summary without any inline source or patch.
      expected.file = { ...expected.file, binary: true, countPending: false };
      prior.report = { ...prior.report, files: prior.entries.map((entry) => entry.file) };
      return prior.report;
    }
  }
  // A focused agent response must still verify the selected file even if
  // that file is outside the source coverage of the shared comparison.
  if (
    focus &&
    prior?.supplement?.file.path === focus &&
    prior.report.snapshot === pin &&
    (!supplement || !same(prior.supplement, supplement))
  )
    throw new Error(stale);
  // Rechecks return only usable identity, never a replacement list.
  if (recheck)
    return { scope: q.scope, dir: q.dir, snapshot, files: [], skipped, truncated: true, conflicts };
  if (sourceLimit !== undefined) {
    const limits = sourceLimits.get(index) ?? new Map<string, number>();
    limits.delete(snapshot);
    limits.set(snapshot, sourceLimit);
    if (limits.size > 32) limits.delete(limits.keys().next().value!);
    sourceLimits.set(index, limits);
  }
  for (const entry of page(entries, selection)) markIndexed(index, entry.file);
  const report: WorkingResult = {
    scope: q.scope,
    dir: q.dir,
    snapshot,
    files: entries.map((entry) => entry.file),
    skipped,
    truncated,
    conflicts,
  };
  snapshots.set(index, { report, entries, selection, supplement });
  return report;
}

/** Changes on disk without replacing the comparison an open review uses. */
export function unstagedEntries(root: string, index: WorkspaceIndex) {
  const git = reader(root);
  const q: WorkingQuery = { type: 'working', scope: 'unstaged', dir: '' };
  // An offset skips line counts, which this caller does not need.
  const { entries, truncated } = unstaged(git, root, index, q, { limit: filesLimit, offset: 1 });
  return { entries, truncated };
}

/**
 * Tracked files with edits on disk in folders the index skips. Compare bytes
 * instead of asking Git, which could run a configured clean filter.
 */
export function skippedEdits(root: string) {
  const git = reader(root);
  const paths: string[] = [];
  const deadline = performance.now() + 1500;
  let bytes = 0;
  let truncated = false;
  function edited({ path, previous }: PathRecord) {
    let data;
    try {
      const file = checkedPath(root, path);
      const { size } = lstatSync(file);
      if (size > byteLimit / 8) {
        truncated = true;
        return false;
      }
      data = readFileSync(file);
    } catch {
      return missing(root, path);
    }
    bytes += data.length;
    if (objectId(data, previous) === previous) return false;
    if (!data.includes('\r\n')) return true;
    const lf = Buffer.from(data.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
    return objectId(lf, previous) !== previous;
  }
  git.inventory(
    ['ls-files', '--stage', '-v', '-z', '--', '.'],
    'Cannot read the staging area. Choose a smaller folder.',
    (row) => {
      const record = parseRecord(row);
      if (record.omitted || record.conflict || !skippedFolder(record.path)) return;
      if (bytes >= byteLimit || performance.now() > deadline) truncated = true;
      else if (edited(record)) paths.push(record.path);
    },
  );
  return { paths, truncated };
}
