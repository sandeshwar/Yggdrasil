/**
 * Data Flow Analysis
 *
 * Tracks how data flows through the codebase:
 * - Where functions/types are defined
 * - Where they are used/consumed
 * - Impact analysis (what breaks if I change X?)
 * - Variable usage within files
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { parse as babelParse } from '@babel/parser';
import type { AnalysisResult, GraphNodeType } from '../../shared/types.js';

export interface DataFlowResult {
  source: DataFlowSource | null;
  consumers: DataFlowConsumer[];
  flowChain: DataFlowStep[];
  transformations: DataFlowTransformation[];
  impact: DataFlowImpact;
  variableUsage?: VariableUsage;
  crossFileFlow?: CrossFileFlow[];
  rankedFunctions?: Array<{ name: string; file: string; impactScore: number }>;
}

export interface DataFlowSource {
  file: string;
  type: 'FUNCTION_DEFINITION' | 'TYPE_DEFINITION' | 'VARIABLE_DEFINITION';
  line?: number;
}

export interface DataFlowConsumer {
  file: string;
  type: 'FUNCTION_CALL' | 'TYPE_REFERENCE' | 'VARIABLE_READ';
  line?: number;
}

export interface DataFlowStep {
  file: string;
  type: 'SOURCE' | 'CONSUMER' | 'TRANSFORMATION';
}

export interface DataFlowTransformation {
  file: string;
  from: string;
  to: string;
  description: string;
}

export interface DataFlowImpact {
  score: number;
  affectedFiles: string[];
  affectedFunctions: string[];
}

export interface VariableUsage {
  definition: { line: number; type: string };
  reads: Array<{ line: number; context: string }>;
  writes: Array<{ line: number; context: string }>;
}

export interface CrossFileFlow {
  sourceFile: string;
  sourceName: string;
  targetFiles: Array<{ file: string; usage: string }>;
}

// ============= SOURCE IDENTIFICATION =============

/**
 * Find where a function, type, or interface is defined
 */
async function findDefinition(
  analysisResult: AnalysisResult,
  identifier: string
): Promise<DataFlowSource | null> {
  for (const node of analysisResult.nodes) {
    const fullPath = path.join(analysisResult.projectPath, node.path);
    try {
      const content = await fs.readFile(fullPath, 'utf-8');
      const ext = path.extname(node.path);

      if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        // Check for function definition
        const functionSource = findFunctionDefinition(content, identifier, fullPath);
        if (functionSource) return functionSource;

        // Check for type/interface definition
        const typeSource = findTypeDefinition(content, identifier, fullPath);
        if (typeSource) return typeSource;
      }
    } catch {
      // Skip files that can't be read
    }
  }

  return null;
}

function findFunctionDefinition(content: string, identifier: string, filePath: string): DataFlowSource | null {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );

  let found: { line: number } | null = null;

  function visit(node: ts.Node): void {
    if (found) return;

    if (ts.isFunctionDeclaration(node) && node.name?.getText() === identifier) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      found = { line };
      return;
    }

    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) {
          if (decl.name.getText() === identifier) {
            const line = sourceFile.getLineAndCharacterOfPosition(decl.getStart()).line + 1;
            found = { line };
            return;
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return found ? { file: filePath, type: 'FUNCTION_DEFINITION', line: found.line } : null;
}

function findTypeDefinition(content: string, identifier: string, filePath: string): DataFlowSource | null {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );

  let found: { line: number } | null = null;

  function visit(node: ts.Node): void {
    if (found) return;

    if (ts.isTypeAliasDeclaration(node) && node.name.getText() === identifier) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      found = { line };
      return;
    }

    if (ts.isInterfaceDeclaration(node) && node.name.getText() === identifier) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      found = { line };
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return found ? { file: filePath, type: 'TYPE_DEFINITION', line: found.line } : null;
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

// ============= CONSUMER DETECTION =============

/**
 * Find all files that use a given identifier (function calls, type references)
 */
async function findConsumers(
  analysisResult: AnalysisResult,
  identifier: string
): Promise<DataFlowConsumer[]> {
  const consumers: DataFlowConsumer[] = [];
  const sourceFile = await findDefinition(analysisResult, identifier);

  if (!sourceFile) {
    return consumers;
  }

  for (const node of analysisResult.nodes) {
    // Skip the source file itself
    if (node.path === sourceFile.file) continue;

    const fullPath = path.join(analysisResult.projectPath, node.path);
    try {
      const content = await fs.readFile(fullPath, 'utf-8');
      const ext = path.extname(node.path);

      if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        const usages = findIdentifierUsages(content, identifier, fullPath);
        consumers.push(...usages);
      }
    } catch {
      // Skip files that can't be read
    }
  }

  return consumers;
}

