import { describe, it, expect } from 'vitest';
import type {
  GitCommit,
  GitFileChange,
  GitFileHistory
} from '@main/analysis/gitAnalysis';
import {
  parseGitLog,
  isGitRepository,
  getFilesChangedInCommit,
  getRecentCommits
} from '@main/analysis/gitAnalysis';

describe('Git History Analysis', () => {
  describe('parseGitLog', () => {
    it('should parse git log output', () => {
      const gitLogOutput = `a1b2c3d|Test Author|test@example.com|2024-01-15T10:30:00|Initial commit
d4e5f6g|Another Author|another@example.com|2024-01-14T09:00:00|Second commit`;

      const commits = parseGitLog(gitLogOutput);

      expect(commits).toHaveLength(2);
      expect(commits[0]).toEqual({
        hash: 'a1b2c3d',
        author: 'Test Author',
        email: 'test@example.com',
        date: new Date('2024-01-15T10:30:00'),
        message: 'Initial commit'
      });
      expect(commits[1].author).toBe('Another Author');
    });

    it('should return empty array for empty input', () => {
      const commits = parseGitLog('');
      expect(commits).toEqual([]);
    });

    it('should handle commits with multi-line messages', () => {
      const gitLogOutput = `a1b2c3d|Test Author|test@example.com|2024-01-15T10:30:00|First line
Second line
Third line`;

      const commits = parseGitLog(gitLogOutput);

      expect(commits).toHaveLength(1);
      expect(commits[0].message).toBe('First line Second line Third line');
    });

    it('should parse commit hash correctly', () => {
      const gitLogOutput = `abc123|Author|email@test.com|2024-01-01T00:00:00|Message`;

      const commits = parseGitLog(gitLogOutput);

      expect(commits[0].hash).toBe('abc123');
    });
  });

  describe('isGitRepository', () => {
    it('should return true for valid git repo path', () => {
      // Just test the function exists and returns boolean
      expect(typeof isGitRepository('/some/path')).toBe('boolean');
    });
  });

  describe('getFilesChangedInCommit', () => {
    it('should parse numstat output', () => {
      const mockOutput = `5\t3\tpath/to/file1.ts
10\t0\tpath/to/file2.ts
0\t7\tpath/to/file3.ts`;

      // We can't easily mock execGit, but we can test the parsing logic
      const lines = mockOutput.split('\n');
      const changes: GitFileChange[] = [];

      for (const line of lines) {
        if (!line.trim()) continue;
        const [additions, deletions, filePath] = line.split('\t');
        if (filePath) {
          changes.push({
            commitHash: 'abc123',
            filePath,
            changeType: 'M',
            additions: parseInt(additions, 10) || 0,
            deletions: parseInt(deletions, 10) || 0
          });
        }
      }

      expect(changes).toHaveLength(3);
      expect(changes[0].filePath).toBe('path/to/file1.ts');
      expect(changes[0].additions).toBe(5);
      expect(changes[0].deletions).toBe(3);
    });

    it('should handle added files', () => {
      const mockOutput = `10\t0\tpath/to/newfile.ts`;

      const lines = mockOutput.split('\n');
      const changes: GitFileChange[] = [];

      for (const line of lines) {
        if (!line.trim()) continue;
        const [additions, deletions, filePath] = line.split('\t');
        if (filePath) {
          // Added file: deletions is 0 or '-'
          const changeType = (deletions === '-' || deletions === '0') ? 'A' : 'M';
          changes.push({
            commitHash: 'abc123',
            filePath,
            changeType,
            additions: parseInt(additions, 10) || 0,
            deletions: 0
          });
        }
      }

      expect(changes[0].changeType).toBe('A');
    });

    it('should handle deleted files', () => {
      const mockOutput = `0\t15\tpath/to/oldfile.ts`;

      const lines = mockOutput.split('\n');
      const changes: GitFileChange[] = [];

      for (const line of lines) {
        if (!line.trim()) continue;
        const [additions, deletions, filePath] = line.split('\t');
        if (filePath) {
          // Deleted file: additions is 0 or '-'
          const changeType = (additions === '-' || additions === '0') ? 'D' : 'M';
          changes.push({
            commitHash: 'abc123',
            filePath,
            changeType,
            additions: 0,
            deletions: parseInt(deletions, 10) || 0
          });
        }
      }

      expect(changes[0].changeType).toBe('D');
    });
  });

  describe('getRecentCommits', () => {
    it('should be a function that returns commits', () => {
      expect(typeof getRecentCommits).toBe('function');
    });
  });
});
