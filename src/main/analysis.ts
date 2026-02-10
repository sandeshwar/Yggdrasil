import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { parse as babelParse } from '@babel/parser';
import type { AnalysisResult, GraphEdgeType, GraphNodeType } from '../shared/types.js';

const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'build']);

async function walk(dir: string, root = dir, files: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) {
        await walk(path.join(dir, entry.name), root, files);
      }
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    const ext = path.extname(fullPath);
    if (EXTENSIONS.has(ext)) {
      files.push(path.relative(root, fullPath));
    }
  }
  return files;
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function extractImportsTs(content: string, filePath: string): string[] {
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const imports: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return imports;
}

function extractImportsJs(content: string): string[] {
  const ast = babelParse(content, {
    sourceType: 'unambiguous',
    plugins: ['jsx', 'typescript']
  });
  const imports: string[] = [];
  for (const node of ast.program.body) {
    if (node.type === 'ImportDeclaration') {
      imports.push(node.source.value);
    }
    if ((node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration') && node.source) {
      imports.push(node.source.value);
    }
  }
  return imports;
}

function resolveImport(fromFile: string, imp: string, filesSet: Set<string>): string | null {
  if (!imp.startsWith('.')) {
    return null;
  }

  const fromDir = path.dirname(fromFile);
  const base = path.normalize(path.join(fromDir, imp));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
    path.join(base, 'index.jsx')
  ].map((item) => item.replaceAll('\\', '/'));

  return candidates.find((candidate) => filesSet.has(candidate)) ?? null;
}

export async function analyzeProject(projectPath: string): Promise<AnalysisResult> {
  const files = (await walk(projectPath)).sort();
  const filesSet = new Set(files.map((f) => f.replaceAll('\\', '/')));

  const nodes: GraphNodeType[] = [];
  const edges: GraphEdgeType[] = [];

  for (const file of filesSet) {
    const fullPath = path.join(projectPath, file);
    const content = await fs.readFile(fullPath, 'utf8');
    const ext = path.extname(file);

    let rawImports: string[] = [];
    try {
      rawImports = ext === '.js' || ext === '.jsx' ? extractImportsJs(content) : extractImportsTs(content, file);
    } catch {
      rawImports = [];
    }

    const resolvedImports = rawImports
      .map((imp) => resolveImport(file, imp, filesSet))
      .filter((value): value is string => Boolean(value));

    nodes.push({
      id: file,
      label: path.basename(file),
      path: file,
      imports: resolvedImports,
      importedBy: [],
      lines: content.split(/\r?\n/).length,
      preview: content.split(/\r?\n/).slice(0, 20).join('\n')
    });

    for (const imp of resolvedImports) {
      edges.push({
        id: `${file}->${imp}`,
        source: file,
        target: imp
      });
    }
  }

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of edges) {
    nodesById.get(edge.target)?.importedBy.push(edge.source);
  }

  return {
    projectPath,
    nodes,
    edges,
    files: [...filesSet]
  };
}
