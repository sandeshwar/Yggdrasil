import { execFileSync } from 'node:child_process';
import type { Change } from '../../shared/platform.js';
import { existsSync } from 'fs';
import { join, dirname } from 'node:path';
import { HASH, reader, regular, resolve, type ReadGit } from './gitReader.js';
import { historyFormat, LogRecords, readLogWindow } from './historyReader.js';

/**
 * Git commit information
 */
export interface GitCommit {
  hash: string;
  author: string;
  email: string;
  date: Date;
  message: string;
}

/**
 * File change information
 */
export interface GitFileChange {
  commitHash: string;
  filePath: string;
  changeType: 'A' | 'D' | 'M' | 'R';
  additions: number;
  deletions: number;
}

/**
 * File history including commits and churn data
 */
export interface GitFileHistory {
  filePath: string;
  commits: GitCommit[];
  totalChanges: number;
  firstCommit?: Date;
  lastCommit?: Date;
  authors: FileAuthor[];
}

/**
 * Author contribution information
 */
export interface FileAuthor {
  name: string;
  email: string;
  commitsCount: number;
  percentage: number;
}

/**
 * Churn statistics for a file
 */
export interface FileChurn {
  filePath: string;
  commitsCount: number;
  totalAdditions: number;
  totalDeletions: number;
  netChange: number;
  churnScore: number; // Higher = more churn
  authorsCount: number;
}

/**
 * Project-wide git history
 */
export interface GitProjectHistory {
  projectPath: string;
  totalCommits: number;
  fileHistories: GitFileHistory[];
  authors: string[];
  dateRange: { start?: Date; end?: Date };
}

/**
 * Line-by-line blame information
 */
export interface BlameInfo {
  filePath: string;
  lines: BlameLine[];
}

export interface BlameLine {
  lineNumber: number;
  content: string;
  author: string;
  email: string;
  commitHash: string;
  commitMessage: string;
  date: Date;
}

/**
 * Checks if a directory is a git repository
 */
export function isGitRepository(dir: string): boolean {
  const gitDir = join(dir, '.git');
  try {
    return existsSync(gitDir);
  } catch {
    return false;
  }
}

/**
 * Parses git log output in custom format
 */
export function parseGitLog(output: string): GitCommit[] {
  if (!output) return [];

  const lines = output.split('\n');
  const commits: GitCommit[] = [];
  let currentCommit: Partial<GitCommit> | null = null;

  for (const line of lines) {
    if (!line) continue;

    const parts = line.split('|');
    if (parts.length >= 5) {
      // Save previous commit
      if (currentCommit && currentCommit.hash) {
        commits.push(currentCommit as GitCommit);
      }

      // Start new commit
      currentCommit = {
        hash: parts[0],
        author: parts[1],
        email: parts[2],
        date: new Date(parts[3]),
        message: parts.slice(4).join(' '), // Handle multi-line messages
      };
    } else if (currentCommit) {
      // Append to current commit message
      currentCommit.message += ' ' + line;
    }
  }

  // Don't forget the last commit
  if (currentCommit && currentCommit.hash) {
    commits.push(currentCommit as GitCommit);
  }

  return commits;
}

const listingOptions = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-notes', '--no-decorate', '-z'];
const malformed = 'Invalid Git history record.';
const unavailable =
  'Git history unavailable. Check that Git is installed and this repository has a readable commit.';

export function getFilesChangedInCommit(projectPath: string, commitHash: string): GitFileChange[] {
  if (!isGitRepository(projectPath)) return [];
  if (!/^[0-9a-f]{7,64}$/i.test(commitHash)) throw new Error('Invalid commit.');
  // A single commit must fit in full, including both paths of a rename.
  const raw = reader(projectPath)(
    [
      'show',
      ...listingOptions,
      '--root',
      '--diff-merges=first-parent',
      '--raw',
      '--numstat',
      '--abbrev=12',
      '--find-renames',
      '--pretty=format:',
      // Never let "show" use the listing budget to print a blob.
      commitHash + '^{commit}',
      '--',
    ],
    'Cannot read the changes in this commit.',
  );
  const records = new LogRecords(raw, malformed);
  const changes: GitFileChange[] = [];
  for (const { path, status, stats } of records.pairedChanges()) {
    const { additions, deletions } = stats;
    changes.push({ commitHash, filePath: path, changeType: status, additions, deletions });
  }
  if (!records.done()) throw new Error(malformed);
  return changes;
}

/**
 * Gets recent commits for the project
 */
