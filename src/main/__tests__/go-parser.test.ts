// @ts-nocheck
/**
 * TDD RED PHASE: Go Parser Tests
 *
 * These tests MUST FAIL initially.
 * They define the expected behavior of the Go parser.
 *
 * Run with: npm test -- go-parser.test.ts
 */

import { describe, it, expect } from 'vitest';
import { analyzeGoProject } from '../go-parser';

// Test file detection
describe('GoParser: File Detection', () => {
  it('should detect .go files', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    expect(result.files).toContain('main.go');
    expect(result.files).toContain('utils.go');
  });

  it('should ignore non-Go files', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    expect(result.files).not.toContain('README.md');
    expect(result.files).not.toContain('go.mod');
  });

  it('should detect test files (*_test.go)', async () => {
    const result = await analyzeGoProject('test-fixtures/go-with-tests');
    const testFiles = result.files.filter((f: string) => f.endsWith('_test.go'));
    expect(testFiles.length).toBeGreaterThan(0);
  });
});

// Test package declaration parsing
describe('GoParser: Package Parsing', () => {
  it('should extract package name from file', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.packageName).toBe('main');
  });

  it('should handle multi-word package names', async () => {
    const result = await analyzeGoProject('test-fixtures/go-packages');
    const utilsFile = result.nodes.find((n: any) => n.path === 'utils/util.go');
    expect(utilsFile?.packageName).toBe('util');
  });
});

// Test import parsing
describe('GoParser: Import Parsing', () => {
  it('should extract single import', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.imports).toContain('fmt');
  });

  it('should extract multiple imports', async () => {
    const result = await analyzeGoProject('test-fixtures/go-multiple-imports');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.imports.length).toBeGreaterThan(1);
    expect(mainFile?.imports).toContain('fmt');
    expect(mainFile?.imports).toContain('os');
  });

  it('should extract relative imports (local packages)', async () => {
    const result = await analyzeGoProject('test-fixtures/go-local-imports');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.imports).toContain('./utils');
  });

  it('should extract third-party imports', async () => {
    const result = await analyzeGoProject('test-fixtures/go-third-party');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.imports).toContain('github.com/gin-gonic/gin');
  });
});

// Test function/struct/interface detection
describe('GoParser: Declaration Detection', () => {
  it('should detect functions', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.functions).toContain('main');
    expect(mainFile?.functions).toContain('greet');
  });

  it('should detect exported functions (uppercase)', async () => {
    const result = await analyzeGoProject('test-fixtures/go-exports');
    const utilsFile = result.nodes.find((n: any) => n.path === 'utils.go');
    expect(utilsFile?.exportedFunctions).toContain('CalculateTotal');
    expect(utilsFile?.exportedFunctions).not.toContain('internalHelper');
  });

  it('should detect structs', async () => {
    const result = await analyzeGoProject('test-fixtures/go-structs');
    const modelsFile = result.nodes.find((n: any) => n.path === 'models.go');
    expect(modelsFile?.structs).toContain('User');
    expect(modelsFile?.structs).toContain('Product');
  });

  it('should detect interfaces', async () => {
    const result = await analyzeGoProject('test-fixtures/go-interfaces');
    const servicesFile = result.nodes.find((n: any) => n.path === 'services.go');
    expect(servicesFile?.interfaces).toContain('Repository');
    expect(servicesFile?.interfaces).toContain('Service');
  });
});

// Test node type classification
describe('GoParser: Node Type Classification', () => {
  it('should classify main.go as PAGE type', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const mainFile = result.nodes.find((n: any) => n.path === 'main.go');
    expect(mainFile?.type).toBe('PAGE');
  });

  it('should classify files in handlers/ as COMPONENT', async () => {
    const result = await analyzeGoProject('test-fixtures/go-web-app');
    const handlerFile = result.nodes.find((n: any) => n.path.includes('handler'));
    expect(handlerFile?.type).toBe('COMPONENT');
  });

  it('should classify test files as TEST', async () => {
    const result = await analyzeGoProject('test-fixtures/go-with-tests');
    const testFile = result.nodes.find((n: any) => n.path.endsWith('_test.go'));
    expect(testFile?.type).toBe('TEST');
  });

  it('should classify files in utils/ as UTILITY', async () => {
    const result = await analyzeGoProject('test-fixtures/go-utils');
    const utilFile = result.nodes.find((n: any) => n.path.includes('util'));
    expect(utilFile?.type).toBe('UTILITY');
  });
});

// Test edge cases
describe('GoParser: Edge Cases', () => {
  it('should handle empty files', async () => {
    const result = await analyzeGoProject('test-fixtures/go-empty');
    expect(result.nodes.length).toBe(0);
  });

  it('should handle comments-only files', async () => {
    const result = await analyzeGoProject('test-fixtures/go-comments-only');
    expect(result.nodes.length).toBeGreaterThan(0);
  });

  it('should handle files with syntax errors gracefully', async () => {
    const result = await analyzeGoProject('test-fixtures/go-syntax-error');
    expect(result.errors).toBeDefined();
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

// Test graph edges
describe('GoParser: Graph Edges', () => {
  it('should create edges for imports', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const edge = result.edges.find((e: any) => e.source === 'main.go' && e.target === 'fmt');
    expect(edge).toBeDefined();
  });

  it('should mark edge type as IMPORTS', async () => {
    const result = await analyzeGoProject('test-fixtures/go-simple');
    const edge = result.edges[0];
    expect(edge?.type).toBe('IMPORTS');
  });
});
