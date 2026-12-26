import type { Graph } from '../../shared/platform';

export type Filter = {
  direction: 'both' | 'in' | 'out';
  language: string;
  path: string;
};
export const unfiltered: Filter = { direction: 'both', language: '', path: '' };

export function filterMap(graph: Graph, root: string | null, filter: Filter): Graph {
  if (!filter.language && !filter.path && filter.direction === 'both') return graph;
  let reachable: Set<string> | undefined;
  if (root && filter.direction !== 'both') {
    const adjacency = new Map<string, string[]>();
    for (const { from, to } of graph.edges) {
      const [a, b] = filter.direction === 'out' ? [from, to] : [to, from];
      const links = adjacency.get(a) ?? [];
      links.push(b);
      adjacency.set(a, links);
    }
    reachable = new Set([root]);
    for (const file of reachable) {
      for (const next of adjacency.get(file) ?? []) reachable.add(next);
    }
  }
  const needle = filter.path.toLowerCase().trim();
  const nodes = graph.nodes.filter(
    (node) =>
      node.path === root ||
      ((!reachable || reachable.has(node.path)) &&
        (!filter.language || filter.language === node.language) &&
        node.path.toLowerCase().includes(needle)),
  );
  const visible = new Set(nodes.map((node) => node.path));
  return { ...graph, nodes, edges: graph.edges.filter((e) => visible.has(e.from) && visible.has(e.to)) };
}
