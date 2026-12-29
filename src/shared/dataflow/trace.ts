import type { DataflowResult, ValueNode, ValueEdge } from '../dataflow.js';

export interface ValueTrace {
  values: { node: ValueNode; level: number }[];
  edges: ValueEdge[];
  truncated: boolean;
  stopped: boolean;
}

// A list of exclusions follows a whole object until we reach a concrete
// field. This matters when tracing backward from the result of object rest.
type Field = string | number | string[];
type Step = { id: number; stack: number[]; fields: Field[]; level: number; backwards: boolean };

// Traversing from a caller into a callee, remember which result can
// legitimately flow back. The reverse walk matches arguments the same way.
// A parameter chosen directly can have many callers and starts unbound.
function context({ backwards, stack }: Step, edge: ValueEdge) {
  if (edge.site === undefined) return stack;
  if (edge.kind === (backwards ? 'result' : 'argument')) return [...stack, edge.site];
  if (!stack.length) return stack;
  if (stack[stack.length - 1] === edge.site) return stack.slice(0, -1);
}

// A value placed in { price, tax } must not emerge as the other
// field after a read. Drop the pending key at an unmodeled transform.
function projection({ backwards, fields }: Step, edge: ValueEdge): Field[] | undefined {
  if (!edge.field) {
    return ['compute', 'read', 'external', 'display'].includes(edge.kind) ? [] : fields;
  }
  // Object spread copies fields at their current depth in both directions.
  if (edge.field.action === 'spread') return fields;
  if (edge.field.action === 'exclude') {
    const { keys } = edge.field;
    const pending = fields[fields.length - 1];
    if (pending === undefined) return [keys];
    if (Array.isArray(pending)) return [...fields.slice(0, -1), [...new Set([...pending, ...keys])]];
    return typeof pending === 'string' && keys.includes(pending) ? undefined : fields;
  }
  // Strings are exact keys. Numbers are inclusive lower bounds, either
  // after a spread (forward) or when asking for a whole tail (backward).
  const { action } = edge.field;
  if (action === 'slice') {
    const key = fields[fields.length - 1];
    if (key === undefined || Array.isArray(key)) {
      const outer = fields.slice(0, -1);
      return backwards ? [...outer, edge.field.start] : outer;
    }
    const offset = Number(key) + (backwards ? edge.field.start : -edge.field.start);
    if (typeof key === 'string' && (!Number.isSafeInteger(offset) || offset < 0)) return;
    return [...fields.slice(0, -1), typeof key === 'number' ? Math.max(0, offset) : String(offset)];
  }
  const key = action === 'putFrom' ? edge.field.minimum : edge.field.key;
  if ((action === 'take') === backwards) return [...fields, key];
  if (!fields.length) return fields;
  const pending = fields[fields.length - 1];
  if (Array.isArray(pending))
    return typeof key === 'string' && pending.includes(key) ? undefined : fields.slice(0, -1);
  const [put, take] = backwards ? [key, pending] : [pending, key];
  // Two open-ended ranges always overlap, even if their starts differ.
  if (typeof put === 'number') {
    if (typeof take === 'number' || Number(take) >= put) return fields.slice(0, -1);
  } else if (typeof take === 'number' ? Number(put) >= take : put === take) return fields.slice(0, -1);
}

export function traceValues(
  snapshot: DataflowResult,
  root: number,
  depth: number,
  crossExternal = false,
): ValueTrace {
  const result: ValueTrace = { values: [], edges: [], truncated: false, stopped: false };
  if (!snapshot.nodes[root]) return result;
  const incoming = new Map<number, ValueEdge[]>(),
    outgoing = new Map<number, ValueEdge[]>();
  for (const edge of snapshot.edges) {
    const from = outgoing.get(edge.from) ?? [];
    const to = incoming.get(edge.to) ?? [];
    from.push(edge);
    to.push(edge);
    outgoing.set(edge.from, from);
    incoming.set(edge.to, to);
  }
  const queue: Step[] = [true, false].map((backwards) => ({
    id: root,
    stack: [],
    fields: [],
    level: 0,
    backwards,
  }));
  const seen = new Set<string>();
  const included = new Set<number>([root]);
  const linked = new Set<ValueEdge>();
  result.values.push({ node: snapshot.nodes[root], level: 0 });
  let budget = 8000;
  for (const current of queue) {
    const { backwards, id, level, stack } = current;
    const key = JSON.stringify([backwards, id, stack, current.fields]);
    if (seen.has(key)) continue;
    seen.add(key);
    const adjacent = (backwards ? incoming : outgoing).get(id) ?? [];
    if (level !== 0 && snapshot.nodes[id].kind === 'external' && !crossExternal && adjacent.length) {
      result.stopped = true;
      continue;
    }
    for (const edge of adjacent) {
      if (--budget < 0) {
        result.truncated = true;
        return result;
      }
      const next = context(current, edge);
      if (!next) continue;
      const fields = projection(current, edge);
      if (!fields) continue;
      const target = backwards ? edge.from : edge.to;
      const distance = level + (backwards ? -1 : 1);
      if (
        Math.abs(distance) > depth ||
        (!included.has(target) && included.size >= 60) ||
        linked.size >= 128
      ) {
        result.truncated = true;
        continue;
      }
      if (!included.has(target)) {
        included.add(target);
        result.values.push({ node: snapshot.nodes[target], level: distance });
      }
      if (!linked.has(edge)) {
        linked.add(edge);
        result.edges.push(edge);
      }
      queue.push({ id: target, stack: next, fields, level: distance, backwards });
    }
  }
  return result;
}
