import type { KnowledgeResult, KnowledgeQuery, Relation } from '../knowledge.js';

const execution = (edge: Relation) =>
  edge.kind === 'calls' || edge.kind === 'renders' || edge.kind === 'constructs';

/** A snapshot can be refocused on any entry in its root file without re-binding sources. */
export function focused(snapshot: KnowledgeResult, q: KnowledgeQuery): KnowledgeResult {
  const result: KnowledgeResult = { ...snapshot, root: 'f:' + q.path, steps: [] };
  const depth = q.depth ?? 2;
  const incoming = q.direction === 'in';
  if (result.mode === 'calls') {
    const choices = result.nodes.filter((node) => node.path === q.path && node.callable);
    const selected = choices
      .filter(
        (node) =>
          q.line &&
          ((node.line <= q.line && node.endLine >= q.line) || node.signatureLines?.includes(q.line)),
      )
      .sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0];
    const topLevel =
      result.edges.some((edge) => edge.from === result.root && execution(edge)) ||
      result.unresolved.some((site) => site.from === result.root);
    if (q.symbol) {
      if (q.symbol !== result.root && !choices.some((node) => node.id === q.symbol))
        throw new Error('This symbol is unavailable. Refresh the workspace.');
      result.root = q.symbol;
    } else if (selected || (!topLevel && choices.length)) result.root = (selected ?? choices[0]).id;
  }

  // Each relation keeps its true direction, including when presenting reverse
  // callers. Record a shared target once, but retain every distinct call site.
  const adjacency = new Map<string, number[]>();
  // Preserve all import sites in the evidence graph. Visit each file pair
  // once so grouped imports cannot hide other branches in the flow diagram.
  const seenImports = new Set<string>();
  result.edges.forEach((edge, i) => {
    if (result.mode === 'imports' ? edge.kind !== 'imports' : !execution(edge)) return;
    if (edge.kind === 'imports') {
      const key = edge.from + '\0' + edge.to;
      if (seenImports.has(key)) return;
      seenImports.add(key);
    }
    const id = incoming ? edge.to : edge.from;
    const list = adjacency.get(id) ?? [];
    list.push(i);
    adjacency.set(id, list);
  });
  const expanded = new Map<string, number>();
  const stack = new Set<string>();
  function visit(id: string, level: number) {
    stack.add(id);
    expanded.set(id, level);
    for (const i of adjacency.get(id) ?? []) {
      if (result.steps.length === 200) {
        result.truncated = true;
        break;
      }
      const edge = result.edges[i];
      const next = incoming ? edge.from : edge.to;
      const revisit = stack.has(next)
        ? 'cycle'
        : (expanded.get(next) ?? Infinity) <= level + 1
          ? 'shared'
          : undefined;
      result.steps.push({ edge: i, depth: level + 1, ...(revisit ? { revisit } : {}) });
      if (!revisit && level + 1 < depth) visit(next, level + 1);
    }
    stack.delete(id);
  }
  visit(result.root, 0);
  return result;
}
