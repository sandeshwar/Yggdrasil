/**
 * Reproducible synthetic local workload. Run npm run build:main first.
 * node scripts/benchmark.mjs [files] [queries]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';

const count = Number(process.argv[2] ?? 10000);
const queries = Number(process.argv[3] ?? 50);
assert(Number.isSafeInteger(count) && count >= 100 && count <= 500000);
assert(Number.isSafeInteger(queries) && queries >= 5 && queries <= 10000);

function time(action) {
  const start = performance.now();
  action();
  return Math.round((performance.now() - start) * 100) / 100;
}
function latency(action) {
  const times = Array.from({ length: queries }, (_, i) => time(() => action((9973 * i + 79) % count))).sort(
    (a, b) => a - b,
  );
  return { p50: times[Math.ceil(queries * 0.5) - 1], p95: times[Math.ceil(queries * 0.95) - 1] };
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-bench-'));
const root = path.join(temp, 'repo');
const cache = path.join(temp, 'workspace.sqlite');
const folder = (i) => 'service' + Math.floor(i / 100);
const filename = (i) => folder(i) + '/order' + i + '.ts';
const diskPath = (i) => path.join(root, filename(i));
const fixture = (i) => {
  const next = (i + 1) % count;
  return `import { loadOrder${next} } from '../${folder(next)}/order${next}';

export interface Order${i} {
  readonly id: string;
  readonly quantity: number;
  readonly currency: string;
}

export function loadOrder${i}(input: Order${i}, retry: boolean) {
  if (retry) return loadOrder${next}(input, false);
  if (input.quantity < 0) throw new Error("Invalid order #${i}.");
  return { ...input, updated: Date.now() };
}
`;
};
let index;
try {
  const generate = time(() => {
    fs.mkdirSync(root);
    for (let i = 0; i < count; i++) {
      if (i % 100 === 0) fs.mkdirSync(path.join(root, folder(i)));
      fs.writeFileSync(diskPath(i), fixture(i));
    }
  });
  console.error('Generated', count, 'TypeScript files, indexing...');
  let summary;
  const cold = time(() => {
    index = new WorkspaceIndex(root, cache);
    summary = index.refresh();
  });
  assert.equal(summary.files, count);
  assert.equal(summary.edges, count);
  assert(summary.symbols >= count * 2);
  index.close();
  const size = fs.statSync(cache).size;
  const reopen = time(() => {
    index = new WorkspaceIndex(root, cache);
    assert.equal(index.refresh().reused, count);
  });
  const edit = time(() => {
    fs.appendFileSync(diskPath(0), '\nexport const changedSentinel = true;\n');
    assert.equal(index.refresh().reused, count - 1);
    assert.equal(index.search('symbols', 'changedSentinel', 1)[0].path, filename(0));
  });
  const lookups = {
    files: latency((i) => assert.equal(index.search('files', filename(i), 80)[0].path, filename(i))),
    symbols: latency((i) => assert.equal(index.search('symbols', 'loadOrder' + i, 80)[0].path, filename(i))),
    text: latency((i) => assert.equal(index.search('text', 'order #' + i + '.', 80)[0].path, filename(i))),
    commonText: latency(() => assert.equal(index.search('text', 'currency', 80).length, 80)),
    detail: latency((i) => assert.equal(index.detail(filename(i)).imports.length, 1)),
    graph: latency((i) => assert.equal(index.graph(filename(i), 2, 80).nodes.length, 5)),
  };
  const overview = time(() => assert.equal(index.graph(null, 1, 80).nodes.length, 80));
  const architecture = time(() => {
    const graph = index.architecture('', 80);
    assert.equal(graph.nodes.length, Math.min(80, Math.ceil(count / 100)));
    assert.equal(graph.nodes[0].language, 'Folder');
    if (count > 100) assert(graph.edges.length > 0);
  });
  const subtree = time(() => assert.equal(index.architecture('service0', 80).nodes.length, 80));
  console.log(
    JSON.stringify(
      {
        runtime: process.version,
        os: os.platform(),
        arch: os.arch(),
        count,
        queries,
        symbols: summary.symbols,
        edges: summary.edges,
        sizeMiB: +(size / 2 ** 20).toFixed(2),
        peakRSSMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
        milliseconds: { generate, cold, reopen, edit, overview, architecture, subtree, lookups },
      },
      null,
      2,
    ),
  );
} finally {
  index?.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
