import { execSync } from 'child_process';
import { promises as fs } from 'fs';
import { existsSync } from 'fs';
import { join } from 'path';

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
 * Executes a git command and returns the output
 */
function execGit(command: string, cwd: string): string {
  try {
    return execSync(command, {
      cwd,
      stdio: 'pipe',
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024 // 10MB buffer
    }).trim();
  } catch (error) {
    // Return empty string if command fails (e.g., not a git repo)
    return '';
  }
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
        message: parts.slice(4).join(' ') // Handle multi-line messages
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

/**
 * Gets git history for a specific file
 */
export async function getGitHistoryForFile(
  projectPath: string,
  relativeFilePath: string
): Promise<GitFileHistory> {
  if (!isGitRepository(projectPath)) {
    return {
      filePath: relativeFilePath,
      commits: [],
      totalChanges: 0,
      authors: []
    };
  }

  // Get log for this file
  const logFormat = '%H|%an|%ae|%aI|%s';
  const logOutput = execGit(
    `git log --format="${logFormat}" -- "${relativeFilePath}"`,
    projectPath
  );

  const commits = parseGitLog(logOutput);

  // Get number of changes
  const numstatOutput = execGit(
    `git log --numstat --oneline -- "${relativeFilePath}"`,
    projectPath
  );

  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const line of numstatOutput.split('\n')) {
    const [additions, deletions] = line.split('\t');
    if (additions && additions !== '-') {
      totalAdditions += parseInt(additions, 10) || 0;
    }
    if (deletions && deletions !== '-') {
      totalDeletions += parseInt(deletions, 10) || 0;
    }
  }

  // Get authors
  const authors = await getAuthorsForFile(projectPath, relativeFilePath);

  return {
    filePath: relativeFilePath,
    commits,
    totalChanges: commits.length,
    firstCommit: commits.length > 0 ? commits[commits.length - 1].date : undefined,
    lastCommit: commits.length > 0 ? commits[0].date : undefined,
    authors
  };
}

/**
 * Gets authors who modified a file with contribution percentages
 */
export async function getAuthorsForFile(
  projectPath: string,
  relativeFilePath: string
): Promise<FileAuthor[]> {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  // Get shortlog with counts
  const shortlogOutput = execGit(
    `git shortlog -sn -- "${relativeFilePath}"`,
    projectPath
  );

  const authorMap = new Map<string, { commitsCount: number; name: string; email?: string }>();

  for (const line of shortlogOutput.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (match) {
      const count = parseInt(match[1], 10);
      const name = match[2];
      authorMap.set(name, { commitsCount: count, name });
    }
  }

  // Get email addresses for each author
  const authors: FileAuthor[] = [];
  const totalCommits = Array.from(authorMap.values()).reduce((sum, a) => sum + a.commitsCount, 0);

  for (const [name, data] of authorMap) {
    // Get email for this author
    const emailOutput = execGit(
      `git log --format="%ae" --author="${name}" -n 1 -- "${relativeFilePath}"`,
      projectPath
    );

    authors.push({
      name: data.name,
      email: emailOutput.replace(/"/g, '') || '',
      commitsCount: data.commitsCount,
      percentage: totalCommits > 0 ? Math.round((data.commitsCount / totalCommits) * 100) : 0
    });
  }

  // Sort by commit count descending
  authors.sort((a, b) => b.commitsCount - a.commitsCount);

  return authors;
}

/**
 * Calculates churn statistics for a file
 */
export async function getFileChurn(
  projectPath: string,
  relativeFilePath: string
): Promise<FileChurn> {
  if (!isGitRepository(projectPath)) {
    return {
      filePath: relativeFilePath,
      commitsCount: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      netChange: 0,
      churnScore: 0,
      authorsCount: 0
    };
  }

  const history = await getGitHistoryForFile(projectPath, relativeFilePath);

  // Get numstat for detailed churn data
  const numstatOutput = execGit(
    `git log --numstat --oneline -- "${relativeFilePath}"`,
    projectPath
  );

  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const line of numstatOutput.split('\n')) {
    const [additions, deletions] = line.split('\t');
    if (additions && additions !== '-') {
      totalAdditions += parseInt(additions, 10) || 0;
    }
    if (deletions && deletions !== '-') {
      totalDeletions += parseInt(deletions, 10) || 0;
    }
  }

  // Calculate churn score (commits * (additions + deletions) / 100)
  const totalChanges = totalAdditions + totalDeletions;
  const churnScore = history.commits.length > 0
    ? Math.round((history.commits.length * totalChanges) / 100)
    : 0;

  return {
    filePath: relativeFilePath,
    commitsCount: history.commits.length,
    totalAdditions,
    totalDeletions,
    netChange: totalAdditions - totalDeletions,
    churnScore,
    authorsCount: history.authors.length
  };
}

/**
 * Gets git history for the entire project
 */
