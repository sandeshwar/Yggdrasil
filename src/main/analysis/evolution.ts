import { readHistory, within } from './historyReader.js';
import {
  isEvolutionQuery,
  type EvolutionCommit,
  type EvolutionFile,
  type EvolutionQuery,
  type EvolutionResult,
} from '../../shared/evolution.js';
import { reader, regular, resolve, type ReadGit } from './gitReader.js';

const malformed = 'Git returned inconsistent history. Try a different revision or folder.';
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
  const records = readHistory(
    git,
    head,
    scope,
    limit,
    'Cannot read local changes. Try a shorter window or a specific folder.',
    malformed,
  );
  const commits: EvolutionCommit[] = [];
  for (let header = records.header(); header; header = records.header()) {
    const files: EvolutionFile[] = [];
    for (const { boundary, binary, oldPath, ...file } of records.changes(dir)) {
      files.push({
        ...file,
        ...(oldPath ? { oldPath } : {}),
        kind: boundary ? 'boundary' : binary ? 'binary' : 'text',
      });
    }
    if (files.length) commits.push({ ...header, files });
  }
  return {
    head,
    dir,
    shallow: shallow === 'true',
    commits: commits.reverse(),
    skipped: records.skipped,
    truncated: records.truncated,
    reducedWindow: records.reducedWindow,
    tip: snapshot(git, head, dir, scope),
  };
}
