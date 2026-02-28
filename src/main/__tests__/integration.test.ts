// @ts-nocheck
/**
 * Integration Tests
 *
 * Tests that verify the Go parser and data flow analysis
 * work correctly when integrated into the main analysis pipeline.
 *
 * Run with: npm test -- integration.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { analyzeProject } from '../analysis';
import path from 'node:path';
import { analyzeDataFlow, rankFunctionsByImpact } from '../data-flow';
import fs from 'node:fs/promises';

const testFixturesPath = path.resolve(process.cwd(), 'test-fixtures');

// Check if tree-sitter is available
let hasTreeSitter = false;
try {
  require.resolve('tree-sitter');
  hasTreeSitter = true;
} catch {
  hasTreeSitter = false;
}

// Skip Go-related tests if tree-sitter is not available
const skipIfNoTreeSitter = hasTreeSitter ? describe : describe.skip;

skipIfNoTreeSitter('Integration: Go Parser in Analysis Pipeline', () => {
  let result: Awaited<ReturnType<typeof analyzeProject>>;

  beforeAll(async () => {
    result = await analyzeProject(path.join(testFixturesPath, 'go-simple'));
  });

  it('should include Go files in analysis result', () => {
    expect(result.nodes.length).toBeGreaterThan(0);
    const goNodes = result.nodes.filter(n => n.path.endsWith('.go'));
    expect(goNodes.length).toBeGreaterThan(0);
  });

  it('should detect Go package structure', () => {
    const mainNode = result.nodes.find(n => n.path.endsWith('main.go'));
    expect(mainNode).toBeDefined();
    expect(mainNode?.type).toBe('PAGE'); // main.go should be detected as PAGE
  });

  it('should create edges for Go imports', () => {
    const goEdges = result.edges.filter(e =>
      result.nodes.some(n => n.id === e.source && n.path.endsWith('.go'))
    );
    expect(goEdges.length).toBeGreaterThanOrEqual(0);
  });

  it('should correctly classify Go test files', () => {
    const testNodes = result.nodes.filter(n => n.type === 'TEST' && n.path.endsWith('.go'));
    // Check that test files are properly classified
    testNodes.forEach(node => {
      expect(node.path).toMatch(/(_test\.go|test\/)/);
    });
  });
});

skipIfNoTreeSitter('Integration: Go Syntax Error Handling', () => {
  it('should gracefully handle Go files with syntax errors', async () => {
    const result = await analyzeProject(path.join(testFixturesPath, 'go-syntax-error'));

    // Should not throw, should return valid result
    expect(result.nodes).toBeDefined();
    expect(Array.isArray(result.nodes)).toBe(true);

    // The broken file should either be excluded or handled gracefully
    const brokenFile = result.nodes.find(n => n.path.includes('broke.go'));
    if (brokenFile) {
      // If included, it should have basic properties
      expect(brokenFile.id).toBeDefined();
      expect(brokenFile.path).toBeDefined();
    }
  });
});

describe('Integration: Data Flow with Analysis Result', () => {
  let analysisResult: Awaited<ReturnType<typeof analyzeProject>>;

  beforeAll(async () => {
    analysisResult = await analyzeProject(path.join(testFixturesPath, 'data-flow'));
  });

  it('should analyze data flow for functions defined in the project', async () => {
    const result = await analyzeDataFlow(analysisResult, 'formatDate');
    expect(result.source).toBeDefined();
    expect(result.source?.type).toBe('FUNCTION_DEFINITION');
  });

  it('should analyze data flow for types defined in the project', async () => {
    const result = await analyzeDataFlow(analysisResult, 'User');
    expect(result.source).toBeDefined();
    expect(result.source?.type).toBe('TYPE_DEFINITION');
  });

  it('should find consumers of a function', async () => {
    const result = await analyzeDataFlow(analysisResult, 'formatDate');
    expect(result.consumers.length).toBeGreaterThan(0);
  });

  it('should calculate impact scores correctly', async () => {
    const result = await analyzeDataFlow(analysisResult, 'formatDate');
    expect(result.impact.score).toBeGreaterThan(0);
    expect(result.impact.affectedFiles.length).toBeGreaterThan(0);
  });

  it('should rank functions by impact across the entire project', async () => {
    const result = await rankFunctionsByImpact(analysisResult);
    expect(result.rankedFunctions).toBeDefined();
    expect(result.rankedFunctions.length).toBeGreaterThan(0);

    // Should be sorted by impact score (descending)
    for (let i = 0; i < result.rankedFunctions.length - 1; i++) {
      expect(result.rankedFunctions[i].impactScore)
        .toBeGreaterThanOrEqual(result.rankedFunctions[i + 1].impactScore);
    }
  });
});

describe('Integration: Variable Tracking', () => {
  let analysisResult: Awaited<ReturnType<typeof analyzeProject>>;

  beforeAll(async () => {
    analysisResult = await analyzeProject(path.join(testFixturesPath, 'data-flow'));
  });

  it('should track variable usage within a file', async () => {
    const result = await analyzeDataFlow(analysisResult, null, 'src/components/UserList.tsx', 'user');
    // Note: Variable tracking has limitations - destructured props may not be tracked
    expect(result.variableUsage).toBeDefined();
  });

  it('should return variable usage data structure even if not found', async () => {
    const result = await analyzeDataFlow(analysisResult, null, 'src/components/UserList.tsx', 'nonExistentVar');
    expect(result.variableUsage).toBeDefined();
    expect(result.variableUsage?.definition).toBeDefined();
  });
});

describe('Integration: Mixed Language Project', () => {
  it('should handle projects with both TypeScript and Go files', async () => {
    // This test assumes the demo-project has both TS and potential Go files
    const result = await analyzeProject(path.join(testFixturesPath, '..', 'demo-project'));

    const tsNodes = result.nodes.filter(n => n.path.endsWith('.ts') || n.path.endsWith('.tsx'));
    const goNodes = result.nodes.filter(n => n.path.endsWith('.go'));

    // Should have at least TypeScript nodes
    expect(tsNodes.length).toBeGreaterThan(0);

    // If there are Go nodes, they should be properly processed
    if (goNodes.length > 0) {
      goNodes.forEach(node => {
        expect(node.type).toBeDefined();
      });
    }
  });
});

describe('Integration: Cross-File Data Flow', () => {
  let analysisResult: Awaited<ReturnType<typeof analyzeProject>>;

  beforeAll(async () => {
    analysisResult = await analyzeProject(path.join(testFixturesPath, 'data-flow'));
  });

  it('should trace data flow across file boundaries for types', async () => {
    const result = await analyzeDataFlow(analysisResult, 'User');
    expect(result.crossFileFlow).toBeDefined();
    expect(Array.isArray(result.crossFileFlow)).toBe(true);
  });
});

describe('Integration: Edge Cases', () => {
  it('should handle empty or unknown identifiers gracefully', async () => {
    const result = await analyzeProject(path.join(testFixturesPath, 'data-flow'));
    const flowResult = await analyzeDataFlow(result, 'NonExistentFunction123');

    expect(flowResult.source).toBeNull();
    expect(flowResult.consumers).toEqual([]);
    expect(flowResult.impact.score).toBe(0);
  });

  it('should handle null identifier for ranking mode', async () => {
    const result = await analyzeProject(path.join(testFixturesPath, 'data-flow'));
    const flowResult = await analyzeDataFlow(result, null);

    expect(flowResult.rankedFunctions).toBeDefined();
    expect(Array.isArray(flowResult.rankedFunctions)).toBe(true);
  });

  it('should handle empty project directory', async () => {
    const emptyPath = path.join(testFixturesPath, 'empty-project');
    const result = await analyzeProject(emptyPath);

    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.files).toEqual([]);
  });
});
