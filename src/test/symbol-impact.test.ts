// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { affectedMarkdown } from '../shared/affected.js';
import { symbolImpact, usesOf } from '../shared/symbolImpact.js';
import { fileImpact } from '../shared/traversal.js';
import { affected } from '../main/analysis/affected.js';
import { createResolver } from '../main/languages/index.js';
import { changedDeclarations } from '../main/languages/changes.js';
import { browserProject, desktopProject } from './indexFixtures.js';

type Files = Record<string, string>;
function resolver(files: Files) {
  return createResolver(Object.keys(files), (file) => files[file]);
}

describe('monorepo resolution', () => {
  it('follows shared tsconfig files, extends arrays and project references', () => {
    const files: Files = {
      'tsconfig.base.json': '{"compilerOptions":{"paths":{"@lib/*":["libs/*/src"]}}}',
      'other.json': '{"compilerOptions":{"paths":{"@lib/*":["wrong/*"]}}}',
      'apps/web/tsconfig.json': '{"extends":"../../tsconfig.base.json"}',
      'apps/api/tsconfig.json': '{"extends":["../../tsconfig.first.json","../../tsconfig.base.json"]}',
      'tsconfig.first.json': '{"compilerOptions":{"paths":{"@lib/*":["first/*"]}}}',
      'vite/tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
      'vite/tsconfig.app.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
      'vite/src/main.ts': '',
      'vite/src/view.ts': '',
      'libs/ui/src/index.ts': '',
      'first/ui.ts': '',
      'apps/web/main.ts': '',
      'apps/api/main.ts': '',
    };
    const resolve = resolver(files);
    expect(resolve('apps/web/main.ts', '@lib/ui')).toBe('libs/ui/src/index.ts');
    expect(resolve('apps/api/main.ts', '@lib/ui')).toBe('libs/ui/src/index.ts');
    expect(resolve('vite/src/main.ts', '@/view')).toBe('vite/src/view.ts');
    expect(resolve.local?.('apps/web/main.ts', '@lib/missing')).toBe(true);
    expect(resolve.local?.('apps/web/main.ts', 'react')).toBe(false);
    expect(resolve.local?.('apps/web/main.ts', './logo.png')).toBe(false);
  });

  it('maps published entry points back to source without inventing a private subpath', () => {
    const files: Files = {
      'core/package.json': JSON.stringify({
        name: '@acme/core',
        exports: {
          '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          './features/*': './dist/features/*.js',
          './features/private/*': null,
        },
        imports: { '#util': './src/util.ts', '#env/*': { default: './dist/env/*.js' } },
      }),
      'core/src/index.ts': '',
      'core/src/util.ts': '',
      'core/src/env/node.ts': '',
      'core/src/hidden.ts': '',
      'core/src/features/a.ts': '',
      'core/src/features/private/b.ts': '',
      'tool/tsconfig.json': '{"compilerOptions":{"outDir":"out-js"},"include":["code/main","code/shared"]}',
      'tool/code/main/run.ts': '',
      'tool/bin.mjs': '',
      'app.ts': '',
    };
    const resolve = resolver(files);
    expect(resolve('app.ts', '@acme/core')).toBe('core/src/index.ts');
    expect(resolve('app.ts', '@acme/core/features/a')).toBe('core/src/features/a.ts');
    expect(resolve('app.ts', '@acme/core/features/private/b')).toBeUndefined();
    expect(resolve('app.ts', '@acme/core/hidden')).toBeUndefined();
    expect(resolve('core/src/index.ts', '#util')).toBe('core/src/util.ts');
    expect(resolve('core/src/index.ts', '#env/node')).toBe('core/src/env/node.ts');
    expect(resolve('app.ts', '#util')).toBeUndefined();
    expect(resolve('tool/bin.mjs', './out-js/main/run.js')).toBe('tool/code/main/run.ts');
  });
});

const shop: Files = {
  'math.ts': `import { round } from './round';
export function add(a: number, b: number) { return round(a + b); }
export const total = (items: number[]) => items.reduce(add, 0);
export function unused() { return 1; }
export default class Cart { sum() { return total([]); } clear() {} }`,
  'round.ts': 'export function round(n: number) { return Math.round(n); }\nexport const other = 1;',
  'index.ts': "export * from './math';\nexport { default as Basket, unused as spare } from './math';",
  'space.ts': "import * as m from './math';\nexport const a = m.add(1, 2);\nexport const b = m.unused();",
  'view.tsx': "import { Basket } from './index';\nexport function View() { return <Basket />; }",
  'lazy.ts': "export async function load() { const { spare } = await import('./index'); return spare(); }",
  'effect.ts': "import { add } from './math';\nregister(add);",
  'boot.ts': "import './effect';\nexport const ready = true;",
  'start.ts': "const w = new Worker(new URL('./effect.ts', import.meta.url));",
  'shadow.ts':
    "import { add } from './math';\nexport function f(add: number) { return add; }\nexport const g = add;",
  'state.ts':
    "import { add } from './math';\nconst cache = new Map();\nexport function put() { cache.set('a', add(1, 1)); }\nexport function get() { return cache.get('a'); }",
  'reader.ts': "import { get } from './state';\nexport const value = get();",
  'whole.vue': '<script setup lang="ts">\nimport { add } from \'./math\';\n</script>',
};
const uses = (result: ReturnType<typeof symbolImpact>) =>
  Object.fromEntries(result.affected.map((item) => [item.path, item.symbols.map((s) => s.name)]));

describe('symbol impact', () => {
  it('follows names through re-exports, namespaces, lazy imports, side effects and shared state', () => {
    desktopProject(shop, (index) => {
      expect(uses(usesOf(index, 'math.ts', 'unused'))).toEqual({
        'index.ts': [],
        'space.ts': ['b'],
        'lazy.ts': ['load'],
      });
      const add = uses(usesOf(index, 'math.ts', 'add'));
      expect(add).toMatchObject({
        'space.ts': ['a'],
        'view.tsx': ['View'],
        'effect.ts': [],
        'boot.ts': [],
        'start.ts': ['w'],
        'shadow.ts': ['g'],
        'state.ts': ['put', 'get', 'cache'],
        'reader.ts': ['value'],
        'whole.vue': [],
      });
      expect(add).not.toHaveProperty('lazy.ts');
      expect(uses(usesOf(index, 'math.ts', 'Cart.clear'))).toHaveProperty(['view.tsx']);
      expect(uses(usesOf(index, 'round.ts', 'other'))).toEqual({});
      expect(() => usesOf(index, 'math.ts', 'nothing')).toThrow('does not declare');
    });
  });

  it('reaches every importer when a whole file changes and matches the browser index', async () => {
    const browser = await browserProject(shop);
    desktopProject(shop, (index) => {
      for (const path of Object.keys(shop)) {
        const all = symbolImpact(index, [{ path }]);
        expect(symbolImpact(browser, [{ path }])).toEqual(all);
        const direct = all.affected.filter((item) => item.depth === 1).map((item) => item.path);
        expect(direct.sort()).toEqual(index.neighbors(path, 'in', 50).filter((item) => item !== path));
      }
    });
  });

  it('reports imports it could not follow only when one is missing', () => {
    const files = { 'a.ts': 'export const a = 1;', 'b.ts': "import { a } from './a';" };
    desktopProject(files, (index) => expect(fileImpact(index, 'a.ts')).not.toHaveProperty('gaps'));
    desktopProject({ ...files, 'c.ts': "import './gen/a';\nimport './gen/z';\nimport 'react';" }, (index) => {
      expect(fileImpact(index, 'a.ts').gaps).toEqual({
        total: 2,
        possible: [{ path: 'c.ts', line: 1, specifier: './gen/a' }],
      });
    });
  });
});

describe('changed declarations', () => {
  const diff = (before: string, after: string) => changedDeclarations('a.ts', before, 'a.ts', after);
  const none = { names: [], exports: [], effects: false, declarations: [] };
  it('ignores comments, formatting and order but not a line break that ends a statement', () => {
    const before = 'export function a() { return 1 }\nexport const b = [1, 2]';
    expect(
      diff(before, '// new\nexport const b = [\n  1,\n  2,\n];\nexport function a() {\n  return 1;\n}'),
    ).toEqual(none);
    expect(diff('function a() { return 1 }', 'function a() { return\n1 }')?.names).toEqual(['a']);
    expect(diff('const a = `${x}//b`', 'const a = `${x}//c`')?.names).toEqual(['a']);
  });
  it('separates declarations, removed exports, retargeted imports and statements', () => {
    expect(diff('export const a = 1, b = 2', 'export const a = 1, b = 3')?.names).toEqual(['b']);
    expect(diff('export const a = 1', 'const a = 1')).toMatchObject({ exports: ['a'] });
    expect(diff("import { x } from './a'; f(x)", "import { x } from './b'; f(x)")?.names).toEqual(['x']);
    expect(diff("export { x } from './a'", "export { x } from './b'")?.exports).toEqual(['x']);
    expect(diff('start()', 'start(1)')).toMatchObject({ effects: true });
    expect(diff('const a = 1', 'const a = ')).toBeUndefined();
  });
});

type Git = (...args: string[]) => string;
/** A committed project whose index is refreshed after the edits. */
function change(
  files: Files,
  edit: (write: (path: string, text: string) => void, git: Git, root: string) => void,
) {
  let result: ReturnType<typeof affected> | undefined;
  desktopProject(files, (index, root) => {
    const git: Git = (...args) =>
      execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], {
        encoding: 'utf8',
      });
    git('init', '-q', '-b', 'main');
    git('add', '-f', '.');
    git('commit', '-qm', 'base');
    edit((path, text) => writeFileSync(join(root, path), text), git, root);
    index.refresh();
    result = affected(root, index, { type: 'affected' });
  });
  return result!;
}
const remove = (path: string) => (_write: unknown, _git: Git, root: string) => rmSync(join(root, path));
const paths = (items: { path: string }[]) => items.map((item) => item.path);

describe('changes that imports alone would hide', () => {
  it('follows imports into tracked folders the index skips', () => {
    const files = {
      'src/build/plan.ts': 'export const plan = 1;\n',
      'src/run.ts': "import { plan } from './build/plan';\nexport const run = plan;\n",
      'src/other.ts': 'export const other = 1;\n',
      'test/run.test.ts': "import { run } from '../src/run';\ntest('run', () => run);\n",
      'dist/app.js': 'one\n',
      'dist/crlf.js': 'a\nb\n',
    };
    const edits = (write: (path: string, text: string) => void) => {
      write('src/build/plan.ts', 'export const plan = 2;\n');
      write('dist/crlf.js', 'a\r\nb\r\n');
    };
    const unstaged = change(files, edits);
    expect(unstaged.untraced).toEqual([{ path: 'src/build', reason: 'skipped_folder', files: 1 }]);
    expect(paths(unstaged.affected)).toEqual(['src/run.ts', 'test/run.test.ts']);
    expect(paths(unstaged.tests)).toEqual(['test/run.test.ts']);
    expect(affectedMarkdown(unstaged)).toContain('0 changed files and 1 in skipped folders');
    const staged = change(files, (write, git) => {
      edits(write);
      git('add', '-f', 'src/build/plan.ts');
    });
    expect(staged.untraced).toEqual(unstaged.untraced);
    expect(change(files, () => {}).untraced).toEqual([]);
  });

  it.each<[string, string, Files, string[], string[]]>([
    [
      'Python',
      'shop/price.py',
      {
        'shop/__init__.py': '',
        'shop/price.py': 'def price():\n    return 1\n',
        'shop/cart.py': 'from .price import price\n\ndef total():\n    return price()\n',
        'tests/test_cart.py': 'from shop.cart import total\n\ndef test_total():\n    assert total()\n',
      },
      ['shop/cart.py'],
      ['tests/test_cart.py'],
    ],
    [
      'a TypeScript alias',
      'src/lib/price.ts',
      {
        'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
        'src/lib/price.ts': 'export const price = 1;\n',
        'src/cart.ts': "import { price } from '@/lib/price';\nexport const total = price;\n",
        'test/cart.test.ts': "import { total } from '@/cart';\ntest('total', () => total);\n",
      },
      ['src/cart.ts'],
      ['test/cart.test.ts'],
    ],
    [
      'a workspace package',
      'libs/core/src/price.ts',
      {
        'libs/core/package.json': '{"name":"@acme/core","exports":{"./*":"./dist/*.js"}}',
        'libs/core/src/price.ts': 'export const price = 1;\n',
        'app/cart.ts': "import { price } from '@acme/core/price';\nexport const total = price;\n",
        'app/cart.test.ts': "import { total } from './cart';\ntest('total', () => total);\n",
      },
      ['app/cart.ts'],
      ['app/cart.test.ts'],
    ],
    [
      'Go',
      'price/price.go',
      {
        'go.mod': 'module acme.dev/shop\n',
        'price/price.go': 'package price\n\nfunc Of() int { return 1 }\n',
        'cart/cart.go':
          'package cart\n\nimport "acme.dev/shop/price"\n\nfunc Total() int { return price.Of() }\n',
      },
      ['cart/cart.go'],
      [],
    ],
    [
      'Java',
      'src/main/java/acme/Price.java',
      {
        'src/main/java/acme/Price.java': 'package acme;\npublic class Price {}\n',
        'src/main/java/shop/Cart.java': 'package shop;\nimport acme.Price;\npublic class Cart {}\n',
      },
      ['src/main/java/shop/Cart.java'],
      [],
    ],
    [
      'Rust',
      'src/price.rs',
      {
        'src/lib.rs': 'pub mod price;\npub mod cart;\n',
        'src/price.rs': 'pub fn of() -> i32 { 1 }\n',
        'src/cart.rs': 'use crate::price::of;\npub fn total() -> i32 { of() }\n',
      },
      ['src/cart.rs', 'src/lib.rs'],
      [],
    ],
  ])('finds the importers of a deleted file in %s', (_name, path, files, importers, tests) => {
    const result = change(files, remove(path));
    expect(paths(result.broken)).toEqual(importers);
    expect(paths(result.affected)).toEqual(expect.arrayContaining(importers));
    expect(paths(result.tests)).toEqual(tests);
  });

  it('separates a moved import from a broken one', () => {
    const files = {
      'a.js': 'export const a = 1;\n',
      'user.ts': "import { a } from './a';\nexport const b = a;\n",
      'notes.md': '# Notes\n',
    };
    const moved = change(files, (write, _git, root) => {
      rmSync(join(root, 'a.js'));
      rmSync(join(root, 'notes.md'));
      write('a.ts', 'export const a: number = 2;\n');
    });
    expect(moved.broken).toEqual([]);
    expect(paths(moved.affected)).toEqual(['user.ts']);
    expect(moved.untraced).toEqual([{ path: 'notes.md', reason: 'no_imports' }]);
  });

  it('reaches every file that loads a changed top-level statement', () => {
    const files = {
      'setup.ts':
        "import { init } from './init';\ninit(1);\nexport const ready = true;\nexport type Mode = 'a';\n",
      'init.ts': 'export function init(n: number) { globalThis.limit = n; }\n',
      'app.ts': "import { ready } from './setup';\nexport const app = ready;\n",
      'types.ts': "import type { Mode } from './setup';\nexport const mode: Mode = 'a';\n",
      'app.test.ts': "import { app } from './app';\ntest('app', () => app);\n",
    };
    const result = change(files, (write) =>
      write('setup.ts', files['setup.ts'].replace('init(1)', 'init(2)')),
    );
    expect(paths(result.affected)).toEqual(['app.ts', 'app.test.ts']);
    expect(paths(result.tests)).toEqual(['app.test.ts']);
    // The statement can also change through something it calls.
    const indirect = change(files, (write) => write('init.ts', files['init.ts'].replace('= n', '= n + 1')));
    expect(paths(indirect.affected)).toEqual(['setup.ts', 'app.ts', 'app.test.ts']);
  });
});

it('collects committed, staged, unstaged and untracked work since the merge base', () => {
  const files: Files = {
    'src/math.ts': 'export const add = (a: number) => a;\nexport const helper = () => 1;\n',
    'src/total.ts': "import { add } from './math';\nexport const total = () => add(1);\n",
    'src/gone.ts': 'export const gone = 1;\n',
    'src/old.ts': 'export const old = 1;\nexport const more = 2;\n',
    'src/keep.ts': "import { gone } from './gone';\nexport const keep = gone;\n",
    'src/format.ts': 'export const f = 1;\n',
    'test/total.test.ts': "import { total } from '../src/total';\ntest('total', () => total());\n",
    'test/helper.test.ts': "import { helper } from '../src/math';\ntest('helper', () => helper());\n",
    'test/keep.test.ts': "import { keep } from '../src/keep';\ntest('keep', () => keep);\n",
    'styles/theme.css': 'a { color: red }\n',
    'package.json': '{"name":"app"}\n',
  };
  desktopProject(files, (index, root) => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], {
        encoding: 'utf8',
      });
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'base');
    expect(affected(root, index, { type: 'affected' })).toMatchObject({
      changed: [],
      affected: [],
      tests: [],
    });
    git('checkout', '-qb', 'work');
    write('src/math.ts', files['src/math.ts'].replace('=> a', '=> a + 1'));
    git('commit', '-qam', 'change add');
    write('src/format.ts', '// note\nexport const f = 1\n');
    git('add', 'src/format.ts');
    rmSync(join(root, 'src/gone.ts'));
    renameSync(join(root, 'src/old.ts'), join(root, 'src/new.ts'));
    write('styles/theme.css', 'a { color: blue }\n');
    write('package.json', '{"name":"app2"}\n');
    write('test/fresh.test.ts', "test('fresh', () => {});\n");
    index.refresh();
    const result = affected(root, index, { type: 'affected', base: 'main' });
    const byPath = new Map(result.changed.map((item) => [item.path, item]));
    expect(byPath.get('src/math.ts')).toEqual({ path: 'src/math.ts', status: 'M', symbols: ['add'] });
    expect(byPath.get('src/format.ts')?.unchanged).toBe(true);
    expect(byPath.get('src/gone.ts')?.status).toBe('D');
    expect(result.broken).toEqual([{ path: 'src/keep.ts', line: 1, specifier: './gone' }]);
    expect(result.tests.map((item) => item.path).sort()).toEqual([
      'test/fresh.test.ts',
      'test/keep.test.ts',
      'test/total.test.ts',
    ]);
    expect(result.untraced).toEqual([
      { path: 'package.json', reason: 'config' },
      { path: 'styles/theme.css', reason: 'no_imports' },
    ]);
    expect(affectedMarkdown(result)).toContain('`src/keep.ts:1` still imports `./gone`');
    // Without a base, only work that is not committed yet counts.
    const local = affected(root, index, { type: 'affected' });
    expect(local.changed.map((item) => item.path)).not.toContain('src/math.ts');
    expect(local.changed.map((item) => item.path)).toContain('src/format.ts');
  });
});
