import { HASH, included, reader, resolve, type ReadGit } from './gitReader.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import {
  isReviewQuery,
  validRef,
  type ReviewEvidence,
  type ReviewFile,
  type ReviewQuery,
  type ReviewResult,
} from '../../shared/review.js';
import type { WorkspaceIndex } from '../core/index.js';
import { analyze, type Analysis } from '../languages/index.js';
import { contractChanges } from './contracts.js';
import { compare } from './compare.js';

const FILES = 1000;
const EVIDENCE = 60;
const MALFORMED = 'Git returned unexpected comparison data.';
export interface Entry {
  file: ReviewFile;
  previous: string;
  current: string;
  allowed: boolean;
}

export function parseDiff(raw: string) {
  const records = raw.split('\0');
  let i = 0;
  const changes: Entry[] = [];
  // --raw -z and --numstat -z are emitted in two sections in diff order.
  // Verify the correspondence, including both names for every rename, before
  // associating a pair of blob IDs with a selectable file.
  while (records[i]?.startsWith(':')) {
    const [before, after, previous, current, statusKey] = records[i++].slice(1).split(' ');
    const status = statusKey?.[0] as ReviewFile['status'];
    if (!HASH.test(previous) || !HASH.test(current) || !['A', 'D', 'M', 'R', 'T'].includes(status))
      throw new Error(MALFORMED);
    const oldPath = status === 'R' ? records[i++] : undefined;
    const path = records[i++];
    const regular = [before, after].every(
      (mode) => mode === '000000' || mode === '100644' || mode === '100755',
    );
    changes.push({
      file: {
        path,
        ...(oldPath ? { oldPath } : {}),
        status,
        additions: 0,
        deletions: 0,
        binary: false,
        indexed: false,
        modeChanged: status !== 'A' && status !== 'D' && before !== after,
      },
      previous,
      current,
      allowed: regular,
    });
  }
  for (const entry of changes) {
    const { file } = entry;
    const stat = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i++]);
    if (!stat) throw new Error(MALFORMED);
    if (file.oldPath !== undefined) {
      if (stat[3] !== '' || records[i++] !== file.oldPath || records[i++] !== file.path)
        throw new Error(MALFORMED);
    } else if (stat[3] !== file.path) throw new Error(MALFORMED);
    file.binary = stat[1] === '-' || stat[2] === '-';
    const visible = included(file.path);
    const wasVisible = file.oldPath !== undefined && included(file.oldPath);
    entry.allowed &&= visible || wasVisible;
    if (file.oldPath !== undefined && visible !== wasVisible) {
      // Git's rename counts compare both versions. Expose only the eligible
      // blob and compute its one-sided counts when the patch is requested.
      file.status = visible ? 'A' : 'D';
      if (!visible) file.path = file.oldPath;
      delete file.oldPath;
      file.modeChanged = false;
      if (!file.binary) file.countPending = true;
    } else if (!file.binary) {
      file.additions = Number(stat[1]);
      file.deletions = Number(stat[2]);
    }
  }
  if (i !== records.length - 1 || records[i] !== '') throw new Error(MALFORMED);
  return changes;
}

function sourceFacts(path: string, body: string): Analysis {
  return body ? analyze(path, body) : { symbols: [], imports: [] };
}

function evidence(file: ReviewFile, previous: string, current: string) {
  const items: ReviewEvidence[] = [];
  let evidenceTruncated = false;
  function delta(old: Analysis, next: Analysis, change: ReviewEvidence['change']) {
    for (const kind of ['definition', 'import'] as const) {
      const counts = new Map<string, number>();
      const rows = (facts: Analysis) =>
        kind === 'definition'
          ? facts.symbols.map((symbol) => ({ name: symbol.kind + ' ' + symbol.name, line: symbol.line }))
          : facts.imports.map((dep) => ({
              name:
                (dep.typeOnly ? 'type ' : '') +
                dep.specifier +
                (dep.member && !dep.member.startsWith('.') ? ' · ' + dep.member : ''),
              line: dep.line,
            }));
      for (const { name } of rows(old)) counts.set(name, (counts.get(name) ?? 0) + 1);
      for (const { name, line } of rows(next)) {
        const left = counts.get(name) || 0;
        if (left) counts.set(name, left - 1);
        else if (items.length < EVIDENCE) items.push({ kind, change, name, line });
        else {
          evidenceTruncated = true;
          return;
        }
      }
    }
  }
  try {
    const before = sourceFacts(file.oldPath || file.path, previous);
    const after = sourceFacts(file.path, current);
    delta(before, after, 'added');
    delta(after, before, 'removed');
    return { evidence: items, evidenceTruncated, evidenceUnavailable: false };
  } catch {
    return { evidence: [], evidenceTruncated: false, evidenceUnavailable: true };
  }
}

