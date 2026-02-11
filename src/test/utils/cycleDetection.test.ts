import { describe, it, expect } from 'vitest';
import type { GraphEdgeType, GraphNodeType } from '@shared/types';
import { detectCircularDependencies, getCircularDependencyPaths } from '@main/analysis/cycleDetection';

describe('Circular Dependency Detection', () => {
  describe('detectCircularDependencies', () => {
    it('should return empty array for a graph with no cycles', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: [], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['c'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: [], importedBy: ['b'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->c', source: 'b', target: 'c', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      expect(result).toEqual([]);
    });

    it('should detect a simple two-node cycle (A -> B -> A)', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['b'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['a'], importedBy: ['a'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->a', source: 'b', target: 'a', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      // Should detect the cycle
      expect(result.length).toBeGreaterThan(0);

      // The cycle should contain both nodes
      const cycleNodeIds = new Set(result[0].nodeIds);
      expect(cycleNodeIds.has('a')).toBe(true);
      expect(cycleNodeIds.has('b')).toBe(true);
    });

    it('should detect a three-node cycle (A -> B -> C -> A)', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['c'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['c'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: ['a'], importedBy: ['b'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->c', source: 'b', target: 'c', type: 'IMPORTS' },
        { id: 'c->a', source: 'c', target: 'a', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      expect(result.length).toBeGreaterThan(0);

      const cycleNodeIds = new Set(result[0].nodeIds);
      expect(cycleNodeIds.has('a')).toBe(true);
      expect(cycleNodeIds.has('b')).toBe(true);
      expect(cycleNodeIds.has('c')).toBe(true);
    });

    it('should detect multiple independent cycles', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['b'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['a'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: ['d'], importedBy: ['d'], lines: 10, preview: '' },
        { id: 'd', label: 'D', path: 'd.ts', imports: ['c'], importedBy: ['c'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->a', source: 'b', target: 'a', type: 'IMPORTS' },
        { id: 'c->d', source: 'c', target: 'd', type: 'IMPORTS' },
        { id: 'd->c', source: 'd', target: 'c', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      // Should detect 2 independent cycles
      expect(result.length).toBe(2);
    });

    it('should detect a self-loop (A -> A)', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['a'], importedBy: ['a'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->a', source: 'a', target: 'a', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      expect(result.length).toBe(1);
      expect(result[0].nodeIds).toEqual(['a']);
    });

    it('should handle a complex graph with mixed cycle and non-cycle nodes', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['b'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['a'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: [], importedBy: ['d'], lines: 10, preview: '' },
        { id: 'd', label: 'D', path: 'd.ts', imports: ['c'], importedBy: [], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->a', source: 'b', target: 'a', type: 'IMPORTS' },
        { id: 'd->c', source: 'd', target: 'c', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      // Should detect exactly one cycle (A <-> B)
      expect(result.length).toBe(1);
      expect(result[0].nodeIds).toContain('a');
      expect(result[0].nodeIds).toContain('b');
    });

    it('should return cycles sorted by length (shortest first)', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['d', 'c'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['a'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: ['a'], importedBy: [], lines: 10, preview: '' },
        { id: 'd', label: 'D', path: 'd.ts', imports: ['a'], importedBy: [], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->a', source: 'b', target: 'a', type: 'IMPORTS' },
        { id: 'c->a', source: 'c', target: 'a', type: 'IMPORTS' },
        { id: 'd->a', source: 'd', target: 'a', type: 'IMPORTS' },
      ];

      const result = detectCircularDependencies(nodes, edges);

      // First cycle should be the 2-node cycle (A-B)
      expect(result[0].nodeIds.length).toBe(2);
    });
  });

  describe('getCircularDependencyPaths', () => {
    it('should return the path for a simple cycle', () => {
      const nodes: GraphNodeType[] = [
        { id: 'a', label: 'A', path: 'a.ts', imports: ['b'], importedBy: ['c'], lines: 10, preview: '' },
        { id: 'b', label: 'B', path: 'b.ts', imports: ['c'], importedBy: ['a'], lines: 10, preview: '' },
        { id: 'c', label: 'C', path: 'c.ts', imports: ['a'], importedBy: ['b'], lines: 10, preview: '' },
      ];

      const edges: GraphEdgeType[] = [
        { id: 'a->b', source: 'a', target: 'b', type: 'IMPORTS' },
        { id: 'b->c', source: 'b', target: 'c', type: 'IMPORTS' },
        { id: 'c->a', source: 'c', target: 'a', type: 'IMPORTS' },
      ];

      const cycles = detectCircularDependencies(nodes, edges);
      const paths = getCircularDependencyPaths(cycles, edges);

      expect(paths.length).toBeGreaterThan(0);

      // The path should form a complete cycle
      const path = paths[0];
      expect(path.edges.length).toBe(3); // a->b, b->c, c->a (3 edges for complete cycle)
      expect(path.nodeOrder[0]).toBe(path.nodeOrder[path.nodeOrder.length - 1]); // First and last nodes should be same
    });

    it('should return empty paths for empty cycles', () => {
      const paths = getCircularDependencyPaths([], []);
      expect(paths).toEqual([]);
    });
  });
});
