import { describeNodes } from './folders';
import type { Graph } from '../../shared/platform';

export type Point = { x: number; y: number };
export type Vec3 = Point & { z: number };
export type Layout = 'layers' | 'cluster';
export type Camera = Point & { zoom: number; yaw: number; pitch: number };
export const width = 174;
export const height = 56;
const row = 82;
const column = 266;
const initialYaw = -0.36,
  initialPitch = -0.28;

export const initialOrientation = { yaw: initialYaw, pitch: initialPitch };

// All layout work runs on the bounded neighborhood returned by the index.
// Keep coordinates stable when only the inspector selection changes.
export function topology(graph: Graph) {
  const nodes = [...graph.nodes].sort((a, b) => a.path.localeCompare(b.path));
  const ids = new Map(nodes.map((n, i) => [n.path, i]));
  const incoming = nodes.map(() => new Set<number>());
  const outgoing = nodes.map(() => new Set<number>());
  const links: [number, number, number][] = [];
  for (const { from, to, weight } of graph.edges) {
    const a = ids.get(from),
      b = ids.get(to);
    if (a === undefined || b === undefined || outgoing[a].has(b)) continue;
    links.push([a, b, weight ?? 1]);
    outgoing[a].add(b);
    incoming[b].add(a);
  }
  const hub = nodes.findIndex(
    (_, i) => new Set([...incoming[i], ...outgoing[i]].filter((j) => j !== i)).size === nodes.length - 1,
  );
  return { nodes, descriptions: describeNodes(nodes), ids, incoming, outgoing, links, hub };
}
export type Network = ReturnType<typeof topology>;

// Collapse strongly connected components before ranking the resulting DAG.
// This keeps mutual imports at the same depth without losing either link.
export function components({ nodes, outgoing }: Network) {
  const indices: number[] = [],
    low: number[] = [],
    group: number[] = [],
    stack: number[] = [];
  let sequence = 0,
    count = 0;
  function visit(i: number) {
    low[i] = indices[i] = sequence++;
    stack.push(i);
    for (const j of outgoing[i]) {
      if (indices[j] === undefined) {
        visit(j);
        low[i] = Math.min(low[i], low[j]);
      } else if (group[j] === undefined) low[i] = Math.min(low[i], indices[j]);
    }
    if (indices[i] !== low[i]) return;
    let j: number;
    do {
      j = stack.pop()!;
      group[j] = count;
    } while (j !== i);
    count++;
  }
  nodes.forEach((_, i) => {
    if (indices[i] === undefined) visit(i);
  });
  return { group, count };
}

export function ranks(net: Network) {
  const { outgoing } = net;
  const { group, count } = components(net);
  const edges = Array.from({ length: count }, () => new Set<number>());
  outgoing.forEach((links, i) => {
    for (const j of links) if (group[i] !== group[j]) edges[group[i]].add(group[j]);
  });
  const depth: number[] = Array(count).fill(0);
  for (let i = count - 1; i >= 0; i--) {
    for (const j of edges[i]) depth[j] = Math.max(depth[j], depth[i] + 1);
  }
  return group.map((g) => depth[g]);
}

