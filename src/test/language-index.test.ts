import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import type { MemoryIndex } from '../renderer/browser/memory.js';
import { checkBoundaries, type BoundaryPolicy } from '../shared/boundaries.js';
import { impact, tracedPath } from '../shared/traversal.js';
import { browserProject, desktopProject } from './indexFixtures.js';

type Index = WorkspaceIndex | MemoryIndex;

function checkEdge(index: Index, from: string, to: string, wrong?: string) {
  expect(index.detail(from).imports[0].target).toBe(to);
  expect(impact(index, to)).toMatchObject({ affected: [{ path: from, depth: 1 }], truncated: false });
  expect(tracedPath(index, from, to)).toMatchObject({ path: [from, to], truncated: false });
  if (wrong) expect(impact(index, wrong).affected).toEqual([]);
  const policy: BoundaryPolicy = { version: 1, rules: [{ id: 'blocked', from, to }] };
  const report =
    index instanceof WorkspaceIndex
      ? checkBoundaries(index.sources(''), index.resolvedImports(), policy, index.summary().warnings?.length)
      : index.execute({ type: 'boundaries', policy });
  expect(report).toMatchObject({ errors: 1, partial: false, findings: [{ from, to }] });
}

const smoke = 'test/smoke.cjs';
const rootPackage = {
  'package.json': '{"main":"./lib.js"}',
  'lib.js': '',
  'index.js': '',
  [smoke]: "require('..')",
};

it('follows the root main like Node and relinks unchanged callers after a manifest edit', async () => {
  const edit = { ...rootPackage, [smoke]: "// edit\nrequire('..')" };
  const next = { ...edit, 'package.json': '{"main":"./index.js"}' };
  desktopProject(rootPackage, (index, root) => {
    expect(createRequire(join(root, smoke)).resolve('..')).toBe(join(root, 'lib.js'));
    checkEdge(index, smoke, 'lib.js', 'index.js');
    writeFileSync(join(root, smoke), edit[smoke]);
    expect(index.refresh(undefined, undefined, [smoke]).reused).toBe(3);
    checkEdge(index, smoke, 'lib.js', 'index.js');
    writeFileSync(join(root, 'package.json'), next['package.json']);
    expect(index.refresh(undefined, undefined, ['package.json']).reused).toBe(3);
    checkEdge(index, smoke, 'index.js', 'lib.js');
  });
  checkEdge(await browserProject(rootPackage), smoke, 'lib.js', 'index.js');
  checkEdge(await browserProject(edit), smoke, 'lib.js', 'index.js');
  checkEdge(await browserProject(next), smoke, 'index.js', 'lib.js');
});

it('matches Node directory requests even when a sibling file has the same basename', async () => {
  const callers = {
    'pkg/check.cjs': ['.', './', './sub', './sub/'],
    'pkg/sub/check.cjs': ['..', '../'],
    'outside.cjs': ['./pkg/', './pkg', './pkg/.'],
  };
  const files: Record<string, string> = {
    'pkg.js': '',
    'pkg/package.json': '{"main":"./impl.js"}',
    'pkg/impl.js': '',
    'pkg/index.js': '',
    'pkg/sub.js': '',
    'pkg/sub/index.js': '',
  };
  for (const [path, ids] of Object.entries(callers)) {
    files[path] = ids.map((id) => "require('" + id + "')").join(';');
  }
  const browser = await browserProject(files);
  desktopProject(files, (desktop, root) => {
    for (const [from, ids] of Object.entries(callers)) {
      const loader = createRequire(join(root, from));
      const expected = ids.map((id) => relative(root, loader.resolve(id)).split(sep).join('/'));
      for (const index of [desktop, browser]) {
        expect(index.detail(from).imports.map(({ target }) => target)).toEqual(expected);
      }
    }
  });
});

