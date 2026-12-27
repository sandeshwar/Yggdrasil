import { execFileSync } from 'node:child_process';
import type { Change } from '../../shared/platform.js';
import { existsSync } from 'fs';
import { join, dirname } from 'node:path';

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
      '--literal-pathspecs',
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
      '--format=%H%x00%P%x00%an%x00%aI%x00%s',
      '--',
      file,
    ]);
    return log
      .trimEnd()
      .split('\n')
      .filter(Boolean)
      .map((row) => {
        const [hash, parents, author, date, subject] = row.split('\0');
        // Git treats a shallow boundary as a root, so it reports every file
        // present there even if the commit only touched an unrelated path.
        if (shallow === 'true' && !parents) {
          return { hash, author: '', date, subject: '', shallowSnapshot: true };
        }
        return { hash, author, date, subject: subject?.slice(0, 400) ?? '' };
      });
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
  if (
    !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision) ||
    !history(root, file).some((change) => change.hash === revision)
  ) {
    throw new Error('Select a recent commit listed for this file.');
  }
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
