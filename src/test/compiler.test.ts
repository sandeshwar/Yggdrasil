// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { WorkspaceIndex } from '../main/core/index.js';
import { knowledge, isKnowledgeQuery, type KnowledgeResult } from '../shared/knowledge.js';
import { focused } from '../shared/knowledge/focus.js';

const projects: (() => void)[] = [];
afterEach(() => {
  for (const clear of projects.splice(0)) clear();
});
function project(sources: Record<string, string>) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'ygg-compiler-'));
  const root = join(dir, 'sources'),
    db = join(dir, 'index.sqlite');
  function write(path: string, body: string) {
    fs.mkdirSync(dirname(join(root, path)), { recursive: true });
    fs.writeFileSync(join(root, path), body);
  }
  for (const [path, body] of Object.entries(sources)) write(path, body);
  let index = new WorkspaceIndex(root, db);
  projects.push(() => {
    index.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  index.refresh();
  return {
    get index() {
      return index;
    },
    db,
    root,
    write,
    restart() {
      index.close();
      index = new WorkspaceIndex(root, db);
      index.refresh();
    },
  };
}

const q = { type: 'knowledge', path: 'app.ts', semantic: true } as const;
const files = {
  'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['lib/*'] } } }),
  'lib/contracts.ts': 'export interface Service<T>{\n send(value:T):T;\n}\nexport type Item = string;',
  'lib/base.ts': 'export class Base<T>{\n current!:T;\n send(value:T){return value}\n}',
  'lib/index.ts': "export {Base as Parent} from './base';",
  'app.ts': [
    "import type {Service as Port, Item} from '@lib/contracts';",
    "import {Parent} from '@lib/index';",
    'export class Local extends Parent<Item> implements Port<Item>{',
    ' override send(value:Item){',
    '  this.current=value;',
    '  return this.current;',
    ' }',
    '}',
    'export function run(target:Local){return target.send("ok")}',
    'export const callback=run;',
  ].join('\n'),
};
function links(graph: KnowledgeResult) {
  const names = new Map(graph.nodes.map((n) => [n.id, n.container ? n.container + '.' + n.label : n.label]));
  return graph.edges.map((e) => [names.get(e.from), e.kind, names.get(e.to), e.path, e.line]);
}

it('binds generic contracts, explicit inheritance, member overrides and references with evidence', () => {
  const { index } = project(files);
  const graph = knowledge(index, { ...q, line: 9 });
  expect(graph.compiler).toMatchObject({ engine: 'TypeScript', files: 4, cache: 'stored' });
  expect(graph.truncated).toBe(false);
  const edges = links(graph);
  expect(edges).toEqual(
    expect.arrayContaining([
      ['Local', 'implements', 'Service', 'app.ts', 3],
      ['Local', 'extends', 'Base', 'app.ts', 3],
      ['Local.send', 'implements', 'Service.send', 'app.ts', 4],
      ['Local.send', 'overrides', 'Base.send', 'app.ts', 4],
      ['Local.send', 'types', 'Item', 'app.ts', 4],
      ['Local.send', 'writes', 'Base.current', 'app.ts', 5],
      ['Local.send', 'references', 'Base.current', 'app.ts', 6],
      ['Local', 'contains', 'Local.send', 'app.ts', 4],
      ['run', 'calls', 'Local.send', 'app.ts', 9],
      ['callback', 'references', 'run', 'app.ts', 10],
    ]),
  );
  expect(graph.steps.map((s) => graph.edges[s.edge].kind)).toEqual(['calls']);
  const member = graph.nodes.find((n) => n.label === 'send' && n.container === 'Local')!;
  expect(focused(graph, { ...q, symbol: member.id }).steps).toEqual([]);
  const incoming = knowledge(index, { ...q, path: 'lib/contracts.ts', direction: 'in' });
  expect(links(incoming)).toContainEqual(['Local', 'implements', 'Service', 'app.ts', 3]);
  expect(incoming.steps).toEqual([]);
  expect(graph.edges.filter((e) => e.kind === 'types').every((e) => e.typeOnly)).toBe(true);
  expect(knowledge(index, { ...q, semantic: false }).compiler).toBeUndefined();
});

it('keeps type imports, name collisions, dynamic calls and private members out of runtime matches', () => {
  const { index } = project({
    'lib.ts': 'export class Base{private get(){return 2}}',
    'app.ts': [
      "import type {Base} from './lib';",
      'class Child implements Base{get(){return 2}}',
      'class Unrelated{get(){return 3}}',
      'function demo(get:()=>number){ get(); new Base() }',
    ].join('\n'),
  });
  const graph = knowledge(index, q);
  expect(graph.compiler).toBeDefined();
  expect(
    graph.edges.filter((e) => e.kind === 'overrides' || e.kind === 'calls' || e.kind === 'constructs'),
  ).toHaveLength(0);
  expect(links(graph).filter((row) => row[1] === 'implements')).toEqual([
    ['Child', 'implements', 'Base', 'app.ts', 2],
  ]);
  expect(graph.unresolved.map((s) => s.label)).toEqual(['get', 'Base']);
});

it('handles JavaScript inheritance, mutation, and later references without making extra calls', () => {
  const { index } = project({
    'app.js': [
      'let count=0;',
      'class Parent { go(){} }',
      'class Child extends Parent { go(){ count++; } }',
      'function inspect(){ return count }',
      'function demo(){return inspect}',
    ].join('\n'),
  });
  const graph = knowledge(index, { ...q, path: 'app.js' });
  expect(links(graph)).toEqual(
    expect.arrayContaining([
      ['Child', 'extends', 'Parent', 'app.js', 3],
      ['Child.go', 'overrides', 'Parent.go', 'app.js', 3],
      ['Child.go', 'writes', 'count', 'app.js', 3],
      ['inspect', 'references', 'count', 'app.js', 4],
      ['demo', 'references', 'inspect', 'app.js', 5],
    ]),
  );
  expect(graph.steps).toEqual([]);
});

it('retains metadata across process opens, rechecks source stamps, rejects invalid cache rows and relinks', () => {
  const p = project({
    'app.ts': "import {fn} from './fn';\nexport const alias=fn; // never-store-this-annotation",
    'fn.ts': 'export function fn(){}',
  });
  const original = knowledge(p.index, q);
  expect(original.compiler?.cache).toBe('stored');
  p.restart();
  const again = knowledge(p.index, q);
  expect(again.compiler?.cache).toBe('reused');
  expect(again.edges).toEqual(original.edges);
  const store = new DatabaseSync(p.db);
  try {
    expect(store.prepare('SELECT payload FROM compiler_cache').get()?.payload).not.toContain(
      'never-store-this-annotation',
    );
    store.exec("UPDATE compiler_cache SET payload='bad'");
    expect(knowledge(p.index, q).compiler?.cache).toBe('stored');
    p.write('fn.ts', 'export function renamed(){}');
    expect(() => knowledge(p.index, q)).toThrow(/changed/);
    p.index.refresh(undefined, undefined, ['fn.ts']);
    const newer = knowledge(p.index, q);
    expect(newer.compiler?.cache).toBe('stored');
    expect(newer.nodes.some((n) => n.label === 'fn')).toBe(false);
    fs.unlinkSync(join(p.root, 'fn.ts'));
    p.index.refresh();
    expect(store.prepare('SELECT count(*) AS n FROM compiler_cache').get()?.n).toBe(0);
  } finally {
    store.close();
  }
});

it('checks alias resolution on cache hits even if the selected paths have not changed', () => {
  const config = (target: string) => JSON.stringify({ compilerOptions: { paths: { provider: [target] } } });
  const p = project({
    'app.ts': "import './one'; import './two'; import {fetch} from 'provider'; function run(){fetch()}",
    'tsconfig.json': config('./one'),
    'one.ts': 'export function fetch(){}',
    'two.ts': 'export function fetch(){}',
  });
  const provider = (graph: KnowledgeResult) =>
    graph.nodes.find((n) => n.id === graph.edges.find((e) => e.kind === 'calls')?.to)?.path;
  expect(provider(knowledge(p.index, q))).toBe('one.ts');
  p.write('tsconfig.json', config('./two') + '\n');
  p.index.refresh();
  const second = knowledge(p.index, q);
  expect(second.compiler?.cache).toBe('stored');
  expect(provider(second)).toBe('two.ts');
});

it('caps stored scopes and validates semantic mode', () => {
  const { index, db } = project(
    Object.fromEntries(Array.from({ length: 18 }, (_, i) => [i + '.ts', 'export class Sample{}'])),
  );
  for (let i = 0; i < 18; i++) knowledge(index, { ...q, path: i + '.ts' });
  const store = new DatabaseSync(db);
  try {
    expect(store.prepare('SELECT count(*) AS n FROM compiler_cache').get()?.n).toBe(16);
  } finally {
    store.close();
  }
  expect(isKnowledgeQuery({ ...q, semantic: 'true' })).toBe(false);
  expect(isKnowledgeQuery({ ...q, semantic: 0 })).toBe(false);
  expect(isKnowledgeQuery(q)).toBe(true);
});

it('bounds large reference lists and degrades unsupported source to imports', () => {
  const p = project({
    'app.ts': 'let total=0; function run(){\n' + 'total++;\n'.repeat(3000) + '}',
    'lib.rs': 'pub fn compute(){}',
  });
  const graph = knowledge(p.index, q);
  expect(graph.truncated).toBe(true);
  expect(graph.edges.length).toBeLessThanOrEqual(4000);
  const fallback = knowledge(p.index, { ...q, path: 'lib.rs' });
  expect(fallback.compiler).toBeUndefined();
  expect(fallback.mode).toBe('imports');
});

it('follows erased declarations for static evidence only, including through barrel exports', () => {
  const { index } = project({
    'app.ts':
      "import { erased } from './barrel';\nimport type { RecordType } from './shape';\nfunction run(r:RecordType){ erased(); return r.name }",
    'barrel.ts': "export type { erased } from './erased';",
    'erased.ts': 'export function erased(){}',
    'shape.d.ts': 'export interface RecordType { name:string }',
  });
  const graph = knowledge(index, q);
  expect(graph.compiler?.files).toBe(4);
  expect(links(graph)).toContainEqual(['run', 'types', 'RecordType', 'app.ts', 3]);
  expect(graph.steps).toEqual([]);
  expect(graph.unresolved).toContainEqual(expect.objectContaining({ label: 'erased' }));
  const reverse = knowledge(index, { ...q, path: 'shape.d.ts', direction: 'in' });
  expect(reverse.mode).toBe('imports');
  expect(links(reverse)).toContainEqual(['run', 'types', 'RecordType', 'app.ts', 3]);
});

const vueRoot = process.env.YGGDRASIL_VUE;
if (vueRoot)
  it('links Vue 3.5.13 ComputedRefImpl to its indexed declaration and reuses the snapshot', () => {
    const root = fs.realpathSync.native(vueRoot);
    const dir = fs.mkdtempSync(join(tmpdir(), 'ygg-vue-'));
    const db = join(dir, 'vue.sqlite');
    const path = 'packages/reactivity/src/computed.ts';
    const query = { ...q, path, depth: 1 };
    const sample = () => {
      const index = new WorkspaceIndex(root, db);
      try {
        index.refresh();
        const start = performance.now();
        const graph = knowledge(index, query);
        const elapsed = Math.round(performance.now() - start);
        console.log({
          path,
          elapsed,
          compiler: graph.compiler,
          nodes: graph.nodes.length,
          edges: graph.edges.length,
          truncated: graph.truncated,
        });
        return graph;
      } finally {
        index.close();
      }
    };
    try {
      const graph = sample();
      expect(links(graph)).toContainEqual(['ComputedRefImpl', 'implements', 'Subscriber', path, 47]);
      const next = sample();
      expect(next.compiler?.cache).toBe('reused');
      expect(next.edges).toEqual(graph.edges);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
