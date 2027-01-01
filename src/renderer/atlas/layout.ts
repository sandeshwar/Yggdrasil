import type { AtlasResult } from '../../shared/atlas';
import { cyclicComponents } from '../../shared/components';
import { looksLikeTest } from '../../shared/reports/index';

export type AtlasDistrict = {
  path: string;
  label: string;
  depth: number;
  x: number;
  z: number;
  w: number;
  d: number;
  y: number;
  fileCount: number;
  coupling: number;
};

export type AtlasPlacement = {
  index: number;
  district: number;
  // Structural Code City (treemap)
  cityX: number;
  cityZ: number;
  cityW: number;
  cityD: number;
  cityH: number;
  cityBaseY: number;
  // Semantic Terrain (embedding + affinity)
  terrainX: number;
  terrainZ: number;
  terrainW: number;
  terrainD: number;
  terrainH: number;
  terrainBaseY: number;
  // Graph metadata for lenses
  isTest: boolean;
  cycleGroup: number; // -1 if none
  coupling: number;
  floors: number;
};

export type AtlasBundleArc = {
  edgeIndex: number;
  from: number;
  to: number;
  weight: number;
  typeOnly: boolean;
  // Cubic Bezier control points in City space: p0, p1, p2, p3
  city: [number, number, number, number, number, number, number, number, number, number, number, number];
  // Cubic Bezier control points in Terrain space: p0, p1, p2, p3
  terrain: [number, number, number, number, number, number, number, number, number, number, number, number];
};

export type AtlasClusterLabel = {
  label: string;
  x: number;
  y: number;
  z: number;
  count: number;
};

export type AtlasTerrainField = {
  grid: number;
  extent: number;
  heights: Float32Array;
  maxHeight: number;
  clusters: AtlasClusterLabel[];
};

export type AtlasSceneLayout = {
  extent: number;
  placements: AtlasPlacement[];
  districts: AtlasDistrict[];
  arcs: AtlasBundleArc[];
  terrain: AtlasTerrainField;
  maxCoupling: number;
  maxLines: number;
  cycleCount: number;
  testCount: number;
  indexByPath: Map<string, number>;
};

type TreeNode = {
  path: string;
  label: string;
  depth: number;
  children: Map<string, TreeNode>;
  fileIndices: number[];
  weight: number;
  fileCount: number;
  coupling: number;
};

type Rect = { x: number; z: number; w: number; d: number };

const DISTRICT_BASE_STEP = 0.24;
const MAX_TERRAIN_HEIGHT = 4.6;
const TERRAIN_GRID = 56;

