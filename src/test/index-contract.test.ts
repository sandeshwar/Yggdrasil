import { File as NodeFile } from 'node:buffer';
import fs, { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { checkBoundaries, type BoundaryPolicy, type BoundaryReport } from '../shared/boundaries.js';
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
      expect(blocked.mock.calls.some(([target]) => target === file)).toBe(true);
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
  ["import type * as Ghost from './lib'; import * as Live from './lib';", '(Ghost).run()', '(Live).run()'],
  ["import type * as Ghost from './lib'; import * as Live from './lib';", 'Ghost!.run()', 'Live!.run()'],
  ["import * as api from './public';", 'api.Ghost.run()', 'api.Live.run()'],
])('excludes erased namespace aliases in both compiler passes for %s %s', async (imports, erased, live) => {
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

it('reports stale text candidates until the next refresh', () => {
  desktopProject({ 'a.ts': 'console.log("quokka")' }, (db, root) => {
    const investigate = () => runAnalysis(db, { type: 'investigate', query: 'quokka' });
    expect(investigate()).toMatchObject({ partial: false, matches: [{ path: 'a.ts' }] });
    writeFileSync(join(root, 'a.ts'), 'console.log("quokka") // changed');
    expect(investigate()).toMatchObject({ partial: true, matches: [] });
    db.refresh();
    expect(investigate()).toMatchObject({ partial: false, matches: [{ path: 'a.ts' }] });
  });
});

it('resolves legacy main directories and respects exact export filenames', async () => {
  await checkHosts(
    {
      'lib/package.json': '{"name":"lib","main":"./sub"}',
      'lib/sub/index.js': '',
      'lib/index.js': '',
      'fallback/package.json': '{"name":"fallback","main":"./absent"}',
      'fallback/index.js': '',
      'exact/package.json':
        '{"name":"exact","exports":{".":"./file","./js":"./file.js","./ts":"./typed.js"}}',
      'exact/file.js': '',
      'exact/typed.ts': '',
      'entry.cts':
        "require('lib');require('fallback');require('exact');require('exact/js');require('exact/ts');require('./exact/file')",
    },
    (index) =>
      expect(index.detail('entry.cts').imports.map((i) => i.target)).toEqual([
        'lib/sub/index.js',
        'fallback/index.js',
        undefined,
        'exact/file.js',
        'exact/typed.ts',
        'exact/file.js',
      ]),
  );
});

it('only treats value bindings as shadows of require', async () => {
  await checkHosts(
    {
      'lib.js': '',
      'types.ts': 'export type require = string',
      'a.cts': "import type {require} from './types';require('./lib')",
      'b.cts': "import {type require} from './types';require('./lib')",
      'c.cts': "import {require} from './types';require('./lib')",
    },
    (index) => {
      for (const file of ['a.cts', 'b.cts', 'c.cts'])
        expect(index.detail(file).imports.some((i) => i.target === 'lib.js')).toBe(file !== 'c.cts');
    },
  );
});

it('reports repeated imports only within the same loader and resolved target', async () => {
  await checkHosts(
    {
      'dual/package.json': '{"name":"dual","exports":{"import":"./client.mts","require":"./server.cts"}}',
      'dual/client.mts': '',
      'dual/server.cts': '',
      'entry.ts': "import server = require('dual');\nimport {one} from 'dual';\nimport {two} from 'dual';",
    },
    (index) =>
      expect(
        runAnalysis(index, { type: 'inspect', path: 'entry.ts' }).issues.filter(
          (i) => i.title === 'Repeated module',
        ),
      ).toMatchObject([{ line: 3 }]),
  );
});

it.each([true, false])(
  'excludes a type-only wildcard from runtime edges (value sibling %s)',
  async (sibling) => {
    await checkHosts(
      {
        'lib.ts': 'export function ghost(){return 1};export function live(){return 2}',
        'barrel.ts': "export type * from './lib';" + (sibling ? "export {live} from './lib'" : ''),
        'entry.ts': "import {ghost,live} from './barrel';\nexport function test(){return [ghost(),live()]}",
      },
      (index) => {
        for (const semantic of [true, false]) {
          const graph = knowledge(index, { type: 'knowledge', path: 'entry.ts', semantic });
          expect(graph.edges.filter((e) => e.kind === 'calls').map((e) => e.label)).toEqual(
            sibling ? ['live'] : [],
          );
        }
        const flow = dataflow(index, { type: 'dataflow', path: 'entry.ts' });
        expect(flow.edges.filter((e) => e.kind === 'result').map((e) => flow.nodes[e.to].label)).toEqual(
          sibling ? ['live()'] : [],
        );
      },
    );
  },
);

it('checks runtime boundaries through ambient require declarations and respects local loaders', async () => {
  const files = {
    'db/file.js': 'module.exports = 1',
    'mock.cts': 'export = (path:string) => path',
    'src/fn.cts': "declare function require(path:string): unknown; require('../db/file')",
    'src/var.cts': "declare const require: (path:string) => unknown; require('../db/file')",
    'src/alias.cts': "import require = require('../mock'); require('../db/file')",
    'src/param.cts': "function run({require}) { require('../db/file') }",
  };
  const verify = (report: BoundaryReport) => {
    expect(report.partial).toBe(false);
    expect(report.findings.map((item) => item.from).sort()).toEqual(['src/fn.cts', 'src/var.cts']);
  };
  desktopProject(files, (index) =>
    verify(checkBoundaries(index.sources(''), index.resolvedImports(), policy)),
  );
  verify((await browserProject(files)).execute({ type: 'boundaries', policy }) as BoundaryReport);
});

it('uses the nested package main for legacy directory subpaths', async () => {
  await checkHosts(
    {
      'pkg/package.json': '{"name":"pkg"}',
      'pkg/util/package.json': '{"main":"./impl"}',
      'pkg/util/impl/index.js': '',
      'pkg/util/index.js': '',
      'entry.cjs': "require('pkg/util'); require('./pkg/util')",
    },
    (index) =>
      expect(index.detail('entry.cjs').imports.map((i) => i.target)).toEqual([
        'pkg/util/impl/index.js',
        'pkg/util/impl/index.js',
      ]),
  );
});

it('keeps directory mains inside the package and prefers a runtime index over declarations', async () => {
  await checkHosts(
    {
      'pkg/package.json': '{"name":"pkg","main":"."}',
      'pkg/index.js': '',
      'pkg.js': '',
      'fallback/package.json': '{"name":"fallback","main":"absent","types":"./types.d.ts"}',
      'fallback/types.d.ts': '',
      'fallback/index.js': '',
      'lib/package.json': '{"name":"lib","exports":"./index.js"}',
      'lib/index.js': '',
      'entry.cjs': "require('pkg'); require('fallback'); require('lib/'); require('lib')",
    },
    (index) =>
      expect(index.detail('entry.cjs').imports.map((i) => i.target)).toEqual([
        'pkg/index.js',
        'fallback/index.js',
        undefined,
        'lib/index.js',
      ]),
  );
});

it.each([
  ["export type * from './a'; export * from './b'", 'b.ts'],
  ["export * from './b'; export type * from './a'", 'b.ts'],
  ["export type * from './b'; export * from './b'", 'b.ts'],
  ["export * from './a'; export * from './b'", undefined],
  ["export * from './b'; export * from './a'", undefined],
  ["export * from './a'; export * from './b'; export {run} from './b'", 'b.ts'],
  ["export * from './a'; export * from './b'; export {other as run} from './c'", 'c.ts'],
  ["export * from './b'; export * from './same'", 'b.ts'],
  ["export * from './a'; export * from './b'; import {other} from './c'; export {other as run}", 'c.ts'],
  ["export {run} from './mixed'", 'b.ts'],
  ["export * from './mixed'", 'b.ts'],
  ["import './a'; export * from './forward'; export * from './b'", undefined],
  ["export * from './a'; export * from './b'; export function run(){return 4}", 'barrel.ts'],
])('resolves only unique runtime wildcard targets for %s', async (barrel, target) => {
  await checkHosts(
    {
      'a.ts': 'export function run(){return 1}',
      'b.ts': 'export function run(){return 2}',
      'c.ts': 'export function other(){return 3}',
      'same.ts': "export {run} from './b'",
      'mixed.ts': "export type * from './a'; export * from './b'",
      'forward.ts': "export {run} from './conflict'",
      'conflict.ts': "export * from './a'; export * from './b'",
      'types.ts': 'export interface Options { flag: boolean }',
      'barrel.ts': "export type * from './types';" + barrel,
      'entry.ts':
        "import {run as invoke, type Options} from './barrel'; import * as api from './barrel'; export function probe(opts: Options){return [invoke(),api.run()]}",
    },
    (index) => {
      const expected = target ? [target, target] : [];
      for (const semantic of [true, false]) {
        const graph = knowledge(index, { type: 'knowledge', path: 'entry.ts', semantic });
        const paths = (kind: string) =>
          graph.edges.filter((e) => e.kind === kind).map((e) => graph.nodes.find((n) => n.id === e.to)?.path);
        if (semantic) expect(paths('types')).toContain('types.ts');
        expect(paths('calls')).toEqual(expected);
        if (!target) expect(graph.unresolved.map((s) => s.label)).toEqual(['invoke', 'api.run']);
      }
      const graph = dataflow(index, { type: 'dataflow', path: 'entry.ts' });
      expect(graph.edges.filter((e) => e.kind === 'result').map((e) => graph.nodes[e.from].path)).toEqual(
        expected,
      );
    },
  );
});
