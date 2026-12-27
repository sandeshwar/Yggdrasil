import type { Detail } from './platform.js';
import { isKnowledgeQuery } from './knowledge/validate.js';
import { focused } from './knowledge/focus.js';
import { bindGo } from './knowledge/go.js';
import { bindPython } from './knowledge/python.js';
import { bindCalls, type ScriptBindings } from './knowledge/bind.js';

export { isKnowledgeQuery };

export type KnowledgeQuery = {
  type: 'knowledge';
  path: string;
  line?: number;
  depth?: number;
  direction?: 'in' | 'out';
  /** Include compiler-backed structural and reference evidence in JS/TS graphs. */
  semantic?: boolean;
  /** Disambiguate declarations starting on the same line. Only an ID in this file is valid. */
  symbol?: string;
};

export interface KnowledgeIndex {
  detail(path: string): Detail;
  readSource(path: string): string;
  cacheCompiler?(
    files: Map<string, Detail>,
    sources: Map<string, string>,
    compute: () => ScriptBindings | undefined,
  ): ScriptBindings | undefined;
}

export type Entity = {
  id: string;
  path: string;
  kind: 'file' | 'symbol';
  category: string;
  label: string;
  container?: string;
  line: number;
  endLine: number;
  callable?: boolean;
  signatureLines?: number[];
};

export type Relation = {
  from: string;
  to: string;
  kind:
    | 'defines'
    | 'imports'
    | 'calls'
    | 'renders'
    | 'constructs'
    | 'extends'
    | 'implements'
    | 'overrides'
    | 'contains'
    | 'types'
    | 'references'
    | 'writes';
  path: string;
  line: number;
  label: string;
  typeOnly?: boolean;
};

export type KnowledgeResult = {
  version: 1;
  mode: 'calls' | 'imports';
  root: string;
  nodes: Entity[];
  edges: Relation[];
  steps: { edge: number; depth: number; revisit?: 'cycle' | 'shared' }[];
  unresolved: { from: string; path: string; line: number; label: string }[];
  truncated: boolean;
  notice?: string;
  compiler?: {
    engine: 'TypeScript';
    version: string;
    files: number;
    cache: 'transient' | 'stored' | 'reused';
  };
};

const MAX_FILES = 24;
const SOURCE_BYTES = 1024 * 1024;
const MAX_NODES = 1800;
const MAX_EDGES = 4000;

const fileId = (path: string) => 'f:' + path;
const go = (file: Detail) => file.language === 'Go';
const python = (file: Detail) => file.language === 'Python' && !file.path.endsWith('.pyi');
const scriptFamily = (file: Detail) => ['JavaScript', 'TypeScript'].includes(file.language);
const script = (file: Detail) => scriptFamily(file) && !/\.d\.[cm]?ts$/i.test(file.path);

// Only traverse indexed paths, never a module name supplied by the compiler. Keep
// one immutable snapshot per request so a refresh cannot leave stale graph facts.
export function knowledge(index: KnowledgeIndex, q: KnowledgeQuery): KnowledgeResult {
  if (!isKnowledgeQuery(q)) throw new Error('Invalid knowledge query.');
  const depth = q.depth ?? 2;
  const incoming = q.direction === 'in';
  const start = index.detail(q.path);
  const semantic = q.semantic && scriptFamily(start);
  const supported = go(start) ? go : python(start) ? python : script;
  const result: KnowledgeResult = {
    version: 1,
    mode: supported(start) ? 'calls' : 'imports',
    root: fileId(q.path),
    nodes: [],
    edges: [],
    steps: [],
    unresolved: [],
    truncated: false,
  };
  const files = new Map<string, Detail>([[q.path, start]]);
  const queue = [{ file: start, level: 0 }];
  for (const { file, level } of queue) {
    if (file.truncated) result.truncated = true;
    // Include one additional layer so a barrel file can re-export a target.
    if (level >= depth + Number(result.mode === 'calls')) continue;
    const targets = incoming ? file.dependents.map((dep) => dep.path) : file.imports.map((dep) => dep.target);
    for (const path of targets) {
      if (!path || files.has(path)) continue;
      if (files.size === MAX_FILES) {
        result.truncated = true;
        break;
      }
      const other = index.detail(path);
      queue.push({ file: other, level: level + 1 });
      files.set(path, other);
    }
  }

  const sources = new Map<string, string>();
  let remaining = SOURCE_BYTES;
  for (const [path, file] of files) {
    result.nodes.push({
      id: fileId(path),
      kind: 'file',
      category: file.language,
      label: path.split('/').pop()!,
      path,
      line: 1,
      endLine: file.lines,
    });
    if (semantic ? !scriptFamily(file) : result.mode !== 'calls' || !supported(file)) continue;
    if (file.bytes > remaining) {
      result.truncated = true;
      continue;
    }
    // The desktop adapter checks fresh file stamps and rejects unreadable snapshots.
    sources.set(path, index.readSource(path));
    remaining -= file.bytes;
  }

  // Compiler identities take priority over syntactic facts from the language
  // plugins. Declarations without bodies (interfaces, types) are added below.
  const definitions = new Set<string>();
  const identity = (path: string, line: number, name: string) => JSON.stringify([path, line, name]);
  const define = (node: Entity) => {
    result.nodes.push(node);
    result.edges.push({
      kind: 'defines',
      from: fileId(node.path),
      to: node.id,
      path: node.path,
      line: node.line,
      label: node.label,
    });
    definitions.add(identity(node.path, node.line, node.label));
  };
  if (sources.size) {
    const parse = go(start) ? bindGo : python(start) ? bindPython : bindCalls;
    const compute = () => parse(files, sources, MAX_NODES - files.size, MAX_EDGES - MAX_NODES);
    let bound;
    if (semantic) {
      const analyze = () => bindCalls(files, sources, MAX_NODES - files.size, MAX_EDGES - MAX_NODES, true);
      const expanded = index.cacheCompiler ? index.cacheCompiler(files, sources, analyze) : analyze();
      if (expanded) {
        result.compiler = expanded.compiler;
        bound = expanded;
      } else {
        result.notice = 'Compiler relationships are unavailable. Showing the basic graph.';
        result.truncated = true;
        bound = compute();
      }
    } else bound = compute();
    if (bound) {
      for (const node of bound.nodes) define(node);
      result.edges.push(...bound.edges);
      result.unresolved = bound.unresolved;
      result.truncated ||= bound.truncated;
    } else {
      result.mode = 'imports';
      result.truncated = true;
      result.notice = 'Call analysis was unavailable for this source. Showing indexed imports.';
    }
  }

  for (const [path, file] of files) {
    for (const [i, s] of file.symbols.entries()) {
      if (definitions.has(identity(path, s.line, s.name))) continue;
      if (result.nodes.length >= MAX_NODES || result.edges.length >= MAX_EDGES) {
        result.truncated = true;
        break;
      }
      define({
        id: 's:' + i + ':' + path,
        kind: 'symbol',
        category: s.kind,
        label: s.name,
        path,
        line: s.line,
        endLine: s.line,
      });
    }
    for (const item of file.imports) {
      if (!item.target || !files.has(item.target)) continue;
      if (result.edges.length >= MAX_EDGES) {
        result.truncated = true;
        break;
      }
      result.edges.push({
        kind: 'imports',
        from: fileId(path),
        to: fileId(item.target),
        path,
        line: item.line,
        label: item.specifier,
        ...(item.typeOnly ? { typeOnly: true } : {}),
      });
    }
  }

  return focused(result, q);
}