function folderOf(path: string) {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function baseName(path: string) {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? path : path.slice(slash + 1);
}

// Squarified-like balanced binary treemap (stable, aspect-ratio friendly, deterministic).
function treemap<T>(items: { item: T; weight: number }[], rect: Rect, visit: (item: T, box: Rect) => void) {
  if (!items.length || rect.w <= 0 || rect.d <= 0) return;
  const sorted = [...items].sort((a, b) => b.weight - a.weight);
  const prefix = new Float64Array(sorted.length + 1);
  for (let i = 0; i < sorted.length; i++) prefix[i + 1] = prefix[i] + Math.max(0.01, sorted[i].weight);

  const split = (start: number, end: number, box: Rect) => {
    if (end - start === 1) {
      visit(sorted[start].item, box);
      return;
    }
    const total = prefix[end] - prefix[start];
    const half = prefix[start] + total * 0.5;
    let mid = start + 1;
    while (mid + 1 < end && Math.abs(prefix[mid + 1] - half) < Math.abs(prefix[mid] - half)) mid++;
    const ratio = Math.max(0.05, Math.min(0.95, (prefix[mid] - prefix[start]) / Math.max(1e-6, total)));
    if (box.w >= box.d) {
      const w1 = box.w * ratio;
      split(start, mid, { x: box.x, z: box.z, w: w1, d: box.d });
      split(mid, end, { x: box.x + w1, z: box.z, w: box.w - w1, d: box.d });
    } else {
      const d1 = box.d * ratio;
      split(start, mid, { x: box.x, z: box.z, w: box.w, d: d1 });
      split(mid, end, { x: box.x, z: box.z + d1, w: box.w, d: box.d - d1 });
    }
  };
  split(0, sorted.length, rect);
}

function inset(box: Rect, pad: number): Rect {
  const px = Math.min(pad, box.w * 0.14);
  const pz = Math.min(pad, box.d * 0.14);
  return {
    x: box.x + px,
    z: box.z + pz,
    w: Math.max(0.05, box.w - px * 2),
    d: Math.max(0.05, box.d - pz * 2),
  };
}

function fnv1a(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

const STOP_WORDS = new Set([
  'src',
  'lib',
  'app',
  'index',
  'main',
  'test',
  'tests',
  'spec',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'css',
  'scss',
  'json',
  'md',
  'utils',
  'util',
  'helpers',
  'helper',
  'types',
  'type',
  'data',
  'get',
  'set',
  'new',
  'create',
  'make',
  'build',
  'from',
  'with',
  'for',
  'the',
  'and',
  'init',
  'core',
  'shared',
  'common',
  'default',
  'export',
  'value',
  'item',
  'items',
  'list',
  'name',
]);

function tokenizeFile(path: string, symbols: { name: string }[]): string[] {
  const out: string[] = [];
  const push = (raw: string, weight: number) => {
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/);
    for (const part of parts) {
      if (part.length < 2 || STOP_WORDS.has(part)) continue;
      for (let k = 0; k < weight; k++) out.push(part);
    }
  };
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    push(parts[i].replace(/\.[^.]+$/, ''), i === parts.length - 1 ? 2 : 1);
  }
  for (let i = 0; i < Math.min(symbols.length, 10); i++) {
    push(symbols[i].name, 1);
  }
  return out;
}

function hashCoord(token: string, seed: number): number {
  const h = fnv1a(token + '#' + seed);
  return ((h & 0xffff) / 0x7fff - 1) * (1 - ((h >>> 24) & 3) * 0.08);
}

/**
 * Deterministic semantic terrain coordinates combining TF-IDF token embeddings
 * with spatial-hash repulsion + import edge attraction so related modules
 * form organic neighborhoods even across separate directories.
 */
