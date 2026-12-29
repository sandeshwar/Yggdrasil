import { readHistory } from './historyReader.js';
import { reader, resolve } from './gitReader.js';
import {
  isTimelineQuery,
  type TimelineCommit,
  type TimelineQuery,
  type TimelineResult,
} from '../../shared/timeline.js';

const malformed = 'Could not parse local history.';
export function timeline(root: string, q: TimelineQuery): TimelineResult {
  if (!isTimelineQuery(q)) throw new Error('Invalid timeline request.');
  const git = reader(root);
  const unavailable = 'Open a local Git worktree to explore its history.';
  const [worktree, shallow] = git(
    ['rev-parse', '--is-inside-work-tree', '--is-shallow-repository'],
    unavailable,
  )
    .trim()
    .split(/\r?\n/);
  if (worktree !== 'true') throw new Error(unavailable);
  const head = resolve(git, q.head ?? 'HEAD', 'head');
  const limit = q.limit ?? 40;
  const records = readHistory(
    git,
    head,
    '.',
    limit,
    'Cannot load local changes. Check your Git version and try a shorter history window.',
    malformed,
  );
  const commits: TimelineCommit[] = [];
  for (let header = records.header(); header; header = records.header()) {
    const commit: TimelineCommit = { ...header, files: [], additions: 0, deletions: 0 };
    for (const { path, binary, status, boundary, additions, deletions } of records.changes('')) {
      commit.additions += additions;
      commit.deletions += deletions;
      commit.files.push({
        path,
        additions,
        deletions,
        binary,
        ...(boundary && (status === 'A' || status === 'D') ? { boundary: status } : {}),
      });
    }
    if (commit.files.length) commits.push(commit);
  }
  return {
    head,
    commits,
    skipped: records.skipped,
    truncated: records.truncated,
    reducedWindow: records.reducedWindow,
    shallow: shallow === 'true',
  };
}
