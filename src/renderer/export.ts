import type { Graph } from '../shared/platform';

export function diagram(graph: Graph, format: 'json' | 'mmd' | 'puml') {
  if (format === 'json') return JSON.stringify(graph, null, 2);
  const ids = new Map(graph.nodes.map(({ path }, i) => [path, 'n' + i]));
  const mermaid = format === 'mmd';
  const lines = [mermaid ? 'flowchart LR' : '@startuml'];
  for (const { path } of graph.nodes) {
    const label = path.replace(/[^\p{L}\p{N} \-._/]/gu, '_');
    lines.push(
      mermaid ? '  ' + ids.get(path) + '["' + label + '"]' : 'file "' + label + '" as ' + ids.get(path),
    );
  }
  for (const { from, to } of graph.edges) {
    lines.push('  ' + ids.get(from) + ' --> ' + ids.get(to));
  }
  if (!mermaid) lines.push('@enduml');
  return lines.join('\n');
}
