import type { Observation } from './assistant.js';
import type { Detail } from './platform.js';
import type { KnowledgeIndex } from './knowledge.js';
import { impact, type Neighbors } from './traversal.js';
import { isLocalImport, looksLikeTest } from './reports/index.js';

export interface Inspection {
  duplicates: { line: number; path: string; otherLine: number; length: number }[];
  filesChecked: number;
  partial: boolean;
  issues: Observation[];
  cycle: string[];
  tests: string[];
  direct: number;
  reachable: number;
  truncated: boolean;
}
// Bounded exact windows after trimming line edges. Keep line numbers and
// compare the actual text so repeated boilerplate is easy to verify.
const windowSize = 6;
export function codeWindows(source: string) {
  const result = new Map<string, number>();
  let repeated: { line: number; otherLine: number } | undefined;
  const lines = source.split(/\r\n?|\n/, 3001);
  for (let i = 0; i + windowSize <= Math.min(lines.length, 3000); i++) {
    const group = lines.slice(i, i + windowSize);
    if (group.some((line) => line.length > 400)) continue;
    const text = group.map((line) => line.trim()).join('\n');
    if (text.length < 100 || group.filter((line) => line.trim().length >= 8).length < 4) continue;
    const first = result.get(text);
    if (first === undefined) result.set(text, i + 1);
    else if (!repeated && i + 1 - first >= windowSize) repeated = { line: first, otherLine: i + 1 };
  }
  return { result, repeated, partial: lines.length > 3000 };
}
export function inspect(index: KnowledgeIndex & Neighbors, path: string): Inspection {
  const detail = index.detail(path);
  const graph = impact(index, path);
  const issues: Observation[] = [];
  const seen = new Set<string>();
  for (const item of detail.imports) {
    const label = item.specifier
      .split(/[?#]/)[0]
      .replace(/[\x00-\x1F]/g, '')
      .slice(0, 150);
    if (!item.target && isLocalImport(detail.language, item.specifier))
      issues.push({ title: 'Unresolved import', detail: label, path, line: item.line });
    if (!item.target || item.typeOnly) continue;
    const key = JSON.stringify([item.specifier, item.target, item.loader]);
    if (detail.language !== 'Python' && seen.has(key))
      issues.push({
        title: 'Repeated module',
        detail: 'Check whether separate imports from ' + label + ' are needed.',
        path,
        line: item.line,
      });
    seen.add(key);
  }
  const source = index.readSource(path);
  const own = codeWindows(source);
  const paths = related(detail);
  const duplicates: Inspection['duplicates'] = [];
  if (own.repeated) duplicates.push({ path, ...own.repeated, length: windowSize });
  let filesChecked = 0,
    budget = 512 * 1024,
    partial = own.partial || !!detail.truncated || paths.size > 12;
  for (const other of Array.from(paths).slice(0, 12)) {
    if (duplicates.length >= 10) {
      partial = true;
      break;
    }
    if (index.detail(other).bytes > budget) {
      partial = true;
      continue;
    }
    let body: string;
    try {
      body = index.readSource(other);
    } catch {
      partial = true;
      continue;
    }
    filesChecked++;
    budget -= new TextEncoder().encode(body).byteLength;
    const candidate = codeWindows(body);
    if (candidate.partial) partial = true;
    for (const [text, line] of candidate.result) {
      const match = own.result.get(text);
      if (match) {
        duplicates.push({ path: other, line: match, otherLine: line, length: windowSize });
        break;
      }
    }
  }
  return {
    duplicates,
    filesChecked,
    partial,
    issues: issues.slice(0, 10),
    cycle: graph.cycle,
    tests: graph.affected
      .filter((row) => looksLikeTest(row.path))
      .slice(0, 10)
      .map((row) => row.path),
    direct: graph.affected.filter((row) => row.depth === 1).length,
    reachable: graph.affected.length,
    truncated: graph.truncated,
  };
}
function related(detail: Detail) {
  const paths = new Set<string>();
  for (const item of detail.imports) if (item.target) paths.add(item.target);
  for (const item of detail.dependents) paths.add(item.path);
  paths.delete(detail.path);
  return paths;
}