function computeSemanticPositions(
  atlas: AtlasResult,
  extent: number,
): { xs: Float32Array; zs: Float32Array; terrain: AtlasTerrainField } {
  const n = atlas.nodes.length;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const heights = new Float32Array(TERRAIN_GRID * TERRAIN_GRID);
  if (n === 0) {
    return { xs, zs, terrain: { grid: TERRAIN_GRID, extent, heights, maxHeight: 1, clusters: [] } };
  }

  // Sparse TF-IDF projection into 2D semantic basis + small path anchor.
  const tokenLists = atlas.nodes.map((node) => tokenizeFile(node.path, node.symbols));
  const df = new Map<string, number>();
  for (const tokens of tokenLists) {
    const seen = new Set(tokens);
    for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const dirs = new Map<string, { x: number; z: number; count: number; label: string }>();
  for (let i = 0; i < n; i++) {
    const tokens = tokenLists[i];
    const counts = new Map<string, number>();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    let vx = 0,
      vz = 0,
      norm = 0;
    for (const [tok, tf] of counts) {
      const idf = Math.log(1 + n / (1 + (df.get(tok) ?? 1)));
      const w = (1 + Math.log(tf)) * idf;
      vx += hashCoord(tok, 17) * w;
      vz += hashCoord(tok, 53) * w;
      norm += w * w;
    }
    const scale = norm > 1e-6 ? 1 / Math.sqrt(norm) : 0;
    // Slight deterministic angle jitter breaks exact collisions on identical tokens.
    const jitter = (fnv1a(atlas.nodes[i].path) % 1000) / 1000;
    const angle = jitter * Math.PI * 2;
    xs[i] = vx * scale * extent * 0.42 + Math.cos(angle) * 0.8;
    zs[i] = vz * scale * extent * 0.42 + Math.sin(angle) * 0.8;
  }

  // Fast spatial-hash relaxation + import attraction (linear per iteration!).
  const iterations = n <= 400 ? 18 : n <= 2000 ? 12 : 7;
  const targetSpacing = Math.max(2.6, (extent * 0.86) / Math.sqrt(Math.max(1, n)));
  const cellSize = targetSpacing * 1.45;
  const dx = new Float32Array(n);
  const dz = new Float32Array(n);
  const half = extent * 0.46;
  const dirStep = 0.08;

  for (let it = 0; it < iterations; it++) {
    dx.fill(0);
    dz.fill(0);
    const cooling = 1 - it / (iterations + 2);

    // Subtle same-directory cohesion so sibling files form readable hills.
    const centroids = new Map<string, [number, number, number]>();
    for (let i = 0; i < n; i++) {
      const dir = folderOf(atlas.nodes[i].path);
      const entry = centroids.get(dir);
      if (entry) {
        entry[0] += xs[i];
        entry[1] += zs[i];
        entry[2] += 1;
      } else {
        centroids.set(dir, [xs[i], zs[i], 1]);
      }
    }
    for (let i = 0; i < n; i++) {
      const entry = centroids.get(folderOf(atlas.nodes[i].path))!;
      if (entry[2] > 1) {
        dx[i] += (entry[0] / entry[2] - xs[i]) * dirStep;
        dz[i] += (entry[1] / entry[2] - zs[i]) * dirStep;
      }
    }

    // Import edge attraction pulls callers & callees toward shared valleys.
    const edgePull = 0.065;
    for (let e = 0; e < atlas.edges.length; e++) {
      const edge = atlas.edges[e];
      if (edge.typeOnly) continue;
      const ex = xs[edge.to] - xs[edge.from];
      const ez = zs[edge.to] - zs[edge.from];
      const dist = Math.hypot(ex, ez);
      if (dist > targetSpacing * 1.3) {
        const pull = Math.min(2.4, (dist - targetSpacing * 1.1) * edgePull * Math.min(2, edge.weight));
        const nx = (ex / dist) * pull;
        const nz = (ez / dist) * pull;
        dx[edge.from] += nx;
        dz[edge.from] += nz;
        dx[edge.to] -= nx;
        dz[edge.to] -= nz;
      }
    }

    // Spatial-hash local repulsion keeps skyscrapers cleanly separated.
    const grid = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(xs[i] / cellSize);
      const cz = Math.floor(zs[i] / cellSize);
      const key = ((cx + 512) << 12) ^ (cz + 512);
      const bucket = grid.get(key);
      if (bucket) bucket.push(i);
      else grid.set(key, [i]);
    }
    const minDist = targetSpacing * 1.18;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(xs[i] / cellSize);
      const cz = Math.floor(zs[i] / cellSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = grid.get(((cx + ox + 512) << 12) ^ (cz + oz + 512));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const j = bucket[b];
            if (j <= i) continue;
            let ex = xs[j] - xs[i];
            let ez = zs[j] - zs[i];
            let dSq = ex * ex + ez * ez;
            if (dSq >= minDistSq) continue;
            if (dSq < 1e-4) {
              ex = 0.01 * ((i + j) & 1 ? 1 : -1);
              ez = 0.01 * ((i * 3 + j) & 1 ? 1 : -1);
              dSq = ex * ex + ez * ez;
            }
            const dist = Math.sqrt(dSq);
            const push = (minDist - dist) * 0.42;
            const px = (ex / dist) * push;
            const pz = (ez / dist) * push;
            dx[i] -= px;
            dz[i] -= pz;
            dx[j] += px;
            dz[j] += pz;
          }
        }
      }
    }

    // Weak centering keeps disconnected islands inside the drafting table.
    const maxStep = targetSpacing * 1.6 * cooling;
    for (let i = 0; i < n; i++) {
      let sx = dx[i] - xs[i] * 0.015;
      let sz = dz[i] - zs[i] * 0.015;
      const step = Math.hypot(sx, sz);
      if (step > maxStep) {
        sx = (sx / step) * maxStep;
        sz = (sz / step) * maxStep;
      }
      xs[i] = Math.max(-half, Math.min(half, xs[i] + sx));
      zs[i] = Math.max(-half, Math.min(half, zs[i] + sz));
    }
  }

  // Normalize layout to fill 84% of the drafting board cleanly.
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (zs[i] < minZ) minZ = zs[i];
    if (zs[i] > maxZ) maxZ = zs[i];
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const span = Math.max(1, maxX - minX, maxZ - minZ);
  const fit = (extent * 0.8) / span;
  for (let i = 0; i < n; i++) {
    xs[i] = (xs[i] - cx) * fit;
    zs[i] = (zs[i] - cz) * fit;
  }

  // Accumulate smooth Gaussian density heightfield for topographic elevation.
  const step = extent / (TERRAIN_GRID - 1);
  const origin = -extent * 0.5;
  const sigma = Math.max(3.6, extent * 0.085);
  const inv2SigmaSq = 1 / (2 * sigma * sigma);
  const reachCells = Math.min(TERRAIN_GRID, Math.ceil((sigma * 2.6) / step));
  for (let i = 0; i < n; i++) {
    const node = atlas.nodes[i];
    const amp = 0.55 + Math.log2(1 + node.inDeg + node.outDeg) * 0.5 + Math.log2(1 + node.lines / 40) * 0.2;
    const gx = Math.round((xs[i] - origin) / step);
    const gz = Math.round((zs[i] - origin) / step);
    for (let dzCell = -reachCells; dzCell <= reachCells; dzCell++) {
      const rz = gz + dzCell;
      if (rz < 0 || rz >= TERRAIN_GRID) continue;
      const worldZ = origin + rz * step;
      const distZ = worldZ - zs[i];
      for (let dxCell = -reachCells; dxCell <= reachCells; dxCell++) {
        const rx = gx + dxCell;
        if (rx < 0 || rx >= TERRAIN_GRID) continue;
        const worldX = origin + rx * step;
        const distX = worldX - xs[i];
        heights[rz * TERRAIN_GRID + rx] += amp * Math.exp(-(distX * distX + distZ * distZ) * inv2SigmaSq);
      }
    }

    // Track cluster label centroids by top-level directory (or subfolder of scope).
    const rel =
      atlas.dir && node.path.startsWith(atlas.dir + '/') ? node.path.slice(atlas.dir.length + 1) : node.path;
    const seg = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : 'root';
    const d = dirs.get(seg);
    if (d) {
      d.x += xs[i];
      d.z += zs[i];
      d.count += 1;
    } else {
      dirs.set(seg, { x: xs[i], z: zs[i], count: 1, label: seg });
    }
  }

  let maxHeight = 1e-4;
  for (let k = 0; k < heights.length; k++) if (heights[k] > maxHeight) maxHeight = heights[k];
  const scaleH = MAX_TERRAIN_HEIGHT / maxHeight;
  for (let k = 0; k < heights.length; k++) heights[k] *= scaleH;

  const clusters: AtlasClusterLabel[] = [...dirs.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 18)
    .map((d) => {
      const mx = d.x / d.count;
      const mz = d.z / d.count;
      return {
        label: d.label,
        x: mx,
        z: mz,
        y: sampleTerrainHeight(heights, TERRAIN_GRID, extent, mx, mz) + 2.8,
        count: d.count,
      };
    });

  return {
    xs,
    zs,
    terrain: {
      grid: TERRAIN_GRID,
      extent,
      heights,
      maxHeight: MAX_TERRAIN_HEIGHT,
      clusters,
    },
  };
}

