import type { KnowledgeIndex } from './knowledge.js';
import type { Detail } from './platform.js';
import { isDataflowQuery } from './dataflow/validate.js';
import { analyze } from './dataflow/analyze.js';
export { isDataflowQuery };

export type DataflowQuery = { type: 'dataflow'; path: string; line?: number };
export type Position = { path: string; line: number; column: number };
export type ValueNode = Position & {
  id: number;
  kind:
    | 'parameter'
    | 'binding'
    | 'literal'
    | 'input'
    | 'operation'
    | 'call'
    | 'external'
    | 'return'
    | 'write'
    | 'output'
    | 'render'
    | 'branch';
  label: string;
  owner: string;
};
export type ValueEdge = Position & {
  from: number;
  to: number;
  kind:
    | 'initialize'
    | 'argument'
    | 'result'
    | 'read'
    | 'compute'
    | 'return'
    | 'write'
    | 'external'
    | 'display'
    | 'test'
    | 'default'
    | 'throw';
  /** The exact call site allows argument and result traversal to be paired. */
  site?: number;
  /** Static field access through an object, array or destructured binding. */
  field?:
    | { action: 'put' | 'take'; key: string }
    | { action: 'spread' }
    | { action: 'putFrom'; minimum: number }
    | { action: 'exclude'; keys: string[] }
    | { action: 'slice'; start: number };
};
export type DataflowResult = {
  version: 1;
  nodes: ValueNode[];
  edges: ValueEdge[];
  root?: number;
  files: string[];
  truncated: boolean;
  notice?: string;
};

const script = (file: Detail) =>
  ['TypeScript', 'JavaScript'].includes(file.language) && !/[.]d[.][cm]?ts$/i.test(file.path);
const MAX_FILES = 18;
const MAX_BYTES = 524288;
const MAX_HOPS = 3;

export function dataflow(index: KnowledgeIndex, q: DataflowQuery): DataflowResult {
  if (!isDataflowQuery(q)) throw new Error('Invalid data flow query.');
  const result: DataflowResult = { version: 1, nodes: [], edges: [], files: [], truncated: false };
  const main = index.detail(q.path);
  if (!script(main)) {
    result.notice =
      'Choose a JavaScript or TypeScript implementation to trace values. Use the call or import tree to explore other languages.';
    return result;
  }
  // Breadth first, alternating callers and imports so high fan-out in one direction
  // doesn't hide every binding in the other. Only the index can nominate a path.
  const files = new Map<string, Detail>([[q.path, main]]);
  const sources = new Map<string, string>();
  const queue = [{ file: main, level: 0 }];
  let left = MAX_BYTES;
  for (const { file, level } of queue) {
    if (!script(file)) continue;
    if (file.truncated) result.truncated = true;
    if (file.bytes > left) {
      result.truncated = true;
      if (file === main) {
        result.notice = 'This file exceeds the 512 KiB data flow limit. Choose a smaller entry point.';
        return result;
      }
      continue;
    }
    // Keep stale snapshot errors visible to the user even for imported files.
    sources.set(file.path, index.readSource(file.path));
    left -= file.bytes;
    const out = file.imports.filter((dep) => dep.target && !dep.typeOnly);
    const into = file.dependents;
    outer: for (let i = 0; i < Math.max(out.length, into.length); i++) {
      for (const path of [out[i]?.target, into[i]?.path]) {
        if (!path || files.has(path)) continue;
        if (level === MAX_HOPS || files.size === MAX_FILES) {
          result.truncated = true;
          break outer;
        }
        const other = index.detail(path);
        files.set(path, other);
        queue.push({ file: other, level: level + 1 });
      }
    }
  }
  result.files = [...sources.keys()];
  try {
    analyze(files, sources, result);
  } catch {
    return {
      ...result,
      nodes: [],
      edges: [],
      truncated: true,
      notice: 'Could not analyze these files. Try a smaller entry point or inspect the source.',
    };
  }
  // Prefer a named value near the cursor. A read on the cursor line should
  // locate its declaration even if the binding originated on another line.
  const touched = new Set(
    result.edges.filter((e) => e.path === q.path && e.line === q.line).map((e) => e.from),
  );
  const linked = new Set(result.edges.flatMap((e) => [e.from, e.to]));
  let best = Infinity;
  for (const node of result.nodes) {
    if (node.path !== q.path) continue;
    const priority = [
      'binding',
      'parameter',
      'return',
      'call',
      'render',
      'write',
      'external',
      'operation',
      'input',
      'output',
      'branch',
      'literal',
    ].indexOf(node.kind);
    const distance = Math.abs(node.line - (q.line ?? 1));
    const score =
      (touched.has(node.id) ? Math.min(1, distance) : distance) * 30 +
      priority +
      (linked.has(node.id) ? 0 : 12);
    if (score < best) {
      result.root = node.id;
      best = score;
    }
  }
  if (result.root === undefined)
    result.notice ??=
      'No traceable values were found here. Choose a file with a binding, call or return statement.';
  return result;
}
