import { describe, it, expect } from 'vitest';
import {
  detectHotspots,
  calculateChurnMetrics,
  identifyRiskyFiles,
  getAuthorDistribution,
  HotspotResult,
  ChurnMetrics
} from '@main/analysis/hotspotDetection';

describe('Hotspot Detection', () => {
  describe('detectHotspots', () => {
    it('should identify files with high churn', () => {
      const fileChurn = [
        { filePath: 'hot.ts', commitsCount: 50, churnScore: 100, totalAdditions: 500, totalDeletions: 300, netChange: 200, authorsCount: 5 },
        { filePath: 'warm.ts', commitsCount: 20, churnScore: 40, totalAdditions: 200, totalDeletions: 100, netChange: 100, authorsCount: 2 },
        { filePath: 'cold.ts', commitsCount: 2, churnScore: 5, totalAdditions: 20, totalDeletions: 10, netChange: 10, authorsCount: 1 }
      ];

      const hotspots = detectHotspots(fileChurn);

      expect(hotspots.critical).toHaveLength(1);
      expect(hotspots.critical[0].filePath).toBe('hot.ts');
      expect(hotspots.warning).toHaveLength(1);
      expect(hotspots.warning[0].filePath).toBe('warm.ts');
    });
  });

  describe('calculateChurnMetrics', () => {
    it('should calculate aggregate churn metrics', () => {
      const fileChurn = [
        { filePath: 'a.ts', commitsCount: 10, churnScore: 30, totalAdditions: 100, totalDeletions: 50, netChange: 50, authorsCount: 2 },
        { filePath: 'b.ts', commitsCount: 20, churnScore: 60, totalAdditions: 200, totalDeletions: 100, netChange: 100, authorsCount: 3 }
      ];

      const metrics = calculateChurnMetrics(fileChurn);

      expect(metrics.totalCommits).toBe(30);
      expect(metrics.totalChurnScore).toBe(90);
      expect(metrics.averageChurnScore).toBe(45);
      expect(metrics.totalAdditions).toBe(300);
      expect(metrics.totalDeletions).toBe(150);
    });
  });

  describe('identifyRiskyFiles', () => {
    it('should identify files with high churn and many authors', () => {
      const fileChurn = [
        { filePath: 'risky.ts', commitsCount: 50, churnScore: 100, totalAdditions: 500, totalDeletions: 300, netChange: 200, authorsCount: 8 },
        { filePath: 'safe.ts', commitsCount: 5, churnScore: 10, totalAdditions: 50, totalDeletions: 20, netChange: 30, authorsCount: 1 }
      ];

      const risky = identifyRiskyFiles(fileChurn);

      expect(risky).toHaveLength(1);
      expect(risky[0].filePath).toBe('risky.ts');
      expect(risky[0].riskScore).toBeGreaterThan(50);
    });
  });

  describe('getAuthorDistribution', () => {
    it('should calculate author distribution per file', () => {
      const authorData = [
        { filePath: 'shared.ts', authors: ['alice', 'bob', 'charlie'] },
        { filePath: 'solo.ts', authors: ['alice'] }
      ];

      const distribution = getAuthorDistribution(authorData);

      expect(distribution['shared.ts'].totalAuthors).toBe(3);
      expect(distribution['shared.ts'].mostFrequentAuthor).toBe('alice');
      expect(distribution['solo.ts'].totalAuthors).toBe(1);
    });
  });
});