export async function getGitHistoryForProject(
  projectPath: string,
  maxDepth: number = 1000
): Promise<GitProjectHistory> {
  if (!isGitRepository(projectPath)) {
    return {
      projectPath,
      totalCommits: 0,
      fileHistories: [],
      authors: [],
      dateRange: {}
    };
  }

  // Get all tracked files
  const filesOutput = execGit('git ls-files', projectPath);
  const files = filesOutput.split('\n').filter(f => f);

  // Get overall stats
  const totalCommitsOutput = execGit('git rev-list --count --all', projectPath);
  const totalCommits = parseInt(totalCommitsOutput, 10) || 0;

  // Get all authors
  const authorsOutput = execGit('git shortlog -sn --all', projectPath);
  const authors: string[] = [];
  for (const line of authorsOutput.split('\n')) {
    const match = line.match(/^\s*\d+\s+(.+)$/);
    if (match) {
      authors.push(match[1]);
    }
  }

  // Get date range
  const firstCommitOutput = execGit('git log --reverse --format=%aI -n 1', projectPath);
  const lastCommitOutput = execGit('git log --format=%aI -n 1', projectPath);

  const dateRange = {
    start: firstCommitOutput ? new Date(firstCommitOutput.trim()) : undefined,
    end: lastCommitOutput ? new Date(lastCommitOutput.trim()) : undefined
  };

  // Get history for each file (limited for performance)
  const fileHistories: GitFileHistory[] = [];

  for (const file of files.slice(0, maxDepth)) {
    const history = await getGitHistoryForFile(projectPath, file);
    if (history.commits.length > 0) {
      fileHistories.push(history);
    }
  }

  return {
    projectPath,
    totalCommits,
    fileHistories,
    authors,
    dateRange
  };
}

/**
 * Gets blame information for a file
 */
export async function getBlameInfo(
  projectPath: string,
  relativeFilePath: string
): Promise<BlameInfo> {
  if (!isGitRepository(projectPath)) {
    return {
      filePath: relativeFilePath,
      lines: []
    };
  }

  try {
    const blameOutput = execGit(`git blame --line-porcelain "${relativeFilePath}"`, projectPath);

    const lines: BlameLine[] = [];
    const linesData = blameOutput.split('\n');
    let currentInfo: Partial<BlameLine> | null = null;

    for (const line of linesData) {
      if (!line) continue;

      if (line.startsWith('\t')) {
        // This is the actual content line
        if (currentInfo) {
          lines.push({
            lineNumber: lines.length + 1,
            content: line.slice(1), // Remove leading tab
            author: currentInfo.author || 'Unknown',
            email: currentInfo.email || '',
            commitHash: currentInfo.commitHash || '',
            commitMessage: currentInfo.commitMessage || '',
            date: currentInfo.date || new Date()
          });
        }
        currentInfo = null;
      } else {
        // Parse blame info
        const parts = line.split(' ');
        if (parts[0] && /^[a-f0-9]+$/.test(parts[0])) {
          const hash = parts[0];
          currentInfo = {
            ...(currentInfo || {}),
            commitHash: hash
          };
        } else if (line.startsWith('author ')) {
          currentInfo = {
            ...(currentInfo || {}),
            author: line.slice(7).trim()
          };
        } else if (line.startsWith('author-mail ')) {
          currentInfo = {
            ...(currentInfo || {}),
            email: line.slice(12).trim().replace(/[<>]/g, '')
          };
        } else if (line.startsWith('author-time ')) {
          currentInfo = {
            ...(currentInfo || {}),
            date: new Date(parseInt(line.slice(12), 10) * 1000)
          };
        } else if (line.startsWith('summary ')) {
          currentInfo = {
            ...(currentInfo || {}),
            commitMessage: line.slice(8).trim()
          };
        }
      }
    }

    return {
      filePath: relativeFilePath,
      lines
    };
  } catch (error) {
    return {
      filePath: relativeFilePath,
      lines: []
    };
  }
}

/**
 * Gets files changed in a specific commit
 */
export function getFilesChangedInCommit(
  projectPath: string,
  commitHash: string
): GitFileChange[] {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  const diffOutput = execGit(
    `git show --numstat --pretty=format:"" ${commitHash}`,
    projectPath
  );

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
        deletions: deletions === '-' ? 0 : parseInt(deletions, 10) || 0
      });
    }
  }

  return changes;
}

/**
 * Gets recent commits for the project
 */
export function getRecentCommits(
  projectPath: string,
  limit: number = 50
): GitCommit[] {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  const logFormat = '%H|%an|%ae|%aI|%s';
  const logOutput = execGit(
    `git log -n ${limit} --format="${logFormat}"`,
    projectPath
  );

  return parseGitLog(logOutput);
}

/**
 * Gets hotspots (files with highest churn) in the project
 */
export async function getHotspots(
  projectPath: string,
  limit: number = 10
): Promise<FileChurn[]> {
  if (!isGitRepository(projectPath)) {
    return [];
  }

  const history = await getGitHistoryForProject(projectPath, 500);

  // Calculate churn for each file
  const churnPromises = history.fileHistories.map(async (fileHistory) => {
    return getFileChurn(projectPath, fileHistory.filePath);
  });

  const churnResults = await Promise.all(churnPromises);

  // Sort by churn score descending
  churnResults.sort((a, b) => b.churnScore - a.churnScore);

  return churnResults.slice(0, limit);
}