function findIdentifierUsages(content: string, identifier: string, filePath: string): DataFlowConsumer[] {
  const usages: DataFlowConsumer[] = [];
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );

  function visit(node: ts.Node): void {
    // Check for function calls
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      if (ts.isIdentifier(expression) && expression.text === identifier) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        usages.push({ file: filePath, type: 'FUNCTION_CALL', line });
      }
    }

    // Check for type references
    if (ts.isTypeReferenceNode(node) && node.typeName.getText() === identifier) {
      const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      usages.push({ file: filePath, type: 'TYPE_REFERENCE', line });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return usages;
}

// ============= IMPACT ANALYSIS =============

/**
 * Calculate impact score for an identifier
 */
async function calculateImpact(
  analysisResult: AnalysisResult,
  identifier: string
): Promise<DataFlowImpact> {
  const source = await findDefinition(analysisResult, identifier);
  const consumers = await findConsumers(analysisResult, identifier);

  const score = consumers.length;
  const affectedFiles = [...new Set(consumers.map((c) => c.file))];
  const affectedFunctions = [...new Set(consumers.map((c) => `${c.file}:${c.line}`))];

  return {
    score,
    affectedFiles,
    affectedFunctions,
  };
}

/**
 * Rank all functions by their impact score
 */
async function calculateRankFunctionsByImpact(
  analysisResult: AnalysisResult
): Promise<{ rankedFunctions: Array<{ name: string; file: string; impactScore: number }> }> {
  const functionImpacts: Map<string, number> = new Map();

  // Count how many files import from each file
  for (const node of analysisResult.nodes) {
    for (const imp of node.imports) {
      const key = imp;
      functionImpacts.set(key, (functionImpacts.get(key) || 0) + 1);
    }
  }

  // Convert to array and sort
  const ranked = Array.from(functionImpacts.entries())
    .map(([file, score]) => {
      const name = path.basename(file, path.extname(file));
      return { name, file, impactScore: score };
    })
    .sort((a, b) => b.impactScore - a.impactScore);

  return { rankedFunctions: ranked };
}

// ============= VARIABLE TRACKING =============

/**
 * Track variable usage within a specific file
 */
async function trackVariableUsage(
  analysisResult: AnalysisResult,
  targetFile: string,
  variable: string
): Promise<VariableUsage> {
  const node = analysisResult.nodes.find(n => n.path === targetFile || n.path.endsWith(targetFile));
  if (!node) {
    return { definition: { line: 0, type: 'UNKNOWN' }, reads: [], writes: [] };
  }

  const fullPath = path.join(analysisResult.projectPath, node.path);
  try {
    const content = await fs.readFile(fullPath, 'utf-8');
    const sourceFile = ts.createSourceFile(
      fullPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(fullPath)
    );

    const definition: { line: number; type: string } = { line: 0, type: 'UNKNOWN' };
    const reads: Array<{ line: number; context: string }> = [];
    const writes: Array<{ line: number; context: string }> = [];

    function visit(node: ts.Node): void {
      // Variable declarations
      if (ts.isVariableDeclaration(node)) {
        if (node.name.getText() === variable) {
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const isConst = node.parent.parent.flags === 0; // rough check
          definition.line = line;
          definition.type = node.parent.flags === ts.NodeFlags.Const ? 'CONST_DECLARATION' : 'LET_DECLARATION';
        }
      }

      // Parameter declarations
      if (ts.isParameter(node) && node.name.getText() === variable) {
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        if (definition.line === 0) {
          definition.line = line;
          definition.type = 'PARAMETER';
        }
      }

      // Variable reads (identifier usage in expressions)
      if (ts.isIdentifier(node) && node.text === variable) {
        const parent = node.parent;
        const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        const context = parent?.getText().slice(0, 50) ?? '';

        // Determine if this is a read or write
        if (
          ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          parent.left === node
        ) {
          writes.push({ line, context });
        } else if (
          !ts.isVariableDeclaration(parent) &&
          !ts.isParameter(parent)
        ) {
          reads.push({ line, context });
        }
      }

      ts.forEachChild(node, visit);
    }

    visit(sourceFile);

    return { definition, reads, writes };
  } catch {
    return { definition: { line: 0, type: 'ERROR' }, reads: [], writes: [] };
  }
}

/**
 * Analyze cross-file data flow for a variable
 */
async function analyzeCrossFileFlow(
  analysisResult: AnalysisResult,
  targetFile: string,
  variable: string
): Promise<CrossFileFlow[]> {
  const flows: CrossFileFlow[] = [];

  // Find where the target file exports something that uses the variable
  const node = analysisResult.nodes.find(n => n.path === targetFile || n.path.endsWith(targetFile));
  if (!node) return flows;

  // Find files that import from this target
  for (const otherNode of analysisResult.nodes) {
    if (otherNode.imports.some(imp => imp === node.path || imp.endsWith(node.path))) {
      flows.push({
        sourceFile: targetFile,
        sourceName: variable,
        targetFiles: [{ file: otherNode.path, usage: 'IMPORT' }]
      });
    }
  }

  return flows;
}

/**
 * Track data transformations through the call chain
 */
