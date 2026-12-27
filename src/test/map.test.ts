import { describe, expect, it } from 'vitest';
import {
  dragDelta,
  fit,
  height,
  layout,
  project,
  ranks,
  topology,
  viewDistance,
  width,
  zoomAt,
} from '../renderer/map/layout';
import { cubeBoundary, cubeFaces } from '../renderer/map/cube';
import { themes } from '../renderer/theme';
import { graphSvg } from '../renderer/map/export';
import { labelOffsets, neighbors } from '../renderer/map/edges';
import type { Graph } from '../shared/platform';

function graph(n: number, edges: number[][] = []): Graph {
  const nodes = Array.from({ length: n }, (_, i) => ({
    path: 'test/' + String(i).padStart(3, '0') + '.ts',
    language: 'TypeScript',
  }));
  return {
    nodes,
    edges: edges.map(([from, to]) => ({ from: nodes[from].path, to: nodes[to].path })),
    truncated: false,
  };
}

describe('dependency map', () => {
  it('ranks whole cycles as one component, and drops duplicates and dangling edges', () => {
    const source = graph(6, [
      [0, 1],
      [0, 1],
      [1, 2],
      [2, 1],
      [2, 3],
      [3, 4],
      [4, 4],
    ]);
    source.edges.push({ from: source.nodes[0].path, to: 'missing' });
    const net = topology(source);
    expect(net.links).toHaveLength(6);
    expect(ranks(net)).toEqual([0, 1, 1, 2, 3, 0]);
    expect(neighbors(net, 2)).toEqual(new Set([2, 1, 3]));
  });

  it.each([
    graph(0),
    graph(1, [[0, 0]]),
    graph(
      11,
      Array.from({ length: 10 }, (_, i) => [0, i + 1]),
    ),
    graph(
      80,
      Array.from({ length: 79 }, (_, i) => [i, i + 1]),
    ),
    graph(
      30,
      Array.from({ length: 30 }, (_, i) => [i, (i + 1) % 30]),
    ),
  ])('lays out cyclic, empty, wide and deep graphs without overlapping cards (%#)', (source) => {
    const net = topology(source);
    const positions = layout(net, 'layers', false);
    const size = { x: 820, y: 685 };
    const distance = viewDistance(positions);
    const camera = fit(positions, size, false, distance);
    expect(positions).toHaveLength(source.nodes.length);
    positions.forEach((p, i) => {
      const q = project(p, camera, distance);
      expect(Math.abs(q.x - size.x / 2) + (q.scale * width) / 2).toBeLessThanOrEqual(size.x / 2);
      expect(Math.abs(q.y - size.y / 2) + (q.scale * height) / 2).toBeLessThanOrEqual(size.y / 2);
      for (let j = 0; j < i; j++) {
        expect(Math.abs(p.x - positions[j].x) >= width || Math.abs(p.y - positions[j].y) >= height).toBe(
          true,
        );
      }
    });
  });

  it('centers a high-fan-in neighborhood even when imports between callers span many ranks', () => {
    const links = Array.from({ length: 30 }, (_, i) => [i + 1, 0]);
    for (let i = 1; i < 30; i++) links.push([i, i + 1]);
    const net = topology(graph(31, links));
    const size = { x: 860, y: 780 };
    const points = layout(net, 'layers', false, size);
    const camera = fit(points, size, false, viewDistance(points));
    expect(points[0]).toEqual({ x: 0, y: 0, z: 0 });
    expect(camera.zoom).toBeGreaterThan(0.8);
    expect(new Set(points.map((p) => p.x)).size).toBe(3);
    const wide = layout(net, 'layers', false, { x: 1480, y: 550 });
    expect(new Set(wide.map((p) => p.x)).size).toBeGreaterThan(3);
  });

  it('stacks one-sided branches on portrait screens so names stay legible', () => {
    const net = topology(
      graph(
        9,
        Array.from({ length: 8 }, (_, i) => [0, i + 1]),
      ),
    );
    for (const size of [
      { x: 390, y: 632 },
      { x: 320, y: 512 },
    ]) {
      const points = layout(net, 'layers', false, size);
      expect(new Set(points.slice(1).map((p) => p.x))).toHaveLength(1);
      const camera = fit(points, size, false, viewDistance(points));
      expect(camera.zoom).toBeGreaterThan(0.62);
      for (const p of points) {
        const q = project(p, camera, viewDistance(points));
        expect(q.x + (width * q.scale) / 2).toBeLessThan(size.x);
        expect(q.y + (height * q.scale) / 2).toBeLessThan(size.y - 54);
      }
    }
  });

  it('clips links to flat cube faces as the camera turns', () => {
    const front = { yaw: 0, pitch: 0 };
    const side = { yaw: Math.PI / 4, pitch: 0 };
    const tilted = { yaw: -0.36, pitch: -0.28 };
    expect(cubeFaces(front)).toHaveLength(1);
    expect(cubeFaces(side)).toHaveLength(2);
    expect(cubeFaces(tilted)).toHaveLength(3);
    expect(cubeBoundary(front)(1, 0)).toBeCloseTo(0.8);
    expect(cubeBoundary(side)(1, 0)).toBeCloseTo(0.8 * Math.SQRT2);
    expect(cubeBoundary(side)(0, 1)).toBeCloseTo(0.8);
  });

  it('preserves a fixed zoom anchor and inverts drags in a rotated 3D camera', () => {
    const point = { x: 18, y: -24, z: 58 };
    const camera = { x: 520, y: 370, zoom: 0.79, pitch: 0.88, yaw: -0.27 };
    const distance = 805;
    const before = project(point, camera, distance);
    const zoomed = project(point, zoomAt(camera, 1.23, before), distance);
    expect(zoomed.x).toBeCloseTo(before.x);
    expect(zoomed.y).toBeCloseTo(before.y);
    const delta = dragDelta(59, -11, camera, before.scale);
    const after = project(
      { x: point.x + delta.x, y: point.y + delta.y, z: point.z + delta.z },
      camera,
      distance,
    );
    expect(after.x).toBeCloseTo(before.x + 59);
    expect(after.y).toBeCloseTo(before.y - 11);
    expect(after.z).toBeCloseTo(before.z);
  });

  it('places 3D tags above the bottom controls and away from the viewport edge', () => {
    const net = topology(graph(2));
    const nodes = [
      { x: 200, y: 265, z: 1, scale: 1 },
      { x: 10, y: 120, z: 1, scale: 1 },
    ];
    const offsets = labelOffsets(net, nodes, -1, { x: 400, y: 340 });
    expect(offsets.get(0)?.y).toBeLessThan(0);
    expect(offsets.get(1)?.x).toBeGreaterThan(0);
  });

  it.each([false, true])(
    'preserves repeated folder names, context and counts in SVG (3D = %s)',
    (spatial) => {
      const net = topology({
        nodes: ['web/src', 'api/src'].map((path) => ({ path, count: 2, language: 'Folder' })),
        edges: [],
        truncated: false,
      });
      const nodes = [0, 1].map((i) => ({ x: i * 300, y: 0, z: 1, scale: 1 }));
      const svg = graphSvg(net, nodes, 1, spatial, -1);
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const labels = Array.from(doc.querySelectorAll('text'))
        .map((t) => t.textContent)
        .join(' ');
      expect(labels).toContain('web');
      expect(labels).toContain('api');
      expect(doc.querySelector('g title')?.textContent).toBe('api/src · 2 files');
    },
  );

  it('can recover the focused label when the projection overlaps', () => {
    const net = topology(graph(10));
    const nodes = Array.from({ length: 10 }, () => ({ x: 2, y: 30, z: 10, scale: 1 }));
    const offsets = labelOffsets(net, nodes, 9);
    expect(offsets.has(9)).toBe(true);
    expect(offsets.size).toBeLessThan(nodes.length);
  });

  it.each([false, true])(
    'exports escaped, valid SVG with vector edges and searchable paths (3D = %s)',
    (spatial) => {
      const source = graph(7, [
        [0, 1],
        [0, 2],
        [2, 3],
        [3, 4],
        [3, 5],
        [4, 6],
      ]);
      source.nodes[1].path = '<script>alert("unsafe")</script> & code.ts';
      source.edges[0].to = source.nodes[1].path;
      const net = topology(source);
      const positions = layout(net, 'cluster', spatial);
      const camera = fit(positions, { x: 910, y: 716 }, spatial, viewDistance(positions));
      const projected = positions.map((p) => project(p, camera, viewDistance(positions)));
      const svg = graphSvg(net, projected, camera.zoom, spatial, 0);
      const dark = graphSvg(net, projected, camera.zoom, spatial, 0, camera, 'dark');
      expect(svg + dark).not.toMatch(/NaN|Infinity|gradient|shadow/i);
      expect(svg).toContain(themes.light.paper);
      expect(dark).toContain(themes.dark.paper);
      expect(dark).toContain(themes.dark.signal);
      expect(dark).not.toContain(themes.light.paper);
      if (spatial) expect(svg).toContain('<polygon');
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.querySelector('parsererror, script, foreignObject')).toBeNull();
      expect(doc.querySelectorAll('g')).toHaveLength(7);
      expect(doc.querySelectorAll('path').length).toBeGreaterThan(6);
      expect(doc.documentElement.textContent).toContain(source.nodes[1].path);
    },
  );
});
