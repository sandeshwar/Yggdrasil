import { HistoryReader, historyFormat } from './historyReader.js';
import {
  isEvolutionQuery,
  type EvolutionCommit,
  type EvolutionFile,
  type EvolutionQuery,
  type EvolutionResult,
} from '../../shared/evolution.js';
import { included, reader, resolve, type ReadGit } from './gitReader.js';

const malformed = 'Git returned inconsistent history. Try a different revision or folder.';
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
  const reader = new HistoryReader(raw, limit, malformed);
  const commits: EvolutionCommit[] = [];
  let skipped = 0;
  for (let header = reader.header(); header; header = reader.header()) {
    const changes: { before: string; after: string; from?: string; path: string }[] = [];
    while (reader.peek().startsWith(':') || reader.peek().startsWith('\n:')) {
      const meta = /^\n?:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ (A|M|T|D|R\d{1,3})$/.exec(reader.take());
      if (!meta) throw new Error(malformed);
      const from = meta[3][0] === 'R' ? reader.take() : undefined;
      const path = reader.take();
      if (!path || from === '') throw new Error(malformed);
      changes.push({ before: meta[1], after: meta[2], from, path });
    }
    const files: EvolutionFile[] = [];
    for (const { before, after, from, path } of changes) {
      const stats = reader.numstat();
      if (stats.previous !== from || stats.path !== path) throw new Error(malformed);
      const prior = regular(before) && within(from ?? path, dir);
      const next = regular(after) && within(path, dir);
      if (!prior && !next) {
        skipped++;
        continue;
      }
      const boundary = (!prior && before !== '000000') || (!next && after !== '000000');
      const kind = boundary ? 'boundary' : stats.binary ? 'binary' : 'text';
      const status = !prior ? 'A' : !next ? 'D' : from ? 'R' : 'M';
      files.push({
        path: next ? path : (from ?? path),
        ...(status === 'R' ? { oldPath: from } : {}),
        status,
        additions: kind === 'text' ? stats.additions : 0,
        deletions: kind === 'text' ? stats.deletions : 0,
        kind,
      });
    }
    if (files.length) commits.push({ ...header, files });
  }
  return { commits: commits.reverse(), skipped, truncated: reader.truncated };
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
      historyFormat,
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