export function patch(
  git: ReadGit,
  index: WorkspaceIndex,
  entry: Entry,
  workingText?: string,
): NonNullable<ReviewResult['patch']> {
  const { file } = entry;
  if (file.binary) throw new Error('Binary file. Inline review requires UTF-8 source.');
  const blob = (id: string) =>
    git(
      ['cat-file', 'blob', id],
      'A revision is unavailable. Inline review requires local UTF-8 files up to 1 MiB.',
    );
  const previous = file.status === 'A' ? '' : blob(entry.previous);
  const current = file.status === 'D' ? '' : (workingText ?? blob(entry.current));
  const diff = compare(previous, current);
  let matchesWorkspace = false;
  if (file.indexed && file.status !== 'D') {
    try {
      matchesWorkspace =
        index.readSource(file.path).replace(/\r\n/g, '\n') === current.replace(/\r\n/g, '\n');
    } catch {
      // A stale worktree must not prevent a committed snapshot comparison.
    }
  }
  const dependents = file.indexed ? index.neighbors(file.path, 'in', 501) : [];
  return {
    ...diff,
    path: file.path,
    matchesWorkspace,
    ...evidence(file, previous, current),
    ...contractChanges(file, previous, current),
    dependents: Math.min(500, dependents.length),
    dependentsTruncated: dependents.length > 500,
    tests: dependents.slice(0, 500).filter(looksLikeTest).slice(0, 12),
  };
}

export function markIndexed(index: WorkspaceIndex, file: ReviewFile) {
  file.indexed = index.contains(file.path);
  if (file.indexed) file.directImporters = index.neighbors(file.path, 'in', 25).length;
}

type Snapshot = { result: ReviewResult; entries: Entry[]; updated: number };
// Keep only the most recent immutable tree pair per live index. Revisiting a
// patch never relies on renderer-supplied object IDs or previous file names.
const snapshots = new WeakMap<WorkspaceIndex, Snapshot>();

function summarize(git: ReadGit, index: WorkspaceIndex, base: string, head: string): Snapshot {
  const mergeError = 'The revisions need a single local merge base. Check for shallow or unrelated history.';
  const mergeBase = git(['merge-base', '--all', base, head], mergeError).trim();
  if (!HASH.test(mergeBase)) throw new Error(mergeError);
  const raw = git(
    [
      'diff',
      '--raw',
      '--numstat',
      '-z',
      '--no-abbrev',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--ignore-submodules=all',
      '--find-renames=60%',
      '-l200',
      '--relative',
      mergeBase,
      head,
      '--',
      '.',
    ],
    'Cannot compare these snapshots. Check local history and try a smaller range.',
  );
  const changes = parseDiff(raw);
  const visible = changes.filter((entry) => entry.allowed);
  const entries = visible.slice(0, FILES);
  for (const { file } of entries) {
    markIndexed(index, file);
  }
  const refs = git(
    ['for-each-ref', '--count=64', '--format=%(refname:short)', 'refs/heads', 'refs/remotes', 'refs/tags'],
    'Could not read local refs.',
  )
    .split('\n')
    .filter(validRef);
  const result: ReviewResult = {
    base,
    head,
    mergeBase,
    refs,
    files: entries.map((entry) => entry.file),
    skipped: changes.length - visible.length,
    truncated: visible.length > FILES,
  };
  return { result, entries, updated: index.summary().updated };
}

export function review(root: string, index: WorkspaceIndex, q: ReviewQuery): ReviewResult {
  if (!isReviewQuery(q)) throw new Error('Invalid review request.');
  const git = reader(root);
  const cached = snapshots.get(index);
  let snapshot: Snapshot;
  if (
    q.path &&
    cached &&
    q.base === cached.result.base &&
    q.head === cached.result.head &&
    cached.updated === index.summary().updated
  ) {
    snapshot = cached;
  } else {
    const unavailable = 'Open a local Git worktree with committed history to review changes.';
    if (git(['rev-parse', '--is-inside-work-tree'], unavailable).trim() !== 'true')
      throw new Error(unavailable);
    const head = resolve(git, q.head ?? 'HEAD', 'head');
    const base = resolve(git, q.base ?? head + '~1', 'base');
    snapshot = summarize(git, index, base, head);
    snapshots.set(index, snapshot);
  }
  if (!q.path) return snapshot.result;
  const selection = snapshot.entries.find((entry) => entry.file.path === q.path);
  if (!selection) throw new Error('Choose a file listed in this comparison.');
  return { ...snapshot.result, patch: patch(git, index, selection) };
}
