import { describe, it, expect } from 'vitest';
import {
  buildCallGraph,
  findCallChains,
  detectRecursiveCalls,
  findOrphanedFunctions,
  CallNode,
  CallGraph
} from '@main/analysis/callGraph';

describe('Call Graph', () => {
  describe('buildCallGraph', () => {
    it('should build a call graph from function declarations', () => {
      const code = `
        function foo() {
          bar();
        }
        function bar() {
          baz();
        }
        function baz() {
          return 42;
        }
      `;

      const graph = buildCallGraph(code, 'test.js');

      expect(graph.nodes).toHaveLength(3);
      expect(graph.nodes.find(n => n.name === 'foo')).toBeDefined();
      expect(graph.nodes.find(n => n.name === 'bar')).toBeDefined();
      expect(graph.nodes.find(n => n.name === 'baz')).toBeDefined();

      // Check edges
      const fooNode = graph.nodes.find(n => n.name === 'foo')!;
      expect(fooNode.calls).toContain('bar');
    });

    it('should handle arrow functions', () => {
      const code = `
        const arrow = () => {
          helper();
        };
        function helper() {}
      `;

      const graph = buildCallGraph(code, 'test.js');

      expect(graph.nodes.find(n => n.name === 'arrow')).toBeDefined();
      expect(graph.nodes.find(n => n.name === 'helper')).toBeDefined();
    });

    it('should handle method calls', () => {
      const code = `
        class MyClass {
          methodA() {
            this.methodB();
          }
          methodB() {
            return;
          }
        }
      `;

      const graph = buildCallGraph(code, 'test.js');

      expect(graph.nodes.find(n => n.name === 'methodA')).toBeDefined();
      expect(graph.nodes.find(n => n.name === 'methodB')).toBeDefined();
    });
  });

  describe('findCallChains', () => {
    it('should find call chains between functions', () => {
      const graph: CallGraph = {
        edges: [],
        nodes: [
          { id: '1', name: 'entry', calls: ['process', 'cleanup'] },
          { id: '2', name: 'process', calls: ['validate', 'transform'] },
          { id: '3', name: 'validate', calls: [] },
          { id: '4', name: 'transform', calls: ['save'] },
          { id: '5', name: 'save', calls: [] },
          { id: '6', name: 'cleanup', calls: [] }
        ]
      };

      const chains = findCallChains(graph, 'entry');

      expect(chains.length).toBeGreaterThan(0);
      expect(chains.some(c => c.includes('entry') && c.includes('process') && c.includes('save'))).toBe(true);
    });
  });

  describe('detectRecursiveCalls', () => {
    it('should detect direct recursion', () => {
      const graph: CallGraph = {
        edges: [],
        nodes: [
          { id: '1', name: 'factorial', calls: ['factorial'] },
          { id: '2', name: 'other', calls: [] }
        ]
      };

      const recursive = detectRecursiveCalls(graph);

      expect(recursive).toHaveLength(1);
      expect(recursive[0].functionName).toBe('factorial');
      expect(recursive[0].type).toBe('direct');
    });

    it('should detect indirect recursion (mutual recursion)', () => {
      const graph: CallGraph = {
        edges: [],
        nodes: [
          { id: '1', name: 'isEven', calls: ['isOdd'] },
          { id: '2', name: 'isOdd', calls: ['isEven'] }
        ]
      };

      const recursive = detectRecursiveCalls(graph);

      expect(recursive).toHaveLength(2);
      expect(recursive[0].type).toBe('indirect');
    });
  });

  describe('findOrphanedFunctions', () => {
    it('should find functions that are never called', () => {
      const graph: CallGraph = {
        edges: [],
        nodes: [
          { id: '1', name: 'main', calls: ['helper'] },
          { id: '2', name: 'helper', calls: [] },
          { id: '3', name: 'unused', calls: [] },
          { id: '4', name: 'deadCode', calls: [] }
        ]
      };

      const entryPoints = ['main'];
      const orphans = findOrphanedFunctions(graph, entryPoints);

      expect(orphans).toHaveLength(2);
      expect(orphans.map(o => o.name)).toContain('unused');
      expect(orphans.map(o => o.name)).toContain('deadCode');
    });
  });
});
