import { describe, it, expect } from 'vitest';
import {
  filterFilesByAnalysis,
  calculateAnalysisStats,
  getFilterPresets
} from '@main/analysis/analysisFilters';
import type { FileAnalysisData } from '@main/analysis/analysisFilters';

describe('Analysis Filters', () => {
  describe('filterFilesByAnalysis', () => {
    const mockFiles: FileAnalysisData[] = [
      {
        filePath: 'high-complex.ts',
        metrics: {
          complexity: 20,
          coupling: { efferent: 5, afferent: 2, instability: 0.71 },
          maintainabilityIndex: 65,
          linesOfCode: 100,
          linesOfComments: 10,
          volume: 500,
          healthRating: 'fair',
          suggestions: []
        }
      },
      {
        filePath: 'low-complex.ts',
        metrics: {
          complexity: 3,
          coupling: { efferent: 2, afferent: 1, instability: 0.67 },
          maintainabilityIndex: 85,
          linesOfCode: 50,
          linesOfComments: 20,
          volume: 200,
          healthRating: 'excellent',
          suggestions: []
        }
      },
      {
        filePath: 'high-churn.ts',
        churn: {
          filePath: 'high-churn.ts',
          commitsCount: 50,
          totalAdditions: 500,
          totalDeletions: 200,
          netChange: 300,
          churnScore: 35,
          authorsCount: 5
        }
      }
    ];

    it('should filter by minimum complexity', () => {
      const result = filterFilesByAnalysis(mockFiles, { minComplexity: 10 });
      expect(result.length).toBe(1);
      expect(result[0].filePath).toBe('high-complex.ts');
    });

    it('should filter by maximum complexity', () => {
      const result = filterFilesByAnalysis(mockFiles, { maxComplexity: 10 });
      expect(result.length).toBe(1);
      expect(result[0].filePath).toBe('low-complex.ts');
    });

    it('should filter by maintainability index', () => {
      const result = filterFilesByAnalysis(mockFiles, { minMaintainabilityIndex: 70 });
      expect(result.length).toBe(1);
      expect(result[0].filePath).toBe('low-complex.ts');
    });

    it('should filter by churn score', () => {
      const result = filterFilesByAnalysis(mockFiles, { minChurnScore: 30 });
      expect(result.length).toBe(1);
      expect(result[0].filePath).toBe('high-churn.ts');
    });

    it('should combine multiple filters', () => {
      const result = filterFilesByAnalysis(mockFiles, {
        minComplexity: 5,
        maxComplexity: 25
      });
      expect(result.length).toBe(1);
      expect(result[0].filePath).toBe('high-complex.ts');
    });
  });

  describe('calculateAnalysisStats', () => {
    const mockFiles: FileAnalysisData[] = [
      {
        filePath: 'risky1.ts',
        metrics: {
          complexity: 25,
          coupling: { efferent: 15, afferent: 3, instability: 0.83 },
          maintainabilityIndex: 30,
          linesOfCode: 200,
          linesOfComments: 5,
          volume: 1000,
          healthRating: 'poor',
          suggestions: []
        }
      },
      {
        filePath: 'risky2.ts',
        metrics: {
          complexity: 18,
          coupling: { efferent: 12, afferent:5, instability: 0.71 },
          maintainabilityIndex: 45,
          linesOfCode: 150,
          linesOfComments: 8,
          volume: 800,
          healthRating: 'fair',
          suggestions: []
        }
      },
      {
        filePath: 'safe.ts',
        metrics: {
          complexity: 3,
          coupling: { efferent: 1, afferent: 0, instability: 1 },
          maintainabilityIndex: 90,
          linesOfCode: 30,
          linesOfComments: 15,
          volume: 100,
          healthRating: 'excellent',
          suggestions: []
        }
      }
    ];

    it('should calculate total complexity', () => {
      const stats = calculateAnalysisStats(mockFiles);
      expect(stats.totalComplexity).toBe(46);
    });

    it('should calculate average maintainability', () => {
      const stats = calculateAnalysisStats(mockFiles);
      expect(stats.averageMaintainability).toBeCloseTo(55, 0);
    });

    it('should identify risky files', () => {
      const stats = calculateAnalysisStats(mockFiles);
      expect(stats.riskyFiles).toHaveLength(2);
      expect(stats.riskyFiles).toContain('risky1.ts');
      expect(stats.riskyFiles).toContain('risky2.ts');
    });
  });

  describe('getFilterPresets', () => {
    it('should return predefined filter presets', () => {
      const presets = getFilterPresets();

      expect(presets.highComplexity).toBeDefined();
      expect(presets.lowMaintainability).toBeDefined();
      expect(presets.highChurn).toBeDefined();
      expect(presets.unstableModules).toBeDefined();
      expect(presets.stableModules).toBeDefined();
      expect(presets.largeFiles).toBeDefined();
    });

    it('should have correct preset values', () => {
      const presets = getFilterPresets();

      expect(presets.highComplexity.minComplexity).toBe(10);
      expect(presets.lowMaintainability.maxMaintainabilityIndex).toBe(50);
      expect(presets.highChurn.minChurnScore).toBe(10);
      expect(presets.unstableModules.minInstability).toBe(0.7);
      expect(presets.stableModules.maxInstability).toBe(0.3);
      expect(presets.largeFiles.minLinesOfCode).toBe(500);
    });
  });
});
