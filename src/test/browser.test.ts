import { File as NodeFile } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { select } from '../renderer/browser/files.js';
import type { Query, Results } from '../shared/platform.js';

function fixture(path: string, body: string | Uint8Array) {
  const file = new NodeFile([body], path.split('/').pop()!);
  Object.defineProperty(file, 'webkitRelativePath', { value: 'project/' + path });
  return file as unknown as File;
}

describe('local browser index', () => {
  it('reads only included files and skips binary and malformed data', async () => {
    const privateFile = fixture('config/password.txt', 'private');
    const read = vi.spyOn(privateFile, 'arrayBuffer');
    const selection = select([
      privateFile,
      fixture('node_modules/app.ts', 'dependency'),
      fixture('.git/config', '[core]'),
      fixture('.env.local', 'secret'),
      fixture('config/.gitignore', '*.txt\n!example.txt\n'),
      fixture('config/example.txt', 'example'),
      fixture('config/other.txt', 'hidden'),
      fixture('config/tool.ts', 'export function ok() {}'),
      fixture('ignored/.gitignore', '!private.txt'),
      fixture('ignored/private.txt', 'secret'),
      fixture('.gitignore', 'ignored/\n'),
      fixture('bin.a', new Uint8Array([0, 1])),
      fixture('old.txt', new Uint8Array([255])),
      fixture('bad/../path.ts', 'ignored'),
    ]);
    expect(selection.name).toBe('project');
    expect(selection.skipped).toBe(4);
    const index = await MemoryIndex.build(selection);
    expect(index.summary()).toMatchObject({ files: 4, skipped: 10, symbols: 1 });
    expect(index.firstPaths(6)).toEqual([
      '.gitignore',
      'config/.gitignore',
      'config/example.txt',
      'config/tool.ts',
    ]);
    expect(read).not.toHaveBeenCalled();
    expect(index.execute({ type: 'search', mode: 'text', query: 'secret' })).toEqual([]);
    expect(() => index.execute({ type: 'detail', path: 'bad/../path.ts' })).toThrow(
      /Invalid workspace request/,
    );
  });

  it('rejects undecodable path components before reading browser sources, like desktop', () => {
    const input = select([
      fixture('src/\uFFFD.ts', ''),
      fixture('src/\uFFFD/entry.ts', ''),
      fixture('src/café.ts', ''),
    ]);
    expect([...input.files.keys()]).toEqual(['src/café.ts']);
    expect(input.skipped).toBe(2);
  });

  it('ranks exact symbol case and source before tests like desktop', async () => {
    const index = await MemoryIndex.build(
      select([
        fixture('a.ts', 'export interface Ref {}'),
        fixture('a.spec.ts', 'function ref() {}'),
        fixture('packages/reactivity/src/ref.ts', 'export function ref() {}'),
      ]),
    );
    const hits = index.execute({ type: 'search', mode: 'symbols', query: 'ref' }) as Results['search'];
    expect(hits.map((hit) => hit.path)).toEqual(['packages/reactivity/src/ref.ts', 'a.spec.ts', 'a.ts']);
  });

  it('rejects unreadable ignore files rather than reading excluded content', async () => {
    const privateFile = fixture('private.txt', 'private');
    const read = vi.spyOn(privateFile, 'arrayBuffer');
    const selected = select([privateFile, fixture('.gitignore', new Uint8Array([0]))]);
    await expect(MemoryIndex.build(selected)).rejects.toThrow(/\.gitignore/);
    expect(read).not.toHaveBeenCalled();
  });

  it('implements the same one-based navigation, search, impact and trace operations as desktop', async () => {
    const progress = vi.fn();
    const index = await MemoryIndex.build(
      select([
        fixture('src/a.ts', 'import "./b";\nexport const app = 1;'),
        fixture('src/b.ts', 'import "./c";\nimport "./c";'),
        fixture('src/c.ts', 'import "./b";\r\nexport function formatName() {}\r\n'),
        fixture('notes.txt', 'documentation'),
      ]),
      progress,
    );
    const execute = <Q extends Query>(q: Q) => index.execute(q) as Results[Q['type']];
    expect(progress).toHaveBeenLastCalledWith({ phase: 'Resolving dependencies', done: 4, total: 4 });
    expect(index.summary()).toMatchObject({ files: 4, edges: 4, symbols: 2 });
    expect(execute({ type: 'source', path: 'src/c.ts', start: 2, count: 1 })).toEqual([
      'export function formatName() {}',
    ]);
    expect(execute({ type: 'list', dir: '', offset: 0 })).toEqual([
      { directory: true, language: '', path: 'src' },
      { directory: false, language: 'Text', path: 'notes.txt' },
    ]);
    expect(execute({ type: 'list', dir: 'src', offset: 2 })).toHaveLength(1);
    expect(execute({ type: 'search', mode: 'files', query: 'a.ts' })[0].path).toBe('src/a.ts');
    expect(execute({ type: 'search', mode: 'text', query: 'IMPORT' })).toHaveLength(4);
    expect(execute({ type: 'search', mode: 'text', query: 'ap' })).toEqual([]);
    expect(execute({ type: 'search', mode: 'files', query: 'a.ts', dir: 'src' })).toHaveLength(1);
    expect(execute({ type: 'search', mode: 'files', query: 'a.ts', dir: 'sr' })).toEqual([]);
    expect(execute({ type: 'textSearch', query: 'IMPORT', dir: 'src' }).hits).toHaveLength(4);
    expect(execute({ type: 'textSearch', query: 'IMPORT', dir: 'test' }).hits).toEqual([]);
    expect(execute({ type: 'search', mode: 'symbols', query: 'Format' })).toEqual([
      { kind: 'function', label: 'formatName', path: 'src/c.ts', line: 2 },
    ]);
    expect(execute({ type: 'detail', path: 'src/c.ts' }).dependents).toEqual([{ path: 'src/b.ts', line: 1 }]);
    expect(execute({ type: 'graph', path: 'src/a.ts', depth: 2 }).edges).toHaveLength(3);
    expect(execute({ type: 'graph', path: null, depth: 2 }).nodes).toHaveLength(4);
    expect(execute({ type: 'impact', path: 'src/b.ts' }).cycle).toEqual(['src/b.ts', 'src/c.ts', 'src/b.ts']);
    expect(execute({ type: 'trace', path: 'src/a.ts', target: 'src/c.ts' }).path).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
    expect(() => execute({ type: 'history', path: 'src/c.ts' })).toThrow(/desktop/);
  });

  it('bounds result pages and reports incomplete detail', async () => {
    const defs = Array.from({ length: 510 }, (_, i) => 'const item' + i + ' = 0;');
    const index = await MemoryIndex.build(select([fixture('huge.ts', defs.join('\n'))]));
    expect(index.execute({ type: 'search', mode: 'symbols', query: 'item' })).toHaveLength(80);
    expect(index.execute({ type: 'detail', path: 'huge.ts' })).toMatchObject({ truncated: true });
  });
});

