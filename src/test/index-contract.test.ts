import { File as NodeFile } from 'node:buffer';
import fs, { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { checkBoundaries, type BoundaryPolicy } from '../shared/boundaries.js';
import { dependencyMap, validateShard } from '../shared/catalog.js';
import { dataflow, isDataflowQuery } from '../shared/dataflow.js';
import { knowledge, isKnowledgeQuery } from '../shared/knowledge.js';
import { runAnalysis, type AnalysisIndex } from '../shared/analysisQuery.js';
import { browserProject, desktopProject } from './indexFixtures.js';

async function checkHosts(files: Record<string, string>, check: (index: AnalysisIndex) => void) {
  desktopProject(files, check);
  check(await browserProject(files));
}

const policy: BoundaryPolicy = { version: 1, rules: [{ id: 'blocked', from: 'src', to: 'db' }] };
const project = {
  'src/ok.ts': 'export {}',
  'src/inner/blocked.ts': "import '../../db/file'",
  'db/file.ts': 'export {}',
};
it.each([
  ['src/inner/', 1],
  ['src/*', 1],
  ['src/**', 0],
] as const)(
  'resolves nested directory exceptions without dropping child rules for %s',
  async (pattern, errors) => {
    const files = {
      ...project,
      '.gitignore': pattern + '\n*.hidden\n',
      'src/.gitignore': '!inner/\n!ok.ts\n',
      'src/inner/private.hidden': 'hidden',
    };
    desktopProject(files, (db) => {
      expect(db.contains('src/inner/private.hidden')).toBe(false);
      expect(
        checkBoundaries(db.sources(''), db.resolvedImports(), policy, db.summary().warnings?.length),
      ).toMatchObject({ partial: false, errors });
    });
    const browser = await browserProject(files);
    expect(browser.firstPaths(10)).not.toContain('src/inner/private.hidden');
    expect(browser.execute({ type: 'boundaries', policy })).toMatchObject({ partial: false, errors });
  },
);

it('distinguishes browser I/O failures from binary or invalid UTF-8 content', async () => {
  const files = new Map<string, Blob>(
    Object.entries(project).map(([name, text]) => [name, new NodeFile([text], name) as unknown as Blob]),
  );
  files.set('binary', new Blob([new Uint8Array([0])]));
  files.set('invalid', new Blob([new Uint8Array([255])]));
  vi.spyOn(files.get('src/inner/blocked.ts')!, 'arrayBuffer').mockRejectedValueOnce(new Error('missing'));
  const build = () => MemoryIndex.build({ name: 'demo', skipped: 0, files });
  const partial = await build();
  expect(partial.execute({ type: 'boundaries', policy })).toMatchObject({ partial: true, indexWarnings: 1 });
  expect((await build()).execute({ type: 'boundaries', policy })).toMatchObject({
    partial: false,
    errors: 1,
  });
});

it('reports a delayed resolver read failure on the active scan and recovers on a sweep', () => {
  const config = JSON.stringify({ compilerOptions: { paths: { dbx: ['./db/file'] } } });
  desktopProject({ 'src/user.ts': 'export {}', 'db/file.ts': '', 'tsconfig.json': config }, (index, root) => {
    writeFileSync(join(root, 'another.txt'), '');
    const prior = index.refresh();
    writeFileSync(join(root, 'tsconfig.json'), config + ' ');
    writeFileSync(join(root, 'src/user.ts'), "import 'dbx'");
    const current = index.refresh(undefined, undefined, ['src/user.ts']);
    expect(prior.warnings).toEqual([]);
    expect(current.warnings).toEqual(['Could not read manifest tsconfig.json']);
    expect(index.detail('src/user.ts').imports[0].target).toBeUndefined();
    expect(index.refresh().warnings).toEqual([]);
    expect(index.detail('src/user.ts').imports[0].target).toEqual('db/file.ts');
  });
});

it('honors package exports denials and keeps legacy package lookup without exports', async () => {
  await checkHosts(
    {
      'lib/package.json': JSON.stringify({
        name: 'lib',
        main: './legacy.cjs',
        exports: { '.': { import: './esm.mjs' }, './private': null },
      }),
      'lib/legacy.cjs': '',
      'lib/esm.mjs': '',
      'lib/private.js': '',
      'lib/absent.js': '',
      'other/package.json': JSON.stringify({ name: 'other', main: './entry.cjs' }),
      'other/entry.cjs': '',
      'app.ts':
        "require('lib'); require('lib/private'); import 'lib/absent'; import 'lib'; require('other');",
    },
    (index) =>
      expect(index.detail('app.ts').imports.map((i) => i.target)).toEqual([
        undefined,
        undefined,
        undefined,
        'lib/esm.mjs',
        'other/entry.cjs',
      ]),
  );
});

it('leaves bare Node built-ins external even when local packages use those names', async () => {
  await checkHosts(
    {
      'local/package.json': '{"name":"fs"}',
      'local/index.js': '',
      'local/promises.js': '',
      'kit/package.json': '{"name":"kit"}',
      'kit/index.js': '',
      'app.cjs': "require('fs');require('fs/promises');require('./local');require('kit')",
    },
    (index) => {
      expect(index.detail('app.cjs').imports.map((i) => i.target)).toEqual([
        undefined,
        undefined,
        'local/index.js',
        'kit/index.js',
      ]);
    },
  );
});

it('restricts Go imports to the owning module while retaining module-free lookup', async () => {
  await checkHosts(
    {
      'go.mod': 'module example.org/app',
      'src/user.go':
        'package user\nimport "fmt"\nimport "example.org/app/nested"\nimport "example.org/app/fmt"',
      'fmt/fmt.go': 'package fmt',
      'nested/go.mod': 'module example.org/unrelated',
      'nested/library.go': 'package nested',
    },
    (index) =>
      expect(index.detail('src/user.go').imports.map((i) => i.target)).toEqual([
        undefined,
        undefined,
        'fmt/fmt.go',
      ]),
  );
  await checkHosts({ 'user.go': 'package user\nimport "lib"', 'lib/lib.go': 'package lib' }, (index) =>
    expect(index.detail('user.go').imports[0].target).toBe('lib/lib.go'),
  );
});

it.each([true, false])(
  'separates loader-specific targets for calls and return values (require first %s)',
  async (first) => {
    const statements = ["import cjs = require('dual');", "import {run} from 'dual';"];
    if (!first) statements.reverse();
    await checkHosts(
      {
        'dual/package.json': '{"name":"dual","exports":{"import":"./esm.ts","require":"./legacy.ts"}}',
        'dual/esm.ts': 'export function run(){return "esm"}',
        'dual/legacy.ts': 'export function run(){return "cjs"}',
        'app.ts': statements.join(' ') + '\nexport function probe(){return [run(),cjs.run()]}',
      },
      (index) => {
        for (const semantic of [true, false]) {
          const calls = knowledge(index, { type: 'knowledge', path: 'app.ts', line: 2, semantic });
          expect(
            calls.edges
              .filter((e) => e.kind === 'calls')
              .map((e) => [e.label, calls.nodes.find((n) => n.id === e.to)?.path]),
          ).toEqual([
            ['run', 'dual/esm.ts'],
            ['cjs.run', 'dual/legacy.ts'],
          ]);
        }
        const flow = dataflow(index, { type: 'dataflow', path: 'app.ts', line: 2 });
        expect(
          flow.edges
            .filter((e) => e.kind === 'result')
            .map((e) => [flow.nodes[e.to].label, flow.nodes[e.from].path]),
        ).toEqual([
          ['run()', 'dual/esm.ts'],
          ['cjs.run()', 'dual/legacy.ts'],
        ]);
      },
    );
  },
);

it.each(['1.0.0', '2.0.0'])('round trips the effective optional range for provider %s', (version) => {
  desktopProject(
    {
      'app/package.json': JSON.stringify({
        name: 'consumer',
        dependencies: { api: '^1.0.0' },
        optionalDependencies: { api: '^2.0.0' },
      }),
      'pkg/package.json': JSON.stringify({ name: 'api', version }),
    },
    (index) => {
      const map = dependencyMap([validateShard(JSON.parse(JSON.stringify(index.catalog('example'))))]);
      const api = map.modules.find((m) => m.name === 'api')!;
      expect(map.dependents(api)[0]).toMatchObject({
        requested: '^2.0.0',
        status: version === '2.0.0' ? 'compatible' : 'mismatch',
      });
      expect(map.impact(api).paths.length).toBe(version === '2.0.0' ? 1 : 0);
    },
  );
});

it('filters graph edges to selected nodes before truncating browser output', async () => {
  const leaves = Array.from({ length: 90 }, (_, i) => 'a' + i);
  const files = {
    'z.ts': "import './hub'",
    'hub.ts': [...leaves, 'z'].map((x) => "import './" + x + "'").join(';'),
    ...Object.fromEntries(leaves.map((x) => [x + '.ts', ''])),
  };
  const browser = await browserProject(files);
  expect(browser.edgesAmong(['hub.ts', 'z.ts'], 0)).toEqual([]);
  const graph = browser.execute({ type: 'graph', path: 'z.ts', depth: 1 });
  expect(graph).toMatchObject({
    truncated: false,
    edges: [
      { from: 'hub.ts', to: 'z.ts' },
      { from: 'z.ts', to: 'hub.ts' },
    ],
  });
  desktopProject(files, (db) => expect(db.graph('z.ts', 1, 80)).toEqual(graph));
  const dense = Object.fromEntries(
    leaves.slice(0, 20).map((x) => [
      x + '.ts',
      leaves
        .slice(0, 20)
        .map((y) => "import './" + y + "'")
        .join(';'),
    ]),
  );
  expect((await browserProject(dense)).execute({ type: 'graph', path: 'a0.ts', depth: 1 })).toMatchObject({
    truncated: true,
    edges: { length: 320 },
  });
});

it('shares indexed path and line limits without widening the request contract', () => {
  for (const type of ['knowledge', 'dataflow']) {
    const validate = type === 'knowledge' ? isKnowledgeQuery : isDataflowQuery;
    for (const path of ['', 'a/../x', 'a//x', 'x\u0000', 'x\uFFFD', 'x'.repeat(4097)])
      expect(validate({ type, path })).toBe(false);
    for (const line of [0, 2_000_001, 0.1]) expect(validate({ type, path: 'a.ts', line })).toBe(false);
    expect(validate({ type, path: 'a.ts', line: 2_000_000 })).toBe(true);
  }
});

it('marks a desktop source read failure incomplete even when the folder remains present', () => {
  desktopProject(project, (db, root) => {
    const file = join(root, 'src/inner/blocked.ts');
    writeFileSync(file, project['src/inner/blocked.ts'] + '\n');
    const open = fs.openSync;
    const blocked = vi.spyOn(fs, 'openSync').mockImplementation((path, flags, mode) => {
      if (path === file) throw new Error('Read failed');
      return open(path, flags, mode);
    });
    try {
      const current = db.refresh();
      expect(current.warnings).toEqual(['Could not read source src/inner/blocked.ts']);
      expect(
        checkBoundaries(db.sources(''), db.resolvedImports(), policy, current.warnings?.length),
      ).toMatchObject({ partial: true, missing: [] });
    } finally {
      blocked.mockRestore();
    }
    expect(db.refresh()).toMatchObject({ warnings: [], edges: 1 });
  });
});

it('dispatches each portable analysis with equivalent evidence in both hosts', async () => {
  const files = {
    'entry.ts': "import {price} from './price';\nexport function total(){return price(4)}",
    'price.ts': 'export function price(count:number){ return count * 2 }',
  };
  const browser = await browserProject(files);
  desktopProject(files, (db) => {
    for (const query of [
      { type: 'knowledge', path: 'entry.ts' },
      { type: 'dataflow', path: 'entry.ts' },
      { type: 'inspect', path: 'entry.ts' },
      { type: 'investigate', query: 'price' },
    ] as const)
      expect(browser.execute(query)).toEqual(runAnalysis(db, query));
  });
});

it('keeps type-only re-export chains out of both runtime analyses', async () => {
  await checkHosts(
    {
      'module.ts': 'export function erased(){return 1}; export function real(){return 2}',
      'barrel.ts': "export { type erased, real } from './module'",
      'entry.ts': "import {erased, real} from './barrel';\nexport function total(){return erased()+real()}",
    },
    (index) => {
      const graph = knowledge(index, { type: 'knowledge', path: 'entry.ts' });
      expect(graph.edges.filter((e) => e.kind === 'calls').map((e) => e.label)).toEqual(['real']);
      const flow = dataflow(index, { type: 'dataflow', path: 'entry.ts' });
      expect(flow.edges.filter((e) => e.kind === 'result').map((e) => flow.nodes[e.to].label)).toEqual([
        'real()',
      ]);
    },
  );
});

it.each([
  ["import type Ghost = require('./lib'); import Live = require('./lib');", 'Ghost.run()', 'Live.run()'],
  ["import {Ghost, Live} from './public';", 'Ghost.run()', 'Live.run()'],
  ["import * as api from './public';", 'api.Ghost.run()', 'api.Live.run()'],
])('excludes erased namespace aliases in both compiler passes for %s', async (imports, erased, live) => {
  await checkHosts(
    {
      'lib.ts': 'export function run(){return 1}',
      'public.ts': "export type * as Ghost from './lib'; export * as Live from './lib';",
      'entry.ts': imports + '\nexport function probe(){return [' + erased + ',\n' + live + ']}',
    },
    (index) => {
      for (const semantic of [true, false]) {
        const graph = knowledge(index, { type: 'knowledge', path: 'entry.ts', semantic });
        const calls = graph.edges.filter((e) => e.kind === 'calls');
        expect(calls).toHaveLength(1);
        expect(calls[0].line).toBe(3);
      }
      const flow = dataflow(index, { type: 'dataflow', path: 'entry.ts' });
      expect(flow.edges.filter((e) => e.kind === 'result').map((e) => e.line)).toEqual([3]);
    },
  );
});

it('follows ordered Node export conditions and distinguishes a blocked loader from an unmatched one', async () => {
  await checkHosts(
    {
      'lib/package.json': JSON.stringify({
        name: 'lib',
        exports: {
          '.': { node: { require: null, import: './esm.js' }, default: './fallback.js' },
          './other': { node: { import: './esm.js' }, default: './fallback.js' },
          './priority': { default: './fallback.js', node: './esm.js' },
        },
      }),
      'lib/esm.js': '',
      'lib/fallback.js': '',
      'entry.ts': "import 'lib'; require('lib'); require('lib/other'); import 'lib/priority'",
    },
    (index) =>
      expect(index.detail('entry.ts').imports.map((x) => x.target)).toEqual([
        'lib/esm.js',
        undefined,
        'lib/fallback.js',
        'lib/fallback.js',
      ]),
  );
});
