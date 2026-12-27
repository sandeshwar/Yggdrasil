import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { analyze, createResolver } from '../main/languages/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { select } from '../renderer/browser/files.js';
import type { Detail } from '../shared/platform.js';

const init = 'src/web/__init__.py';
const cli = 'src/web/cli.py';
const json = 'src/web/json/__init__.py';
const views = 'src/web/views.py';
const files: Record<string, string> = {
  [init]: 'from web import views\nclass App: pass',
  [cli]: 'from . import App\nfrom web import (\n    json as codec,\n    views,\n    App,\n)',
  [json]: 'from .. import App',
  [views]: 'from . import json as codec',
};

function verifyImports(detail: (file: string) => Detail) {
  // A package importing its own child must not create a self-loop.
  expect(detail(init).imports).toEqual([{ specifier: 'web', line: 1, target: views }]);
  expect(detail(cli).imports).toEqual([
    { specifier: '.App', line: 1, target: init },
    { specifier: 'web', line: 3, target: json },
    { specifier: 'web', line: 4, target: views },
    { specifier: 'web', line: 5, target: init },
  ]);
  expect(detail(json).imports).toEqual([{ specifier: '..App', line: 1, target: init }]);
  expect(detail(views).imports).toEqual([{ specifier: '.json', line: 1, target: json }]);
}

describe('Python package navigation', () => {
  it('keeps browser navigation consistent with desktop without exposing resolution hints', async () => {
    const selection = select(
      Object.entries(files).map(([name, text]) => {
        const file = new NodeFile([text], path.basename(name));
        Object.defineProperty(file, 'webkitRelativePath', { value: 'project/' + name });
        return file as unknown as File;
      }),
    );
    const index = await MemoryIndex.build(selection);
    verifyImports((file) => index.execute({ type: 'detail', path: file }) as Detail);
  });

  it('relinks cached named imports when a child module appears or disappears', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-python-'));
    const index = new WorkspaceIndex(root, ':memory:');
    try {
      for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), text);
      }
      index.refresh();
      verifyImports((file) => index.detail(file));
      fs.unlinkSync(path.join(root, json));
      expect(index.refresh().reused).toBe(3);
      expect(index.detail(cli).imports[1].target).toBe(init);
      fs.writeFileSync(path.join(root, json), files[json]);
      expect(index.refresh().reused).toBe(3);
      verifyImports((file) => index.detail(file));
    } finally {
      index.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('distinguishes missing modules from attributes, namespaces, type stubs and package stars', () => {
    const source = [
      'from .missing import missing',
      'from . import App',
      'from . import *',
      'from tools import (codec as c, helpers)',
      'from .views import missing',
      'import web.missing',
      'from .... import outside',
    ].join('\n');
    const resolve = createResolver([...Object.keys(files), 'src/tools/codec.pyi', 'src/tools/helpers.py']);
    const { imports } = analyze(cli, source);
    expect(imports.map((dep) => resolve(cli, dep.specifier, dep.member))).toEqual([
      undefined,
      init,
      init,
      'src/tools/codec.pyi',
      'src/tools/helpers.py',
      views,
      undefined,
      undefined,
    ]);
  });
});
