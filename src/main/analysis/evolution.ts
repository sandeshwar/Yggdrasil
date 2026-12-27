import {
  isEvolutionQuery,
  type EvolutionCommit,
  type EvolutionFile,
  type EvolutionQuery,
  type EvolutionResult,
} from '../../shared/evolution.js';
import { HASH, included, reader, resolve, type ReadGit } from './gitReader.js';

const malformed = 'Git returned inconsistent history. Try a different revision or folder.';
const clean = (value: string, limit: number) =>
  value.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, limit);
const regular = (mode: string) => mode === '100644' || mode === '100755';
const within = (path: string, dir: string) => (!dir || path.startsWith(dir + '/')) && included(path);

function snapshot(git: ReadGit, head: string, dir: string, scope: string) {
  let raw: string;
  try {
    raw = git(
      ['ls-tree', '-r', '-z', '--abbrev=12', head, '--', scope],
      'Cannot read the committed file inventory.',
    );
  } catch {
    // Even on a checkout whose tracked paths exceed the output budget,
    // first-parent changes are still useful. Never show invented totals.
    return null;
  }
  const paths: string[] = [];
  for (const item of raw.split('\0')) {
    if (!item) continue;
    const match = /^(\d{6}) (?:blob|commit) [0-9a-f]+\t([\s\S]+)$/.exec(item);
    if (!match) throw new Error(malformed);
    if (regular(match[1]) && within(match[2], dir)) paths.push(match[2]);
  }
  return paths;
}

// The raw records describe topology, including renames of files with no
// line changes. NUL-delimited numstats then give the matching change counts.
// A move crossing an exclusion boundary exposes only its visible endpoint.
function history(raw: string, dir: string, limit: number) {
  if (raw && !raw.endsWith('\0')) throw new Error(malformed);
  const records = raw.split('\0');
  const commits: EvolutionCommit[] = [];
  let i = 0,
    skipped = 0,
    visits = 0,
    truncated = false;
  while (i < records.length - 1) {
    if (records[i++] !== '') throw new Error(malformed);
    const hash = records[i++],
      parent = records[i++]?.split(' ')[0];
    const author = records[i++],
      date = records[i++],
      subject = records[i++];
    if (
      !HASH.test(hash) ||
      parent === undefined ||
      (parent && !HASH.test(parent)) ||
      subject === undefined ||
      !Number.isFinite(Date.parse(date))
    )
      throw new Error(malformed);
    if (!parent) break; // Initial imports and shallow boundaries are snapshots.
    if (visits++ === limit) {
      truncated = true;
      break;
    }
    const changes: { before: string; after: string; from?: string; path: string }[] = [];
    while (records[i]?.startsWith(':') || records[i]?.startsWith('\n:')) {
      const meta = /^\n?:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ (A|M|T|D|R\d{1,3})$/.exec(records[i++]);
      if (!meta) throw new Error(malformed);
      const from = meta[3][0] === 'R' ? records[i++] : undefined;
      const path = records[i++];
      if (!path || from === '') throw new Error(malformed);
      changes.push({ before: meta[1], after: meta[2], from, path });
    }
    const files: EvolutionFile[] = [];
    for (const { before, after, from, path } of changes) {
      const stats = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i++]);
      if (!stats) throw new Error(malformed);
      if (from) {
        if (stats[3] !== '' || records[i++] !== from || records[i++] !== path) throw new Error(malformed);
      } else if (stats[3] !== path) throw new Error(malformed);
      const prior = regular(before) && within(from ?? path, dir);
      const next = regular(after) && within(path, dir);
      if (!prior && !next) {
        skipped++;
        continue;
      }
      const boundary = (!prior && before !== '000000') || (!next && after !== '000000');
      const kind = boundary ? 'boundary' : stats[1] === '-' || stats[2] === '-' ? 'binary' : 'text';
      const status = !prior ? 'A' : !next ? 'D' : from ? 'R' : 'M';
      files.push({
        path: next ? path : (from ?? path),
        ...(status === 'R' ? { oldPath: from } : {}),
        status,
        additions: kind === 'text' ? Number(stats[1]) : 0,
        deletions: kind === 'text' ? Number(stats[2]) : 0,
        kind,
      });
    }
    if (files.length)
      commits.push({ hash, parent, date, subject: clean(subject, 350), author: clean(author, 120), files });
  }
  return { commits: commits.reverse(), skipped, truncated };
}

export function evolution(root: string, q: EvolutionQuery): EvolutionResult {
  if (!isEvolutionQuery(q)) throw new Error('Invalid time machine request.');
  const git = reader(root);
  const unavailable = 'Open a local Git working tree to use the time machine.';
  const [worktree, shallow] = git(
    ['rev-parse', '--is-inside-work-tree', '--is-shallow-repository'],
    unavailable,
  )
    .trim()
    .split(/\r?\n/);
  if (worktree !== 'true') throw new Error(unavailable);
  const head = resolve(git, q.head ?? 'HEAD', 'head');
  const dir = q.dir ?? '',
    scope = dir ? dir + '/' : '.',
    limit = q.limit ?? 40;
  const log = git(
    [
      '-c',
      'log.showRoot=false',
      'log',
      '--max-count=' + (limit + 1),
      '--first-parent',
      '--full-history',
      '--diff-merges=first-parent',
      '--format=%x00%H%x00%P%x00%an%x00%aI%x00%s',
      '--raw',
      '--numstat',
      '--abbrev=12',
      '-z',
      '--find-renames=60%',
      '-l200',
      '--no-notes',
      '--no-decorate',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--ignore-submodules=all',
      '--relative',
      head,
      '--',
      scope,
    ],
    'Cannot read local changes. Try a shorter window or a specific folder.',
  );
  const data = history(log, dir, limit);
  return { head, dir, shallow: shallow === 'true', ...data, tip: snapshot(git, head, dir, scope) };
}
