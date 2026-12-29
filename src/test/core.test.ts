import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WorkspaceIndex } from '../main/core/index.js';

let base: string;
let root: string;
let cache: string;
let index: WorkspaceIndex;
function write(file: string, text: string | Buffer) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-test-'));
  cache = path.join(base, 'cache.sqlite');
  root = path.join(base, 'repo');
  fs.mkdirSync(root);
  index = new WorkspaceIndex(root, cache);
});

afterEach(() => {
  index.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('workspace refresh', () => {
  it('persists facts, reuses unchanged files, and invalidates incoming references on add/delete', () => {
    write('app.ts', "import { run } from './lib';\nrun();");
    expect(index.refresh()).toMatchObject({ files: 1, reused: 0, edges: 0 });
    expect(index.detail('app.ts').imports[0].target).toBeUndefined();

    write('lib.ts', 'export function run() {}');
    expect(index.refresh()).toMatchObject({ files: 2, reused: 1, edges: 1 });
    expect(index.detail('app.ts').imports[0].target).toEqual('lib.ts');
    expect(index.detail('lib.ts').dependents).toEqual([{ path: 'app.ts', line: 1 }]);

    index.close();
    index = new WorkspaceIndex(root, cache);
    expect(index.summary()).toMatchObject({ files: 2, edges: 1 });
    expect(index.refresh().reused).toBe(2);
    fs.unlinkSync(path.join(root, 'lib.ts'));
    expect(index.refresh()).toMatchObject({ files: 1, reused: 1, edges: 0 });
    expect(index.detail('app.ts').imports[0].target).toBeUndefined();
    expect(index.search('symbols', 'run', 1)).toEqual([]);
    expect(index.search('text', 'function', 1)).toEqual([]);
  });

  it('changes only a file and resolves new import facts incrementally', () => {
    write('a.ts', "import './b';\nexport const alive = true;");
    write('b.ts', 'export const x = 0;');
    write('c.ts', 'export const y = 1;');
    index.refresh();
    write('a.ts', "import './c';\nexport const gone = false;");
    expect(index.refresh().reused).toBe(2);
    expect(index.search('symbols', 'alive', 1)).toEqual([]);
    expect(index.search('text', 'alive', 1)).toEqual([]);
    expect(index.search('symbols', 'gone', 1)[0].line).toBe(2);
    expect(index.neighbors('a.ts', 'out', 1)).toEqual(['c.ts']);
    expect(index.neighbors('b.ts', 'in', 1)).toEqual([]);
  });

  it('rolls back the complete refresh, including FTS, when cancelled late', () => {
    write('before.ts', 'const firstVersion = true;');
    const first = index.refresh();
    write('after.ts', "import './before';");
    write('before.ts', 'const secondVersion = true;');
    let stop = false;
    expect(() =>
      index.refresh(
        ({ phase }) => {
          stop = phase === 'Updating index';
        },
        () => stop,
      ),
    ).toThrow(/cancel/i);
    expect(index.summary()).toEqual(first);
    expect(index.search('symbols', 'firstVersion', 1)).toHaveLength(1);
    expect(index.search('symbols', 'secondVersion', 1)).toHaveLength(0);
    expect(index.refresh()).toMatchObject({ files: 2, edges: 1 });
  });

  it('rejects another workspace using the same cache', () => {
    expect(() => new WorkspaceIndex(base, cache)).toThrow(/another workspace/);
  });
});

describe('file boundaries', () => {
  it('handles nested ignore overrides, omitted directories, non-text, secrets and oversized files', () => {
    write('.gitignore', '*.txt\nprivate/\n');
    write('folder/.gitignore', '!keep.txt\n');
    write('folder/keep.txt', 'visible');
    for (const file of [
      'folder/lost.txt',
      'private/hide.ts',
      '.git/config',
      'node_modules/test.ts',
      'build/bundle.ts',
      'release/bundle.ts',
      '.env.local',
      'machine.pem',
      'vendor/file.ts',
    ])
      write(file, 'hidden');
    write('invalid.bin2', Buffer.from([0xee, 0xff]));
    write('nulls.dat', Buffer.from([97, 0, 99]));
    write('big.ts', ' '.repeat(1024 * 1024 + 1));
    expect(index.refresh()).toMatchObject({ files: 3 });
    expect(index.source('folder/keep.txt', 1, 1)).toEqual(['visible']);
    expect(index.search('text', 'hidden', 5)).toEqual([]);
    expect(() => index.source('../cache.sqlite', 1, 1)).toThrow();
    expect(() => index.source('.env.local', 1, 1)).toThrow();
  });

  it.skipIf(process.platform === 'win32')(
    'rejects links and parent directory replacements after indexing',
    () => {
      const outside = path.join(base, 'outside');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'file.ts'), 'secret');
      fs.symlinkSync(outside, path.join(root, 'link'));
      fs.symlinkSync(path.join(outside, 'file.ts'), path.join(root, 'alias'));
      write('real/file.ts', 'allowed');
      expect(index.refresh().files).toEqual(1);
      fs.renameSync(path.join(root, 'real'), path.join(root, 'old'));
      fs.symlinkSync(outside, path.join(root, 'real'));
      expect(() => index.source('real/file.ts', 1, 1)).toThrow(/Refresh/);
      expect(index.search('text', 'allowed', 4)).toEqual([]);
    },
  );

  it('rejects stale source while serving validated line windows', () => {
    write('foo.txt', 'first\r\nsecond\r\nthird\r\n');
    index.refresh();
    expect(index.detail('foo.txt').lines).toBe(4);
    expect(index.readSource('foo.txt')).toBe('first\r\nsecond\r\nthird\r\n');
    expect(index.source('foo.txt', 2, 2)).toEqual(['second', 'third']);
    expect(index.source('foo.txt', 4, 20)).toEqual(['']);
    expect(index.source('foo.txt', 5, 1)).toEqual([]);
    write('foo.txt', 'now changed');
    expect(() => index.source('foo.txt', 1, 1)).toThrow(/Refresh/);
    expect(() => index.readSource('foo.txt')).toThrow(/Refresh/);
  });
});

