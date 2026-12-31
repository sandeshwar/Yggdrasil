// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { affected } from '../main/analysis/affected.js';
import { analyze } from '../main/languages/index.js';
import { changedDeclarations } from '../main/languages/changes.js';
import { symbolImpact, usesOf } from '../shared/symbolImpact.js';
import { browserProject, desktopProject } from './indexFixtures.js';

type Files = Record<string, string>;
const fees = 'def rate():\n    return 1\n\n\ndef other():\n    return 2\n';
const paths = (items: { path: string }[]) => items.map((item) => item.path).sort();

/** Files that use one name, which both indexes must agree on. */
async function users(files: Files, path: string, ...names: string[]) {
  let result: string[] = [];
  desktopProject(files, (index) => {
    result = paths(symbolImpact(index, [{ path, names }]).affected);
  });
  const browser = symbolImpact(await browserProject(files), [{ path, names }]);
  expect(paths(browser.affected)).toEqual(result);
  return result;
}
const delta = (before: string, after: string) => changedDeclarations('a.py', before, 'a.py', after);
const unchanged = { names: [], exports: [], effects: false, declarations: [] };

describe('users of one Python declaration', () => {
  it('follows every way to import a name and leaves out users of its neighbors', async () => {
    const files: Files = {
      'shop/__init__.py': '',
      'shop/fees.py': fees,
      'shop/direct.py': 'from .fees import rate as r\n\ndef a():\n    return r()\n',
      'shop/sibling.py': 'from . import fees\n\ndef a():\n    return fees.rate()\n',
      'package.py': 'from shop import fees\n\ndef a():\n    return fees.rate()\n',
      'dotted.py': 'import shop.fees\n\ndef a():\n    return shop.fees.rate()\n',
      'aliased.py': 'import shop.fees as f\n\ndef a():\n    return f.rate()\n',
      'star.py': 'from shop.fees import *\n\ndef a():\n    return rate()\n',
      'late.py': 'def a():\n    from shop.fees import rate\n    return rate()\n',
      'passed.py': 'import shop.fees\n\ndef a():\n    return getattr(shop.fees, "rate")()\n',
      'quoted.py': 'from shop import fees\n\ndef a(x: "fees.rate"):\n    return x\n',
    };
    for (const [path, source] of Object.entries(files))
      if (source.includes('rate') && path !== 'shop/fees.py')
        files[path.replace('.py', '_other.py')] = source.replaceAll('rate', 'other');
    const found = await users(files, 'shop/fees.py', 'rate');
    const expected = Object.keys(files).filter(
      (path) => files[path].includes('rate') && path !== 'shop/fees.py',
    );
    // An object handed to getattr can be read under any name.
    expect(found.filter((path) => !/^(?:passed|star)_other/.test(path))).toEqual(expected.sort());
    expect(found).toContain('passed_other.py');
  });

  it('passes names on through packages, star imports, classes and module state', async () => {
    const files: Files = {
      'shop/__init__.py': 'from .fees import rate\nfrom .taxes import *\n',
      'shop/fees.py': fees,
      'shop/taxes.py': 'def vat():\n    return 3\n',
      'one.py': 'from shop import rate\nx = rate()\n',
      'two.py': 'import shop\n\nclass Order:\n    def total(self):\n        return shop.vat()\n',
      'three.py': 'from two import Order\n\ndef order():\n    return Order()\n',
      'four.py': 'from shop import unrelated\n',
    };
    expect(await users(files, 'shop/fees.py', 'rate')).toEqual(['one.py', 'shop/__init__.py']);
    expect(await users(files, 'shop/taxes.py', 'vat')).toEqual(['shop/__init__.py', 'three.py', 'two.py']);
    const state: Files = {
      'state.py':
        'CACHE = {}\n\n\ndef fill():\n    global READY\n    READY = True\n    CACHE["a"] = 1\n\n\ndef read():\n    return CACHE\n\n\ndef alone():\n    CACHE = 1\n    return CACHE\n',
      'reader.py': 'from state import read\nread()\n',
      'ready.py': 'import state\nprint(state.READY)\n',
      'alone.py': 'from state import alone\nalone()\n',
    };
    expect(await users(state, 'state.py', 'fill')).toEqual(['reader.py', 'ready.py']);
  });

  it('counts a registered function as an effect of its module but not a wrapped one', async () => {
    const files = (decorator: string): Files => ({
      'views.py': `import functools\nfrom web import app\n\n\n${decorator}\ndef index():\n    return 1\n\n\ndef helper():\n    return 2\n`,
      'web.py': 'app = object()\n',
      'main.py': 'from web import app\nimport views\n\n\ndef run():\n    return app\n',
      'test_main.py': 'from main import run\n\n\ndef test_run():\n    run()\n',
    });
    for (const decorator of ['@app.route("/")', '@app'])
      expect(await users(files(decorator), 'views.py', 'index'), decorator).toEqual([
        'main.py',
        'test_main.py',
      ]);
    for (const decorator of ['@functools.lru_cache(maxsize=None)', '@property'])
      expect(await users(files(decorator), 'views.py', 'index'), decorator).toEqual([]);
  });

  it('ignores code that only runs as a script', async () => {
    const files: Files = {
      'tool.py':
        'def main():\n    pass\n\n\ndef used():\n    pass\n\n\nif __name__ == "__main__":\n    main()\n',
      'user.py': 'from tool import used\nused()\n',
    };
    expect(await users(files, 'tool.py', 'main')).toEqual([]);
    files['tool.py'] = files['tool.py'].replace('if __name__ == "__main__":', 'if True:');
    expect(await users(files, 'tool.py', 'main')).toEqual(['user.py']);
  });

  it('follows the whole file when its names cannot be known', async () => {
    const user = { 'user.py': 'from mod import other\nother()\n' };
    for (const source of [
      fees + '\n\ndef __getattr__(name):\n    return rate\n',
      fees + '\n\nglobals()["x"] = rate\n',
      fees + '\n\ndef broken(:\n    pass\n',
    ])
      expect(await users({ 'mod.py': source, ...user }, 'mod.py', 'rate'), source).toEqual(['user.py']);
    // Valid code that the grammar reports as an error.
    const valid = fees + '\n\ndef fixture():\n    yield\n\n\nLIMIT = 20.\n';
    expect(await users({ 'mod.py': valid, ...user }, 'mod.py', 'rate')).toEqual([]);
  });

  it('finds the class behind a method', () => {
    const files: Files = {
      'model.py': 'class Order:\n    def total(self):\n        return 1\n\n\nclass Other:\n    pass\n',
      'a.py': 'from model import Order\nOrder().total()\n',
      'b.py': 'from model import Other\nOther()\n',
    };
    desktopProject(files, (index) => {
      const result = usesOf(index, 'model.py', 'total');
      expect(result.names).toEqual(['Order']);
      expect(paths(result.affected)).toEqual(['a.py']);
    });
  });

  it('names what each import binds', () => {
    const { bindings } = analyze(
      'pkg/a.py',
      'import x.y, z as w\nfrom .m import (n as o,)\nfrom . import v\nw, o, v\n',
    );
    expect(bindings).toEqual([
      [
        { name: '*', local: 'x/y' },
        { name: '', local: '@0' },
      ],
      [{ name: '*', local: 'w' }],
      [{ name: 'n', module: 'm/n', local: 'o' }],
      [{ name: 'v', module: 'v', local: 'v' }],
    ]);
  });
});

