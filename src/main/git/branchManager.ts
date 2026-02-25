/**
 * Git Branch Manager
 *
 * Handles listing, checking out, and analyzing specific git branches.
 * Allows visualization of code as it exists in different branches.
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

// ============= TYPES =============

export interface GitBranch {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  commit: {
    hash: string;
    author: string;
    message: string;
    timestamp: Date;
  };
}

export interface GitBranchComparison {
  branchA: string;
  branchB: string;
  filesOnlyInA: string[];
  filesOnlyInB: string[];
  filesModified: string[];
}

// ============= ERROR HANDLING =============

class GitError extends Error {
  constructor(message: string, public readonly exitCode?: number) {
    super(message);
    this.name = 'GitError';
  }
}

// ============= GIT COMMANDS =============

/**
 * Check if a directory is a git repository
 */
export async function isGitRepository(projectPath: string): Promise<boolean> {
  try {
    await execAsync('git rev-parse --git-dir', { cwd: projectPath });
    return true;
  } catch {
    return false;
  }
}

/**
 * Get list of all branches (local and remote)
 */
export async function getBranches(projectPath: string): Promise<GitBranch[]> {
  if (!await isGitRepository(projectPath)) {
    return [];
  }

  try {
    // Get current branch
    const { stdout: currentBranch } = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: projectPath });
    const current = currentBranch.trim();

    // Get local branches with commit info
    const { stdout: localBranches } = await execAsync(
      'git branch -v --format="%(refname:short)|%(objectname)|%(authorname)|%(committerdate:iso8601)|%(contents:subject)"',
      { cwd: projectPath }
    );

    // Get remote branches
    const { stdout: remoteBranches } = await execAsync(
      'git branch -r -v --format="%(refname:short)|%(objectname)|%(authorname)|%(committerdate:iso8601)|%(contents:subject)"',
      { cwd: projectPath }
    );

    const branches: GitBranch[] = [];

    // Parse local branches
    for (const line of localBranches.split('\n').filter(Boolean)) {
      const branch = parseBranchLine(line, current, false);
      if (branch) branches.push(branch);
    }

    // Parse remote branches (avoid duplicates)
    const localNames = new Set(branches.map(b => b.name));
    for (const line of remoteBranches.split('\n').filter(Boolean)) {
      const branch = parseBranchLine(line, current, true);
      if (branch && !localNames.has(branch.name.replace(/^origin\//, ''))) {
        branches.push(branch);
      }
    }

    return branches;
  } catch (error) {
    console.error('Failed to get branches:', error);
    return [];
  }
}

/**
 * Parse a branch line from git output
 */
function parseBranchLine(line: string, currentBranch: string, isRemote: boolean): GitBranch | null {
  const parts = line.split('|');
  if (parts.length < 5) return null;

  const [name, hash, author, timestamp, message] = parts;

  return {
    name: name.trim(),
    isCurrent: name.trim() === currentBranch || (isRemote && name.trim() === `origin/${currentBranch}`),
    isRemote,
    commit: {
      hash: hash.trim(),
      author: author.trim(),
      message: message.trim(),
      timestamp: new Date(timestamp.trim()),
    },
  };
}

/**
 * Get the current branch name
 */
export async function getCurrentBranch(projectPath: string): Promise<string | null> {
  try {
    const { stdout } = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd: projectPath });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Get files changed between two branches
 */
export async function compareBranches(
  projectPath: string,
  branchA: string,
  branchB: string
): Promise<GitBranchComparison | null> {
  try {
    // Files only in A (deleted in B or added in A)
    const { stdout: onlyInA } = await execAsync(
      `git diff --name-only --diff-filter=A ${branchB}...${branchA}`,
      { cwd: projectPath }
    );

    // Files only in B (added in B or deleted in A)
    const { stdout: onlyInB } = await execAsync(
      `git diff --name-only --diff-filter=A ${branchA}...${branchB}`,
      { cwd: projectPath }
    );

    // Modified files
    const { stdout: modified } = await execAsync(
      `git diff --name-only ${branchA}...${branchB}`,
      { cwd: projectPath }
    );

    return {
      branchA,
      branchB,
      filesOnlyInA: onlyInA.split('\n').filter(Boolean),
      filesOnlyInB: onlyInB.split('\n').filter(Boolean),
      filesModified: modified.split('\n').filter(Boolean),
    };
  } catch (error) {
    console.error('Failed to compare branches:', error);
    return null;
  }
}

