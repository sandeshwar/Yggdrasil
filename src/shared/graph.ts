import type { Graph, Summary } from './platform.js';

export interface GraphSource {
  neighbors(path: string, direction: 'in' | 'out', limit: number): string[];
  summary(): Summary;
  hubs(limit: number): string[];
  firstPaths(limit: number): string[];
  language(path: string): string;
  edgesAmong?(paths: string[], limit: number): Graph['edges'];
}

function bounded(n: number, max: number) {
  return Number.isSafeInteger(n) ? Math.max(0, Math.min(n, max)) : 0;
}

export function buildGraph(index: GraphSource, path: string | null, depth: number, limit: number): Graph {
  const max = bounded(limit, 500);
  const graph: Graph = { nodes: [], edges: [], truncated: false };
  if (!max) return { ...graph, truncated: index.summary().files > 0 };
  const nodes = new Set<string>();
  const add = (file: string) => {
    if (nodes.has(file)) return;
    if (nodes.size === max) {
      graph.truncated = true;
      return;
    }
    graph.nodes.push({ path: file, language: index.language(file) });
    nodes.add(file);
  };
  if (path === null) {
    // Rank hubs by incident edges and include their neighbors before moving
    // to the next hub. Keep disconnected files discoverable in small repos.
    for (const file of index.hubs(max)) {
      add(file);
      for (const direction of ['out', 'in'] as const) {
        for (const other of index.neighbors(file, direction, max)) add(other);
      }
      if (nodes.size === max) break;
    }
    if (nodes.size < max) {
      for (const file of index.firstPaths(max)) add(file);
    }
    graph.truncated = nodes.size < index.summary().files;
  } else {
    add(path);
    let first = 0;
    for (let level = 0; level < bounded(depth, 10); level++) {
      const end = graph.nodes.length;
      for (; first < end; first++) {
        const node = graph.nodes[first];
        for (const direction of ['out', 'in'] as const) {
          for (const other of index.neighbors(node.path, direction, max + 1)) add(other);
        }
        if (graph.truncated) break;
      }
      if (graph.truncated || graph.nodes.length === end) break;
    }
  }
  if (index.edgesAmong) {
    const links = index.edgesAmong([...nodes], max * 4 + 1);
    graph.edges = links.slice(0, max * 4);
    if (links.length > max * 4) graph.truncated = true;
    return graph;
  }
  for (const from of nodes) {
    const outgoing = index.neighbors(from, 'out', max + 1);
    if (outgoing.length > max) graph.truncated = true;
    for (const to of outgoing) {
      if (!nodes.has(to)) continue;
      if (graph.edges.length >= max * 4) return { ...graph, truncated: true };
      graph.edges.push({ from, to });
    }
  }
  return graph;
}
