import { describe, it, expect } from 'vitest';
import {
  calculateCyclomaticComplexity,
  calculateCouplingMetrics,
  calculateMaintainabilityIndex,
  analyzeCodeHealth,
  type CodeMetricsResult
} from '@main/analysis/codeMetrics';

describe('Code Metrics Analysis', () => {
  describe('calculateCyclomaticComplexity', () => {
    it('should return 1 for an empty function', () => {
      const code = 'function foo() {}';
      expect(calculateCyclomaticComplexity(code)).toBe(1);
    });

    it('should count decision points correctly', () => {
      const code = `
        function test(x) {
          if (x > 0) return 1;
          if (x < 0) return -1;
          return 0;
        }
      `;
      expect(calculateCyclomaticComplexity(code)).toBe(3);
    });

    it('should count switch cases as decision points', () => {
      const code = `
        function test(value) {
          switch (value) {
            case 'a': return 1;
            case 'b': return 2;
            case 'c': return 3;
            default: return 0;
          }
        }
      `;
      expect(calculateCyclomaticComplexity(code)).toBe(4);
    });

    it('should count loops as decision points', () => {
      const code = `
        function test(items) {
          for (const item of items) {
            if (item.valid) continue;
            process(item);
          }
          return items.length;
        }
      `;
      expect(calculateCyclomaticComplexity(code)).toBe(3);
    });

    it('should count ternary operators', () => {
      const code = 'const result = x > 0 ? 1 : -1;';
      expect(calculateCyclomaticComplexity(code)).toBe(2);
    });

    it('should count logical AND/OR operators', () => {
      const code = `
        if (a && b || c) {
          return true;
        }
      `;
      // if (1) && (2) || (3) = 4 total (1 if + 3 operators)
      expect(calculateCyclomaticComplexity(code)).toBe(4);
    });

    it('should handle nested functions by analyzing each separately', () => {
      const code = `
        function outer(x) {
          if (x > 0) {
            function inner(y) {
              return y > 0 ? 1 : -1;
            }
            return inner(x);
          }
          return 0;
        }
      `;
      const result = calculateCyclomaticComplexity(code);
      expect(result).toBeGreaterThan(2);
    });
  });

  describe('calculateCouplingMetrics', () => {
    it('should calculate efferent coupling (outgoing dependencies)', () => {
      const imports = ['react', './utils', './types'];
      const allExports = new Set(['useState', 'useEffect']);

      const result = calculateCouplingMetrics('Component.tsx', imports, allExports);
      expect(result.efferent).toBe(3); // react, ./utils, ./types
    });

    it('should calculate afferent coupling (incoming dependencies)', () => {
      const imports: string[] = [];
      const allExports = new Set(['myFunction']);

      // File is imported by 3 other files
      const fileImportedBy = new Set(['a.ts', 'b.ts', 'c.ts']);

      const result = calculateCouplingMetrics(
        'utils.ts',
        imports,
        allExports,
        fileImportedBy
      );
      expect(result.afferent).toBe(3);
    });

    it('should calculate instability correctly', () => {
      const imports = ['react', './utils'];
      const allExports = new Set(['helper']);
      const fileImportedBy = new Set(['component.tsx']);

      const result = calculateCouplingMetrics(
        'utils.ts',
        imports,
        allExports,
        fileImportedBy
      );

      // I = Ce / (Ce + Ca) = 2 / (2 + 1) = 2/3
      expect(result.instability).toBeCloseTo(0.67, 1);
    });

    it('should return zero instability for abstract modules (no outgoing deps)', () => {
      const imports: string[] = [];
      const allExports = new Set(['interface']);
      const fileImportedBy = new Set(['a.ts', 'b.ts']);

      const result = calculateCouplingMetrics(
        'types.ts',
        imports,
        allExports,
        fileImportedBy
      );

      // I = Ce / (Ce + Ca) = 0 / (0 + 2) = 0
      expect(result.instability).toBe(0);
    });

    it('should return high instability for concrete modules (no incoming deps)', () => {
      const imports = ['react', './utils', './types'];
      const allExports = new Set<string>();
      const fileImportedBy = new Set<string>();

      const result = calculateCouplingMetrics(
        'component.tsx',
        imports,
        allExports,
        fileImportedBy
      );

      // I = Ce / (Ce + Ca) = 3 / (3 + 0) = 1
      expect(result.instability).toBe(1);
    });
  });

  describe('calculateMaintainabilityIndex', () => {
    it('should calculate high MI for simple, well-documented code', () => {
      const result = calculateMaintainabilityIndex({
        linesOfCode: 50,
        linesOfComments: 25,
        cyclomaticComplexity: 5,
        volume: 100
      });
      expect(result).toBeGreaterThan(70); // Good maintainability
    });

    it('should calculate low MI for complex, uncommented code', () => {
      const result = calculateMaintainabilityIndex({
        linesOfCode: 500,
        linesOfComments: 10,
        cyclomaticComplexity: 50,
        volume: 2000
      });
      expect(result).toBeLessThan(40); // Poor maintainability
    });

    it('should penalize high cyclomatic complexity', () => {
      const simple = calculateMaintainabilityIndex({
        linesOfCode: 100,
        linesOfComments: 20,
        cyclomaticComplexity: 5,
        volume: 200
      });

      const complex = calculateMaintainabilityIndex({
        linesOfCode: 100,
        linesOfComments: 20,
        cyclomaticComplexity: 30,
        volume: 200
      });

      expect(complex).toBeLessThan(simple);
    });

    it('should reward code comments', () => {
      const uncommented = calculateMaintainabilityIndex({
        linesOfCode: 100,
        linesOfComments: 5,
        cyclomaticComplexity: 10,
        volume: 200
      });

      const commented = calculateMaintainabilityIndex({
        linesOfCode: 100,
        linesOfComments: 40,
        cyclomaticComplexity: 10,
        volume: 200
      });

      expect(commented).toBeGreaterThan(uncommented);
    });
  });

  describe('analyzeCodeHealth', () => {
    it('should analyze a simple healthy file', () => {
      const code = `
        // Simple utility function
        export function add(a: number, b: number): number {
          return a + b;
        }
      `;

      const result = analyzeCodeHealth('utils.ts', code, [], new Set());
      expect(result.complexity).toBeLessThan(5);
      expect(result.coupling.efferent).toBe(0);
      expect(result.maintainabilityIndex).toBeGreaterThan(70);
      expect(result.healthRating).toBe('excellent');
    });

    it('should identify problematic code', () => {
      const code = `
        export function veryComplex(x, y, z, a, b, c, d, e) {
          if (x > 0) {
            if (y > 0) {
              if (z > 0) {
                if (a > 0) {
                  if (b > 0) {
                    return x * y * z * a * b;
                  }
                }
              }
            }
          }
          for (let i = 0; i < 100; i++) {
            if (i % 2 === 0) continue;
            if (i % 3 === 0) break;
            if (i % 5 === 0) return i;
            switch (c) {
              case 1: return x;
              case 2: return y;
              case 3: return z;
              default: return 0;
            }
          }
          while (d > 0) {
            d--;
            if (e > 0) continue;
          }
          return 0;
        }
        // Add many lines to increase LOC without comments
        const line1 = 1;
        const line2 = 2;
        const line3 = 3;
        const line4 = 4;
        const line5 = 5;
        const line6 = 6;
        const line7 = 7;
        const line8 = 8;
        const line9 = 9;
        const line10 = 10;
        const line11 = 11;
        const line12 = 12;
        const line13 = 13;
        const line14 = 14;
        const line15 = 15;
        const line16 = 16;
        const line17 = 17;
        const line18 = 18;
        const line19 = 19;
        const line20 = 20;
      `;

      const result = analyzeCodeHealth('complex.ts', code, [], new Set());
      expect(result.complexity).toBeGreaterThanOrEqual(15);
      expect(result.healthRating).toBe('fair');
    });

    it('should calculate lines of code correctly', () => {
      const code = `
        // Comment line
        export function test() {
          const x = 1;
          const y = 2;
          return x + y;
        }
      `;

      const result = analyzeCodeHealth('test.ts', code, [], new Set());
      expect(result.linesOfCode).toBe(5); // export function, {, x, y, return, }
      expect(result.linesOfComments).toBe(1);
    });
  });
});
