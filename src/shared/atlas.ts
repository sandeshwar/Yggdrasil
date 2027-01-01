export const ATLAS_NODE_LIMIT = 12000;
export const ATLAS_EDGE_LIMIT = 36000;
export const ATLAS_SYMBOL_LIMIT = 16;

export type AtlasQuery = { type: 'atlas'; dir?: string };

export type AtlasSymbol = {
  name: string;
  kind: string;
  line: number;
};

export type AtlasNode = {
  path: string;
  language: string;
  lines: number;
  bytes: number;
  inDeg: number;
  outDeg: number;
  symbolCount: number;
  symbols: AtlasSymbol[];
};

export type AtlasEdge = {
  from: number;
  to: number;
  weight: number;
  typeOnly: boolean;
};

export type AtlasResult = {
  dir: string;
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  totalFiles: number;
  truncated: boolean;
};

export type AtlasFileInput = {
  path: string;
  language: string;
  lines: number;
  bytes: number;
};

export type AtlasEdgeInput = {
  from: string;
  to: string;
  typeOnly: boolean;
};

export type AtlasSymbolInput = {
  count: number;
  items: AtlasSymbol[];
};

const comparePath = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

export function buildAtlas(
  dir: string,
  files: Iterable<AtlasFileInput>,
  edges: Iterable<AtlasEdgeInput>,
  symbolsFor: (path: string) => AtlasSymbolInput,
  nodeLimit = ATLAS_NODE_LIMIT,
  edgeLimit = ATLAS_EDGE_LIMIT,
): AtlasResult {
  const prefix = dir ? dir + '/' : '';
  const inScope = new Map<string, AtlasFileInput>();
  for (const file of files) {
    if (!prefix || file.path.startsWith(prefix)) inScope.set(file.path, file);
  }
  const totalFiles = inScope.size;
  const degree = new Map<string, { inDeg: number; outDeg: number }>();
  const rawEdges = new Map<string, { from: string; to: string; weight: number; typeOnly: boolean }>();
  let truncated = totalFiles > nodeLimit;

  const ensureDegree = (path: string) => {
    let entry = degree.get(path);
    if (!entry) {
      entry = { inDeg: 0, outDeg: 0 };
      degree.set(path, entry);
    }
    return entry;
  };

  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!inScope.has(edge.from) || !inScope.has(edge.to)) continue;
    const key = edge.from + '\0' + edge.to;
    const existing = rawEdges.get(key);
    if (existing) {
      existing.weight += 1;
      existing.typeOnly = existing.typeOnly && edge.typeOnly;
    } else {
      if (rawEdges.size >= edgeLimit * 2 && totalFiles > nodeLimit) {
        truncated = true;
        continue;
      }
      rawEdges.set(key, { from: edge.from, to: edge.to, weight: 1, typeOnly: edge.typeOnly });
      ensureDegree(edge.from).outDeg += 1;
      ensureDegree(edge.to).inDeg += 1;
    }
  }

  let selected = [...inScope.values()];
  if (selected.length > nodeLimit) {
    selected.sort((a, b) => {
      const da = degree.get(a.path);
      const db = degree.get(b.path);
      const sa = (da?.inDeg ?? 0) + (da?.outDeg ?? 0);
      const sb = (db?.inDeg ?? 0) + (db?.outDeg ?? 0);
      return sb - sa || b.lines - a.lines || comparePath(a.path, b.path);
    });
    selected = selected.slice(0, nodeLimit);
  }
  selected.sort((a, b) => comparePath(a.path, b.path));

  const indexOf = new Map<string, number>();
  const nodes: AtlasNode[] = selected.map((file, i) => {
    indexOf.set(file.path, i);
    const sym = symbolsFor(file.path);
    return {
      path: file.path,
      language: file.language,
      lines: file.lines,
      bytes: file.bytes,
      inDeg: 0,
      outDeg: 0,
      symbolCount: sym.count,
      symbols: sym.items.slice(0, ATLAS_SYMBOL_LIMIT),
    };
  });

  const collected: AtlasEdge[] = [];
  for (const edge of rawEdges.values()) {
    const from = indexOf.get(edge.from);
    const to = indexOf.get(edge.to);
    if (from === undefined || to === undefined) continue;
    collected.push({ from, to, weight: edge.weight, typeOnly: edge.typeOnly });
  }
  collected.sort(
    (a, b) =>
      b.weight - a.weight || Number(a.typeOnly) - Number(b.typeOnly) || a.from - b.from || a.to - b.to,
  );
  if (collected.length > edgeLimit) {
    truncated = true;
    collected.length = edgeLimit;
  }
  for (const edge of collected) {
    nodes[edge.from].outDeg += 1;
    nodes[edge.to].inDeg += 1;
  }

  return { dir, nodes, edges: collected, totalFiles, truncated };
}
