import { GRAPH_LIMIT } from './platform.js';
import type { Impact } from './platform.js';
import { gapsFor, type GapIndex } from './unresolved.js';

export interface Neighbors {
  neighbors(path: string, direction: 'in' | 'out', limit: number, excludeTypes?: boolean): string[];
}

// A bounded breadth-first search keeps large fan-outs from monopolizing the worker.
// Predecessors store only a single shortest route to each file.
function walk(
  index: Neighbors,
  start: string,
  direction: 'in' | 'out',
  goal: string,
  limit: number,
  excludeTypes: boolean,
) {
  const queue = [start];
  const previous = new Map<string, string>();
  const depth = new Map([[start, 0]]);
  let truncated = false;
  let budget = limit * 8;
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    const links = index.neighbors(file, direction, Math.min(500, budget) + 1, excludeTypes);
    if (links.length > 500) truncated = true;
    for (const next of links.slice(0, 500)) {
      if (--budget < 0) return { depth, route: [], truncated: true };
      if (next === goal) {
        const route = [goal, file];
        let parent = previous.get(file);
        while (parent !== undefined) {
          route.push(parent);
          parent = previous.get(parent);
        }
        return { depth, route: route.reverse(), truncated };
      }
      if (depth.has(next)) continue;
      if (queue.length >= limit) {
        truncated = true;
        continue;
      }
      queue.push(next);
      previous.set(next, file);
      depth.set(next, depth.get(file)! + 1);
    }
  }
  return { depth, route: [], truncated };
}

export function impact(index: Neighbors, path: string, limit = 1500, excludeTypes = false): Impact {
  const inbound = walk(index, path, 'in', '', limit, excludeTypes);
  const cycle = walk(index, path, 'out', path, limit, excludeTypes);
  inbound.depth.delete(path);
  return {
    affected: Array.from(inbound.depth, ([path, depth]) => ({ path, depth })),
    cycle: cycle.route,
    truncated: inbound.truncated || cycle.truncated,
  };
}

/** Impact as shown to people, with the links the index could not follow. */
export function fileImpact(index: Neighbors & GapIndex, path: string, excludeTypes = false): Impact {
  const result = impact(index, path, undefined, excludeTypes);
  const gaps = gapsFor(index, [path, ...result.affected.map((item) => item.path)]);
  return gaps ? { ...result, gaps } : result;
}

export function trace(index: Neighbors, path: string, target: string, limit = 4000, excludeTypes = false) {
  if (path === target) return { path: [path], truncated: false };
  const { route, truncated } = walk(index, path, 'out', target, limit, excludeTypes);
  return { path: route, truncated };
}

// Return just the chain as a graph. Nearby imports can obscure why two files are connected.
export function tracedPath(
  index: Neighbors & { language(path: string): string },
  path: string,
  target: string,
  excludeTypes = false,
) {
  index.language(path);
  index.language(target);
  const route = trace(index, path, target, undefined, excludeTypes);
  const visible = route.path.slice(0, GRAPH_LIMIT);
  return {
    ...route,
    graph: {
      nodes: visible.map((file) => ({ path: file, language: index.language(file) })),
      edges: visible.slice(1).map((file, i) => ({ from: visible[i], to: file })),
      truncated: visible.length < route.path.length,
    },
  };
}
