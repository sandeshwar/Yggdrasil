import type { ThemeColors } from '../theme';
import { cubeBoundary, type Orientation } from './cube';
import { height, width, project, type Camera, type Network, type Point, type Vec3 } from './layout';

// Both Canvas and SVG use exactly the same routed paths.
export type EdgeSurface = Pick<
  CanvasRenderingContext2D,
  | 'moveTo'
  | 'lineTo'
  | 'bezierCurveTo'
  | 'beginPath'
  | 'stroke'
  | 'fill'
  | 'arc'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineWidth'
  | 'globalAlpha'
>;

export type DisplayNode = Vec3 & { scale: number };
export function neighbors(net: Network, focus: number) {
  return new Set([focus, ...(net.outgoing[focus] ?? []), ...(net.incoming[focus] ?? [])]);
}

export function radius(net: Network, index: number, node: DisplayNode) {
  const count = net.outgoing[index].size + net.incoming[index].size;
  return Math.max(5, Math.min(37, (10 + Math.sqrt(count) * 3.5) * node.scale));
}

function line(
  ctx: EdgeSurface,
  a: Point,
  b: Point,
  u: Point,
  v: Point,
  color: string,
  size: number,
  port = true,
) {
  const angle = Math.atan2(b.y - v.y, b.x - v.x);
  const dx = Math.cos(angle),
    dy = Math.sin(angle);
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.bezierCurveTo(u.x, u.y, v.x, v.y, b.x - dx * size * 0.55, b.y - dy * size * 0.55);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - dx * size + dy * size * 0.55, b.y - dy * size - dx * size * 0.55);
  ctx.lineTo(b.x - dx * size - dy * size * 0.55, b.y - dy * size + dx * size * 0.55);
  ctx.fill();
  ctx.beginPath();
  if (!port) return;
  ctx.arc(a.x, a.y, size * 0.38, 0, Math.PI * 2);
  ctx.fill();
}

// Connect opposite horizontal ports. Same-rank links curve around the column.
// Long edges pass through the gaps between cards where possible.
function layeredEdge(
  ctx: EdgeSurface,
  nodes: DisplayNode[],
  i: number,
  j: number,
  color: string,
  route: boolean,
  hub?: DisplayNode,
) {
  const a = nodes[i],
    b = nodes[j];
  const w = (a.scale * width) / 2;
  const h = (a.scale * height) / 2;
  const arrow = Math.max(3, Math.min(a.scale * 8, 12));
  if (i === j) {
    const u = { x: a.x + w * 1.8, y: a.y - h * 1.9 };
    line(ctx, { x: a.x + w, y: a.y }, { x: a.x, y: a.y - h }, u, u, color, arrow);
    return;
  }
  if (Math.abs(a.x - b.x) <= w * 2 + arrow) {
    const dir = hub && Math.abs(hub.x - a.x) > w * 2 ? Math.sign(a.x - hub.x) : Math.sign(b.y - a.y) || 1;
    const outside = dir * w;
    const k = dir * Math.max(w * 0.25, Math.min(w * 0.385, Math.abs(a.y - b.y) * 0.14));
    line(
      ctx,
      { x: a.x + outside, y: a.y },
      { x: b.x + outside, y: b.y },
      { x: a.x + outside + k, y: a.y },
      { x: b.x + outside + k, y: b.y },
      color,
      arrow,
    );
    return;
  }
  const dir = Math.sign(b.x - a.x);
  // Fan paths emerge separately from the hub so the direction remains
  // visible even where several dependencies leave on the same side.
  const portOffset = Math.tanh((b.y - a.y) / (h * 6)) * h * 0.8;
  const start = { x: a.x + dir * w, y: a.y + portOffset };
  const end = { x: b.x - dir * w, y: b.y + (hub ? h * 0.43 : 0) };
  const span = end.x - start.x;
  const control = Math.min(Math.abs(span) * 0.57, w * 1.25) * dir;
  if (route && Math.abs(span) > w * 3) {
    const between = nodes.filter((p) => dir * (p.x - start.x) > w && dir * (end.x - p.x) > w);
    // Choose the nearest free horizontal channel around intervening cards.
    let y = (a.y + b.y) / 2;
    if (between.some((p) => Math.abs(p.y - y) < h + arrow)) {
      const candidates = between.flatMap((p) => [p.y - h - arrow, p.y + h + arrow]);
      candidates.sort((p, q) => Math.abs(p - y) - Math.abs(q - y));
      y = candidates.find((c) => between.every((p) => Math.abs(p.y - c) >= h + arrow - 0.01)) ?? y;
    }
    const elbow = dir * w * 0.52;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.bezierCurveTo(start.x + elbow, start.y, start.x + elbow, y, start.x + elbow * 2, y);
    ctx.lineTo(end.x - elbow * 2, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(start.x, start.y, arrow * 0.38, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    line(
      ctx,
      { x: end.x - elbow * 2, y },
      end,
      { x: end.x - elbow, y },
      { x: end.x - elbow, y: end.y },
      color,
      arrow,
      false,
    );
    return;
  }
  line(ctx, start, end, { x: start.x + control, y: start.y }, { x: end.x - control, y: end.y }, color, arrow);
}

function spatialEdge(
  ctx: EdgeSurface,
  net: Network,
  nodes: DisplayNode[],
  i: number,
  j: number,
  color: string,
  boundary: ReturnType<typeof cubeBoundary>,
) {
  const a = nodes[i],
    b = nodes[j];
  if (i === j) {
    const r = radius(net, i, a);
    line(
      ctx,
      { x: a.x + r, y: a.y },
      { x: a.x, y: a.y - r },
      { x: a.x + 3 * r, y: a.y },
      { x: a.x, y: a.y - 3 * r },
      color,
      r * 0.5,
    );
    return;
  }
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!length) return;
  const dx = (b.x - a.x) / length,
    dy = (b.y - a.y) / length;
  const extent = boundary(dx, dy);
  const r1 = radius(net, i, a) * extent,
    r2 = radius(net, j, b) * extent;
  if (length < r1 + r2 + 6) return;
  const mid = { x: (a.x + b.x) / 2 - dy * length * 0.09, y: (a.y + b.y) / 2 + dx * length * 0.09 };
  line(
    ctx,
    { x: a.x + dx * r1, y: a.y + dy * r1 },
    { x: b.x - dx * r2, y: b.y - dy * r2 },
    mid,
    mid,
    color,
    Math.min(10, Math.max(4, b.scale * 6)),
  );
}

// A finite reference plane gives the 3D view stable orientation cues while
// orbiting, including on machines without WebGL. It remains clear of the eye.
function floor(ctx: CanvasRenderingContext2D, camera: Camera, distance: number, colors: ThemeColors) {
  const unit = distance / 16;
  const ground = (x: number, z: number) =>
    project({ x: x * unit, y: distance * 0.33, z: z * unit }, camera, distance);
  const extent = 8;
  ctx.globalAlpha = 1;
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = colors.floor;
  ctx.beginPath();
  for (let i = -extent; i <= extent; i++) {
    const a = ground(i, -extent),
      b = ground(i, extent),
      c = ground(-extent, i),
      d = ground(extent, i);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
  }
  ctx.stroke();
}

export function drawEdges(
  canvas: HTMLCanvasElement,
  size: Point,
  net: Network,
  nodes: DisplayNode[],
  spatial: boolean,
  focus: number,
  camera: Camera,
  distance: number,
  colors: ThemeColors,
) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(size.x * dpr),
    h = Math.round(size.y * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.x, size.y);
  if (spatial) floor(ctx, camera, distance, colors);
  paint(ctx, net, nodes, spatial, focus, camera, colors);
}