describe('changed Python declarations', () => {
  it('ignores comments and formatting but not indentation, text or tuples', () => {
    const before = "def f(a, b):\n    x = 'one'\n    if a:\n        b()\n    return x\n";
    const after =
      '# Note\ndef f(\n    a,\n    b,  # why\n):\n    x = "one"\n\n    if a:\n        b()\n    return x\n';
    expect(delta(before, after)).toEqual(unchanged);
    for (const [from, to] of [
      ["'one'", "'two'"],
      ['    return x', '        return x'],
      ['return x', 'return x,'],
    ])
      expect(delta(before, before.replace(from, to))?.names, to).toEqual(['f']);
    expect(delta('x = f"a {b}"\n', 'x = f"c {b}"\n')?.names).toEqual(['x']);
  });

  it('reports the smallest set of names for each kind of edit', () => {
    expect(delta(fees, fees.replace('return 1', 'return 9'))).toEqual({
      ...unchanged,
      names: ['rate'],
      declarations: ['rate'],
    });
    expect(delta('A = {}\nA["x"] = 1\n', 'A = {}\nA["x"] = 2\n')).toMatchObject({
      names: ['A'],
      effects: false,
    });
    expect(delta('import a\na.x = 1\n', 'import a\na.x = 2\n')?.effects).toBe(true);
    expect(delta('if A:\n    x = 1\n', 'if B:\n    x = 1\n')?.names).toEqual(['x']);
    expect(delta('from a import x\ny = x\n', 'from b import x\ny = x\n')?.names).toEqual(['x']);
    expect(delta('from a import *\ny = x\n', 'from b import *\ny = x\n')?.names).toContain('@*');
    const script = 'def f():\n    pass\n\n\nif __name__ == "__main__":\n    f()\n';
    expect(delta(script, script.replace('    f()', '    f(1)'))).toMatchObject({
      declarations: ['__main__'],
      effects: false,
    });
    expect(delta('def f(:\n', 'def f():\n    pass\n')).toBeUndefined();
  });

  it('lists only real users and tests, and keeps the warning for files loaded by name', () => {
    const files: Files = {
      'shop/__init__.py': '',
      'shop/fees.py': fees,
      'shop/cart.py': 'from .fees import rate\n\n\ndef total():\n    return rate()\n',
      'shop/gift.py': 'from .fees import other\n\n\ndef wrap():\n    return other()\n',
      'tests/conftest.py': 'import pytest\n\n\n@pytest.fixture\ndef client():\n    yield\n',
      'tests/test_cart.py': 'from shop.cart import total\n\n\ndef test_total():\n    assert total()\n',
      'tests/test_gift.py': 'from shop.gift import wrap\n\n\ndef test_wrap():\n    assert wrap()\n',
    };
    desktopProject(files, (index, root) => {
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args]);
      git('init', '-q', '-b', 'main');
      git('add', '.');
      git('commit', '-qm', 'base');
      const run = () => {
        index.refresh();
        return affected(root, index, { type: 'affected' });
      };
      writeFileSync(join(root, 'shop/fees.py'), fees.replace('return 1', 'return 9'));
      let result = run();
      expect(result.changed).toEqual([{ path: 'shop/fees.py', status: 'M', symbols: ['rate'] }]);
      expect(paths(result.affected)).toEqual(['shop/cart.py', 'tests/test_cart.py']);
      expect(paths(result.tests)).toEqual(['tests/test_cart.py']);
      writeFileSync(join(root, 'shop/fees.py'), '# Fees\n' + fees);
      result = run();
      expect(result.changed).toMatchObject([{ path: 'shop/fees.py', unchanged: true }]);
      expect(result.affected).toEqual([]);
      writeFileSync(join(root, 'shop/fees.py'), fees);
      writeFileSync(join(root, 'tests/conftest.py'), files['tests/conftest.py'].replace('yield', 'yield 1'));
      expect(run().untraced).toEqual([{ path: 'tests/conftest.py', reason: 'no_imports' }]);
      rmSync(join(root, 'tests/conftest.py'));
      expect(run().untraced).toEqual([{ path: 'tests/conftest.py', reason: 'no_imports' }]);
    });
  });
});

it('follows a member of a namespace whose import now leads elsewhere', () => {
  const files: Files = {
    'a.ts': "import * as api from './one';\nexport const run = () => api.go();\n",
    'one.ts': 'export const go = () => 1;\n',
    'b.ts': "import { run } from './a';\nexport const b = run;\n",
  };
  desktopProject(files, (index) => {
    const seed = changedDeclarations('a.ts', files['a.ts'].replace('one', 'two'), 'a.ts', files['a.ts'])!;
    expect(seed.names).toEqual(['api']);
    expect(paths(symbolImpact(index, [{ path: 'a.ts', ...seed }]).affected)).toEqual(['b.ts']);
  });
});
