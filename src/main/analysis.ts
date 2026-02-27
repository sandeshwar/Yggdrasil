import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { parse as babelParse } from '@babel/parser';
import { analyzeGoProject } from './go-parser.js';
import type { AnalysisResult, GraphEdgeType, GraphNodeType, NodeType } from '../shared/types.js';

const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.scss', '.sass', '.less', '.go']);
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'build', 'coverage', 'out', 'vendor']);

// ============= NODE TYPE DETECTION (BACKEND) =============
function detectNodeTypeFromPath(filePath: string): NodeType {
  const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase();
  const basename = filePath.split('/').pop()?.split('\\').pop() ?? '';
  const ext = path.extname(filePath).toLowerCase();

  // Test files
  if (
    normalizedPath.includes('__tests__/') ||
    normalizedPath.includes('/test/') ||
    normalizedPath.includes('/tests/') ||
    /\.test\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    /\.spec\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    /^test_/.test(basename) ||
    /^spec_/.test(basename)
  ) {
    return 'TEST';
  }

  // Style files
  if (['.css', '.scss', '.sass', '.less', '.styl', '.stylus'].includes(ext)) {
    return 'STYLE';
  }

  // Config files
  if (
    /\.config\.(js|ts|mjs|cjs|json)$/.test(normalizedPath) ||
    /\.(rc|rc\.js|rc\.ts|rc\.json)$/.test(basename) ||
    /^(tsconfig|jsconfig|vite|webpack|babel|eslint|prettier|tailwind|postcss)\./.test(basename) ||
    /^\.env/.test(basename)
  ) {
    return 'CONFIG';
  }

  // Type definition files
  if (
    /\.d\.ts$/.test(normalizedPath) ||
    /.*\.types\.(ts|tsx)$/.test(normalizedPath) ||
    /types\//.test(normalizedPath)
  ) {
    return 'TYPE';
  }

  // Components
  if (
    normalizedPath.includes('/components/') ||
    normalizedPath.includes('/views/') ||
    /\.component\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    /\.view\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    (/^[A-Z]/.test(basename) && ['.tsx', '.jsx'].includes(ext))
  ) {
    // But not hooks
    if (!/^use[A-Z]/.test(basename)) {
      return 'COMPONENT';
    }
  }

  // Hooks
  if (/^use[A-Z]/.test(basename) && normalizedPath.includes('/hooks/')) {
    return 'HOOK';
  }

  // Pages/Routes
  if (
    normalizedPath.includes('/pages/') ||
    normalizedPath.includes('/routes/') ||
    normalizedPath.includes('/app/') && basename === 'page.tsx' ||
    /\.page\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    /\.route\.(ts|tsx|js|jsx)$/.test(normalizedPath)
  ) {
    return 'PAGE';
  }

  // Utilities
  if (
    normalizedPath.includes('/utils/') ||
    normalizedPath.includes('/lib/') ||
    normalizedPath.includes('/helpers/') ||
    normalizedPath.includes('/common/') ||
    /\.util\.(ts|tsx|js|jsx)$/.test(normalizedPath) ||
    /\.helper\.(ts|tsx|js|jsx)$/.test(normalizedPath)
  ) {
    return 'UTILITY';
  }

  return 'FILE';
}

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

  // Separate Go and non-Go files
  const goFiles: string[] = [];
  const otherFiles: string[] = [];
  for (const file of filesSet) {
    if (file.endsWith('.go')) {
      goFiles.push(file);
    } else {
      otherFiles.push(file);
    }
  }

  // Process Go files with Go parser
  let goResult: Awaited<ReturnType<typeof analyzeGoProject>> = { files: [], nodes: [], edges: [], errors: [] };
  if (goFiles.length > 0) {
    goResult = await analyzeGoProject(projectPath);
  }

  const nodes: GraphNodeType[] = [];
  const edges: GraphEdgeType[] = [];

  // Process non-Go files with existing parsers
  for (const file of otherFiles) {
    const fullPath = path.join(projectPath, file);
    const content = await fs.readFile(fullPath, 'utf8');
    const ext = path.extname(file);

    // Detect node type
    const nodeType = detectNodeTypeFromPath(file);

    // Only process JS/TS files for imports
    let rawImports: string[] = [];
    if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
      try {
        rawImports = ext === '.js' || ext === '.jsx' ? extractImportsJs(content) : extractImportsTs(content, file);
      } catch {
        rawImports = [];
      }
    }

    const resolvedImports = rawImports
      .map((imp) => resolveImport(file, imp, filesSet))
      .filter((value): value is string => Boolean(value));

    // Deduplicate imports
    const uniqueImports = Array.from(new Set(resolvedImports));

    const lines = content.split(/\r?\n/).length;
    const previewLines = content.split(/\r?\n/).slice(0, 20);

    nodes.push({
      id: file,
      label: path.basename(file),
      path: file,
      imports: uniqueImports,
      importedBy: [],
      lines,
      preview: previewLines.join('\n'),
      type: nodeType
    });

    for (const imp of uniqueImports) {
      edges.push({
        id: `${file}->${imp}`,
        source: file,
        target: imp,
        type: 'IMPORTS'
      });
    }
  }

  // Add Go parser results
  for (const goNode of goResult.nodes) {
    nodes.push({
      id: goNode.path,
      label: goNode.label,
      path: goNode.path,
      imports: goNode.imports,
      importedBy: [],
      lines: 0, // Go parser doesn't track lines yet
      preview: '',
      type: goNode.type
    });
  }

  for (const goEdge of goResult.edges) {
    edges.push({
      id: goEdge.id,
      source: goEdge.source,
      target: goEdge.target,
      type: 'IMPORTS'
    });
  }

  // Deduplicate edges by source->target
  const edgeSet = new Set<string>();
  const uniqueEdges = edges.filter((edge) => {
    const key = `${edge.source}|${edge.target}`;
    if (edgeSet.has(key)) {
      return false;
    }
    edgeSet.add(key);
    return true;
  });

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of uniqueEdges) {
    nodesById.get(edge.target)?.importedBy.push(edge.source);
  }

  // Calculate language stats
  const languageStats: Record<string, number> = {};
  for (const file of filesSet) {
    const ext = path.extname(file);
    const lang = ext === '.go' ? 'Go' :
                 ext === '.tsx' || ext === '.jsx' ? 'JSX' :
                 ext === '.ts' || ext === '.js' ? 'JavaScript' :
                 ext === '.css' || ext === '.scss' || ext === '.sass' ? 'CSS' : 'Other';
    languageStats[lang] = (languageStats[lang] ?? 0) + 1;
  }

  return {
    projectPath,
    nodes,
    edges: uniqueEdges,
    files: [...filesSet],
    projectName: path.basename(projectPath),
    languageStats
  };
}
