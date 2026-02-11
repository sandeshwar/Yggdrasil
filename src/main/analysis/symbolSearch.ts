import type { GraphNodeType } from '../../shared/types.js';

/**
 * Symbol information for code search
 */
export interface CodeSymbol {
  id: string;
  name: string;
  type: 'function' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'variable';
  filePath: string;
  line: number;
  column: number;
  parent?: string; // Parent class/interface/module
  exported: boolean;
  signature?: string;
  documentation?: string;
}

/**
 * Search result with relevance score
 */
export interface SearchResult {
  symbol: CodeSymbol;
  score: number;
  matches: MatchRange[];
}

export interface MatchRange {
  start: number;
  end: number;
  line: number;
}

/**
 * Symbol index for fast searching
 */
export class SymbolIndex {
  private symbols = new Map<string, CodeSymbol[]>();
  private symbolsByFile = new Map<string, CodeSymbol[]>();
  private symbolsByName = new Map<string, CodeSymbol[]>();

  /**
   * Index symbols from nodes
   */
  indexNodes(nodes: GraphNodeType[]): void {
    this.clear();

    for (const node of nodes) {
      const symbols = this.extractSymbolsFromNode(node);
      this.symbolsByFile.set(node.path, symbols);

      for (const symbol of symbols) {
        // Index by symbol name
        if (!this.symbolsByName.has(symbol.name)) {
          this.symbolsByName.set(symbol.name, []);
        }
        this.symbolsByName.get(symbol.name)!.push(symbol);

        // Index by qualified name (path.symbol)
        const qualifiedId = `${node.path}:${symbol.id}`;
        if (!this.symbols.has(qualifiedId)) {
          this.symbols.set(qualifiedId, []);
        }
        this.symbols.get(qualifiedId)!.push(symbol);
      }
    }
  }

  /**
   * Extract symbols from a graph node
   */
  private extractSymbolsFromNode(node: GraphNodeType): CodeSymbol[] {
    const symbols: CodeSymbol[] = [];

    // Parse the file content to extract symbols
    // This is a simplified version - real implementation would use tree-sitter or TypeScript compiler API
    const content = node.preview || '';

    // Helper to extract symbols using a regex pattern
    const extractWithRegex = (
      pattern: RegExp,
      type: CodeSymbol['type'],
      idPrefix: string,
      isExported: (match: RegExpMatchArray) => boolean
    ): void => {
      // Reset regex lastIndex for global regex
      pattern.lastIndex = 0;
      let match;

      while ((match = pattern.exec(content)) !== null) {
        const name = match[1];
        const startPos = match.index;
        const line = content.substring(0, startPos).split('\n').length;
        const lastNewlineIndex = content.lastIndexOf('\n', startPos - 1);
        const column = startPos - (lastNewlineIndex === -1 ? 0 : lastNewlineIndex + 1);

        symbols.push({
          id: `${idPrefix}-${name}`,
          name,
          type,
          filePath: node.path,
          line,
          column,
          exported: isExported(match)
        });
      }
    };

    // Extract function definitions
    extractWithRegex(
      /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g,
      'function',
      'func',
      (m) => m[0]?.startsWith('export') ?? false
    );

    // Extract class definitions
    extractWithRegex(
      /(?:export\s+)?(?:abstract\s+)?class\s+(\w+)/g,
      'class',
      'class',
      (m) => m[0]?.includes('export') ?? false
    );

    // Extract interface definitions
    extractWithRegex(
      /(?:export\s+)?interface\s+(\w+)/g,
      'interface',
      'interface',
      () => true // interfaces are always exported in TypeScript
    );

    // Extract type definitions
    extractWithRegex(
      /(?:export\s+)?type\s+(\w+)\s*=/g,
      'type',
      'type',
      (m) => m[0]?.includes('export') ?? false
    );

    // Extract enum definitions
    extractWithRegex(
      /(?:export\s+)?enum\s+(\w+)/g,
      'enum',
      'enum',
      () => true // enums are always exported in TypeScript
    );

    return symbols;
  }

