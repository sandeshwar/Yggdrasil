/**
 * Synthetic index stress workload, including many-to-one imports and
 * a folder-wide redirection. Build the main project before invoking.
 * node scripts/benchmark-polyglot.mjs [files-per-language-per-layer] [queries]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';
import { impact, trace } from '../dist-electron/main/shared/traversal.js';

const width = Number(process.argv[2] ?? 800);
const queries = Number(process.argv[3] ?? 50);
assert(Number.isInteger(width) && width >= 32 && width <= 10000);
assert(Number.isInteger(queries) && queries >= 5 && queries <= 10000);

const layers = ['gateway', 'services', 'policy', 'store', 'foundation'];
const languages = ['TypeScript', 'Python', 'Go', 'Java', 'C++'];
const fanout = 16;
const modules = width * layers.length * languages.length;
const edgesPerLayer = width * fanout * languages.length;
const rootFiles = {
  'go.mod': 'module warehouse.example/orders\n\ngo 1.23\n',
  'package.json': JSON.stringify({ dependencies: { react: '19.0.0' } }),
  'requirements.txt': 'fastapi>=0.100\n',
};

function location(language, layer, i) {
  const suffix = {
    TypeScript: 'web/order' + i + '.ts',
    Python: 'billing/order' + i + '.py',
    Go: 'rates/order' + i + '/api.go',
    Java: 'fulfillment/Order' + layer + i + '.java',
    'C++': 'native/order' + i + '.hpp',
  }[language];
  return layer + '/' + suffix;
}
function symbol(language, layer, i, n = 0) {
  return 'Adjust_' + language.replace('++', 'pp') + '_' + layer + '_' + i + '_' + n;
}
const marker = (language, layer, i) => 'record/' + language + '/' + layer + '/' + i + ':';

function dependencies(i) {
  // Every module imports its peer in the next layer plus rotating peers.
  // Also include module zero so selected hubs have width inbound links.
  const ids = new Set([i, 0]);
  for (let n = 1; ids.size < fanout; n++) ids.add((i + n) % width);
  return ids;
}

function content(language, layer, i, next) {
  const lines = [(language === 'Python' ? '# ' : '// ') + marker(language, layer, i)];
  if (language === 'Java') lines.push('package ' + layer + '.fulfillment;');
  if (language === 'Go') lines.push('package order' + i);
  if (language === 'C++') lines.push('#pragma once');
  if (next) {
    for (const j of dependencies(i)) {
      const other = {
        TypeScript: "import '../../" + next + '/web/order' + j + "';",
        Python: 'import ' + next + '.billing.order' + j,
        Go: 'import _ "warehouse.example/orders/' + next + '/rates/order' + j + '"',
        Java: 'import ' + next + '.fulfillment.Order' + next + j + ';',
        'C++': '#include "../../' + next + '/native/order' + j + '.hpp"',
      };
      lines.push(other[language]);
    }
  }
  if (language === 'Java') lines.push('public final class Order' + layer + i + ' {');
  for (let n = 0; n < 6; n++) {
    const name = symbol(language, layer, i, n);
    const price = ((i + n) % 97) + 1;
    lines.push('');
    if (language === 'Python') {
      lines.push(
        'def ' + name + '(quantity: int, discount: int) -> int:',
        '    if quantity <= 0:',
        '        return 0',
        '    gross = quantity * ' + price,
        '    return max(0, gross - discount)',
      );
    } else if (language === 'Go') {
      lines.push(
        'func ' + name + '(quantity, discount int) int {',
        '    if quantity <= 0 { return 0 }',
        '    gross := quantity * ' + price,
        '    if discount > gross { return 0 }',
        '    return gross - discount',
        '}',
      );
    } else {
      const signature = {
        TypeScript: 'export function ' + name + '(quantity: number, discount: number) {',
        Java: 'public static long ' + name + '(long quantity, long discount) {',
        'C++': 'inline long ' + name + '(long quantity, long discount) {',
      };
      lines.push(
        signature[language],
        '    if (quantity <= 0) return 0;',
        '    ' + (language === 'TypeScript' ? 'const' : 'long') + ' gross = quantity * ' + price + ';',
        '    return discount > gross ? 0 : gross - discount;',
        '}',
      );
    }
  }
  if (language === 'Java') lines.push('}');
  return lines.join('\n') + '\n';
}

const elapsed = (fn) => {
  const start = performance.now();
  fn();
  return +(performance.now() - start).toFixed(2);
};
function sample(fn) {
  const times = Array.from({ length: queries }, (_, n) =>
    elapsed(() => fn(languages[n % languages.length], (n * 43 + 7) % width)),
  ).sort((a, b) => a - b);
  return { p50: times[Math.ceil(queries * 0.5) - 1], p95: times[Math.ceil(queries * 0.95) - 1] };
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-mixed-'));
const root = path.join(temp, 'repo');
const cache = path.join(temp, 'index.sqlite');
let index;
let lines = 0;
let bytes = 0;
function write(file, source) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
  lines += source.trimEnd().split('\n').length;
  bytes += Buffer.byteLength(source);
}
try {
  const generate = elapsed(() => {
    for (const [file, source] of Object.entries(rootFiles)) write(file, source);
    for (const language of languages) {
      for (const [level, layer] of layers.entries()) {
        for (let i = 0; i < width; i++)
          write(location(language, layer, i), content(language, layer, i, layers[level + 1]));
      }
    }
  });
  console.error('Generated', modules, 'modules,', lines, 'lines, indexing...');
  let summary;
  const cold = elapsed(() => {
    index = new WorkspaceIndex(root, cache);
    summary = index.refresh();
  });
  assert.equal(summary.files, modules + Object.keys(rootFiles).length);
  assert.equal(summary.edges, edgesPerLayer * (layers.length - 1));
  assert(summary.symbols >= modules * 6);
  assert.deepEqual(summary.warnings, []);
  assert(summary.frameworks.some((f) => f.name === 'React'));
  assert(summary.frameworks.some((f) => f.name === 'FastAPI'));
  for (const language of languages) {
    assert.equal(summary.languages.find((row) => row.name === language)?.count, width * layers.length);
  }
  index.close();
  const size = fs.statSync(cache).size;
  const reopen = elapsed(() => {
    index = new WorkspaceIndex(root, cache);
    assert.equal(index.refresh().reused, summary.files);
  });
  const architecture = elapsed(() => {
    const graph = index.architecture('', 80);
    assert.equal(graph.truncated, false);
    assert.equal(graph.edges.length, layers.length - 1);
    assert(graph.edges.every((link) => link.weight === edgesPerLayer));
  });
  const lookups = {
    symbol: sample((language, i) => {
      const hit = index.search('symbols', symbol(language, 'gateway', i), 80)[0];
      assert.equal(hit?.path, location(language, 'gateway', i));
    }),
    text: sample((language, i) => {
      const hit = index.search('text', marker(language, 'policy', i), 80)[0];
      assert.equal(hit?.path, location(language, 'policy', i));
      assert.equal(hit.line, 1);
    }),
    trace: sample((language, i) => {
      const route = trace(index, location(language, 'gateway', i), location(language, 'foundation', i));
      assert.equal(route.path.length, layers.length);
      assert.equal(route.truncated, false);
    }),
    hub: sample((language) => {
      const upstream = impact(index, location(language, 'services', 0));
      assert.equal(upstream.affected.length, Math.min(500, width));
      assert.equal(upstream.truncated, width > 500);
    }),
  };
  const rewrite = elapsed(() => {
    for (let i = 0; i < width; i++) {
      const file = location('TypeScript', 'services', i);
      fs.writeFileSync(path.join(root, file), content('TypeScript', 'services', i, 'store'));
    }
  });
  let updated;
  const refresh = elapsed(() => {
    updated = index.refresh();
  });
  assert.equal(updated.reused, summary.files - width);
  assert.equal(updated.edges, summary.edges);
  const changed = index.architecture('', 80);
  assert.equal(
    changed.edges.find((e) => e.from === 'services' && e.to === 'policy')?.weight,
    edgesPerLayer - width * fanout,
  );
  assert.equal(changed.edges.find((e) => e.from === 'services' && e.to === 'store')?.weight, width * fanout);
  const route = trace(index, location('TypeScript', 'gateway', 0), location('TypeScript', 'foundation', 0));
  assert.equal(route.path.length, layers.length - 1);
  assert(route.path.every((p) => !p.startsWith('policy/')));
  console.log(
    JSON.stringify(
      {
        runtime: process.version,
        os: os.platform(),
        arch: os.arch(),
        modules,
        lines,
        queries,
        fanout,
        symbols: summary.symbols,
        edges: summary.edges,
        edited: width,
        reused: updated.reused,
        sourceMiB: +(bytes / 2 ** 20).toFixed(2),
        cacheMiB: +(size / 2 ** 20).toFixed(2),
        peakRSSMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
        milliseconds: { generate, cold, reopen, architecture, rewrite, refresh, lookups },
      },
      null,
      2,
    ),
  );
} finally {
  index?.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