async function trackTransformations(
  analysisResult: AnalysisResult,
  identifier: string,
  consumers: DataFlowConsumer[]
): Promise<DataFlowTransformation[]> {
  const transformations: DataFlowTransformation[] = [];

  // For each consumer, check if the identifier's return value is transformed
  for (const consumer of consumers) {
    const node = analysisResult.nodes.find(n => n.path === consumer.file);
    if (!node) continue;

    const fullPath = path.join(analysisResult.projectPath, node.path);
    try {
      const content = await fs.readFile(fullPath, 'utf-8');
      const sourceFile = ts.createSourceFile(
        fullPath,
        content,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(fullPath)
      );

      function visit(node: ts.Node): void {
        // Look for function calls that wrap our identifier
        if (ts.isCallExpression(node)) {
          const expression = node.expression;

          // Check if this is something like: formatDate(data).toUpperCase()
          if (ts.isCallExpression(expression)) {
            const innerExpr = expression.expression;
            if (ts.isIdentifier(innerExpr) && innerExpr.text === identifier) {
              const outerCall = expression.parent;
              if (ts.isPropertyAccessExpression(outerCall)) {
                const line = sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1;
                transformations.push({
                  file: fullPath,
                  from: identifier,
                  to: outerCall.name.getText(),
                  description: `Applies ${outerCall.name.getText()} transformation at line ${line}`
                });
              }
            }
          }
        }

        ts.forEachChild(node, visit);
      }

      visit(sourceFile);
    } catch {
      // Skip files that can't be read
    }
  }

  return transformations;
}

// ============= MAIN API =============

/**
 * Analyze data flow for a specific identifier (function, type, variable)
 * @param analysisResult The project analysis result
 * @param identifier The name to trace (e.g., function name, type name)
 * @param targetFile Optional file to analyze for variable tracking
 * @param variable Optional variable name to track within targetFile
 */
export async function analyzeDataFlow(
  analysisResult: AnalysisResult,
  identifier: string | null,
  targetFile?: string,
  variable?: string
): Promise<DataFlowResult> {
  // Handle variable tracking
  if (targetFile && variable) {
    const variableUsage = await trackVariableUsage(analysisResult, targetFile, variable);
    const crossFileFlow = await analyzeCrossFileFlow(analysisResult, targetFile, variable);
    return {
      source: null,
      consumers: [],
      flowChain: [],
      transformations: [],
      impact: { score: 0, affectedFiles: [], affectedFunctions: [] },
      variableUsage,
      crossFileFlow,
    };
  }

  // Handle ranking (no identifier provided)
  if (!identifier) {
    const ranked = await calculateRankFunctionsByImpact(analysisResult);
    return {
      source: null,
      consumers: [],
      flowChain: [],
      transformations: [],
      impact: { score: 0, affectedFiles: [], affectedFunctions: [] },
      rankedFunctions: ranked.rankedFunctions,
    };
  }

  const source = await findDefinition(analysisResult, identifier);
  const consumers = await findConsumers(analysisResult, identifier);
  const impact = await calculateImpact(analysisResult, identifier);

  // Build flow chain
  const flowChain: DataFlowStep[] = [];
  if (source) {
    flowChain.push({ file: source.file, type: 'SOURCE' });
  }
  for (const consumer of consumers) {
    if (!flowChain.some((s) => s.file === consumer.file)) {
      flowChain.push({ file: consumer.file, type: 'CONSUMER' });
    }
  }

  // Track transformations
  const transformations = await trackTransformations(analysisResult, identifier, consumers);

  // Generate cross-file flow for types
  let crossFileFlow: CrossFileFlow[] = [];
  if (source?.type === 'TYPE_DEFINITION' && source) {
    // Find where this type is imported
    const sourceNode = analysisResult.nodes.find(n => n.path === source.file || n.path.endsWith(source.file));
    if (sourceNode) {
      for (const node of analysisResult.nodes) {
        if (node.imports.some(imp => imp === sourceNode.path || imp.endsWith(sourceNode.path))) {
          crossFileFlow.push({
            sourceFile: source.file,
            sourceName: identifier,
            targetFiles: [{ file: node.path, usage: 'TYPE_REFERENCE' }]
          });
        }
      }
    }
  }

  return {
    source,
    consumers,
    flowChain,
    transformations,
    impact,
    crossFileFlow,
  };
}

/**
 * Rank all functions by their impact (how many things use them)
 * @param analysisResult The project analysis result
 */
export async function rankFunctionsByImpact(
  analysisResult: AnalysisResult
): Promise<{ rankedFunctions: Array<{ name: string; file: string; impactScore: number }> }> {
  // Count how many files import from each file
  const functionImpacts: Map<string, number> = new Map();

  for (const node of analysisResult.nodes) {
    for (const imp of node.imports) {
      const key = imp;
      functionImpacts.set(key, (functionImpacts.get(key) || 0) + 1);
    }
  }

  // Convert to array and sort
  const ranked = Array.from(functionImpacts.entries())
    .map(([file, score]) => {
      const name = path.basename(file, path.extname(file));
      return { name, file, impactScore: score };
    })
    .sort((a, b) => b.impactScore - a.impactScore);

  return { rankedFunctions: ranked };
}
