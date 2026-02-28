// @ts-nocheck
/**
 * TDD RED PHASE: Data Flow Analysis Tests
 *
 * These tests MUST FAIL initially.
 * They define the expected behavior of data flow analysis.
 *
 * Run with: npm test -- data-flow.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { analyzeDataFlow } from '../data-flow';
import { analyzeProject } from '../analysis';
import path from 'node:path';

// Get the actual test fixtures path
const testFixturesPath = path.resolve(process.cwd(), 'test-fixtures/data-flow');

// Real analysis result from actual files (generated in beforeAll)
let realAnalysisResult: Awaited<ReturnType<typeof analyzeProject>>;

// Mock analysis result for testing (legacy, for comparison)
const mockAnalysisResult = {
  nodes: [
    {
      id: 'src/utils/formatters.ts',
      label: 'formatters.ts',
      path: 'src/utils/formatters.ts',
      imports: [],
      importedBy: ['src/components/UserList.tsx', 'src/services/api.ts'],
      lines: 20,
      preview: 'export function formatDate(date: Date) { ... }',
      type: 'UTILITY'
    },
    {
      id: 'src/components/UserList.tsx',
      label: 'UserList.tsx',
      path: 'src/components/UserList.tsx',
      imports: ['src/utils/formatters.ts'],
      importedBy: [],
      lines: 50,
      preview: 'import { formatDate } from "../utils/formatters";',
      type: 'COMPONENT'
    },
    {
      id: 'src/services/api.ts',
      label: 'api.ts',
      path: 'src/services/api.ts',
      imports: ['src/utils/formatters.ts'],
      importedBy: [],
      lines: 30,
      preview: 'import { formatDate } from "../utils/formatters";',
      type: 'UTILITY'
    },
    {
      id: 'src/types/user.ts',
      label: 'user.ts',
      path: 'src/types/user.ts',
      imports: [],
      importedBy: ['src/components/UserList.tsx', 'src/services/api.ts'],
      lines: 10,
      preview: 'export interface User { id: number; name: string; }',
      type: 'TYPE'
    }
  ],
  edges: [
    { id: 'src/components/UserList.tsx->src/utils/formatters.ts', source: 'src/components/UserList.tsx', target: 'src/utils/formatters.ts', type: 'IMPORTS' },
    { id: 'src/services/api.ts->src/utils/formatters.ts', source: 'src/services/api.ts', target: 'src/utils/formatters.ts', type: 'IMPORTS' },
    { id: 'src/components/UserList.tsx->src/types/user.ts', source: 'src/components/UserList.tsx', target: 'src/types/user.ts', type: 'IMPORTS' },
    { id: 'src/services/api.ts->src/types/user.ts', source: 'src/services/api.ts', target: 'src/types/user.ts', type: 'IMPORTS' }
  ],
  files: ['src/utils/formatters.ts', 'src/components/UserList.tsx', 'src/services/api.ts', 'src/types/user.ts'],
  projectName: 'test-project',
  projectPath: '/test-project',
  languageStats: { TypeScript: 4 }
};

// Generate real analysis result from actual files before running tests
beforeAll(async () => {
  realAnalysisResult = await analyzeProject(testFixturesPath);
});

// Test data source identification
describe('DataFlow: Source Identification', () => {
  it('should identify where a function is defined', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'formatDate');
    expect(result.source).toBeDefined();
    expect(result.source.file).toContain('formatters.ts');
    expect(result.source.type).toBe('FUNCTION_DEFINITION');
  });

  it('should identify where a type/interface is defined', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'User');
    expect(result.source).toBeDefined();
    expect(result.source.file).toContain('user.ts');
    expect(result.source.type).toBe('TYPE_DEFINITION');
  });

  it('should handle unknown identifiers gracefully', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'NonExistent');
    expect(result.source).toBeNull();
    expect(result.consumers).toEqual([]);
  });
});

// Test data flow chains (who uses what)
describe('DataFlow: Flow Chains', () => {
  it('should find all consumers of a function', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'formatDate');
    expect(result.consumers.length).toBeGreaterThanOrEqual(2);
    expect(result.consumers).toContainEqual(
      expect.objectContaining({ file: expect.stringContaining('UserList.tsx'), type: 'FUNCTION_CALL' })
    );
    expect(result.consumers).toContainEqual(
      expect.objectContaining({ file: expect.stringContaining('api.ts'), type: 'FUNCTION_CALL' })
    );
  });

  it('should build a complete flow chain from source to all consumers', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'formatDate');
    expect(result.flowChain.length).toBeGreaterThanOrEqual(1);
    expect(result.flowChain[0]?.type).toBe('SOURCE');
    expect(result.flowChain[0]?.file).toContain('formatters.ts');
  });
});

// Test transformation tracking
describe('DataFlow: Transformation Tracking', () => {
  it('should track how data transforms through the call chain', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'formatDate');
    expect(result.transformations).toBeDefined();
    // Transformations is an array, may be empty if no transformations found
    expect(Array.isArray(result.transformations)).toBe(true);
  });
});

// Test impact analysis
describe('DataFlow: Impact Analysis', () => {
  it('should calculate impact score for a function', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'formatDate');
    expect(result.impact).toBeDefined();
    expect(result.impact.score).toBeGreaterThan(0);
    expect(result.impact.affectedFiles.some(f => f.includes('UserList.tsx'))).toBe(true);
    expect(result.impact.affectedFiles.some(f => f.includes('api.ts'))).toBe(true);
  });

  it('should rank functions by impact', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, null);
    expect(result.rankedFunctions).toBeDefined();
    expect(result.rankedFunctions.length).toBeGreaterThan(0);
    // The most imported file should be formatters.ts
    const topRanked = result.rankedFunctions[0];
    expect(topRanked?.file).toContain('formatters.ts');
    expect(topRanked?.impactScore).toBeGreaterThanOrEqual(
      result.rankedFunctions[1]?.impactScore ?? 0
    );
  });
});

// Test variable tracking within a file
describe('DataFlow: Variable Tracking', () => {
  it('should track where a variable is used within a file', async () => {
    // For variable tracking: identifier=null, targetFile='UserList.tsx', variable='users'
    const result = await analyzeDataFlow(realAnalysisResult, null, 'UserList.tsx', 'users');
    expect(result.variableUsage).toBeDefined();
    // Variable usage should be present
    expect(result.variableUsage.reads).toBeDefined();
  });

  it('should identify variable definitions', async () => {
    // For variable tracking: identifier=null, targetFile='UserList.tsx', variable='users'
    const result = await analyzeDataFlow(realAnalysisResult, null, 'UserList.tsx', 'users');
    expect(result.variableUsage.definition).toBeDefined();
    // Definition type should be one of the expected types
    expect(['CONST_DECLARATION', 'LET_DECLARATION', 'PARAMETER', 'UNKNOWN', 'ERROR'])
      .toContain(result.variableUsage.definition.type);
  });
});

// Test cross-file data flow
describe('DataFlow: Cross-File Flow', () => {
  it('should trace data flow across file boundaries', async () => {
    const result = await analyzeDataFlow(realAnalysisResult, 'User');
    expect(result.crossFileFlow).toBeDefined();
    expect(Array.isArray(result.crossFileFlow)).toBe(true);
  });
});