it('aggregates import counts at each architecture level', async () => {
  const index = await MemoryIndex.build(
    select([
      fixture('src/app.ts', 'import "../lib/shared";\nimport "../lib/shared";'),
      fixture('src/page.ts', 'import "./app";'),
      fixture('lib/shared.ts', 'export function process() {}'),
    ]),
  );
  const root = index.execute({ type: 'architecture', dir: '' }) as Results['architecture'];
  expect(root.nodes).toContainEqual({ path: 'src', language: 'Folder', count: 2 });
  expect(root.edges).toEqual([{ from: 'src', to: 'lib', weight: 2 }]);
  const src = index.execute({ type: 'architecture', dir: 'src' }) as Results['architecture'];
  expect(src.edges).toEqual([{ from: 'src/page.ts', to: 'src/app.ts', weight: 1 }]);
});

it('restricts browser framework evidence to the visible workspace', async () => {
  const index = await MemoryIndex.build(
    select([
      fixture('package.json', '{"dependencies":{"react":"^19"}}'),
      fixture('web/next.config.ts', 'export default {}'),
      fixture('.gitignore', 'internal/'),
      fixture('internal/requirements.txt', 'django'),
    ]),
  );
  expect(index.summary().frameworks).toMatchObject([
    { name: 'React', evidence: ['package.json'] },
    { name: 'Next.js', evidence: ['web/next.config.ts'] },
  ]);
});

it('keeps case-distinct paths and resolves import and require conditions in the browser', async () => {
  const index = await MemoryIndex.build(
    select([
      fixture('.gitignore', 'src/hidden/\n'),
      fixture('src/hidden/ignored.ts', ''),
      fixture(
        'src/Hidden/Äpfel.ts',
        "export function Äpfel(){}\nimport 'dual';\nrequire('dual');\nrequire('lib');",
      ),
      fixture(
        'dual/package.json',
        '{"name":"dual","exports":{"import":"./esm.mjs","require":"./common.cjs"}}',
      ),
      fixture('dual/esm.mjs', ''),
      fixture('dual/common.cjs', ''),
      fixture('lib/package.json', '{"name":"lib"}'),
      fixture('lib/index.js', ''),
      fixture('lib.js', ''),
    ]),
  );
  const path = 'src/Hidden/Äpfel.ts';
  expect(index.firstPaths(20)).not.toContain('src/hidden/ignored.ts');
  for (const mode of ['files', 'symbols'] as const)
    for (const query of ['ä', 'äp', 'äpf']) {
      expect(index.execute({ type: 'search', mode, query })).toMatchObject([{ path }]);
    }
  expect(index.execute({ type: 'detail', path })).toMatchObject({
    imports: [{ target: 'dual/esm.mjs' }, { target: 'dual/common.cjs' }, { target: 'lib/index.js' }],
  });
});
