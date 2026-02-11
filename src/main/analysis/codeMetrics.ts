import type { CodeMetrics, CouplingMetrics } from '../../shared/types.js';

/**
 * Result of code health analysis
 */
export interface CodeMetricsResult {
  complexity: number;
  coupling: CouplingMetrics;
  maintainabilityIndex: number;
  linesOfCode: number;
  linesOfComments: number;
  volume: number;
  healthRating: 'excellent' | 'good' | 'fair' | 'poor';
  suggestions: string[];
}

/**
 * Counts the number of decision points in code for cyclomatic complexity calculation
 */
function countDecisionPoints(code: string): number {
  let count = 0;

  // Count if statements
  const ifMatches = code.match(/\bif\b/g);
  count += ifMatches?.length ?? 0;

  // Count else if (counted as separate if, don't double count)
  // No need to count else separately as it doesn't add complexity

  // Count switch cases (each case is a branch)
  const caseMatches = code.match(/\bcase\b/g);
  count += caseMatches?.length ?? 0;

  // Count ternary operators
  const ternaryMatches = code.match(/\?/g);
  count += ternaryMatches?.length ?? 0;

  // Count loops (for, while, do...while)
  const forMatches = code.match(/\b(for|while|do)\b/g);
  count += forMatches?.length ?? 0;

  // Count catch clauses
  const catchMatches = code.match(/\bcatch\b/g);
  count += catchMatches?.length ?? 0;

  // Count logical AND/OR operators within conditionals only
  // This is a simplified approach - count && and || that appear within parentheses
  const logicalInConditionals = code.match(/\([^)]*&&[^)]*\)/g);
  count += logicalInConditionals?.length ?? 0;

  const logicalInConditionalsOr = code.match(/\([^)]*\|\|[^)]*\)/g);
  count += logicalInConditionalsOr?.length ?? 0;

  return count;
}

/**
 * Calculates cyclomatic complexity of code
 * Uses McCabe's formula: M = E - N + 2P
 * Simplified to: M = number of decision points + 1
 */
