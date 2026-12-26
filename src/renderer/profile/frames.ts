import type { Profile, ProfileFrame } from '../../shared/profiles';

export type Flame = {
  frame: ProfileFrame;
  parent: number;
  children: number[];
  row: number;
  total: number;
  self: number;
};

export type Recording = Omit<Profile, 'flames'> & {
  nodes: Flame[];
  roots: number[];
  hottest: number[];
};
export type Result = { data: Recording } | { error: string };

// One profile row can have several callers. Aggregate by the entire stack
// prefix, preserving recursive calls as distinct levels of the flame graph.
export function aggregate(profile: Profile): Recording {
  const cache = new WeakMap<ProfileFrame, string>();
  function key(frame: ProfileFrame) {
    const known = cache.get(frame);
    if (known) return known;
    const id = JSON.stringify([frame.name, frame.file, frame.line]);
    cache.set(frame, id);
    return id;
  }
  const { flames, ...details } = profile;
  const ids = new Map(profile.rows.map((r, i) => [key(r), i]));
  const nodes: Flame[] = [];
  const roots: number[] = [];
  const children = new Map<number, Map<string, number>>();
  let clipped = false;
  for (const { path, value } of flames) {
    if (!value) continue;
    let parent = -1;
    for (let i = 0; i < path.length; i++) {
      const frame = path[i];
      const id = key(frame);
      const group = children.get(parent) ?? new Map<string, number>();
      let index = group.get(id);
      if (index === undefined) {
        if (nodes.length >= 60000 || i >= 180) {
          clipped = true;
          break;
        }
        index = nodes.length;
        const row = ids.get(id) ?? -1;
        nodes.push({ frame, row, parent, children: [], self: 0, total: 0 });
        (parent < 0 ? roots : nodes[parent].children).push(index);
        group.set(id, index);
        children.set(parent, group);
      }
      const node = nodes[index];
      node.total += value;
      if (i === path.length - 1) node.self += value;
      parent = index;
    }
  }
  // Use the parser's true hottest caller context. It may be absent if
  // many tiny samples were pruned from the bounded set of visible stacks.
  const hottest = profile.rows.map((row) => {
    let parent = -1;
    for (const frame of [...row.stack, row]) {
      const next = children.get(parent)?.get(key(frame));
      if (next === undefined) return -1;
      parent = next;
    }
    return parent;
  });
  const compare = (a: number, b: number) => nodes[b].total - nodes[a].total;
  roots.sort(compare);
  for (const node of nodes) node.children.sort(compare);
  const warnings = [...details.warnings];
  if (clipped)
    warnings.push('Deep or wide stacks were clipped in the flame graph. Hotspot totals are unchanged.');
  return { ...details, warnings, nodes, roots, hottest };
}

export type Segment = { index: number; depth: number; x: number; width: number };

// Render a bounded set of visible segments. X and width are fractions of
// the focused stack, so zooming into a caller reveals its smaller children.
export function chart(data: Recording, root: number, pixels: number) {
  const total = data.nodes[root]?.total ?? data.total;
  const segments: Segment[] = [];
  let clipped = false;
  let rows = 0;
  if (!pixels || !total) return { segments, rows, clipped };
  const queue = [{ ids: root < 0 ? data.roots : [root], depth: 0, start: 0 }];
  for (let q = 0; q < queue.length; q++) {
    const { ids, depth, start } = queue[q];
    let x = start;
    for (const index of ids) {
      const node = data.nodes[index];
      const width = node.total / total;
      // Siblings sorted by decreasing cost. None of the remainder will fit.
      if (width * pixels < 2.5 || segments.length >= 800 || depth >= 64) {
        clipped = true;
        break;
      }
      segments.push({ index, depth, x, width });
      if (node.children.length) queue.push({ ids: node.children, depth: depth + 1, start: x });
      rows = Math.max(rows, depth + 1);
      x += width;
    }
  }
  return { segments, rows, clipped };
}

export function lineage(data: Recording, index: number) {
  const path: number[] = [];
  while (index >= 0) {
    path.push(index);
    index = data.nodes[index].parent;
  }
  return path.reverse();
}

export function amount(value: number, unit: Recording['unit']) {
  const suffix = unit === 'samples' || unit === 'none' ? '' : ' ' + unit;
  if (value > 0 && value < 0.01) return '<0.01' + suffix;
  if (value >= 1e9) return value.toExponential(2) + suffix;
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 }) + suffix;
}

export function percent(value: number, total: number) {
  const pct = total > 0 ? (value / total) * 100 : 0;
  return pct > 0 && pct < 0.1 ? '<0.1%' : pct.toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%';
}

export function location(frame: ProfileFrame) {
  return frame.file + (frame.file && frame.line ? ':' + frame.line : '');
}
