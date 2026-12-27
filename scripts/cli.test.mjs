import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-cli-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, 'project');
  const cache = path.join(temporary, 'cache');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'start.ts'), "import './api';\n");
  fs.writeFileSync(path.join(root, 'api.ts'), "import './db';\nexport const port = 3000;\n");
  fs.writeFileSync(path.join(root, 'db.ts'), 'export function transaction() {}\n');
  const cli = fileURLToPath(new URL('./yggdrasil.mjs', import.meta.url));
  function exec(args, directory = cache) {
    return spawnSync(process.execPath, [cli, root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, YGGDRASIL_CACHE_DIR: directory },
    });
  }
  function run(...args) {
    const { status, stderr, stdout } = exec(args);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  }
  return { exec, run, root, cache };
}

test('persistent CLI reuses the previous process index and resolves edited sources', (t) => {
  const { run, root } = fixture(t);
  assert.equal(run('summary').files, 3);
  assert.equal(run('summary').reused, 3);
  assert.deepEqual(run('trace', 'start.ts', 'db.ts').path, ['start.ts', 'api.ts', 'db.ts']);
  assert.deepEqual(run('impact', 'db.ts').affected, [
    { path: 'api.ts', depth: 1 },
    { path: 'start.ts', depth: 2 },
  ]);
  assert.equal(run('graph', 'start.ts', '--depth', '1').nodes.length, 2);
  assert.equal(run('architecture').nodes.length, 3);
  fs.writeFileSync(path.join(root, 'api.ts'), 'export const edited = true;');
  assert.deepEqual(run('trace', 'start.ts', 'db.ts').path, []);
  assert.equal(run('search', 'symbols', 'edited')[0].path, 'api.ts');
  assert.equal(run('search', 'text', 'export const')[0].line, 1);
  assert.equal(run('search', 'files', 'db')[0].path, 'db.ts');
});

test('CLI rejects out-of-scope source reads and unsafe cache roots', (t) => {
  const { exec, root, cache } = fixture(t);
  const escaped = exec(['source', '../outside', '--no-cache']);
  assert.equal(escaped.status, 1);
  assert.equal(escaped.stdout, '');
  assert.match(escaped.stderr, /not in the active workspace/);
  assert.equal(fs.existsSync(cache), false);
  const inRepo = exec(['summary'], path.join(root, 'new-cache'));
  assert.equal(inRepo.status, 1);
  assert.match(inRepo.stderr, /outside the workspace/);
  assert.equal(fs.existsSync(path.join(root, 'new-cache')), false);
  assert.equal(exec(['summary', '--no-cache'], root).status, 0);
  assert.equal(exec(['trace', 'missing.ts', 'missing.ts', '--no-cache']).status, 1);
  assert.equal(exec(['search', 'text', 'xy']).status, 1);
});

test('only explicit type links can be excluded from impact and paths', (t) => {
  const { run, root, exec } = fixture(t);
  fs.writeFileSync(path.join(root, 'api.ts'), "import type { Row } from './db';");
  assert.equal(run('trace', 'start.ts', 'db.ts').path.length, 3);
  assert.deepEqual(run('trace', 'start.ts', 'db.ts', '--exclude-types').path, []);
  assert.deepEqual(run('impact', 'db.ts', '--exclude-types').affected, []);
  assert.notEqual(exec(['summary', '--exclude-types']).status, 0);
});
