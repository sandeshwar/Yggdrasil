import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ygg = fileURLToPath(new URL('./ygg.mjs', import.meta.url));

function project(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'cart.ts'), 'export function total() { return 1; }\n');
  fs.writeFileSync(path.join(root, 'app.ts'), "import { total } from './cart';\ntotal();\n");
  const run = (args, cwd = root) =>
    spawnSync(process.execPath, [ygg, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: '', YGGDRASIL_CACHE_DIR: path.join(base, 'cache') },
    });
  fs.mkdirSync(path.join(base, 'cache'), { mode: 0o700 });
  return { base, root, run };
}

test('works on the current folder or on --root', (t) => {
  const { base, root, run } = project(t);
  const here = run(['impact', 'cart.ts', '--symbol', 'total']);
  assert.equal(here.status, 0, here.stderr);
  assert.deepEqual(
    JSON.parse(here.stdout).affected.map((item) => item.path),
    ['app.ts'],
  );
  for (const flag of [['--root', root], ['--root=' + root]])
    assert.equal(run(['impact', 'cart.ts', '--symbol', 'total', ...flag], base).stdout, here.stdout);
  assert.equal(run(['summary', '--root']).status, 1);
  assert.match(run([]).stdout, /ygg <command>/);
});

test('init adds the server, keeps other settings and never overwrites', (t) => {
  const { root, run } = project(t);
  const file = path.join(root, '.mcp.json');
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } }, note: 1 }));
  assert.equal(run(['init']).status, 0);
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(config.mcpServers.other, { command: 'x' });
  assert.equal(config.note, 1);
  assert.deepEqual(config.mcpServers.yggdrasil.args.slice(-2), ['mcp', '--git']);
  const before = fs.readFileSync(file, 'utf8');
  assert.match(run(['init', '--source']).stdout, /Nothing changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  assert.equal(run(['init', 'vscode', '--source']).status, 0);
  const { servers } = JSON.parse(fs.readFileSync(path.join(root, '.vscode/mcp.json'), 'utf8'));
  assert.equal(servers.yggdrasil.type, 'stdio');
  assert.ok(servers.yggdrasil.args.includes('--source'));

  fs.mkdirSync(path.join(root, '.cursor'));
  fs.writeFileSync(path.join(root, '.cursor/mcp.json'), '{ // comment\n}');
  const refused = run(['init', 'cursor']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not plain JSON/);
  assert.equal(fs.readFileSync(path.join(root, '.cursor/mcp.json'), 'utf8'), '{ // comment\n}');
  for (const name of ['nope', 'constructor']) assert.equal(run(['init', name]).status, 1);
});

test('lists what uncommitted edits affect', (t) => {
  const { root, run } = project(t);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'start');
  fs.writeFileSync(path.join(root, 'cart.ts'), 'export function total() { return 2; }\n');
  // Git must be found for this command, unlike the config tests.
  const result = spawnSync(process.execPath, [ygg, 'affected', '--no-cache'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /app\.ts/);
});
