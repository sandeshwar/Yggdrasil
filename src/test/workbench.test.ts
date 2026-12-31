import { describe, it, expect, vi } from 'vitest';
import { compare } from '../main/analysis/compare';
import { validate } from '../main/validation';
import { impact, trace, type Neighbors } from '../shared/traversal';
import { parseFrames, resolveLocation } from '../renderer/Search';
import { initial, navigate } from '../renderer/navigation';
import { diagram } from '../renderer/export';

describe('preload request validation', () => {
  it.each(['../a', 'dir/../a', '//network', '/etc/passwd', 'C:/temp', 'a\\b', 'a\0b', 'dir//a', ''])(
    'denies invalid file path %j',
    (path) => {
      expect(() => validate({ type: 'detail', path })).toThrow();
    },
  );
  it('allows the root only for directory requests and explicit overview', () => {
    validate({ type: 'list', dir: '', offset: 0 });
    validate({ type: 'graph', path: null, depth: 1 });
    validate({ type: 'source', path: 'src/日本語.ts', start: 1, count: 500 });
    for (const q of [
      {},
      { type: 'source', path: 'x', start: 0, count: 1 },
      { type: 'source', path: 'x', start: 1, count: 501 },
      { type: 'compare', path: 'x', revision: 'HEAD' },
      { type: 'history', path: './x' },
      { type: 'graph', path: 'x', depth: Infinity },
      { type: 'architecture', dir: '..' },
      { type: 'trace', path: 'x', target: '//y' },
      { type: 'search', mode: 'text', query: 'a'.repeat(257) },
      { type: 'search', mode: 'files', query: 'a', dir: '../b' },
      { type: 'textSearch', query: 'abc', dir: '/b' },
      { type: 'list', dir: '', offset: -1 },
      null,
      'list',
    ])
      expect(() => validate(q)).toThrow();
  });
});

describe('graph traversal', () => {
  const edges: Record<string, string[]> = {
    a: ['b', 'd'],
    b: ['c'],
    c: ['d'],
    d: ['b'],
    z: ['a'],
    self: ['self'],
  };
  const index: Neighbors = {
    neighbors: (p, dir, limit) =>
      (dir === 'out' ? (edges[p] ?? []) : Object.keys(edges).filter((k) => edges[k].includes(p))).slice(
        0,
        limit,
      ),
  };
  it('picks a shortest directed path', () => {
    expect(trace(index, 'a', 'd')).toEqual({ path: ['a', 'd'], truncated: false });
    expect(trace(index, 'z', 'c').path).toEqual(['z', 'a', 'b', 'c']);
    expect(trace(index, 'b', 'z').path).toEqual([]);
    expect(trace(index, 'a', 'a').path).toEqual(['a']);
  });
  it('reports an actual cycle through the requested file and excludes it from its own dependents', () => {
    const result = impact(index, 'b');
    expect(result.cycle).toEqual(['b', 'c', 'd', 'b']);
    expect(result.affected).toEqual([
      { path: 'a', depth: 1 },
      { path: 'd', depth: 1 },
      { path: 'z', depth: 2 },
      { path: 'c', depth: 2 },
    ]);
    expect(impact(index, 'a').cycle).toEqual([]);
    expect(impact(index, 'self').cycle).toEqual(['self', 'self']);
  });
  it('distinguishes a limited scan from an exhaustive result', () => {
    expect(trace(index, 'z', 'c', 2)).toEqual({ path: [], truncated: true });
    expect(impact(index, 'c', 1).truncated).toBe(true);
  });
});

