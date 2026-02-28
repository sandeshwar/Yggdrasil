// @ts-nocheck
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
import type { AnalysisResult, GraphNodeType } from '../../shared/types.js';

// ============= CONSTANTS =============

const SUPPORTED_TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'] as const;
const SOURCE_TYPE = {
  FUNCTION: 'FUNCTION_DEFINITION' as const,
  TYPE: 'TYPE_DEFINITION' as const,
  VARIABLE: 'VARIABLE_DEFINITION' as const,
} as const;

const CONSUMER_TYPE = {
  CALL: 'FUNCTION_CALL' as const,
  TYPE_REF: 'TYPE_REFERENCE' as const,
  VAR_READ: 'VARIABLE_READ' as const,
} as const;

const FLOW_STEP_TYPE = {
  SOURCE: 'SOURCE' as const,
  CONSUMER: 'CONSUMER' as const,
  TRANSFORMATION: 'TRANSFORMATION' as const,
} as const;

// ============= TYPE EXPORTS =============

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

// ============= HELPER FUNCTIONS =============

/** Check if a file extension is supported for TypeScript/JavaScript parsing */
function isTypeScriptFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_TS_EXTENSIONS.includes(ext as any);
}

/** Get the TypeScript ScriptKind for a file */
function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Create a TypeScript source file from content */
function createSourceFile(filePath: string, content: string): ts.SourceFile {
  return ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );
}

/** Get the 1-based line number of a node's position in a source file */
function getLineNumber(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

/** Safely read a file and return its content, or null on error */
async function safeReadFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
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
    if (!isTypeScriptFile(node.path)) continue;

    const fullPath = path.join(analysisResult.projectPath, node.path);
    const content = await safeReadFile(fullPath);
    if (!content) continue;

    // Check for function definition
    const functionSource = findFunctionDefinition(content, identifier, fullPath);
    if (functionSource) return functionSource;

    // Check for type/interface definition
    const typeSource = findTypeDefinition(content, identifier, fullPath);
    if (typeSource) return typeSource;
  }

  return null;
}

