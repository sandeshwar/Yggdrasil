// @ts-nocheck
/**
 * Go Project Parser using tree-sitter
 *
 * Parses Go projects to extract:
 * - Package declarations
 * - Imports (local and third-party)
 * - Functions, structs, interfaces
 * - Exported vs unexported declarations
 */

import Parser from 'tree-sitter';
import Go from 'tree-sitter-go';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface GoAnalysisResult {
  files: string[];
  nodes: GoNode[];
  edges: GoEdge[];
  errors: string[];
}

export interface GoNode {
  id: string;
  label: string;
  path: string;
  packageName: string;
  imports: string[];
  functions: string[];
  exportedFunctions: string[];
  structs: string[];
  interfaces: string[];
  type: NodeType;
}

export interface GoEdge {
  id: string;
  source: string;
  target: string;
  type: 'IMPORTS';
}

export type NodeType = 'COMPONENT' | 'PAGE' | 'UTILITY' | 'TEST' | 'FILE';

const EXTENSIONS = new Set(['.go']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'vendor', '.vscode', 'idea']);

// Initialize parser once
let parser: Parser.Parser | null = null;
function getParser(): Parser.Parser {
  if (!parser) {
    parser = new Parser();
    parser.setLanguage(Go);
  }
  return parser;
}

/**
 * Analyze a Go project directory
 * @param projectPath Path to the Go project
 * @returns Analysis result with nodes, edges, and metadata
 */
export async function analyzeGoProject(projectPath: string): Promise<GoAnalysisResult> {
  const errors: string[] = [];
  const files = await walkDir(path.join(projectPath), projectPath);
  const nodes: GoNode[] = [];
  const edges: GoEdge[] = [];

  for (const file of files) {
    const fullPath = path.join(projectPath, file);
    try {
      const content = await fs.readFile(fullPath, 'utf-8');

      // Check for empty file
      if (!content.trim()) {
        continue; // Skip empty files without creating a node
      }

      const parser = getParser();
      let tree;
      try {
        tree = parser.parse(content);
      } catch (parseErr) {
        errors.push(`Syntax error in ${file}: ${parseErr}`);
        continue;
      }

      // Check if tree has error nodes
      if (tree.rootNode.hasError) {
        errors.push(`Syntax error in ${file}`);
        continue;
      }

      const node = parseGoFile(content, file);
      if (node) {
        nodes.push(node);

        // Create edges for imports
        for (const imp of node.imports) {
          edges.push({
            id: `${file}->${imp}`,
            source: file,
            target: imp,
            type: 'IMPORTS',
          });
        }
      }
    } catch (err) {
      errors.push(`Error reading ${file}: ${err}`);
    }
  }

  return { files, nodes, edges, errors };
}

/**
 * Walk directory to find Go files
 */
async function walkDir(dir: string, root: string, files: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) {
        await walkDir(path.join(dir, entry.name), root, files);
      }
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    const ext = path.extname(fullPath);

    if (EXTENSIONS.has(ext)) {
      const relativePath = path.relative(root, fullPath).replaceAll('\\', '/');
      files.push(relativePath);
    }
  }

  return files;
}

/**
 * Detect node type from file path
 */
function detectNodeType(filePath: string): NodeType {
  const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase();
  const basename = filePath.split('/').pop() ?? '';

  // Test files
  if (basename.endsWith('_test.go') || normalizedPath.includes('/test/')) {
    return 'TEST';
  }

  // Main entry point
  if (basename === 'main.go') {
    return 'PAGE';
  }

  // Handlers/controllers
  if (normalizedPath.includes('handler') || normalizedPath.includes('controller')) {
    return 'COMPONENT';
  }

  // Utils/helpers
  if (normalizedPath.includes('/util') || normalizedPath.includes('/help') || normalizedPath.includes('/lib')) {
    return 'UTILITY';
  }

  return 'FILE';
}

/**
 * Parse a Go file and extract declarations
 * Assumes content is non-empty and valid
 */