  /**
   * Search for symbols by name (fuzzy matching)
   */
  search(query: string, options: {
    types?: CodeSymbol['type'][];
    exportedOnly?: boolean;
    limit?: number;
  } = {}): SearchResult[] {
    const results: SearchResult[] = [];
    const { types, exportedOnly, limit = 50 } = options;

    for (const [name, symbols] of this.symbolsByName) {
      // Check type filter
      if (types && !types.some(t => symbols.some(s => s.type === t))) {
        continue;
      }

      // Check exported filter
      if (exportedOnly && symbols.every(s => !s.exported)) {
        continue;
      }

      // Calculate relevance score
      const score = this.calculateRelevance(name, query);

      if (score > 0) {
        // Find best matching symbol
        const symbol = symbols[0]; // Take first match

        results.push({
          symbol,
          score,
          matches: [{
            start: 0,
            end: name.length,
            line: 1
          }]
        });
      }
    }

    // Sort by score descending
    results.sort((a, b) => b.score - a.score);

    return results.slice(0, limit);
  }

  /**
   * Calculate relevance score for fuzzy matching
   */
  private calculateRelevance(text: string, query: string): number {
    if (!query) return 1;

    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();

    // Exact match
    if (lowerText === lowerQuery) return 100;

    // Starts with query
    if (lowerText.startsWith(lowerQuery)) return 80;

    // Contains query
    if (lowerText.includes(lowerQuery)) return 60;

    // Fuzzy match (consecutive characters)
    let queryIndex = 0;
    let score = 0;
    for (const char of lowerText) {
      if (char === lowerQuery[queryIndex]) {
        score += 10;
        queryIndex++;
        if (queryIndex === lowerQuery.length) break;
      }
    }

    // Bonus for matching entire query
    if (queryIndex === lowerQuery.length) {
      score += 20;
    }

    return Math.min(100, score);
  }

  /**
   * Get symbols by file path
   */
  getSymbolsByFile(filePath: string): CodeSymbol[] {
    return this.symbolsByFile.get(filePath) || [];
  }

  /**
   * Get all symbols of a specific type
   */
  getSymbolsByType(type: CodeSymbol['type']): CodeSymbol[] {
    const results: CodeSymbol[] = [];

    for (const symbols of this.symbols.values()) {
      for (const symbol of symbols) {
        if (symbol.type === type) {
          results.push(symbol);
        }
      }
    }

    return results;
  }

  /**
   * Get exported symbols
   */
  getExportedSymbols(): CodeSymbol[] {
    const results: CodeSymbol[] = [];

    for (const symbols of this.symbols.values()) {
      for (const symbol of symbols) {
        if (symbol.exported) {
          results.push(symbol);
        }
      }
    }

    return results;
  }

  /**
   * Clear the index
   */
  clear(): void {
    this.symbols.clear();
    this.symbolsByFile.clear();
    this.symbolsByName.clear();
  }
}

/**
 * Creates a symbol index instance
 */
export function createSymbolIndex(): SymbolIndex {
  return new SymbolIndex();
}

/**
 * Perform a symbol-based search across the project
 */
export async function searchSymbols(
  nodes: GraphNodeType[],
  query: string,
  options: {
    types?: CodeSymbol['type'][];
    exportedOnly?: boolean;
    limit?: number;
  } = {}
): Promise<SearchResult[]> {
  const index = new SymbolIndex();
  index.indexNodes(nodes);
  return index.search(query, options);
}

/**
 * Find usages of a symbol across the project
 */
export function findSymbolUsages(
  nodes: GraphNodeType[],
  symbolName: string
): Array<{ filePath: string; line: number; context: string }> {
  const usages: Array<{ filePath: string; line: number; context: string }> = [];

  for (const node of nodes) {
    const lines = (node.preview || '').split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes(symbolName)) {
        usages.push({
          filePath: node.path,
          line: i + 1,
          context: line.trim()
        });
      }
    }
  }

  return usages;
}

/**
 * Find all references to a file
 */
export function findFileReferences(
  nodes: GraphNodeType[],
  filePath: string
): GraphNodeType[] {
  const references: GraphNodeType[] = [];

  // Extract the base name without extension for matching
  const baseName = filePath.replace(/\.(ts|js|tsx|jsx|vue|svelte)$/, '');

  for (const node of nodes) {
    if (!node.imports) continue;

    // Check if any import matches (by exact match or base name)
    const hasImport = node.imports.some((imp: string) => {
      return imp === filePath ||
             imp === baseName ||
             imp === filePath.replace(/.*[\\/]/, '') || // match filename only
             filePath.includes(imp); // partial match for paths
    });

    if (hasImport) {
      references.push(node);
    }
  }

  return references;
}