const client = 'server/src/main/java/app/Client.java';
const model = 'server/src/main/java/model/Order.java';
const other = 'client/src/model/Order.cs';
const java = {
  [client]: 'package app;\nimport model.Order;\npublic class Client { Order order; }',
  [model]: 'package model; public class Order {}',
};
const mixed = { ...java, [other]: 'namespace model;\npublic class Order {}' };

it('preserves the Java edge and violation when a C# project is added and removed', async () => {
  desktopProject(java, (index, root) => {
    checkEdge(index, client, model);
    const path = join(root, other);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, mixed[other]);
    expect(index.refresh(undefined, undefined, [other]).reused).toBe(2);
    checkEdge(index, client, model, other);
    unlinkSync(path);
    expect(index.refresh(undefined, undefined, [other]).reused).toBe(2);
    checkEdge(index, client, model);
  });
  checkEdge(await browserProject(java), client, model);
  checkEdge(await browserProject(mixed), client, model, other);
});

const rates = { 'rates.ts': 'export const {\n  tax: salesTax\n} = { tax: 3 };' };
function checkBinding(index: Index) {
  expect(index.detail('rates.ts').symbols).toEqual([{ name: 'salesTax', kind: 'constant', line: 2 }]);
  expect(index.search('symbols', 'salesTax', 10)).toMatchObject([
    { path: 'rates.ts', label: 'salesTax', kind: 'constant', line: 2 },
  ]);
}

it('indexes only the local binding at its declaration line in both hosts', async () => {
  desktopProject(rates, checkBinding);
  checkBinding(await browserProject(rates));
});

const prices = {
  'prices/package.json': JSON.stringify({
    name: 'prices',
    exports: {
      '.': { 'node-addons': './native.js', default: './fallback.js' },
      './first': { 'module-sync': './fallback.js', 'node-addons': './native.js' },
      './nested': { node: { 'node-addons': { require: './native.js' } }, default: './fallback.js' },
    },
  }),
  'prices/native.js': '',
  'prices/fallback.js': '',
  'prices/cart.js':
    "import 'prices'; require('prices'); require('prices/first'); require('prices/nested'); import 'prices/nested'",
};

it('matches Node require resolution and keeps condition order and nested loader choices', async () => {
  function check(index: Index) {
    expect(index.detail('prices/cart.js').imports.map(({ target }) => target)).toEqual([
      'prices/native.js',
      'prices/native.js',
      'prices/fallback.js',
      'prices/native.js',
      'prices/fallback.js',
    ]);
  }
  desktopProject(prices, (index, root) => {
    const loader = createRequire(join(root, 'prices/cart.js'));
    for (const dep of index.detail('prices/cart.js').imports) {
      if (dep.loader === 'require') expect(join(root, dep.target!)).toBe(loader.resolve(dep.specifier));
    }
    check(index);
  });
  check(await browserProject(prices));
});

const cjs = {
  'start.cjs': "require('./settings')",
  'settings.cjs': 'module.exports = 0',
  'settings.json': '{}',
  'read.js': "require('./config')",
  'config.ts': '',
  'config.js': '',
  'dir.cjs': "require('./pkg')",
  'pkg.ts': '',
  'pkg/index.js': '',
  'pkg/index.ts': '',
  'api.cjs': "require('./api')",
  'api/package.json': '{"main":"./main"}',
  'api/main.json': '{}',
  'api/main.ts': '',
};
it('prefers Node runtime targets for CommonJS and exposes their actual impact and boundary violations', async () => {
  const browser = await browserProject(cjs);
  desktopProject(cjs, (desktop, root) => {
    for (const [from, wrong] of [
      ['start.cjs', 'settings.cjs'],
      ['read.js', 'config.ts'],
      ['dir.cjs', 'pkg.ts'],
      ['api.cjs', 'api/main.ts'],
    ]) {
      const loader = createRequire(join(root, from));
      const name = desktop.detail(from).imports[0].specifier;
      const expected = relative(root, loader.resolve(name)).split(sep).join('/');
      for (const index of [desktop, browser]) checkEdge(index, from, expected, wrong);
    }
  });
});

