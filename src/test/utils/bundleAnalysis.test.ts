import { describe, it, expect } from 'vitest';
import {
  parseBundleStats,
  analyzeModuleSizes,
  findDuplicateModules,
  calculateTreeShakingEffectiveness,
  identifyLargeModules
} from '@main/analysis/bundleAnalysis';

describe('Bundle Analysis', () => {
  describe('parseBundleStats', () => {
    it('should parse webpack bundle stats', () => {
      const mockStats = {
        modules: [
          { name: 'src/index.js', size: 1000, identifier: 'index' },
          { name: 'src/utils.js', size: 500, identifier: 'utils' },
          { name: 'src/components/Button.js', size: 1500, identifier: 'button' }
        ],
        assets: [
          { name: 'main.js', size: 3000 }
        ]
      };

      const result = parseBundleStats(JSON.stringify(mockStats));

      expect(result.modules).toHaveLength(3);
      expect(result.totalSize).toBe(3000);
      expect(result.modules[0].name).toBe('src/index.js');
    });

    it('should parse vite bundle stats', () => {
      const mockStats = {
        output: [
          { name: 'index.js', byteSize: 2500 },
          { name: 'vendor.js', byteSize: 5000 }
        ]
      };

      const result = parseBundleStats(JSON.stringify(mockStats), 'vite');

      expect(result.modules).toHaveLength(2);
      expect(result.totalSize).toBe(7500);
    });

    it('should handle empty stats', () => {
      const result = parseBundleStats('{}');
      expect(result.modules).toEqual([]);
      expect(result.totalSize).toBe(0);
    });
  });

  describe('analyzeModuleSizes', () => {
    it('should calculate module size percentages', () => {
      const modules = [
        { name: 'a.js', size: 1000 },
        { name: 'b.js', size: 2000 },
        { name: 'c.js', size: 3000 }
      ];

      const analysis = analyzeModuleSizes(modules);

      expect(analysis.totalSize).toBe(6000);
      expect(analysis.sizeBreakdown.find(m => m.name === 'a.js')?.percentage).toBeCloseTo(16.67, 1);
      expect(analysis.sizeBreakdown.find(m => m.name === 'b.js')?.percentage).toBeCloseTo(33.33, 1);
      expect(analysis.sizeBreakdown.find(m => m.name === 'c.js')?.percentage).toBeCloseTo(50, 1);
    });
  });

  describe('findDuplicateModules', () => {
    it('should find duplicate modules across chunks', () => {
      const modules = [
        { name: 'lodash', size: 1000, chunks: ['main', 'vendor'] },
        { name: 'react', size: 2000, chunks: ['main', 'vendor'] },
        { name: 'utils', size: 500, chunks: ['main'] }
      ];

      const duplicates = findDuplicateModules(modules);

      expect(duplicates).toHaveLength(2);
      expect(duplicates.some(d => d.name === 'lodash')).toBe(true);
      expect(duplicates.some(d => d.name === 'react')).toBe(true);
    });

    it('should calculate duplicate size impact', () => {
      const modules = [
        { name: 'shared', size: 1000, chunks: ['a', 'b', 'c'] }
      ];

      const duplicates = findDuplicateModules(modules);

      expect(duplicates[0].wastedSize).toBe(2000); // 1000 * (3 - 1)
    });
  });

  describe('calculateTreeShakingEffectiveness', () => {
    it('should calculate tree-shaking ratio', () => {
      const stats = {
        includedExports: 50,
        totalExports: 100
      };

      const effectiveness = calculateTreeShakingEffectiveness(stats);

      expect(effectiveness.ratio).toBe(0.5);
      expect(effectiveness.percentage).toBe(50);
      expect(effectiveness.rating).toBe('moderate');
    });
  });

  describe('identifyLargeModules', () => {
    it('should identify modules above threshold', () => {
      const modules = [
        { name: 'small.js', size: 100 },
        { name: 'medium.js', size: 500 },
        { name: 'large.js', size: 5000 },
        { name: 'huge.js', size: 50000 }
      ];

      const large = identifyLargeModules(modules, 1000);

      expect(large).toHaveLength(2);
      expect(large[0].name).toBe('large.js');
      expect(large[1].name).toBe('huge.js');
      expect(large[0].severity).toBe('warning');
      expect(large[1].severity).toBe('critical');
    });
  });
});
