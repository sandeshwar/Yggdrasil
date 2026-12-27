import { looksLikeTest } from './reports/index.js';

export type ChangeKind = 'move' | 'moveFolder' | 'delete' | 'add' | 'remove' | 'forbid';
export type PlanEdit = { kind: ChangeKind; from: string; to: string };
export type PlanQuery = { type: 'simulation'; edits: PlanEdit[]; excludeTypes: boolean };
type Edge = { from: string; to: string; line: number; relative: boolean; typeOnly: boolean };
type Finding = { path: string; line: number; target: string; reason: string };
type Cycle = { paths: string[]; count: number; introduced: boolean };
type Metrics = { files: number; links: number; cycles: number; crossings: number; violations: number };
export type PlanResult = {
  before: Metrics;
  after: Metrics;
  cycles: Cycle[];
  introduced: number;
  removed: number;
  hubs: { path: string; destination: string; incoming: number; outgoing: number; delta: number }[];
  findings: Finding[];
  totalFindings: number;
  affected: number;
  tests: string[];
  totalTests: number;
  partial: boolean;
  moves: { path: string; destination: string }[];
  moved: number;
};
const kinds: ChangeKind[] = ['move', 'moveFolder', 'delete', 'add', 'remove', 'forbid'];
const pathOk = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.length <= 1024 &&
  !/[\x00-\x1f\\:\u202a-\u202e\u2066-\u2069]/.test(path) &&
  path === path.trim() &&
  path.split('/').every((p) => p && p !== '.' && p !== '..');
export function validPlan(q: PlanQuery) {
  return (
    q.type === 'simulation' &&
    typeof q.excludeTypes === 'boolean' &&
    Array.isArray(q.edits) &&
    q.edits.length <= 24 &&
    q.edits.every(
      (e) =>
        e &&
        kinds.includes(e.kind) &&
        pathOk(e.from) &&
        (e.kind === 'delete' ? e.to === '' : pathOk(e.to) && e.from !== e.to),
    )
  );
}