it.each(['vue', 'svelte'])('only interprets complete script attributes in %s', async (extension) => {
  const from = 'Cart.' + extension;
  const files = {
    [from]: [
      '<script setup lang="ts" data-src="./archive.ts" data-type="application/json" title="> src=\'./archive.ts\'">',
      'import { quote } from "./live";',
      'const currentTotal = quote();',
      '</script>',
      '<script src="./actual.ts"></script>',
    ].join('\n'),
    'archive.ts': '',
    'live.ts': 'export function quote() {}',
    'actual.ts': '',
  };
  function check(index: Index) {
    checkEdge(index, from, 'live.ts', 'archive.ts');
    expect(index.detail(from).imports).toMatchObject([
      { target: 'live.ts', line: 2 },
      { target: 'actual.ts', line: 5 },
    ]);
    expect(index.detail(from).symbols).toContainEqual({ name: 'currentTotal', kind: 'constant', line: 3 });
  }
  desktopProject(files, check);
  check(await browserProject(files));
});

it('ignores non-buildable basenames when choosing the Go package target', async () => {
  const files = {
    'go.mod': 'module example.org/store\n',
    'cmd/cart.go': 'package main\nimport "example.org/store/prices"',
    'prices/_old.go': 'package prices',
    'prices/live.go': 'package prices',
    'prices/a_test.go': 'package prices',
  };
  const check = (index: Index) => checkEdge(index, 'cmd/cart.go', 'prices/live.go', 'prices/_old.go');
  desktopProject(files, check);
  check(await browserProject(files));
});

it('decodes identifier escapes for symbol lookup but preserves literal source and line', async () => {
  const files = { 'price.mjs': '// prices\nexport function \\u0063harge() {}' };
  function check(index: Index) {
    expect(index.search('symbols', 'charge', 10)).toMatchObject([
      { path: 'price.mjs', line: 2, label: 'charge' },
    ]);
    expect(index.search('text', 'charge', 10)).toEqual([]);
  }
  desktopProject(files, check);
  check(await browserProject(files));
});

it.each(['10', '11'])(
  'rebuilds version %s facts on reopening an unchanged project and reuses the corrected cache',
  (version) => {
    const project = { ...rootPackage, ...mixed, ...rates, ...prices, ...cjs };
    const home = mkdtempSync(join(tmpdir(), 'language-cache-'));
    const root = join(home, 'workspace');
    const cache = join(home, 'index.sqlite');
    function scan(reused: number) {
      const index = new WorkspaceIndex(root, cache);
      try {
        const summary = index.refresh();
        expect(summary.reused).toBe(reused);
        checkEdge(index, smoke, 'lib.js', 'index.js');
        checkEdge(index, client, model, other);
        checkBinding(index);
        checkEdge(index, 'start.cjs', 'settings.json', 'settings.cjs');
        expect(index.detail('prices/cart.js').imports[0].target).toBe('prices/native.js');
        return summary.updated;
      } finally {
        index.close();
      }
    }
    try {
      for (const [file, source] of Object.entries(project)) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), source);
      }
      const before = scan(0);
      // Reproduce the old persisted facts without touching any file stamps.
      const db = new DatabaseSync(cache);
      try {
        db.prepare('UPDATE metadata SET version=?').run(version);
        db.exec('DELETE FROM symbol_index; DELETE FROM symbols;');
        const redirect = db.prepare('UPDATE dependencies SET target=? WHERE src=?');
        redirect.run('settings.cjs', 'start.cjs');
        redirect.run('index.js', smoke);
        redirect.run(other, client);
        redirect.run('prices/fallback.js', 'prices/cart.js');
      } finally {
        db.close();
      }
      const rebuilt = scan(0);
      expect(rebuilt).toBeGreaterThan(before);
      expect(scan(Object.keys(project).length)).toBe(rebuilt);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