export function calculateCyclomaticComplexity(code: string): number {
  // Remove comments and strings to avoid false positives
  const cleanedCode = code
    .replace(/\/\/.*$/gm, '') // Remove single-line comments
    .replace(/\/\*[\s\S]*?\*\//g, '') // Remove multi-line comments
    .replace(/(["'`])(?:(?!\1)[^\\]|\\.)*\1/g, ''); // Remove strings

  const decisionPoints = countDecisionPoints(cleanedCode);
  return Math.max(1, decisionPoints + 1); // At least 1 for the base path
}

/**
 * Calculates coupling metrics for a file
 */
export function calculateCouplingMetrics(
  filePath: string,
  imports: string[],
  exports: Set<string>,
  importedBy: Set<string> = new Set()
): CouplingMetrics {
  // Efferent coupling (Ce): number of modules this module depends on
  // Count all unique imports
  const efferent = new Set(imports);

  const Ce = efferent.size;

  // Afferent coupling (Ca): number of modules that depend on this module
  const Ca = importedBy.size;

  // Instability: I = Ce / (Ce + Ca)
  // 0 = completely stable (abstract), 1 = completely unstable (concrete)
  const instability = Ce + Ca === 0 ? 0.5 : Ce / (Ce + Ca);

  return {
    efferent: Ce,
    afferent: Ca,
    instability: Math.round(instability * 100) / 100
  };
}

/**
 * Calculates maintainability index (MI)
 * Based on Microsoft's MI formula but simplified
 * MI = MAX(0, (171 - 5.2 * ln(HV) - 0.23 * CC - 16.2 * ln(LOC) + 50 * sqrt(sqrt(2.46 * CM))))
 *
 * Simplified version:
 * MI = 100 - (complexity_penalty) + (comment_bonus)
 */
export function calculateMaintainabilityIndex(params: {
  linesOfCode: number;
  linesOfComments: number;
  cyclomaticComplexity: number;
  volume: number;
}): number {
  const { linesOfCode, linesOfComments, cyclomaticComplexity, volume } = params;

  // Avoid division by zero
  const effectiveLOC = Math.max(1, linesOfCode);

  // Calculate comment ratio (0-1)
  const commentRatio = Math.min(1, linesOfComments / effectiveLOC);

  // Complexity penalty: higher complexity = lower MI
  const complexityPenalty = Math.min(50, cyclomaticComplexity * 2);

  // Volume penalty: larger code is harder to maintain
  const volumePenalty = Math.min(30, Math.log10(volume + 1) * 10);

  // Comment bonus: well-commented code gets higher MI
  const commentBonus = commentRatio * 20;

  // Calculate MI
  let mi = 100 - complexityPenalty - volumePenalty + commentBonus;

  return Math.max(0, Math.min(100, Math.round(mi * 10) / 10));
}

/**
 * Counts lines of code (excluding comments and blank lines)
 */
export function countLinesOfCode(content: string): { code: number; comments: number } {
  const lines = content.split(/\r?\n/);
  let codeLines = 0;
  let commentLines = 0;
  let inMultilineComment = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Skip empty lines
    if (trimmed === '') continue;

    // Handle multiline comments
    if (inMultilineComment) {
      commentLines++;
      if (trimmed.includes('*/')) {
        inMultilineComment = false;
      }
      continue;
    }

    if (trimmed.startsWith('/*')) {
      commentLines++;
      if (!trimmed.includes('*/')) {
        inMultilineComment = true;
      }
      continue;
    }

    // Single-line comments
    if (trimmed.startsWith('//')) {
      commentLines++;
      continue;
    }

    // Code line
    codeLines++;
  }

  return { code: codeLines, comments: commentLines };
}

/**
 * Estimates code volume (Halstead volume approximation)
 * Volume = N * log2(n)
 * where N = total length, n = vocabulary size
 */
function calculateVolume(content: string): number {
  // Extract identifiers and operators (simplified)
  const tokens = content
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .match(/[a-zA-Z_]\w*|[{}[\]();,.:+\-*/=<>!&|%~^]/g);

  if (!tokens || tokens.length === 0) return 1;

  const uniqueTokens = new Set(tokens);
  const N = tokens.length;
  const n = uniqueTokens.size;

  // Volume = N * log2(n)
  return N * Math.log2(Math.max(2, n));
}

/**
 * Generates health rating based on metrics
 */
function calculateHealthRating(metrics: Omit<CodeMetricsResult, 'healthRating' | 'suggestions'>): 'excellent' | 'good' | 'fair' | 'poor' {
  const { complexity, maintainabilityIndex, coupling } = metrics;

  // Calculate overall score (0-100)
  let score = 0;

  // Complexity score (0-30) - lower is better
  if (complexity <= 5) score += 30;
  else if (complexity <= 10) score += 20;
  else if (complexity <= 15) score += 5;  // Reduced from 10
  else score += 0;

  // Maintainability score (0-40) - higher is better
  score += (maintainabilityIndex / 100) * 40;

  // Coupling score (0-30) - prefer moderate instability
  const instability = coupling.instability;
  if (instability >= 0.3 && instability <= 0.7) score += 30;
  else if (instability >= 0.2 && instability <= 0.8) score += 20;
  else score += 10;

  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 50) return 'fair';
  return 'poor';
}

/**
 * Generates suggestions based on metrics
 */
function generateSuggestions(metrics: Omit<CodeMetricsResult, 'healthRating' | 'suggestions'>): string[] {
  const suggestions: string[] = [];
  const { complexity, maintainabilityIndex, coupling, linesOfCode } = metrics;

  if (complexity > 20) {
    suggestions.push('Very high complexity. Consider breaking this into smaller functions.');
  } else if (complexity > 10) {
    suggestions.push('High complexity detected. Extract complex logic into separate functions.');
  }

  if (maintainabilityIndex < 40) {
    suggestions.push('Low maintainability. Add comments and reduce complexity.');
  } else if (maintainabilityIndex < 60) {
    suggestions.push('Moderate maintainability. Consider improving documentation.');
  }

  if (coupling.efferent > 10) {
    suggestions.push('High outgoing coupling. This module depends on many others.');
  }

  if (coupling.afferent > 10) {
    suggestions.push('High incoming coupling. Consider splitting this module.');
  }

  if (coupling.instability > 0.8) {
    suggestions.push('High instability (concrete module). Consider extracting abstractions.');
  } else if (coupling.instability < 0.2 && coupling.efferent > 0) {
    suggestions.push('Low instability (stable module). This is good for abstractions.');
  }

  if (linesOfCode > 500) {
    suggestions.push('Large file detected. Consider splitting into multiple modules.');
  }

  if (suggestions.length === 0) {
    suggestions.push('Code quality looks good!');
  }

  return suggestions;
}

/**
 * Analyzes code health for a file
 */
export function analyzeCodeHealth(
  filePath: string,
  content: string,
  imports: string[],
  importedBy: Set<string>
): CodeMetricsResult {
  // Count lines of code and comments
  const { code: linesOfCode, comments: linesOfComments } = countLinesOfCode(content);

  // Calculate cyclomatic complexity
  const complexity = calculateCyclomaticComplexity(content);

  // Calculate volume
  const volume = calculateVolume(content);

  // Calculate coupling
  const coupling = calculateCouplingMetrics(filePath, imports, new Set(), importedBy);

  // Calculate maintainability index
  const maintainabilityIndex = calculateMaintainabilityIndex({
    linesOfCode,
    linesOfComments,
    cyclomaticComplexity: complexity,
    volume
  });

  const baseMetrics = {
    complexity,
    coupling,
    maintainabilityIndex,
    linesOfCode,
    linesOfComments,
    volume
  };

  const healthRating = calculateHealthRating(baseMetrics);
  const suggestions = generateSuggestions(baseMetrics);

  return {
    ...baseMetrics,
    healthRating,
    suggestions
  };
}