export function sampleTerrainHeight(
  heights: Float32Array,
  grid: number,
  extent: number,
  x: number,
  z: number,
): number {
  const half = extent * 0.5;
  const u = Math.max(0, Math.min(grid - 1.001, ((x + half) / extent) * (grid - 1)));
  const v = Math.max(0, Math.min(grid - 1.001, ((z + half) / extent) * (grid - 1)));
  const ix = Math.floor(u);
  const iz = Math.floor(v);
  const fx = u - ix;
  const fz = v - iz;
  const h00 = heights[iz * grid + ix];
  const h10 = heights[iz * grid + ix + 1];
  const h01 = heights[(iz + 1) * grid + ix];
  const h11 = heights[(iz + 1) * grid + ix + 1];
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

export function buildAtlasLayout(atlas: AtlasResult): AtlasSceneLayout {
  const n = atlas.nodes.length;
  const indexByPath = new Map<string, number>();
  for (let i = 0; i < n; i++) indexByPath.set(atlas.nodes[i].path, i);

  // Compute strongly connected components (cycles) using shared engine.
  const adjacency = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  for (const edge of atlas.edges) {
    const a = atlas.nodes[edge.from].path;
    const b = atlas.nodes[edge.to].path;
    let out = adjacency.get(a);
    if (!out) adjacency.set(a, (out = new Set()));
    out.add(b);
    let inc = incoming.get(b);
    if (!inc) incoming.set(b, (inc = new Set()));
    inc.add(a);
  }
  const components = cyclicComponents(adjacency, incoming);
  const cycleOf = new Map<string, number>();
  let group = 0;
  for (const members of components.values()) {
    for (const member of members) cycleOf.set(member, group);
    group++;
  }

  let maxCoupling = 1;
  let maxLines = 16;
  let testCount = 0;
  const isTest = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const node = atlas.nodes[i];
    const c = node.inDeg + node.outDeg;
    if (c > maxCoupling) maxCoupling = c;
    if (node.lines > maxLines) maxLines = node.lines;
    if (looksLikeTest(node.path)) {
      isTest[i] = 1;
      testCount++;
    }
  }

  // World extent scales smoothly with sqrt(file count).
  const extent = Math.max(36, Math.min(260, Math.sqrt(Math.max(4, n)) * 6.8));

  // Build directory tree for nested Code City districts.
  const root: TreeNode = {
    path: atlas.dir,
    label: atlas.dir ? baseName(atlas.dir) : 'root',
    depth: 0,
    children: new Map(),
    fileIndices: [],
    weight: 0,
    fileCount: 0,
    coupling: 0,
  };
  for (let i = 0; i < n; i++) {
    const path = atlas.nodes[i].path;
    const rel = atlas.dir && path.startsWith(atlas.dir + '/') ? path.slice(atlas.dir.length + 1) : path;
    const parts = rel.split('/');
    let node = root;
    for (let p = 0; p < parts.length - 1; p++) {
      const seg = parts[p];
      let child = node.children.get(seg);
      if (!child) {
        const full = node.path ? node.path + '/' + seg : seg;
        child = {
          path: full,
          label: seg,
          depth: node.depth + 1,
          children: new Map(),
          fileIndices: [],
          weight: 0,
          fileCount: 0,
          coupling: 0,
        };
        node.children.set(seg, child);
      }
      node = child;
    }
    node.fileIndices.push(i);
  }

  const fileWeight = (i: number) => 1 + Math.log2(Math.max(2, atlas.nodes[i].lines)) * 0.42;
  const aggregate = (node: TreeNode): number => {
    let weight = 0;
    let count = node.fileIndices.length;
    let coup = 0;
    for (const fi of node.fileIndices) {
      weight += fileWeight(fi);
      coup += atlas.nodes[fi].inDeg + atlas.nodes[fi].outDeg;
    }
    for (const child of node.children.values()) {
      weight += aggregate(child);
      count += child.fileCount;
      coup += child.coupling;
    }
    node.weight = Math.max(0.5, weight);
    node.fileCount = count;
    node.coupling = coup;
    return node.weight;
  };
  aggregate(root);

  const districts: AtlasDistrict[] = [];
  const placements: AtlasPlacement[] = new Array(n);
  const logMaxCoupling = Math.log2(1 + maxCoupling);
  const logMaxLines = Math.log2(1 + maxLines);

  const layoutNode = (node: TreeNode, box: Rect) => {
    const districtIdx = districts.length;
    const baseY = node.depth * DISTRICT_BASE_STEP;
    districts.push({
      path: node.path,
      label: node.label,
      depth: node.depth,
      x: box.x + box.w * 0.5,
      z: box.z + box.d * 0.5,
      w: box.w,
      d: box.d,
      y: baseY,
      fileCount: node.fileCount,
      coupling: node.coupling,
    });

    const streetPad = node.depth === 0 ? 1.2 : Math.max(0.32, 0.95 - node.depth * 0.16);
    const inner = inset(box, streetPad);

    type Entry =
      { kind: 'dir'; node: TreeNode; weight: number } | { kind: 'file'; index: number; weight: number };
    const entries: { item: Entry; weight: number }[] = [];
    for (const child of node.children.values()) {
      entries.push({ item: { kind: 'dir', node: child, weight: child.weight }, weight: child.weight });
    }
    for (const fi of node.fileIndices) {
      const w = fileWeight(fi);
      entries.push({ item: { kind: 'file', index: fi, weight: w }, weight: w });
    }

    treemap(entries, inner, (entry, cell) => {
      if (entry.kind === 'dir') {
        layoutNode(entry.node, cell);
        return;
      }
      const fi = entry.index;
      const file = atlas.nodes[fi];
      const coupling = file.inDeg + file.outDeg;
      const pad = Math.min(0.45, cell.w * 0.14, cell.d * 0.14);
      const bw = Math.max(0.32, cell.w - pad * 2);
      const bd = Math.max(0.32, cell.d - pad * 2);
      // Keep tall skyscrapers from becoming ultra-thin slivers.
      const aspect = Math.max(bw, bd) / Math.max(0.01, Math.min(bw, bd));
      const clampedW = aspect > 3.2 && bw > bd ? bd * 3.2 : bw;
      const clampedD = aspect > 3.2 && bd > bw ? bw * 3.2 : bd;
      const height =
        0.55 +
        (Math.log2(1 + coupling) / logMaxCoupling) * 4.8 +
        (Math.log2(1 + file.lines) / logMaxLines) * 1.9;
      placements[fi] = {
        index: fi,
        district: districtIdx,
        cityX: cell.x + cell.w * 0.5,
        cityZ: cell.z + cell.d * 0.5,
        cityW: Math.min(clampedW, Math.max(1.2, extent * 0.14)),
        cityD: Math.min(clampedD, Math.max(1.2, extent * 0.14)),
        cityH: height,
        cityBaseY: baseY + DISTRICT_BASE_STEP * 0.5,
        terrainX: 0,
        terrainZ: 0,
        terrainW: 1,
        terrainD: 1,
        terrainH: height * 0.92,
        terrainBaseY: 0,
        isTest: isTest[fi] === 1,
        cycleGroup: cycleOf.get(file.path) ?? -1,
        coupling,
        floors: Math.max(1, file.symbols.length || Math.min(6, Math.ceil(file.lines / 60))),
      };
    });
  };

  layoutNode(root, { x: -extent * 0.5, z: -extent * 0.5, w: extent, d: extent });

  // Compute semantic terrain layout & elevation field.
  const { xs, zs, terrain } = computeSemanticPositions(atlas, extent);
  const baseFootprint = Math.max(0.6, Math.min(2.6, (extent * 0.48) / Math.sqrt(Math.max(4, n))));
  for (let i = 0; i < n; i++) {
    const p = placements[i];
    const file = atlas.nodes[i];
    const footprint = baseFootprint * (0.72 + 0.52 * (Math.log2(1 + file.lines) / logMaxLines));
    p.terrainX = xs[i];
    p.terrainZ = zs[i];
    p.terrainW = footprint;
    p.terrainD = footprint;
    p.terrainBaseY = sampleTerrainHeight(terrain.heights, terrain.grid, extent, xs[i], zs[i]);
  }

  // Compute 3D hierarchically bundled Bezier control points in BOTH spaces.
  const districtCity = districts;
  const terrainDistrictCentroid = new Map<number, [number, number, number]>();
  for (let i = 0; i < n; i++) {
    const p = placements[i];
    const cur = terrainDistrictCentroid.get(p.district);
    if (cur) {
      cur[0] += p.terrainX;
      cur[1] += p.terrainZ;
      cur[2] += 1;
    } else {
      terrainDistrictCentroid.set(p.district, [p.terrainX, p.terrainZ, 1]);
    }
  }

  const maxVisualArcs = 6000;
  const arcCount = Math.min(atlas.edges.length, maxVisualArcs);
  const arcs: AtlasBundleArc[] = new Array(arcCount);
  const bundleStrength = 0.52;

  for (let e = 0; e < arcCount; e++) {
    const edge = atlas.edges[e];
    const a = placements[edge.from];
    const b = placements[edge.to];
    const da = districtCity[a.district];
    const db = districtCity[b.district];

    // City control points pulled toward parent district centroids & arched overhead.
    const cAx = a.cityX;
    const cAy = a.cityBaseY + a.cityH;
    const cAz = a.cityZ;
    const cBx = b.cityX;
    const cBy = b.cityBaseY + b.cityH;
    const cBz = b.cityZ;
    const cDist = Math.hypot(cBx - cAx, cBz - cAz);
    const sameDistrict = a.district === b.district;
    const cLift = Math.max(cAy, cBy) + Math.min(18, 1.3 + cDist * (sameDistrict ? 0.16 : 0.23));
    const c1x = sameDistrict ? cAx + (cBx - cAx) * 0.3 : cAx * (1 - bundleStrength) + da.x * bundleStrength;
    const c1z = sameDistrict ? cAz + (cBz - cAz) * 0.3 : cAz * (1 - bundleStrength) + da.z * bundleStrength;
    const c2x = sameDistrict ? cAx + (cBx - cAx) * 0.7 : cBx * (1 - bundleStrength) + db.x * bundleStrength;
    const c2z = sameDistrict ? cAz + (cBz - cAz) * 0.7 : cBz * (1 - bundleStrength) + db.z * bundleStrength;

    // Terrain control points pulled toward semantic neighborhood centroids.
    const tAx = a.terrainX;
    const tAy = a.terrainBaseY + a.terrainH;
    const tAz = a.terrainZ;
    const tBx = b.terrainX;
    const tBy = b.terrainBaseY + b.terrainH;
    const tBz = b.terrainZ;
    const tDist = Math.hypot(tBx - tAx, tBz - tAz);
    const tLift = Math.max(tAy, tBy) + Math.min(18, 1.4 + tDist * (sameDistrict ? 0.16 : 0.22));
    const tda = terrainDistrictCentroid.get(a.district)!;
    const tdb = terrainDistrictCentroid.get(b.district)!;
    const tdaX = tda[0] / tda[2],
      tdaZ = tda[1] / tda[2];
    const tdbX = tdb[0] / tdb[2],
      tdbZ = tdb[1] / tdb[2];
    const t1x = sameDistrict ? tAx + (tBx - tAx) * 0.3 : tAx * (1 - bundleStrength) + tdaX * bundleStrength;
    const t1z = sameDistrict ? tAz + (tBz - tAz) * 0.3 : tAz * (1 - bundleStrength) + tdaZ * bundleStrength;
    const t2x = sameDistrict ? tAx + (tBx - tAx) * 0.7 : tBx * (1 - bundleStrength) + tdbX * bundleStrength;
    const t2z = sameDistrict ? tAz + (tBz - tAz) * 0.7 : tBz * (1 - bundleStrength) + tdbZ * bundleStrength;

    arcs[e] = {
      edgeIndex: e,
      from: edge.from,
      to: edge.to,
      weight: edge.weight,
      typeOnly: edge.typeOnly,
      city: [cAx, cAy, cAz, c1x, cLift, c1z, c2x, cLift, c2z, cBx, cBy, cBz],
      terrain: [tAx, tAy, tAz, t1x, tLift, t1z, t2x, tLift, t2z, tBx, tBy, tBz],
    };
  }

  return {
    extent,
    placements,
    districts,
    arcs,
    terrain,
    maxCoupling,
    maxLines,
    cycleCount: group,
    testCount,
    indexByPath,
  };
}