describe('workspace queries', () => {
  it('pages directories first with no overlap across a mixed page', () => {
    for (const file of ['a/x.ts', 'b/y.ts', 'c/z.ts', 'one.ts', 'two.ts', 'zero.ts']) write(file, '');
    index.refresh();
    const entries = [0, 2, 4, 6].flatMap((offset) => index.list('', offset, 2));
    expect(entries.map((e) => e.path)).toEqual(['a', 'b', 'c', 'one.ts', 'two.ts', 'zero.ts']);
    expect(entries.filter((e) => e.directory)).toHaveLength(3);
    fs.unlinkSync(path.join(root, 'a', 'x.ts'));
    index.refresh();
    expect(index.list('', 0, 1)[0].path).toEqual('b');
  });

  it('ranks exact symbol case and puts source ahead of tests before limiting', () => {
    write('a.ts', 'export interface Ref {}');
    write('a.spec.ts', 'function ref() {}');
    write('packages/reactivity/src/ref.ts', 'export function ref() {}');
    index.refresh();
    expect(index.search('symbols', 'ref', 1)[0].path).toBe('packages/reactivity/src/ref.ts');
    expect(index.search('symbols', 'Ref', 1)[0].path).toBe('a.ts');
    expect(index.search('symbols', 'REF', 4)).toHaveLength(3);
  });

  it('finds fragments and treats FTS operators, quotes and punctuation literally', () => {
    write('src/%quoted.ts', 'export const mainScope = true;\n// OR "quoted"\n// OR "quoted"');
    index.refresh();
    expect(index.search('files', '%q', 3)[0].path).toEqual('src/%quoted.ts');
    expect(index.search('symbols', 'nsc', 3)[0].label).toEqual('mainScope');
    expect(index.search('text', 'MAINScope', 3)[0].line).toBe(1);
    expect(index.search('text', 'OR "quoted"', 1).map((hit) => hit.line)).toEqual([2]);
    expect(index.search('text', 'OR "quoted"', 2).map((hit) => hit.line)).toEqual([2, 3]);
    expect(index.search('text', 'OR', 2)).toEqual([]);
    expect(index.search('text', '" OR "*', 5)).toEqual([]);
    expect(() => index.search('text', 'x'.repeat(257), 1)).toThrow();
  });

  it('bounds induced graphs, deduplicates edges and handles cycles', () => {
    write('a.ts', "import './b';\nimport './b';");
    write('b.ts', "import './a';\nimport './c';");
    write('c.ts', "import './d';");
    write('d.ts', 'export default 0;');
    write('lone.ts', '');
    index.refresh();
    expect(index.graph(null, 2, 2)).toMatchObject({ truncated: true });
    expect(index.graph(null, 2, 50).nodes).toHaveLength(5);
    const graph = index.graph('a.ts', 2, 10);
    expect(graph.nodes.map((n) => n.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(graph.edges).toHaveLength(3);
    expect(index.graph('a.ts', 3, 2)).toMatchObject({ truncated: true });
  });
});

describe('architecture maps', () => {
  it('groups crossing imports, ranks active groups and drops edges internal to a group', () => {
    write('src/server.ts', "import '../lib/api';\nimport './helper';");
    write('src/helper.ts', "import '../lib/api';");
    write('lib/api.ts', "import './repo';");
    write('lib/repo.ts', 'export const repo = 1;');
    write('entry.ts', "import './src/server';");
    const summary = index.refresh();
    expect(summary.edges).toBe(5);
    expect(index.architecture('', 50)).toEqual({
      nodes: [
        { path: 'src', language: 'Folder', count: 2 },
        { path: 'lib', language: 'Folder', count: 2 },
        { path: 'entry.ts', language: 'TypeScript', count: 1 },
      ],
      edges: [
        { from: 'src', to: 'lib', weight: 2 },
        { from: 'entry.ts', to: 'src', weight: 1 },
      ],
      truncated: false,
    });
    expect(index.architecture('', 2)).toMatchObject({
      edges: [{ from: 'src', to: 'lib', weight: 2 }],
      truncated: true,
    });
    expect(index.architecture('src', 50).edges).toEqual([
      { from: 'src/server.ts', to: 'src/helper.ts', weight: 1 },
    ]);
    write('src/helper.ts', 'export const helper = 2;');
    index.refresh();
    expect(index.architecture('', 50).edges.find((e) => e.to === 'lib')?.weight).toBe(1);
  });

  it('isolates path boundaries and preserves non-BMP characters and SQL wildcards', () => {
    write('app%_🌲/leaf.ts', "import './util/run';\nimport '../app%_🌲2/run';");
    write('app%_🌲/util/run.ts', '');
    write('app%_🌲2/run.ts', '');
    index.refresh();
    const graph = index.architecture('app%_🌲', 80);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toEqual([{ from: 'app%_🌲/leaf.ts', to: 'app%_🌲/util', weight: 1 }]);
    expect(index.architecture('app', 80)).toEqual({ nodes: [], edges: [], truncated: false });
  });

  it('caps dense map payloads and retains only connections among displayed nodes', () => {
    for (let i = 0; i < 8; i++) {
      write(i + '.ts', Array.from({ length: 8 }, (_, n) => "import './" + n + "';").join('\n'));
    }
    index.refresh();
    const graph = index.architecture('', 7);
    expect(graph.nodes).toHaveLength(7);
    expect(graph.truncated).toBe(true);
    expect(graph.edges).toHaveLength(28);
    const nodes = graph.nodes.map((n) => n.path);
    expect(graph.edges.every((e) => e.from !== e.to && nodes.includes(e.from) && nodes.includes(e.to))).toBe(
      true,
    );
  });
});

it('re-resolves unchanged paths on a tsconfig alias edit', () => {
  write('app.ts', "import '@entry';");
  write('one.ts', '');
  write('other.ts', '');
  write('tsconfig.json', '{"compilerOptions":{"paths":{"@entry":["./one.ts"]}}}');
  index.refresh();
  expect(index.neighbors('app.ts', 'out', 10)).toEqual(['one.ts']);
  write('tsconfig.json', '{"compilerOptions":{"paths":{"@entry":["./other.ts"]}}}');
  expect(index.refresh().reused).toBe(3);
  expect(index.neighbors('app.ts', 'out', 10)).toEqual(['other.ts']);
});

it('keeps inbound edges of high-degree importers outside their first page of neighbors', () => {
  for (const file of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'z.ts']) write(file, '');
  write('importer.ts', "import './a';\nimport './b';\nimport './c';\nimport './d';\nimport './z';");
  index.refresh();
  const graph = index.graph('z.ts', 1, 2);
  expect(graph.edges).toEqual([{ from: 'importer.ts', to: 'z.ts' }]);
});

it('invalidates framework evidence on manifest edits and removals, then preserves it across reopening', () => {
  write('package.json', JSON.stringify({ dependencies: { react: '^19.0.0' } }));
  write('src/a.ts', 'export const ready = true;');
  const first = index.refresh();
  expect(first.frameworks?.map((row) => row.name)).toContain('React');
  index.close();
  index = new WorkspaceIndex(root, cache);
  expect(index.refresh()).toMatchObject({ frameworks: first.frameworks, reused: 2 });
  write('package.json', JSON.stringify({ dependencies: { vue: '^3.0.0' } }));
  const next = index.refresh();
  expect(next.reused).toBe(1);
  expect(next.frameworks?.map((row) => row.name)).not.toContain('React');
  expect(next.frameworks?.map((row) => row.name)).toContain('Vue');
  fs.unlinkSync(path.join(root, 'package.json'));
  expect(index.refresh().frameworks).toEqual([]);
});

it('does not combine a stale indexed manifest with newly written content during resolution', () => {
  write('package.json', '{"dependencies":{"react":"18"}}');
  const partial = index.refresh(({ phase }) => {
    if (phase === 'Resolving dependencies') {
      write('package.json', '{"dependencies":{"vue":"latest"}}');
    }
  });
  expect(partial.frameworks).toEqual([]);
  expect(partial.warnings?.some((message) => message.includes('package.json'))).toBe(true);
  const current = index.refresh();
  expect(current.reused).toBe(0);
  expect(current.frameworks?.map((row) => row.name)).toContain('Vue');
});

it('keeps require, import and named package directory entries distinct across cached relinks', () => {
  write('lib/package.json', '{"name":"mylib"}');
  write('lib/index.js', '');
  write('dual/package.json', '{"name":"dual","exports":{"import":"./esm.mjs","require":"./common.cjs"}}');
  write('dual/esm.mjs', '');
  write('dual/common.cjs', '');
  write(
    'user.ts',
    "import 'dual';\nrequire('dual');\nimport other = require('dual');\nimport('dual');\nrequire('mylib');\nrequire('./lib');",
  );
  const targets = () => index.detail('user.ts').imports.map((dep) => dep.target);
  const dual = ['dual/esm.mjs', 'dual/common.cjs', 'dual/common.cjs', 'dual/esm.mjs'];
  index.refresh();
  expect(targets()).toEqual([...dual, 'lib/index.js', 'lib/index.js']);
  index.close();
  index = new WorkspaceIndex(root, cache);
  write('lib.js', '');
  expect(index.refresh().reused).toBe(6);
  expect(targets()).toEqual([...dual, 'lib/index.js', 'lib.js']);
  expect(index.neighbors('dual/common.cjs', 'in', 10)).toEqual(['user.ts']);
  fs.unlinkSync(path.join(root, 'lib.js'));
  index.refresh();
  expect(targets()).toEqual([...dual, 'lib/index.js', 'lib/index.js']);
});

it('matches short Unicode file and symbol queries across the trigram threshold', () => {
  write('Äpfel.ts', 'export function Äpfel(){}');
  index.refresh();
  for (const mode of ['files', 'symbols'] as const) {
    for (const term of ['ä', 'äp', 'äpf'])
      expect(index.search(mode, term, 10).map((h) => h.path)).toEqual(['Äpfel.ts']);
    expect(index.search(mode, '%', 10)).toEqual([]);
  }
});

it('invalidates derived paths and semantic vectors after another writer commits a rename', () => {
  write('old.ts', 'export function calculateMortgagePayment(){}');
  index.refresh();
  expect(index.popular()).toContain('old.ts');
  expect(index.semantic('mortgage').hits[0].path).toBe('old.ts');
  const other = new WorkspaceIndex(root, cache);
  try {
    fs.renameSync(path.join(root, 'old.ts'), path.join(root, 'new.ts'));
    const fresh = other.refresh();
    expect(index.refresh(undefined, undefined, ['new.ts', 'old.ts']).updated).toBe(fresh.updated);
    expect(index.popular()).toEqual(['new.ts']);
    expect(index.semantic('mortgage').hits.map((hit) => hit.path)).toEqual(['new.ts']);
  } finally {
    other.close();
  }
});

it('keeps generation-bound memory available through an idle full reconciliation', () => {
  write('file.ts', 'export const answer = 42');
  const generation = index.refresh().updated;
  const recall = { type: 'recall', workspace: 'repo', generation } as const;
  const draft = { title: 'answer', note: 'constant', refs: [{ path: 'file.ts', line: 1 }] };
  index.recall({ ...recall, action: 'save', draft });
  expect(index.refresh(undefined, undefined, []).updated).toBe(generation);
  expect(index.recall({ ...recall, scope: 'cases', action: 'list' })).toEqual([]);
  expect(index.recall({ ...recall, action: 'save', draft })).toHaveLength(2);
  write('file.ts', 'export const answer = 43');
  index.refresh(undefined, undefined, []);
  expect(() => index.recall({ ...recall, action: 'save', draft })).toThrow(/index changed/);
});

it('advances the shared generation during a language rebuild even if the clock stalls', () => {
  write('app.ts', 'export const port=3');
  const generation = index.refresh().updated;
  const other = new DatabaseSync(cache);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(generation);
  try {
    other.exec("UPDATE metadata SET version='old'");
    write('app.ts', 'export const changed=400');
    const rebuilt = index.refresh();
    expect(rebuilt.updated).toBeGreaterThan(generation);
    expect(rebuilt.reused).toBe(0);
    expect(index.refresh().updated).toBe(rebuilt.updated);
  } finally {
    clock.mockRestore();
    other.close();
  }
});

it('rolls back note mutations when the resulting list cannot be read', () => {
  write('app.ts', 'export const port=3');
  const generation = index.refresh().updated;
  const query = { type: 'recall', workspace: 'repo', generation } as const;
  const save = {
    ...query,
    action: 'save' as const,
    draft: { title: 'sample', note: 'note', refs: [{ path: 'app.ts', line: 1 }] },
  };
  const initial = index.recall(save);
  index.recall(save);
  const other = new DatabaseSync(cache);
  try {
    other.prepare("UPDATE auri_memory SET refs='invalid' WHERE id=?").run(initial[0].id);
    const ids = () =>
      other
        .prepare('SELECT id FROM auri_memory ORDER BY id')
        .all()
        .map((row) => String(row.id));
    const before = ids();
    expect(() => index.recall(save)).toThrow();
    expect(ids()).toEqual(before);
    expect(() =>
      index.recall({ ...query, action: 'delete', id: before.find((id) => id !== initial[0].id)! }),
    ).toThrow();
    expect(ids()).toEqual(before);
  } finally {
    other.close();
  }
});

it('rejects an unpinned note write from a worker that missed a generation', () => {
  write('app.ts', 'export const port=3');
  index.refresh();
  const writer = new WorkspaceIndex(root, cache);
  try {
    write('app.ts', 'export const port=444');
    writer.refresh();
    const query = { type: 'recall', workspace: 'repo' } as const;
    expect(() =>
      index.recall({
        ...query,
        action: 'save',
        draft: { title: 'port', note: 'three', refs: [{ path: 'app.ts', line: 1 }] },
      }),
    ).toThrow(/index changed/);
    expect(writer.recall({ ...query, action: 'list' })).toEqual([]);
  } finally {
    writer.close();
  }
});

it('honors Node module-sync condition ordering and refuses numeric export conditions', () => {
  write(
    'lib/package.json',
    JSON.stringify({
      name: 'lib',
      exports: {
        '.': { 'module-sync': './sync.js', default: './other.js' },
        './first': { import: './other.js', 'module-sync': './sync.js' },
        './invalid': { node: { 0: './sync.js', default: './other.js' }, default: './sync.js' },
        './zero': { '01': './sync.js', default: './other.js' },
      },
    }),
  );
  write('lib/sync.js', '');
  write('lib/other.js', '');
  write(
    'app.ts',
    "import 'lib';require('lib');import 'lib/first';require('lib/first');import 'lib/invalid';import 'lib/zero'",
  );
  index.refresh();
  expect(index.detail('app.ts').imports.map((item) => item.target)).toEqual([
    'lib/sync.js',
    'lib/sync.js',
    'lib/other.js',
    'lib/sync.js',
    undefined,
    'lib/other.js',
  ]);
});