function parseGoFile(content: string, filePath: string): GoNode | null {
  const parser = getParser();
  const tree = parser.parse(content);

  const packageName = extractPackageName(tree.rootNode);
  const imports = extractImports(tree.rootNode);
  const functions = extractFunctions(tree.rootNode);
  const structs = extractStructs(tree.rootNode);
  const interfaces = extractInterfaces(tree.rootNode);

  const exportedFunctions = functions.filter(isExported);

  return {
    id: filePath,
    label: path.basename(filePath),
    path: filePath,
    packageName,
    imports,
    functions,
    exportedFunctions,
    structs,
    interfaces,
    type: detectNodeType(filePath),
  };
}

/**
 * Extract package name from AST
 */
function extractPackageName(rootNode: Parser.SyntaxNode): string {
  const packageNode = rootNode.children.find(
    (child) => child.type === 'package_clause'
  );

  if (!packageNode) return 'unknown';

  const nameNode = packageNode.children.find((child) => child.type === 'package_identifier');
  return nameNode?.text || 'unknown';
}

/**
 * Extract imports from AST
 */
function extractImports(rootNode: Parser.SyntaxNode): string[] {
  const imports: string[] = [];

  const importSpec = (node: Parser.SyntaxNode) => {
    if (node.type === 'import_spec') {
      const pathNode = node.children.find((child) =>
        child.type === 'interpreted_string_literal' ||
        child.type === 'raw_string_literal'
      );
      if (pathNode) {
        // Remove quotes from import path
        imports.push(pathNode.text.replace(/["`]/g, ''));
      }
    }
    // Handle grouped imports
    if (node.type === 'import_declaration') {
      for (const child of node.children) {
        importSpec(child);
      }
    }
  };

  for (const child of rootNode.children) {
    if (child.type === 'import_declaration' || child.type === 'import_spec_list') {
      for (const subChild of child.children) {
        importSpec(subChild);
      }
    }
  }

  return imports;
}

/**
 * Extract function names from AST
 */
function extractFunctions(rootNode: Parser.SyntaxNode): string[] {
  const functions: string[] = [];

  const findFunctions = (node: Parser.SyntaxNode) => {
    if (node.type === 'function_declaration') {
      const nameNode = node.children.find((child) => child.type === 'identifier');
      if (nameNode) {
        functions.push(nameNode.text);
      }
      return;
    }

    for (const child of node.children) {
      findFunctions(child);
    }
  };

  findFunctions(rootNode);
  return functions;
}

/**
 * Extract struct names from AST
 */
function extractStructs(rootNode: Parser.SyntaxNode): string[] {
  const structs: string[] = [];

  const findStructs = (node: Parser.SyntaxNode) => {
    if (node.type === 'type_declaration') {
      const typeSpec = node.children.find((child) => child.type === 'type_spec');
      if (typeSpec) {
        const nameNode = typeSpec.children.find((child) => child.type === 'type_identifier');
        const typeNode = typeSpec.children.find((child) => child.type === 'struct_type');

        if (nameNode && typeNode) {
          structs.push(nameNode.text);
        }
      }
      return;
    }

    for (const child of node.children) {
      findStructs(child);
    }
  };

  findStructs(rootNode);
  return structs;
}

/**
 * Extract interface names from AST
 */
function extractInterfaces(rootNode: Parser.SyntaxNode): string[] {
  const interfaces: string[] = [];

  const findInterfaces = (node: Parser.SyntaxNode) => {
    if (node.type === 'type_declaration') {
      const typeSpec = node.children.find((child) => child.type === 'type_spec');
      if (typeSpec) {
        const nameNode = typeSpec.children.find((child) => child.type === 'type_identifier');
        const typeNode = typeSpec.children.find((child) => child.type === 'interface_type');

        if (nameNode && typeNode) {
          interfaces.push(nameNode.text);
        }
      }
      return;
    }

    for (const child of node.children) {
      findInterfaces(child);
    }
  };

  findInterfaces(rootNode);
  return interfaces;
}

/**
 * Check if a name is exported (starts with uppercase)
 */
function isExported(name: string): boolean {
  return /^[A-Z]/.test(name);
}