// A strict column per rank leaves most of the screen empty on deep graphs.
// Fold consecutive ranks into balanced columns at the largest possible scale.
// For a fan, reserve the middle slot of an odd column count for its hub.
function folded(net: Network, center: number, viewport: Point) {
  const n = net.nodes.length;
  const fan = center >= 0;
  const x = Math.max(240, viewport.x - 80),
    y = Math.max(240, viewport.y - 148);
  let cols = 1,
    zoom = 0,
    rows = 1;
  for (let c = fan ? 3 : 1; c <= Math.min(13, n); c += fan ? 2 : 1) {
    const middle = Math.floor(c / 2);
    const count = Math.ceil(n / c);
    const hubRows = fan ? Math.ceil(((middle + 1) * (n - 1)) / c) - Math.ceil((middle * (n - 1)) / c) + 1 : 0;
    const candidate = Math.max(count, hubRows);
    const score = Math.min(x / (width + (c - 1) * 246), y / (height + (candidate - 1) * 72));
    if (score > zoom) {
      zoom = score;
      cols = c;
      rows = candidate;
    }
  }
  const dx = Math.max(246, Math.min(348, (x / zoom - width) / Math.max(1, cols - 1)));
  const dy = Math.max(72, Math.min(110, (y / zoom - height) / Math.max(1, rows - 1)));
  const tiers = Array.from({ length: cols }, () => [] as number[]);
  const depth = ranks(net);
  const ids = net.nodes.map((_, i) => i).filter((i) => i !== center);
  if (fan) {
    // Adjacent package members tend to depend on each other. Preserve
    // their path order within each direction when folding a hub.
    ids.sort((i, j) => Number(net.outgoing[center].has(i)) - Number(net.outgoing[center].has(j)));
  } else {
    ids.sort((i, j) => depth[i] - depth[j]);
  }
  ids.forEach((id, k) => tiers[Math.floor((k * cols) / ids.length)].push(id));
  if (fan) {
    const mid = tiers[Math.floor(cols / 2)];
    mid.splice(Math.floor(mid.length / 2), 0, center);
  } else {
    reduceCrossings(net, tiers);
  }
  const points: Vec3[] = [];
  tiers.forEach((col, c) =>
    col.forEach((id, r) => {
      points[id] = { x: (c - (cols - 1) / 2) * dx, y: (r - (col.length - 1) / 2) * dy, z: 0 };
    }),
  );
  return points;
}

function layers(net: Network, viewport: Point): Vec3[] {
  const { nodes, incoming, outgoing } = net;
  // A one-hop fan is easier to read around a central hub. Put callers
  // on the left and imports on the right, splitting one-sided fans.
  const center = net.hub;
  if (nodes.length > 11) return folded(net, center, viewport);
  if (center >= 0 && nodes.length >= 4) {
    const positions: Vec3[] = [];
    positions[center] = { x: 0, y: 0, z: 0 };
    const left = [...incoming[center]].filter((i) => i !== center);
    const right = [...outgoing[center]].filter((i) => i !== center && !incoming[center].has(i));
    // On portrait screens use a single stack opposite the hub. This keeps
    // filenames large enough to read without panning to see the other side.
    if (viewport.x < 570 && viewport.y >= viewport.x * 0.92 && (!left.length || !right.length)) {
      const side = left.length ? left : right;
      const gap = Math.max(72, Math.min(104, (viewport.y - 180) / (side.length - 1)));
      side.forEach((i, j) => {
        positions[i] = { x: left.length ? -242 : 242, y: (j - (side.length - 1) / 2) * gap, z: 0 };
      });
      return positions;
    }
    if (!left.length) left.push(...right.splice(0, Math.floor(right.length / 2)));
    if (!right.length) right.push(...left.splice(0, Math.floor(left.length / 2)));
    [left, right].forEach((side, index) =>
      side.forEach((i, j) => {
        const offset = j - (side.length - 1) / 2;
        const span = Math.max(280, Math.min(444, viewport.y - 220));
        const y = offset * Math.max(82, Math.min(132, span / (side.length - 1)));
        positions[i] = { x: (index ? 1 : -1) * column, y, z: 0 };
      }),
    );
    return positions;
  }
  const depth = ranks(net);
  const cols = Array.from({ length: Math.max(0, ...depth) + 1 }, () => [] as number[]);
  depth.forEach((d, i) => cols[d].push(i));
  const cap = Math.max(4, Math.ceil(Math.sqrt(nodes.length * 2.4)));
  // Split very wide tiers and fold long chains for more legible maps.
  const maxCols = Math.max(5, Math.ceil(nodes.length / cap));
  const tiers: number[][] = [];
  for (const col of cols) {
    const per = Math.ceil(col.length / Math.ceil(col.length / cap));
    for (let i = 0; i < col.length; i += per) {
      const last = tiers[tiers.length - 1];
      if (cols.length > maxCols && last && last.length + per <= Math.ceil(nodes.length / maxCols)) {
        last.push(...col.slice(i, i + per));
      } else tiers.push(col.slice(i, i + per));
    }
  }
  const y = reduceCrossings(net, tiers);
  const tallest = Math.max(1, ...tiers.map((t) => t.length));
  const coords: Vec3[] = [];
  tiers.forEach((col, i) => {
    const gap = row * Math.min(1.5, tallest / col.length);
    for (const id of col) {
      coords[id] = { x: (i - (tiers.length - 1) / 2) * column, y: y[id] * gap, z: 0 };
    }
  });
  return coords;
}

