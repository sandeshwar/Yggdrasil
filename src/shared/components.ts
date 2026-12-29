export type Graph = Map<string, Set<string>>;
export const connect = (graph: Graph, a: string, b: string) => {
  const edges = graph.get(a);
  if (edges) edges.add(b);
  else graph.set(a, new Set([b]));
};
export function reverse(graph: Graph) {
  const reversed: Graph = new Map();
  for (const [a, targets] of graph) for (const b of targets) connect(reversed, b, a);
  return reversed;
}
// Iterative Kosaraju traversal, with stable identities across folder moves.
// Avoid recursion even for very deep generated import chains.
export function cyclicComponents(graph: Graph, back: Graph) {
  const seen = new Set<string>(),
    order: string[] = [];
  for (const path of graph.keys()) {
    if (seen.has(path)) continue;
    const stack = [{ path, edges: graph.get(path)?.values() }];
    seen.add(path);
    while (stack.length) {
      const last = stack[stack.length - 1];
      const step = last.edges?.next();
      if (!step || step.done) {
        order.push(last.path);
        stack.pop();
        continue;
      }
      const next = step.value;
      if (!seen.has(next)) {
        seen.add(next);
        stack.push({ path: next, edges: graph.get(next)?.values() });
      }
    }
  }
  const groups = new Map<string, string[]>();
  seen.clear();
  for (const path of order.reverse()) {
    if (seen.has(path)) continue;
    const members: string[] = [],
      stack = [path];
    seen.add(path);
    while (stack.length) {
      const item = stack.pop()!;
      members.push(item);
      for (const next of back.get(item) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    if (members.length > 1 || graph.get(path)?.has(path)) {
      members.sort();
      groups.set(JSON.stringify(members), members);
    }
  }
  return groups;
}
