import type { Graph } from '../../shared/platform';

type Node = Graph['nodes'][number];
export type Block = Node & { incoming: number; outgoing: number; weight: number };
type Rect = { x: number; y: number; width: number; height: number };
export type Plot = Rect & { block: Block; index: number };

export function blocks(graph: Graph) {
  const items: Block[] = graph.nodes.map((node) => ({
    ...node,
    incoming: 0,
    outgoing: 0,
    // Even one-file groups need a usable footprint beside a large package.
    weight: 1 + Math.log2(Math.max(1, node.count ?? 1)),
  }));
  const byPath = new Map(items.map((item) => [item.path, item]));
  for (const edge of graph.edges) {
    const src = byPath.get(edge.from);
    const dst = byPath.get(edge.to);
    if (!src || !dst || src === dst) continue;
    src.outgoing += edge.weight ?? 1;
    dst.incoming += edge.weight ?? 1;
  }
  return items.sort(
    (a, b) =>
      b.weight - a.weight ||
      b.incoming + b.outgoing - a.incoming - a.outgoing ||
      a.path.localeCompare(b.path),
  );
}

/**
 * Binary treemap. Each cut balances the summed weights on the longest axis.
 * Visiting the far side of each cut first preserves the painter's order of
 * extruded plots in 3D, even where large roofs overlap smaller ones.
 */
export function partition(items: Block[], width: number, height: number, yaw = 0) {
  const tiles: Plot[] = [];
  if (!items.length || width <= 0 || height <= 0) return tiles;
  const prefix = [0];
  for (const item of items) prefix.push(prefix[prefix.length - 1] + item.weight);
  function visit(start: number, end: number, box: Rect) {
    if (end - start === 1) {
      tiles.push({ ...box, block: items[start], index: start });
      return;
    }
    const half = (prefix[start] + prefix[end]) / 2;
    let split = start + 1;
    while (split + 1 < end && Math.abs(prefix[split + 1] - half) < Math.abs(prefix[split] - half)) split++;
    const share = (prefix[split] - prefix[start]) / (prefix[end] - prefix[start]);
    const horizontal = box.width >= box.height;
    const first = { ...box },
      second = { ...box };
    if (horizontal) {
      first.width = box.width * share;
      second.x += first.width;
      second.width -= first.width;
    } else {
      first.height = box.height * share;
      second.y += first.height;
      second.height -= first.height;
    }
    const reversed = (horizontal ? Math.sin(yaw) : Math.cos(yaw)) < 0;
    if (reversed) visit(split, end, second);
    visit(start, split, first);
    if (!reversed) visit(split, end, second);
  }
  visit(0, items.length, { x: 0, y: 0, width, height });
  return tiles;
}

type Point = { x: number; y: number };
export function city(items: Block[], viewport: Point, yaw: number, pitch: number) {
  const width = 900,
    height = 620;
  const plots = partition(items, width, height, yaw);
  const s = Math.sin(yaw),
    c = Math.cos(yaw),
    tilt = Math.sin(pitch),
    rise = Math.cos(pitch);
  const max = Math.log2(1 + Math.max(1, ...items.map((b) => b.incoming + b.outgoing)));
  const tower = (b: Block) => 24 + (175 * Math.log2(1 + b.incoming + b.outgoing)) / max;
  const tallest = Math.max(0, ...items.map(tower));
  const maxX = Math.abs(c) * width + Math.abs(s) * height;
  const maxY = tilt * (Math.abs(s) * width + Math.abs(c) * height) + rise * tallest;
  const scale = Math.max(0, Math.min((viewport.x - 34) / maxX, (viewport.y - 32) / maxY));
  function project(x: number, y: number, z: number) {
    const dx = x - width / 2,
      dy = y - height / 2;
    return {
      x: viewport.x / 2 + scale * (c * dx - s * dy),
      y: viewport.y / 2 + scale * ((s * dx + c * dy) * tilt + (tallest / 2 - z) * rise),
    };
  }
  const shape = (corners: Point[]) => corners.map((p) => p.x + ',' + p.y).join(' ');
  return plots.map((plot) => {
    const gap = Math.min(5, plot.width / 10, plot.height / 10);
    const x1 = plot.x + gap,
      y1 = plot.y + gap,
      x2 = plot.x + plot.width - gap,
      y2 = plot.y + plot.height - gap;
    const z = tower(plot.block);
    const x = s >= 0 ? x2 : x1,
      y = c >= 0 ? y2 : y1;
    return {
      ...plot,
      roof: shape([project(x1, y1, z), project(x1, y2, z), project(x2, y2, z), project(x2, y1, z)]),
      side: shape([project(x, y1, 0), project(x, y2, 0), project(x, y2, z), project(x, y1, z)]),
      front: shape([project(x1, y, 0), project(x2, y, 0), project(x2, y, z), project(x1, y, z)]),
      center: project((x1 + x2) / 2, (y1 + y2) / 2, z),
      span: Math.min(x2 - x1, y2 - y1) * scale,
    };
  });
}

// Accumulate high-resolution trackpad events but consume no more than one
// level per gesture. A quiet interval ends inertial scrolling.
export class ZoomGesture {
  private last = -Infinity;
  private amount = 0;
  private locked = false;
  step(delta: number, now: number) {
    if (now - this.last > 180) {
      this.amount = 0;
      this.locked = false;
    }
    this.last = now;
    if (this.locked || !Number.isFinite(delta)) return 0;
    if (this.amount * delta < 0) this.amount = 0;
    this.amount += delta;
    if (Math.abs(this.amount) < 72) return 0;
    this.locked = true;
    return this.amount < 0 ? 1 : -1;
  }
}