function reduceCrossings({ incoming, outgoing }: Network, tiers: number[][]) {
  const y: number[] = [];
  const assign = (col: number[]) =>
    col.forEach((id, k) => {
      y[id] = k - (col.length - 1) / 2;
    });
  tiers.forEach(assign);
  for (let round = 0; round < 6; round++) {
    const connected = round % 2 ? incoming : outgoing;
    const priorities = connected.map((links, i) => {
      if (!links.size) return y[i];
      let sum = 0;
      for (const j of links) sum += y[j];
      return sum / links.size;
    });
    tiers.forEach((col) => {
      col.sort((a, b) => priorities[a] - priorities[b]);
      assign(col);
    });
  }

  return y;
}

// Deterministic spring embedding. No continuous force simulation or idle loop.
// Coordinates here are in units of node spacing, normalized after relaxation.
function embed(net: Network, spatial: boolean) {
  const n = net.nodes.length;
  const p = net.nodes.map((_, i) => {
    const theta = i * 2.399963;
    const r = Math.sqrt(i + 1);
    return { x: r * Math.cos(theta), y: r * Math.sin(theta), z: spatial ? r * Math.sin(i * 1.47) : 0 };
  });
  const move = (i: number, j: number, k: number) => {
    const a = p[i],
      b = p[j];
    const dx = (b.x - a.x) * k,
      dy = (b.y - a.y) * k,
      dz = (b.z - a.z) * k;
    a.x += dx;
    a.y += dy;
    a.z += dz;
    b.x -= dx;
    b.y -= dy;
    b.z -= dz;
  };
  for (let pass = 0; pass < 150; pass++) {
    const temp = 1 - pass / 150;
    for (const [i, j] of net.links) move(i, j, temp * 0.08);
    for (let i = 0; i < n; i++) {
      const a = p[i];
      const isolated = !net.incoming[i].size && !net.outgoing[i].size;
      const pull = 1 - temp * (isolated ? 0.07 : 0.013);
      a.x *= pull;
      a.y *= pull;
      a.z *= pull;
      for (let j = 0; j < i; j++) {
        const b = p[j];
        const dx = a.x - b.x,
          dy = a.y - b.y,
          dz = a.z - b.z;
        const d = spatial ? Math.hypot(dx, dy, dz) : Math.max(Math.abs(dx), Math.abs(dy));
        if (!d) continue;
        move(i, j, d < 1.1 ? (d - 1.1) / (2 * d) : (-temp * 0.035) / (d * d));
      }
    }
  }
  return p.map((a) => ({ x: a.x * (spatial ? 115 : 203), y: a.y * (spatial ? 110 : 94), z: a.z * 115 }));
}

export function layout(net: Network, style: Layout, spatial: boolean, viewport: Point = { x: 850, y: 690 }) {
  if (style === 'cluster') {
    const embedded = embed(net, spatial);
    return spatial ? separate(embedded) : embedded;
  }
  const p = layers(net, spatial ? { x: 850, y: 690 } : viewport);
  if (!spatial) return p;
  return separate(
    p.map(({ x, y }, i) => ({
      x: x * 0.75,
      y: y * 1.35,
      z: Math.sin(i * 2.4) * Math.min(200, net.nodes.length * 15),
    })),
  );
}

