/**
 * TDD RED PHASE: Data Flow Analysis Tests
 *
 * These tests MUST FAIL initially.
 * They define the expected behavior of data flow analysis.
 *
 * Run with: npm test -- data-flow.test.ts
 */

import { describe, it, expect } from 'vitest';
import { analyzeDataFlow } from '../data-flow';

// Mock analysis result for testing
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

// Test data source identification
describe('DataFlow: Source Identification', () => {
  it('should identify where a function is defined', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'formatDate');
    expect(result.source).toBeDefined();
    expect(result.source.file).toBe('src/utils/formatters.ts');
    expect(result.source.type).toBe('FUNCTION_DEFINITION');
  });

  it('should identify where a type/interface is defined', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'User');
    expect(result.source).toBeDefined();
    expect(result.source.file).toBe('src/types/user.ts');
    expect(result.source.type).toBe('TYPE_DEFINITION');
  });

  it('should handle unknown identifiers gracefully', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'NonExistent');
    expect(result.source).toBeNull();
    expect(result.consumers).toEqual([]);
  });
});

// Test data flow chains (who uses what)
describe('DataFlow: Flow Chains', () => {
  it('should find all consumers of a function', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'formatDate');
    expect(result.consumers).toHaveLength(2);
    expect(result.consumers).toContainEqual(
      expect.objectContaining({ file: 'src/components/UserList.tsx', type: 'FUNCTION_CALL' })
    );
    expect(result.consumers).toContainEqual(
      expect.objectContaining({ file: 'src/services/api.ts', type: 'FUNCTION_CALL' })
    );
  });

  it('should build a complete flow chain from source to all consumers', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'formatDate');
    expect(result.flowChain).toEqual([
      { file: 'src/utils/formatters.ts', type: 'SOURCE' },
      { file: 'src/components/UserList.tsx', type: 'CONSUMER' },
      { file: 'src/services/api.ts', type: 'CONSUMER' }
    ]);
  });
});

// Test transformation tracking
describe('DataFlow: Transformation Tracking', () => {
  it('should track how data transforms through the call chain', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'formatDate');
    expect(result.transformations).toBeDefined();
    expect(result.transformations.length).toBeGreaterThan(0);
  });
});

// Test impact analysis
describe('DataFlow: Impact Analysis', () => {
  it('should calculate impact score for a function', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'formatDate');
    expect(result.impact).toBeDefined();
    expect(result.impact.score).toBeGreaterThan(0);
    expect(result.impact.affectedFiles).toContain('src/components/UserList.tsx');
    expect(result.impact.affectedFiles).toContain('src/services/api.ts');
  });

  it('should rank functions by impact', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, null);
    expect(result.rankedFunctions).toBeDefined();
    expect(result.rankedFunctions.length).toBeGreaterThan(0);
    expect(result.rankedFunctions[0].name).toBe('formatDate');
    expect(result.rankedFunctions[0].impactScore).toBeGreaterThanOrEqual(
      result.rankedFunctions[1]?.impactScore ?? 0
    );
  });
});

// Test variable tracking within a file
describe('DataFlow: Variable Tracking', () => {
  it('should track where a variable is used within a file', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'UserList.tsx', 'users');
    expect(result.variableUsage).toBeDefined();
    expect(result.variableUsage.reads.length).toBeGreaterThan(0);
  });

  it('should identify variable definitions', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'UserList.tsx', 'users');
    expect(result.variableUsage.definition).toBeDefined();
    expect(result.variableUsage.definition.type).toBe('CONST_DECLARATION');
  });
});

// Test cross-file data flow
describe('DataFlow: Cross-File Flow', () => {
  it('should trace data flow across file boundaries', async () => {
    const result = await analyzeDataFlow(mockAnalysisResult, 'User');
    expect(result.crossFileFlow).toBeDefined();
    expect(result.crossFileFlow.length).toBeGreaterThan(0);
  });
});