function findFunctionDefinition(content: string, identifier: string, filePath: string): DataFlowSource | null {
  const sourceFile = createSourceFile(filePath, content);
  let found: { line: number } | null = null;

  function visit(node: ts.Node): void {
    if (found) return;

    // Named function declaration
    if (ts.isFunctionDeclaration(node) && node.name?.getText() === identifier) {
      found = { line: getLineNumber(sourceFile, node.getStart()) };
      return;
    }

    // Variable with function value (arrow function or function expression)
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
          decl.name.getText() === identifier
        ) {
          found = { line: getLineNumber(sourceFile, decl.getStart()) };
          return;
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return found ? { file: filePath, type: SOURCE_TYPE.FUNCTION, line: found.line } : null;
}

function findTypeDefinition(content: string, identifier: string, filePath: string): DataFlowSource | null {
  const sourceFile = createSourceFile(filePath, content);
  let found: { line: number } | null = null;

  function visit(node: ts.Node): void {
    if (found) return;

    // Type alias declaration
    if (ts.isTypeAliasDeclaration(node) && node.name.getText() === identifier) {
      found = { line: getLineNumber(sourceFile, node.getStart()) };
      return;
    }

    // Interface declaration
    if (ts.isInterfaceDeclaration(node) && node.name.getText() === identifier) {
      found = { line: getLineNumber(sourceFile, node.getStart()) };
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return found ? { file: filePath, type: SOURCE_TYPE.TYPE, line: found.line } : null;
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
  const source = await findDefinition(analysisResult, identifier);

  if (!source) return consumers;

  for (const node of analysisResult.nodes) {
    // Skip the source file itself
    if (node.path === source.file) continue;
    if (!isTypeScriptFile(node.path)) continue;

    const fullPath = path.join(analysisResult.projectPath, node.path);
    const content = await safeReadFile(fullPath);
    if (!content) continue;

    const usages = findIdentifierUsages(content, identifier, fullPath);
    consumers.push(...usages);
  }

  return consumers;
}

function findIdentifierUsages(content: string, identifier: string, filePath: string): DataFlowConsumer[] {
  const usages: DataFlowConsumer[] = [];
  const sourceFile = createSourceFile(filePath, content);

  function visit(node: ts.Node): void {
    // Check for function calls
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      if (ts.isIdentifier(expression) && expression.text === identifier) {
        usages.push({
          file: filePath,
          type: CONSUMER_TYPE.CALL,
          line: getLineNumber(sourceFile, node.getStart())
        });
      }
    }

    // Check for type references
    if (ts.isTypeReferenceNode(node) && node.typeName.getText() === identifier) {
      usages.push({
        file: filePath,
        type: CONSUMER_TYPE.TYPE_REF,
        line: getLineNumber(sourceFile, node.getStart())
      });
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

  return { score, affectedFiles, affectedFunctions };
}

// ============= VARIABLE TRACKING =============

/** Track variable usage within a specific file */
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
  const content = await safeReadFile(fullPath);
  if (!content) {
    return { definition: { line: 0, type: 'ERROR' }, reads: [], writes: [] };
  }

  const sourceFile = createSourceFile(fullPath, content);
  const definition: { line: number; type: string } = { line: 0, type: 'UNKNOWN' };
  const reads: Array<{ line: number; context: string }> = [];
  const writes: Array<{ line: number; context: string }> = [];

  function visit(node: ts.Node): void {
    // Variable declarations
    if (ts.isVariableDeclaration(node) && node.name.getText() === variable) {
      definition.line = getLineNumber(sourceFile, node.getStart());
      definition.type = node.parent.flags === ts.NodeFlags.Const ? 'CONST_DECLARATION' : 'LET_DECLARATION';
    }

    // Parameter declarations
    if (ts.isParameter(node) && node.name.getText() === variable && definition.line === 0) {
      definition.line = getLineNumber(sourceFile, node.getStart());
      definition.type = 'PARAMETER';
    }

    // Variable reads/writes
    if (ts.isIdentifier(node) && node.text === variable) {
      const parent = node.parent;
      const line = getLineNumber(sourceFile, node.getStart());
      const context = parent?.getText().slice(0, 50) ?? '';

      // Determine if this is a read or write
      const isAssignment =
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.left === node;

      const isDeclaration = ts.isVariableDeclaration(parent) || ts.isParameter(parent);

      if (isAssignment) {
        writes.push({ line, context });
      } else if (!isDeclaration) {
        reads.push({ line, context });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { definition, reads, writes };
}

/** Analyze cross-file data flow for a type or variable */
function findCrossFileFlow(
  analysisResult: AnalysisResult,
  sourcePath: string,
  sourceName: string,
  usageType: string
): CrossFileFlow[] {
  const flows: CrossFileFlow[] = [];
  const sourceNode = analysisResult.nodes.find(n => n.path === sourcePath || n.path.endsWith(sourcePath));

  if (!sourceNode) return flows;

  for (const node of analysisResult.nodes) {
    if (node.imports.some(imp => imp === sourceNode.path || imp.endsWith(sourceNode.path))) {
      flows.push({
        sourceFile: sourcePath,
        sourceName,
        targetFiles: [{ file: node.path, usage: usageType }]
      });
    }
  }

  return flows;
}

/** Analyze cross-file data flow for a variable (deprecated - use findCrossFileFlow) */
async function analyzeCrossFileFlow(
  analysisResult: AnalysisResult,
  targetFile: string,
  variable: string
): Promise<CrossFileFlow[]> {
  return findCrossFileFlow(analysisResult, targetFile, variable, 'IMPORT');
}

/** Track data transformations through the call chain */
async function trackTransformations(
  analysisResult: AnalysisResult,
  identifier: string,
  consumers: DataFlowConsumer[]
): Promise<DataFlowTransformation[]> {
  const transformations: DataFlowTransformation[] = [];

  for (const consumer of consumers) {
    const node = analysisResult.nodes.find(n => n.path === consumer.file);
    if (!node) continue;

    const fullPath = path.join(analysisResult.projectPath, node.path);
    const content = await safeReadFile(fullPath);
    if (!content) continue;

    const sourceFile = createSourceFile(fullPath, content);

    function visit(node: ts.Node): void {
      // Look for chained method calls: formatDate(data).toUpperCase()
      if (ts.isCallExpression(node)) {
        const expression = node.expression;

        if (ts.isCallExpression(expression)) {
          const innerExpr = expression.expression;
          if (ts.isIdentifier(innerExpr) && innerExpr.text === identifier) {
            const outerCall = expression.parent;
            if (ts.isPropertyAccessExpression(outerCall)) {
              const line = getLineNumber(sourceFile, node.getStart());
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
  }

  return transformations;
}

// ============= MAIN API =============

/**
 * Analyze data flow for a specific identifier (function, type, variable)
 * @param analysisResult The project analysis result
 * @param identifier The name to trace (e.g., function name, type name), or null for ranking
 * @param targetFile Optional file to analyze for variable tracking
 * @param variable Optional variable name to track within targetFile
 */
export async function analyzeDataFlow(
  analysisResult: AnalysisResult,
  identifier: string | null,
  targetFile?: string,
  variable?: string
): Promise<DataFlowResult> {
  // Handle variable tracking mode
  if (targetFile && variable) {
    const variableUsage = await trackVariableUsage(analysisResult, targetFile, variable);
    const crossFileFlow = findCrossFileFlow(analysisResult, targetFile, variable, 'IMPORT');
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

  // Handle ranking mode (no identifier provided)
  if (!identifier) {
    const ranked = await rankFunctionsByImpact(analysisResult);
    return {
      source: null,
      consumers: [],
      flowChain: [],
      transformations: [],
      impact: { score: 0, affectedFiles: [], affectedFunctions: [] },
      rankedFunctions: ranked.rankedFunctions,
    };
  }

  // Handle identifier tracing mode
  const source = await findDefinition(analysisResult, identifier);
  const consumers = await findConsumers(analysisResult, identifier);
  const impact = await calculateImpact(analysisResult, identifier);
  const transformations = await trackTransformations(analysisResult, identifier, consumers);

  // Build flow chain
  const flowChain: DataFlowStep[] = [];
  if (source) {
    flowChain.push({ file: source.file, type: FLOW_STEP_TYPE.SOURCE });
  }
  for (const consumer of consumers) {
    if (!flowChain.some((s) => s.file === consumer.file)) {
      flowChain.push({ file: consumer.file, type: FLOW_STEP_TYPE.CONSUMER });
    }
  }

  // Generate cross-file flow for types
  const crossFileFlow =
    source?.type === SOURCE_TYPE.TYPE && source
      ? findCrossFileFlow(analysisResult, source.file, identifier, 'TYPE_REFERENCE')
      : [];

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
  const functionImpacts = new Map<string, number>();

  // Count how many files import from each file
  for (const node of analysisResult.nodes) {
    for (const imp of node.imports) {
      functionImpacts.set(imp, (functionImpacts.get(imp) ?? 0) + 1);
    }
  }

  // Convert to array and sort by impact score (descending)
  const ranked = Array.from(functionImpacts.entries())
    .map(([file, score]) => ({
      name: path.basename(file, path.extname(file)),
      file,
      impactScore: score,
    }))
    .sort((a, b) => b.impactScore - a.impactScore);

  return { rankedFunctions: ranked };
}
