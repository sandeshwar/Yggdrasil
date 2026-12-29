import { HistoryReader, historyFormat } from './historyReader.js';
import { included, reader, resolve } from './gitReader.js';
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
  // First parent keeps merge commits and their constituent changes from
  // counting twice. A shallow boundary must not look like a huge addition.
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
      '--numstat',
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
      '.',
    ],
    'Cannot load local changes. Check your Git version and try a shorter history window.',
  );
  const records = new HistoryReader(log, limit, malformed);
  const commits: TimelineCommit[] = [];
  let skipped = 0;
  for (let header = records.header(); header; header = records.header()) {
    const commit: TimelineCommit = { ...header, files: [], additions: 0, deletions: 0 };
    while (records.peek()) {
      const { previous, path, binary, additions, deletions } = records.numstat();
      const visible = included(path);
      const wasVisible = previous !== undefined && included(previous);
      if (!visible && !wasVisible) {
        skipped++;
        continue;
      }
      // Rename numstats depend on both endpoints. Suppress those counts
      // when only one endpoint can be shown, as in Time Machine.
      if (previous !== undefined && visible !== wasVisible) {
        commit.files.push({
          path: visible ? path : previous,
          additions: 0,
          deletions: 0,
          binary,
          boundary: visible ? 'A' : 'D',
        });
        continue;
      }
      commit.additions += additions;
      commit.deletions += deletions;
      commit.files.push({ path, additions, deletions, binary });
    }
    if (commit.files.length) commits.push(commit);
  }
  return { head, commits, skipped, truncated: records.truncated, shallow: shallow === 'true' };
}