describe('navigation', () => {
  it('branches back history, drops stale forward entries, and retains file and view', () => {
    let state = initial('main.ts');
    state = navigate(state, { to: { path: 'x', view: 'Source', line: 99 } });
    state = navigate(state, { to: { path: 'y' } });
    state = navigate(state, { move: -1 });
    state = navigate(state, { to: { view: 'History' } });
    expect(state.entries[1]).toMatchObject({ path: 'x', view: 'Source', line: 99 });
    expect(state.entries[2]).toMatchObject({ path: 'x', view: 'History' });
    expect(state.entries.length).toBe(3);
    for (let i = 0; i < 500; i++) state = navigate(state, { to: { path: String(i) } });
    expect(state.entries).toHaveLength(100);
    expect(state.cursor).toBe(99);
  });
  it('refuses conflicting stack paths, ambiguous names and clipped search results', async () => {
    const paths = [
      'packages/reactivity/src/ref.ts',
      'packages/vue/src/index.ts',
      'other/index.ts',
      'my app/src/a.js',
    ];
    const query = ({ query }: { query: string }) =>
      paths.filter((path) => path.includes(query)).map((path) => ({ path }));
    vi.stubGlobal('window', { yggdrasil: { query } });
    try {
      expect(await resolveLocation('/packages/foo/src/ref.ts', 54)).toBeUndefined();
      expect(await resolveLocation('src/ref.ts', 54)).toMatchObject({ path: paths[0], line: 54 });
      expect(await resolveLocation('file:///my%20app/src/a.js?v=1', 7)).toMatchObject({ path: paths[3] });
      expect(await resolveLocation('index.ts', 4)).toBeUndefined();
      paths.push(...Array.from({ length: 90 }, (_, i) => i + '/index.ts'));
      expect(await resolveLocation('index.ts', 4)).toBeUndefined();
      expect(await resolveLocation('/work/packages/vue/src/index.ts', 4)).toMatchObject({ path: paths[1] });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(parseFrames('at setup (/Test App/@vue/foo bar.ts:42:2)')).toEqual([
      { file: '/Test App/@vue/foo bar.ts', line: 42 },
    ]);
  });
  it('preserves scoped relative paths and anonymous Firefox locations', () => {
    expect(
      parseFrames('@acme/pay.ts:4:7\n@https://shop.example/src/pay.ts:3:8\ncheckout@file:///src/foo.ts:2'),
    ).toEqual([
      { file: '@acme/pay.ts', line: 4 },
      { file: 'https://shop.example/src/pay.ts', line: 3 },
      { file: '/src/foo.ts', line: 2 },
    ]);
  });
  it('extracts JavaScript, Java, Python, Windows and Go locations in order', () => {
    const sample = [
      '    at method (file:///tmp/src/main.ts:49:16)',
      '    at a.method(File.java:67)',
      '  File "/home/me/project/app.py", line 20, in call',
      'at C:\\dev\\App.tsx:12:9',
      '/go/lib/server.go:147 +0xa1',
      'ignore',
    ].join('\n');
    expect(parseFrames(sample)).toEqual([
      { file: '/tmp/src/main.ts', line: 49 },
      { file: 'File.java', line: 67 },
      { file: '/home/me/project/app.py', line: 20 },
      { file: 'C:/dev/App.tsx', line: 12 },
      { file: '/go/lib/server.go', line: 147 },
    ]);
    expect(parseFrames('at a.go:10\n'.repeat(50))).toHaveLength(25);
  });
});

describe('diff and diagram exports', () => {
  it('tracks pre/post line numbers and bounded diff rows', () => {
    const result = compare('same\nbefore\n', 'same\nafter\nadd\n');
    expect(result).toMatchObject({ additions: 2, deletions: 1, truncated: false });
    expect(result.rows.find((r) => r.text === 'add')?.after).toBe(3);
    expect(result.rows.find((r) => r.text === 'before')?.before).toBe(2);
    expect(compare('same', 'same').rows).toEqual([]);
    expect(compare('', 'x\n'.repeat(1600)).truncated).toBe(true);
  });
  it('keeps graph structure with unsafe punctuation, cycles and duplicate basenames', () => {
    const nodes = ['a/x.ts', 'b/x.ts', 'filename"]\n!include file'].map((path) => ({
      path,
      language: 'Text',
    }));
    const graph = {
      nodes,
      edges: [
        { from: 'a/x.ts', to: 'b/x.ts' },
        { from: 'b/x.ts', to: 'a/x.ts' },
      ],
      truncated: true,
    };
    for (const format of ['mmd', 'puml'] as const) {
      const output = diagram(graph, format);
      expect(output).not.toContain('!include');
      expect(output).toContain('n0 --> n1');
      expect(output).toContain('n1 --> n0');
    }
    expect(JSON.parse(diagram(graph, 'json'))).toEqual(graph);
  });
});

import { filterMap, unfiltered } from '../renderer/map/filters';
it('restricts the visible map by reachability, language and path without changing the input', () => {
  const nodes = ['src/a', 'src/b', 'lib/c', 'test/spec'].map((path) => ({
    path,
    language: path === 'src/b' ? 'JavaScript' : 'TypeScript',
  }));
  const graph = {
    nodes,
    edges: [
      { from: 'src/a', to: 'src/b' },
      { from: 'src/b', to: 'lib/c' },
      { from: 'test/spec', to: 'src/a' },
    ],
    truncated: true,
  };
  const outgoing = filterMap(graph, 'src/a', { ...unfiltered, direction: 'out' });
  expect(outgoing.nodes).toHaveLength(3);
  expect(outgoing.edges).toHaveLength(2);
  const incoming = filterMap(graph, 'src/a', { ...unfiltered, direction: 'in' });
  expect(incoming.nodes.map((n) => n.path)).toEqual(['src/a', 'test/spec']);
  const match = filterMap(graph, 'src/a', { path: 'lib/', language: 'TypeScript', direction: 'out' });
  expect(match.nodes.map((n) => n.path)).toEqual(['src/a', 'lib/c']);
  expect(match.edges).toHaveLength(0);
  expect(graph.nodes.length).toBe(4);
});
