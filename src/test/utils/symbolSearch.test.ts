import { describe, it, expect } from 'vitest';
import type { GraphNodeType } from '@shared/types';
import {
  SymbolIndex,
  createSymbolIndex,
  searchSymbols,
  findSymbolUsages,
  findFileReferences
} from '@main/analysis/symbolSearch';

describe('Symbol Search', () => {
  describe('SymbolIndex', () => {
    it('should create an index instance', () => {
      const index = createSymbolIndex();
      expect(index).toBeInstanceOf(SymbolIndex);
    });

    it('should index nodes and extract symbols', () => {
      const index = createSymbolIndex();
      const nodes: GraphNodeType[] = [
        {
          id: 'test',
          label: 'test.ts',
          path: 'test.ts',
          imports: [],
          importedBy: [],
          lines: 20,
          preview: `export function myFunction() {
  return 42;
}

export class MyClass {
  constructor() {}
}

interface MyInterface {
  method(): void;
}

type MyType = string;

enum MyEnum {
  A,
  B
}
`
        }
      ];

      index.indexNodes(nodes);

      const functions = index.getSymbolsByType('function');
      const classes = index.getSymbolsByType('class');
      const interfaces = index.getSymbolsByType('interface');
      const types = index.getSymbolsByType('type');
      const enums = index.getSymbolsByType('enum');

      expect(functions.length).toBeGreaterThan(0);
      expect(classes.length).toBeGreaterThan(0);
      expect(interfaces.length).toBeGreaterThan(0);
      expect(types.length).toBeGreaterThan(0);
      expect(enums.length).toBeGreaterThan(0);
    });

    it('should search symbols with relevance scoring', () => {
      const index = createSymbolIndex();
      const nodes: GraphNodeType[] = [
        {
          id: 'test',
          label: 'test.ts',
          path: 'test.ts',
          imports: [],
          importedBy: [],
          lines: 20,
          preview: 'function myFunction() {}\nfunction otherFunc() {}'
        }
      ];

      index.indexNodes(nodes);

      const results = index.search('myFunction');

      expect(results.length).toBeGreaterThan(0);
      expect(results[0].symbol.name).toBe('myFunction');
      expect(results[0].score).toBe(100); // Exact match
    });

    it('should filter by type', () => {
      const index = createSymbolIndex();
      const nodes: GraphNodeType[] = [
        {
          id: 'test',
          label: 'test.ts',
          path: 'test.ts',
          imports: [],
          importedBy: [],
          lines: 20,
          preview: 'function func1() {}\nclass Class1 {}'
        }
      ];

      index.indexNodes(nodes);

      const functions = index.search('func', { types: ['function'] });
      const classes = index.search('class', { types: ['class'] });

      expect(functions.length).toBeGreaterThan(0);
      expect(classes.length).toBeGreaterThan(0);
    });

    it('should filter exported symbols only', () => {
      const index = createSymbolIndex();
      const nodes: GraphNodeType[] = [
        {
          id: 'test',
          label: 'test.ts',
          path: 'test.ts',
          imports: [],
          importedBy: [],
          lines: 20,
          preview: 'export function exportedFunc() {}\nfunction internalFunc() {}'
        }
      ];

      index.indexNodes(nodes);

      const exported = index.search('func', { exportedOnly: true });
      const all = index.search('func');

      expect(exported.length).toBeLessThan(all.length);
    });

    it('should limit results', () => {
      const index = createSymbolIndex();
      const nodes: GraphNodeType[] = [
        {
          id: 'test',
          label: 'test.ts',
          path: 'test.ts',
          imports: [],
          importedBy: [],
          lines: 20,
          preview: 'function a() {}\nfunction b() {}\nfunction c() {}'
        }
      ];

      index.indexNodes(nodes);

      const results = index.search('', { limit: 2 });

      expect(results.length).toBeLessThanOrEqual(2);
    });
  });

  describe('findSymbolUsages', () => {
    it('should find all usages of a symbol', () => {
      const nodes: GraphNodeType[] = [
        {
          id: 'file1',
          label: 'file1.ts',
          path: 'file1.ts',
          imports: ['utils'],
          importedBy: [],
          lines: 5,
          preview: 'import { helper } from "./utils";\nhelper();\nconst helper2 = helper;'
        },
        {
          id: 'file2',
          label: 'file2.ts',
          path: 'file2.ts',
          imports: [],
          importedBy: ['file1'],
          lines: 3,
          preview: 'const helper = 1;'
        }
      ];

      const usages = findSymbolUsages(nodes, 'helper');

      expect(usages.length).toBeGreaterThan(0);
      expect(usages.some(u => u.filePath === 'file1.ts')).toBe(true);
    });
  });

  describe('findFileReferences', () => {
    it('should find all files that import a given file', () => {
      const nodes: GraphNodeType[] = [
        {
          id: 'a',
          label: 'a.ts',
          path: 'a.ts',
          imports: ['b', 'c'],
          importedBy: ['d'],
          lines: 1,
          preview: ''
        },
        {
          id: 'b',
          label: 'b.ts',
          path: 'b.ts',
          imports: ['c'],
          importedBy: ['a'],
          lines: 1,
          preview: ''
        },
        {
          id: 'c',
          label: 'c.ts',
          path: 'c.ts',
          imports: [],
          importedBy: ['a', 'b'],
          lines: 1,
          preview: ''
        },
        {
          id: 'd',
          label: 'd.ts',
          path: 'd.ts',
          imports: ['a'],
          importedBy: [],
          lines: 1,
          preview: ''
        }
      ];

      const refs = findFileReferences(nodes, 'c.ts');

      expect(refs.map(r => r.id)).toEqual(expect.arrayContaining(['a', 'b']));
    });
  });
});