export function paint(
  ctx: EdgeSurface,
  net: Network,
  nodes: DisplayNode[],
  spatial: boolean,
  focus: number,
  orientation: Orientation,
  colors: ThemeColors,
) {
  const boundary = spatial ? cubeBoundary(orientation) : null;
  // Paint highlighted edges last so bundles never obscure the active path.
  for (const highlighted of [false, true]) {
    for (const [i, j, weight] of net.links) {
      if ((i === focus || j === focus) !== highlighted) continue;
      const color = i === focus ? colors.signal : j === focus ? colors.caller : colors.neutral;
      ctx.lineWidth = (highlighted ? 1.65 : 1.25) + Math.min(2.8, Math.log2(Math.max(weight, 1)) * 0.42);
      ctx.globalAlpha = highlighted ? 1 : focus < 0 ? 0.8 : 0.43;
      if (boundary) spatialEdge(ctx, net, nodes, i, j, color, boundary);
      else
        layeredEdge(
          ctx,
          nodes,
          i,
          j,
          color,
          highlighted || net.links.length < 350,
          i === net.hub || j === net.hub ? undefined : nodes[net.hub],
        );
    }
  }
}

type Box = { x: number; y: number; halfW: number; halfH: number };
// Keep the foreground readable. Labels that no longer fit while orbiting
// become visible on pointer hover, keyboard focus, or zoom.
export function labelOffsets(net: Network, nodes: DisplayNode[], focus: number, bounds?: Point) {
  const result = new Map<number, Point>();
  const occupied: Box[] = nodes.map((p, i) => {
    const r = radius(net, i, p) * 1.22;
    return { x: p.x, y: p.y, halfW: r, halfH: r };
  });
  const priority = neighbors(net, focus);
  const weight = (i: number) => Number(i === focus) * 2 + Number(priority.has(i));
  const order = nodes.map((_, i) => i).sort((i, j) => weight(j) - weight(i) || nodes[j].z - nodes[i].z);
  for (const i of order) {
    const { x, y, halfW: r } = occupied[i];
    const { name, context } = net.descriptions[i];
    const w = Math.min(166, 16 + Math.max(name.length, context.length) * 7.5) / 2;
    const halfH = context ? 18 : 10;
    const vertical = r + 8 + halfH;
    const options = [
      { x: 0, y: vertical },
      { x: 0, y: -vertical },
      { x: r + w + 9, y: 0 },
      { x: -r - w - 9, y: 0 },
      // Shift along the same baseline for crowded rows, keeping the
      // block aligned with the middle half of the tag.
      { x: w / 2, y: vertical },
      { x: -w / 2, y: vertical },
      { x: w / 2, y: -vertical },
      { x: -w / 2, y: -vertical },
    ];
    const offset =
      options.find(
        (k) =>
          (!bounds ||
            (x + k.x > w &&
              x + k.x < bounds.x - w &&
              y + k.y > halfH + 52 &&
              y + k.y < bounds.y - halfH - 52)) &&
          occupied.every(
            (b) => Math.abs(x + k.x - b.x) > b.halfW + w + 3 || Math.abs(y + k.y - b.y) > b.halfH + halfH + 3,
          ),
      ) ?? (i === focus ? options[0] : undefined);
    if (!offset) continue;
    result.set(i, offset);
    occupied.push({ x: x + offset.x, y: y + offset.y, halfW: w, halfH });
  }
  return result;
}