export function getRecentCommits(projectPath: string, limit: number = 50): GitCommit[] {
  if (!isGitRepository(projectPath) || limit === 0) return [];
  if (!Number.isSafeInteger(limit)) throw new Error('Invalid commit limit.');
  const git = reader(projectPath);
  const head = resolve(git, 'HEAD', 'head');
  const { log } = readLogWindow(
    git,
    (count) => [
      'log',
      ...listingOptions,
      '--max-count=' + count,
      '--format=%H%x00%an%x00%ae%x00%aI%x00%s',
      head,
      '--',
    ],
    Math.min(100, Math.abs(limit)),
    unavailable,
  );
  const records = new LogRecords(log, malformed);
  const commits: GitCommit[] = [];
  while (!records.done()) {
    const hash = records.take(),
      author = records.take(),
      email = records.take(),
      date = new Date(records.take()),
      message = records.take();
    if (!HASH.test(hash) || !Number.isFinite(date.getTime())) throw new Error(malformed);
    commits.push({ hash, author, email, date, message });
  }
  return commits;
}

// Keep the discovery probe separate so only Git's "not a repository"
// diagnostic becomes an empty history. Packages can use an enclosing worktree.
function worktree(root: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  try {
    const result = execFileSync(
      'git',
      [
        '--no-pager',
        '--no-optional-locks',
        '--no-replace-objects',
        '-C',
        root,
        '-c',
        'core.fsmonitor=false',
        'rev-parse',
        '--is-inside-work-tree',
        '--is-shallow-repository',
        '--verify',
        'HEAD^{commit}',
      ],
      {
        cwd: dirname(process.execPath),
        timeout: 4000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...env,
          LC_ALL: 'C',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
        },
      },
    );
    const [inside, shallow, head] = result.toString('utf8').trimEnd().split(/\r?\n/);
    if (inside !== 'true') return;
    if (!HASH.test(head)) throw new Error(malformed);
    return { shallow: shallow === 'true', head };
  } catch (error) {
    const failure = error as { status?: number; stderr?: Buffer };
    if (failure.status === 128 && failure.stderr?.toString().startsWith('fatal: not a git repository'))
      return;
    throw new Error(unavailable);
  }
}

export function history(root: string, file: string): Change[] {
  return fileHistory(reader(root), root, file);
}

function fileHistory(git: ReadGit, root: string, file: string): Change[] {
  const repo = worktree(root);
  if (!repo) return [];
  const { log, reducedWindow } = readLogWindow(
    git,
    (count) => [
      // Allow the explicit exclusion below. Both pathspecs keep the file
      // literal and relative to the opened workspace, including on retries.
      '--no-literal-pathspecs',
      '--noglob-pathspecs',
      'log',
      ...listingOptions,
      '--max-count=' + count,
      historyFormat,
      '--root',
      '--diff-merges=first-parent',
      '--raw',
      '--no-renames',
      '--relative',
      repo.head,
      '--',
      // Exclude descendants before Git counts commits at a reused path.
      ':(literal)' + file,
      ':(exclude,literal)' + file + '/',
    ],
    40,
    unavailable,
  );
  const records = new LogRecords(log, malformed);
  const changes: Change[] = [];
  for (let record = records.revision(); record; record = records.revision()) {
    const { hash, parent, author, date, subject } = record;
    let deleted: boolean | undefined;
    while (records.peek() !== '') {
      const meta = /^\n?:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ [ADMT]$/.exec(records.take());
      if (!meta) throw new Error(malformed);
      const name = records.take();
      // A symlink stores its target as a blob. Treat a transition out of
      // regular source as deletion and omit changes between non-files.
      if (name === file && (regular(meta[1]) || regular(meta[2]))) deleted = !regular(meta[2]);
    }
    // A file replaced by a directory still has an exact D entry.
    if (deleted === undefined) continue;
    // Git treats a shallow boundary as a root and can list unrelated files.
    if (repo.shallow && !parent) {
      changes.push({ hash, author: '', date, subject: '', shallowSnapshot: true });
    } else {
      changes.push({
        hash,
        author,
        date,
        subject: subject.slice(0, 400),
        ...(deleted ? { deleted: true } : {}),
      });
    }
  }
  if (reducedWindow) {
    const oldest = changes[changes.length - 1];
    if (!oldest)
      throw new Error('Git retried with a shorter history window and found no file revisions in it.');
    oldest.reducedWindow = true;
  }
  return changes;
}

// Compare an indexed worktree file to a recent revision of this same file.
// cat-file reads a raw object without smudge filters or repository diff drivers.
export function revisionText(root: string, file: string, revision: string) {
  const git = reader(root);
  const change = HASH.test(revision) && fileHistory(git, root, file).find((item) => item.hash === revision);
  if (!change) throw new Error('Select a recent commit listed for this file.');
  if (change.deleted) return '';
  // Resolve relative to -C. The shared cat-file path enforces the source
  // byte limit and rejects binary or invalid UTF-8 before returning text.
  return git(
    ['cat-file', 'blob', revision + ':./' + file],
    'Revision unavailable. Only local UTF-8 blobs up to 1 MiB can be compared.',
  );
}