/**
 * Get file content at a specific branch without checking out
 */
export async function getFileAtBranch(
  projectPath: string,
  branch: string,
  filePath: string
): Promise<string | null> {
  try {
    const { stdout } = await execAsync(
      `git show ${branch}:${filePath}`,
      { cwd: projectPath, encoding: 'utf-8' }
    );
    return stdout;
  } catch (error) {
    console.error(`Failed to get file ${filePath} at branch ${branch}:`, error);
    return null;
  }
}

/**
 * Check if a file exists at a specific branch
 */
export async function fileExistsAtBranch(
  projectPath: string,
  branch: string,
  filePath: string
): Promise<boolean> {
  try {
    await execAsync(`git cat-file -e ${branch}:${filePath}`, { cwd: projectPath });
    return true;
  } catch {
    return false;
  }
}

/**
 * Get list of files at a specific branch
 */
export async function listFilesAtBranch(
  projectPath: string,
  branch: string,
  patterns: string[] = []
): Promise<string[]> {
  try {
    // Get the tree at the branch
    const { stdout } = await execAsync(
      `git ls-tree -r --name-only ${branch}`,
      { cwd: projectPath }
    );

    let files = stdout.split('\n').filter(Boolean);

    // Apply filters if provided
    if (patterns.length > 0) {
      files = files.filter(file => {
        return patterns.some(pattern => {
          // Simple glob matching
          const regex = new RegExp(
            '^' + pattern.replace(/\*/g, '.*').replace(/\?/g, '.')
          );
          return regex.test(file);
        });
      });
    }

    return files;
  } catch (error) {
    console.error(`Failed to list files at branch ${branch}:`, error);
    return [];
  }
}

/**
 * Checkout a branch (actual checkout, not virtual)
 * WARNING: This modifies the working directory!
 */
export async function checkoutBranch(
  projectPath: string,
  branch: string,
  options: { force?: boolean; create?: boolean } = {}
): Promise<{ success: boolean; error?: string }> {
  try {
    const createFlag = options.create ? '-b ' : '';
    const forceFlag = options.force ? '--force ' : '';

    await execAsync(`git checkout ${forceFlag}${createFlag}${branch}`, {
      cwd: projectPath
    });

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

/**
 * Get branch tracking information (what branch is it based on)
 */
export async function getBranchInfo(projectPath: string, branch: string): Promise<{
  upstream: string | null;
  ahead: number;
  behind: number;
} | null> {
  try {
    const { stdout } = await execAsync(
      `git rev-list --left-right --count ${branch}...@{u}`,
      { cwd: projectPath }
    );

    const [behind, ahead] = stdout.trim().split('\t').map(Number);

    // Get upstream branch
    const { stdout: upstream } = await execAsync(
      `git rev-parse --abbrev-ref ${branch}@{u}`,
      { cwd: projectPath }
    );

    return {
      upstream: upstream.trim() || null,
      ahead: ahead || 0,
      behind: behind || 0,
    };
  } catch {
    // No upstream set
    return {
      upstream: null,
      ahead: 0,
      behind: 0,
    };
  }
}

/**
 * Safe analysis: Read files at a branch without checking out
 */
export async function analyzeBranchFiles<T>(
  projectPath: string,
  branch: string,
  fileProcessor: (filePath: string, content: string) => Promise<T>,
  patterns: string[] = ['.ts', '.tsx', '.js', '.jsx']
): Promise<T[]> {
  const files = await listFilesAtBranch(projectPath, branch, patterns);

  // Filter by extension
  const filteredFiles = files.filter(file => {
    const ext = file.split('.').pop();
    return ext && patterns.some(p => p.includes(ext));
  });

  const results: T[] = [];

  for (const file of filteredFiles) {
    const content = await getFileAtBranch(projectPath, branch, file);
    if (content) {
      try {
        const result = await fileProcessor(file, content);
        results.push(result);
      } catch (error) {
        console.error(`Failed to process ${file}:`, error);
      }
    }
  }

  return results;
}