type Graph = Map<string, Set<string>>;
const connect = (graph: Graph, a: string, b: string) => {
  const edges = graph.get(a);
  if (edges) edges.add(b);
  else graph.set(a, new Set([b]));
};
function reverse(graph: Graph) {
  const reversed: Graph = new Map();
  for (const [a, targets] of graph) for (const b of targets) connect(reversed, b, a);
  return reversed;
}
// Iterative Kosaraju traversal, with stable identities across folder moves.
// Avoid recursion even for very deep generated import chains.
function components(graph: Graph, back: Graph) {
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
function under(path: string, root: string) {
  return path === root || path.startsWith(root + '/');
}
function parent(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}
function relativeKey(a: string, b: string) {
  const src = a.split('/').slice(0, -1),
    dest = b.split('/');
  let n = 0;
  while (n < src.length && n < dest.length - 1 && src[n] === dest[n]) n++;
  return '../'.repeat(src.length - n) + dest.slice(n).join('/');
}
export function simulate(
  documents: Iterable<{ path: string }>,
  imports: Iterable<Edge>,
  q: PlanQuery,
): PlanResult {
  if (!validPlan(q)) throw new Error('Use up to 24 changes with distinct workspace-relative paths.');
  const paths = new Set<string>();
  let partial = false,
    characters = 0;
  for (const { path } of documents) {
    if (paths.size >= 100000 || (characters += path.length) > 12000000) {
      partial = true;
      break;
    }
    paths.add(path);
  }
  const names = new Map<string, string>();
  const affected = new Set<string>(),
    changes: PlanEdit[] = [],
    rules: PlanEdit[] = [];
  const touched = new Set<string>();
  const before: Graph = new Map(),
    after: Graph = new Map();
  const checkFile = (path: string) => {
    if (!paths.has(path)) throw new Error('File outside analyzed index: ' + path);
  };
  const name = (path: string) => names.get(path) ?? path;
  const relocate = (path: string, destination: string) => {
    if (names.has(path)) throw new Error('Move or remove each file only once: ' + path);
    if (destination.length > 4096 || (characters += destination.length) > 26000000)
      throw new Error('Move exceeds the path budget. Select a smaller folder.');
    names.set(path, destination);
    affected.add(path);
  };
  for (const edit of q.edits) {
    const { kind, from, to } = edit;
    if (kind === 'forbid') {
      rules.push(edit);
      continue;
    }
    if (kind === 'moveFolder') {
      let found = false;
      for (const path of paths)
        if (path.startsWith(from + '/')) {
          found = true;
          relocate(path, to + path.slice(from.length));
        }
      if (!found) throw new Error('No indexed files in ' + from);
    } else {
      checkFile(from);
      if (kind === 'move' || kind === 'delete') relocate(from, to);
      else {
        checkFile(to);
        const key = JSON.stringify([from, to]);
        if (touched.has(key)) throw new Error('Only one change per dependency is allowed.');
        touched.add(key);
        changes.push(edit);
        affected.add(from);
      }
    }
  }
  if (names.size) {
    const finalPaths = new Set<string>();
    for (const path of paths) {
      const dest = name(path);
      if (!dest) continue;
      if (finalPaths.has(dest)) throw new Error('Multiple files would occupy ' + dest);
      finalPaths.add(dest);
    }
    for (const path of finalPaths) {
      for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
        if (finalPaths.has(path.slice(0, i)))
          throw new Error('A proposed file would also be a directory: ' + path.slice(0, i));
      }
    }
  }
  const findings: Finding[] = [];
  let totalFindings = 0;
  const flag = (path: string, target: string, line: number, reason: string) => {
    totalFindings++;
    if (findings.length < 200) findings.push({ path, target, line, reason });
  };
  const rows: Edge[] = [];
  let scanned = 0;
  for (const edge of imports) {
    if (++scanned > 250000) {
      partial = true;
      break;
    }
    if (q.excludeTypes && edge.typeOnly) continue;
    const { from, to } = edge;
    if (!paths.has(from) || !paths.has(to)) {
      partial = true;
      continue;
    }
    rows.push(edge);
    connect(before, from, to);
    if (name(from) && name(to)) connect(after, from, to);
  }
  for (const { kind, from, to } of changes) {
    if (!name(from) || !name(to)) throw new Error('Cannot edit dependencies of a deleted file.');
    if (kind === 'remove') {
      if (!after.get(from)?.delete(to)) throw new Error('No analyzed dependency from ' + from + ' to ' + to);
    } else {
      if (after.get(from)?.has(to)) throw new Error('Dependency already exists.');
      connect(after, from, to);
    }
  }
  const incoming = reverse(before),
    projected = reverse(after);
  const originalCycles = components(before, incoming),
    nextCycles = components(after, projected);
  const violates = (a: string, b: string) => rules.some((r) => under(a, r.from) && under(b, r.to));
  const metrics = (graph: Graph, now: boolean): Metrics => {
    let links = 0,
      crossings = 0,
      violations = 0;
    for (const [source, targets] of graph)
      for (const target of targets) {
        links++;
        const from = now ? name(source) : source,
          to = now ? name(target) : target;
        if (parent(from) !== parent(to)) crossings++;
        if (violates(from, to)) violations++;
      }
    return {
      files: now ? paths.size - [...names.values()].filter((p) => !p).length : paths.size,
      links,
      crossings,
      violations,
      cycles: now ? nextCycles.size : originalCycles.size,
    };
  };
  for (const { from, to, line, relative } of rows) {
    const a = name(from),
      b = name(to);
    if (!a) continue;
    if (!b) {
      flag(from, to, line, 'Target deleted · replace this import');
      continue;
    }
    if (!after.get(from)?.has(to)) {
      flag(from, to, line, 'Planned dependency removal');
      continue;
    }
    if (violates(a, b))
      flag(from, to, line, violates(from, to) ? 'Existing boundary violation' : 'New boundary violation');
    if (a !== from || b !== to) {
      if (relative) {
        if (relativeKey(from, to) !== relativeKey(a, b))
          flag(from, to, line, 'Check relative import after move');
      } else flag(from, to, line, 'Verify module resolution after move');
    }
  }
  for (const { kind, from, to } of changes)
    if (kind === 'add')
      flag(
        from,
        to,
        1,
        violates(name(from), name(to)) ? 'New boundary violation' : 'Planned dependency addition',
      );
  const queue = [...affected];
  for (let i = 0; i < queue.length; i++) {
    for (const adjacency of [incoming, projected])
      for (const user of adjacency.get(queue[i]) ?? []) {
        if (!affected.has(user)) {
          affected.add(user);
          queue.push(user);
        }
      }
  }
  const tests = [...affected].filter((p) => name(p) && looksLikeTest(p)).sort();
  let introduced = 0,
    removed = 0;
  const cycles: Cycle[] = [];
  for (const [key, members] of nextCycles) {
    const added = !originalCycles.has(key);
    if (added) introduced++;
    cycles.push({ paths: members.slice(0, 24), count: members.length, introduced: added });
  }
  for (const key of originalCycles.keys()) if (!nextCycles.has(key)) removed++;
  cycles.sort((a, b) => Number(b.introduced) - Number(a.introduced) || b.count - a.count);
  const hubs = [];
  for (const path of paths) {
    const uses = projected.get(path)?.size ?? 0,
      out = after.get(path)?.size ?? 0;
    if (!name(path) || !(uses || out)) continue;
    hubs.push({
      path,
      destination: name(path),
      incoming: uses,
      outgoing: out,
      delta: uses - (incoming.get(path)?.size ?? 0),
    });
  }
  hubs.sort((a, b) => b.incoming - a.incoming || b.outgoing - a.outgoing || a.path.localeCompare(b.path));
  return {
    before: metrics(before, false),
    after: metrics(after, true),
    cycles: cycles.slice(0, 32),
    introduced,
    removed,
    hubs: hubs.slice(0, 30),
    findings,
    totalFindings,
    affected: affected.size,
    tests: tests.slice(0, 50),
    totalTests: tests.length,
    partial,
    moved: names.size,
    moves: [...names].slice(0, 50).map(([path, destination]) => ({ path, destination })),
  };
}
