import type { Reference } from '../../shared/assistant';
import type { Trail } from './agent';

export type CallTarget = Reference & { id: string; end: number };
export type RouteStep = Trail & { call: { from: CallTarget; to: CallTarget; compiler: boolean } };
const contains = (node: CallTarget, location: Reference) =>
  node.path === location.path && location.line >= node.line && location.line <= node.end;

// Build a single, explainable path through the symbol containing the lead.
// Never concatenate edges based solely on a filename, nor cross a recursive
// cycle. An observed call site outranks a dependency inferred from source.
export function failureRoute(lead: Reference, observed: Reference[], trail: Trail[]) {
  const calls = trail.filter((e): e is RouteStep => !!e.call);
  const root = calls
    .flatMap(({ call }) => [call.from, call.to])
    .filter((node) => contains(node, lead))
    .sort((a, b) => a.end - a.line - (b.end - b.line))[0];
  if (!root) return [];
  const seen = new Set([root.id]);
  const rank = (edge: RouteStep) =>
    (observed.some((item) => item.path === edge.path && item.line === edge.line) ? 8 : 0) +
    (observed.some((item) => contains(edge.call.to, item)) ? 2 : 0) +
    Number(edge.call.compiler);
  const walk = (incoming: boolean) => {
    const result: RouteStep[] = [];
    let current = root;
    const next = (edge: RouteStep) => (incoming ? edge.call.from : edge.call.to);
    for (let depth = 0; depth < 3; depth++) {
      const edge = calls
        .filter((item) => {
          const start = incoming ? item.call.to : item.call.from;
          // A local symbol id can be ambiguous between snapshots from two files.
          return (
            start.id === current.id &&
            start.path === current.path &&
            !seen.has(next(item).id) &&
            contains(item.call.from, item)
          );
        })
        .sort((a, b) => rank(b) - rank(a))[0];
      if (!edge) break;
      current = next(edge);
      seen.add(current.id);
      result.push(edge);
    }
    return result;
  };
  return [...walk(true).reverse(), ...walk(false)];
}