export function rotate({ x, y, z }: Vec3, yaw: number, pitch: number): Vec3 {
  const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
  return {
    x: x * Math.cos(yaw) - z * Math.sin(yaw),
    y: y * Math.cos(pitch) - depth * Math.sin(pitch),
    z: y * Math.sin(pitch) + depth * Math.cos(pitch),
  };
}

export function project(p: Vec3, camera: Camera, distance: number) {
  const v = rotate(p, camera.yaw, camera.pitch);
  const scale = (camera.zoom * distance) / (distance - v.z);
  return { x: camera.x + v.x * scale, y: camera.y + v.y * scale, z: v.z, scale };
}

export function zoomAt(camera: Camera, factor: number, anchor: Point): Camera {
  const zoom = Math.max(0.05, Math.min(4, camera.zoom * factor));
  return {
    ...camera,
    zoom,
    x: anchor.x + ((camera.x - anchor.x) * zoom) / camera.zoom,
    y: anchor.y + ((camera.y - anchor.y) * zoom) / camera.zoom,
  };
}

export function fit(points: Vec3[], size: Point, spatial: boolean, distance: number): Camera {
  const camera = { x: 0, y: 0, zoom: 1, yaw: spatial ? initialYaw : 0, pitch: spatial ? initialPitch : 0 };
  const projected = points.map((p) => project(p, camera, distance));
  const xs = projected.map((p) => p.x),
    ys = projected.map((p) => p.y);
  if (!xs.length) {
    xs.push(0);
    ys.push(0);
  }
  const left = Math.min(...xs),
    right = Math.max(...xs);
  const top = Math.min(...ys),
    bottom = Math.max(...ys);
  const zoom = Math.max(
    0.05,
    Math.min(
      spatial ? 1.5 : 1.1,
      (size.x - (spatial ? 140 : Math.min(96, size.x * 0.14))) / (right - left + (spatial ? 42 : width)),
      (size.y - 142) / (bottom - top + height),
    ),
  );
  return {
    ...camera,
    zoom,
    x: (size.x - (left + right) * zoom) / 2,
    y: (size.y - (top + bottom) * zoom) / 2,
  };
}

// Reverse the rotation after dragging in the plane of a projected node.
export function dragDelta(dx: number, dy: number, camera: Camera, scale: number): Vec3 {
  const v = rotate({ x: dx / scale, y: dy / scale, z: 0 }, 0, -camera.pitch);
  return rotate(v, -camera.yaw, 0);
}

export const viewDistance = (positions: Vec3[]) =>
  Math.max(600, ...positions.map((p) => Math.hypot(p.x, p.y, p.z) * 2.6));

// Resolve initial screen-space overlaps by moving points in the view plane
// while preserving each one's depth. Orbiting then reveals their relative Z.
function separate(points: Vec3[]) {
  const camera = { x: 0, y: 0, yaw: initialYaw, pitch: initialPitch, zoom: 1 };
  for (let pass = 0; pass < 35; pass++) {
    const distance = viewDistance(points);
    const p = points.map((v) => project(v, camera, distance));
    for (let i = 0; i < points.length; i++) {
      for (let j = 0; j < i; j++) {
        const dx = p[i].x - p[j].x,
          dy = p[i].y - p[j].y;
        const d = Math.hypot(dx, dy * 1.28);
        if (!d || d > 160) continue;
        const k = (160 - d) / (2 * d);
        p[i].x += dx * k;
        p[i].y += dy * k;
        p[j].x -= dx * k;
        p[j].y -= dy * k;
      }
    }
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = project(a, camera, distance);
      const delta = dragDelta(p[i].x - b.x, p[i].y - b.y, camera, b.scale);
      a.x += delta.x;
      a.y += delta.y;
      a.z += delta.z;
    }
  }
  return points;
}
