import { execFileSync } from 'node:child_process';
import type { Change } from '../../shared/platform.js';
import { existsSync } from 'fs';
import { join, dirname } from 'node:path';
import { regular } from './gitReader.js';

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

export function getFilesChangedInCommit(projectPath: string, commitHash: string): GitFileChange[] {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  if (!/^[0-9a-f]{7,64}$/i.test(commitHash)) throw new Error('Invalid commit.');
  const diffOutput = run(projectPath, ['show', '--numstat', '--pretty=format:', commitHash, '--']);

  const changes: GitFileChange[] = [];

  for (const line of diffOutput.split('\n')) {
    if (!line.trim()) continue;

    const [additions, deletions, filePath] = line.split('\t');
    if (filePath) {
      let changeType: 'A' | 'D' | 'M' | 'R' = 'M';

      if (additions === '-' && deletions !== '-') {
        changeType = 'D'; // Deleted
      } else if (deletions === '-' && additions !== '-') {
        changeType = 'A'; // Added
      }

      changes.push({
        commitHash,
        filePath,
        changeType,
        additions: additions === '-' ? 0 : parseInt(additions, 10) || 0,
        deletions: deletions === '-' ? 0 : parseInt(deletions, 10) || 0,
      });
    }
  }

  return changes;
}

/**
 * Gets recent commits for the project
 */
export function getRecentCommits(projectPath: string, limit: number = 50): GitCommit[] {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  const logFormat = '%H|%an|%ae|%aI|%s';
  const logOutput = run(projectPath, [
    'log',
    '-n',
    String(Math.min(100, Math.abs(limit))),
    '--format=' + logFormat,
  ]);

  return parseGitLog(logOutput);
}

function git(root: string, args: string[]) {
  // Keep parent repository selectors, prompts and optional remote access out of local reads.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  return execFileSync(
    'git',
    [
      '--no-pager',
      '--noglob-pathspecs',
      '--no-optional-locks',
      '--no-replace-objects',
      '-C',
      root,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'log.showSignature=false',
      ...args,
    ],
    {
      cwd: dirname(process.execPath),
      timeout: 4000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' },
    },
  );
}
function run(root: string, args: string[]) {
  return git(root, [args[0], '--no-ext-diff', '--no-textconv', '--no-color', ...args.slice(1)]).toString(
    'utf8',
  );
}

export function history(root: string, file: string): Change[] {
  try {
    // Let Git discover a worktree even when only a package was opened.
    // Keep -C and the literal pathspec rooted at the selected workspace.
    const [inside, shallow] = git(root, ['rev-parse', '--is-inside-work-tree', '--is-shallow-repository'])
      .toString('utf8')
      .trimEnd()
      .split(/\r?\n/);
    if (inside !== 'true') return [];
    const log = run(root, [
      'log',
      '--no-notes',
      '-n',
      '40',
      '--format=%x00%H%x00%P%x00%an%x00%aI%x00%s',
      '--root',
      '--diff-merges=first-parent',
      '--raw',
      '--no-renames',
      '--relative',
      '-z',
      '--',
      // A literal pathspec alone includes descendants. Exclude the directory
      // before Git applies -n so child-only commits cannot crowd out the file.
      ':(literal)' + file,
      ':(exclude,literal)' + file + '/',
    ]);
    // A deletion is a valid snapshot with no blob. Keep the path literal
    // and distinguish it from an unavailable object or a binary revision.
    const tokens = log.split('\0');
    const changes: Change[] = [];
    let i = 0;
    while (i < tokens.length - 1) {
      if (tokens[i++] !== '') throw new Error('Invalid history record.');
      const hash = tokens[i++],
        parents = tokens[i++],
        author = tokens[i++],
        date = tokens[i++],
        subject = tokens[i++];
      let deleted: boolean | undefined;
      while (i < tokens.length - 1 && tokens[i] !== '') {
        const meta = /^\n?:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ [ADMT]$/.exec(tokens[i++]);
        if (!meta) throw new Error('Invalid history record.');
        const name = tokens[i++];
        // A symlink stores its target as a blob. Treat a transition out of
        // regular source as deletion and omit changes between non-files.
        if (name === file && (regular(meta[1]) || regular(meta[2]))) deleted = !regular(meta[2]);
      }
      // A file replaced by a directory still has an exact D entry.
      if (deleted === undefined) continue;
      // Git treats a shallow boundary as a root and can list unrelated files.
      if (shallow === 'true' && !parents) {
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
    return changes;
  } catch (error) {
    const failure = error as { status?: number; stderr?: Buffer };
    if (failure.status === 128 && failure.stderr?.toString().startsWith('fatal: not a git repository')) {
      return [];
    }
    throw new Error(
      'Git history unavailable. Check that Git is installed and this repository has a readable commit.',
    );
  }
}

// Compare an indexed worktree file to a recent revision of this same file.
// cat-file reads a raw object without smudge filters or repository diff drivers.
export function revisionText(root: string, file: string, revision: string) {
  const change =
    /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision) &&
    history(root, file).find((item) => item.hash === revision);
  if (!change) throw new Error('Select a recent commit listed for this file.');
  if (change.deleted) return '';
  try {
    // The ./ prefix makes Git resolve a revision path relative to -C.
    // Without it a package could be compared against a same-named root file.
    const previous = git(root, ['cat-file', 'blob', revision + ':./' + file]);
    if (previous.includes(0)) throw new Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(previous);
  } catch {
    throw new Error('Revision unavailable. Only local UTF-8 blobs up to 1 MiB can be compared.');
  }
}
