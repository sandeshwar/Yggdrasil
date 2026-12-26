import type { Graph } from './platform.js';

type Member = { path: string; language: string; count?: number };
type Link = { from: string; to: string; weight?: number };

function compare(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Collapse a subtree at its immediate children. Each resolved import contributes
 * at exactly one level, the lowest directory where its two ends diverge.
 * The desktop index streams groups from SQL. Browser callers may pass raw rows.
 */
export function buildArchitecture(
  dir: string,
  limit: number,
  files: Iterable<Member>,
  edges: Iterable<Link>,
): Graph {
  const max = Number.isSafeInteger(limit) ? Math.min(500, Math.max(limit, 0)) : 0;
  const prefix = dir ? dir + '/' : '';
  function child(file: string) {
    if (!file.startsWith(prefix) || file.length <= prefix.length) return;
    const slash = file.indexOf('/', prefix.length);
    return slash < 0 ? file : file.slice(0, slash);
  }
  const groups = new Map<string, { path: string; language: string; count: number; degree: number }>();
  for (const file of files) {
    const path = child(file.path);
    if (!path) continue;
    const count = file.count ?? 1;
    const existing = groups.get(path);
    if (existing) existing.count += count;
    else
      groups.set(path, { path, language: path === file.path ? file.language : 'Folder', count, degree: 0 });
  }
  const weights = new Map<string, Map<string, number>>();
  for (const edge of edges) {
    const from = child(edge.from);
    const to = child(edge.to);
    if (!from || !to || from === to) continue;
    const source = groups.get(from);
    const target = groups.get(to);
    if (!source || !target) continue;
    const increment = edge.weight ?? 1;
    source.degree += increment;
    target.degree += increment;
    let outgoing = weights.get(from);
    if (!outgoing) {
      outgoing = new Map();
      weights.set(from, outgoing);
    }
    outgoing.set(to, (outgoing.get(to) ?? 0) + increment);
  }

  const nodes = [...groups.values()]
    .sort((a, b) => b.degree - a.degree || b.count - a.count || compare(a.path, b.path))
    .slice(0, max)
    .map(({ path, language, count }) => ({ path, language, count }));
  const selected = new Set(nodes.map((node) => node.path));
  const links: Required<Link>[] = [];
  for (const from of selected) {
    const outgoing = weights.get(from);
    if (!outgoing) continue;
    for (const [to, weight] of outgoing) {
      if (selected.has(to)) links.push({ from, to, weight });
    }
  }
  links.sort((a, b) => b.weight - a.weight || compare(a.from, b.from) || compare(a.to, b.to));
  return {
    nodes,
    edges: links.slice(0, max * 4),
    truncated: nodes.length < groups.size || links.length > max * 4,
  };
}
