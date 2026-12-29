import { HASH, included, reader, resolve } from './gitReader.js';
import {
  isTimelineQuery,
  type TimelineCommit,
  type TimelineQuery,
  type TimelineResult,
} from '../../shared/timeline.js';

const malformed = 'Could not parse local history.';
const label = (value: string, limit: number) =>
  value.replace(/[\x00-\x1f\x7f\u202A-\u202E\u2066-\u2069]/g, ' ').slice(0, limit);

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
      '--format=%x00%H%x00%P%x00%an%x00%aI%x00%s',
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
  const tokens = log.split('\0');
  const commits: TimelineCommit[] = [];
  let i = 0,
    skipped = 0,
    truncated = false,
    visits = 0;
  while (i < tokens.length - 1) {
    if (tokens[i++] !== '') throw new Error(malformed);
    const hash = tokens[i++];
    const parent = tokens[i++]?.split(' ')[0];
    const author = tokens[i++],
      date = tokens[i++],
      subject = tokens[i++];
    if (
      !HASH.test(hash) ||
      parent === undefined ||
      (parent && !HASH.test(parent)) ||
      subject === undefined ||
      !Number.isFinite(Date.parse(date))
    )
      throw new Error(malformed);
    // Skip root snapshots regardless of Git version or local configuration.
    if (!parent) break;
    if (visits++ === limit) {
      truncated = true;
      break;
    }
    const commit: TimelineCommit = {
      hash,
      parent,
      author: label(author, 120),
      subject: label(subject, 350),
      date,
      files: [],
      additions: 0,
      deletions: 0,
    };
    while (i < tokens.length - 1 && tokens[i] !== '') {
      const stat = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[i++]);
      if (!stat) throw new Error(malformed);
      // Rename numstats contain an empty name then two extra NUL fields.
      const previous = stat[3] ? undefined : tokens[i++];
      const path = stat[3] || tokens[i++];
      if (!path) throw new Error(malformed);
      const visible = included(path);
      const wasVisible = previous !== undefined && included(previous);
      if (!visible && !wasVisible) {
        skipped++;
        continue;
      }
      const binary = stat[1] === '-' || stat[2] === '-';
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
      const additions = binary ? 0 : Number(stat[1]);
      const deletions = binary ? 0 : Number(stat[2]);
      commit.additions += additions;
      commit.deletions += deletions;
      commit.files.push({ path, additions, deletions, binary });
    }
    if (commit.files.length) commits.push(commit);
  }
  return { head, commits, skipped, truncated, shallow: shallow === 'true' };
}
