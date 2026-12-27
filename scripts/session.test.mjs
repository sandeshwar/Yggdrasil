import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { Session } from '../dist-electron/main/main/session.js';

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-worker-'));
  const root = path.join(temp, 'repo');
  const database = path.join(temp, 'cache.sqlite');
  const project = { id: 'test', name: 'repo', location: root };
  const sessions = [];
  fs.mkdirSync(root);
  function write(name, text) {
    fs.writeFileSync(path.join(root, name), text);
  }
  function create(onProgress = () => {}, onUpdate) {
    const worker = new Session(project, root, database, onProgress, onUpdate);
    sessions.push(worker);
    return worker;
  }
  t.after(async () => {
    await Promise.all(sessions.map((worker) => worker.close()));
    fs.rmSync(temp, { force: true, recursive: true, maxRetries: 4 });
  });
  return { root, create, write };
}

test('worker bounds membership, preserves query order and detects stale source', async (t) => {
  const { create, write } = fixture(t);
  write('api.ts', 'export const port = 42');
  write('app.ts', "import {port} from './api'");
  const worker = create();
  assert.equal((await worker.load()).summary.edges, 1);
  const results = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      worker.query({ type: 'source', path: i % 2 ? 'api.ts' : 'app.ts', start: 1, count: 1 }),
    ),
  );
  assert.ok(results.every(([line], i) => line.startsWith(i % 2 ? 'export' : 'import')));
  await assert.rejects(
    worker.query({ type: 'trace', path: 'unknown', target: 'unknown' }),
    /not in the active workspace/,
  );
  await assert.rejects(worker.query({ type: 'impact', path: 'unknown' }), /not in the active workspace/);
  assert.throws(() => worker.query({ type: 'source', path: '../secret', start: 1, count: 1 }), /Invalid/);
  write('api.ts', 'a different file now');
  await assert.rejects(worker.query({ type: 'source', path: 'api.ts', start: 1, count: 1 }), /Refresh/);
  const refreshed = await create().load();
  assert.equal(refreshed.summary.reused, 1);
});

test('cancelled refresh leaves the last complete index intact', async (t) => {
  const { create, write } = fixture(t);
  write('original.ts', 'export function original() {}');
  const worker = create();
  assert.equal((await worker.load()).summary.files, 1);
  write('new.ts', 'export function addition(){}');
  const candidate = create();
  candidate.cancel();
  await assert.rejects(candidate.load(), /cancelled/i);
  assert.deepEqual(
    (await worker.query({ type: 'list', dir: '', offset: 0 })).map((e) => e.path),
    ['original.ts'],
  );
});

test('history uses the selected repository and literal filenames, compares only listed revisions', async (t) => {
  const { create, write, root } = fixture(t);
  const file = 'A [beta] & B.ts';
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '--quiet');
  write(file, 'a\nb\n');
  git('add', '--', file);
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'first | example',
  );
  write(file, 'a\nc\n');
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(root, 'other');
  const worker = create();
  if (saved === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = saved;
  await worker.load();
  const entries = await worker.query({ type: 'history', path: file });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].subject, 'first | example');
  const q = { type: 'compare', path: file, revision: entries[0].hash };
  const patch = await worker.query(q);
  assert.equal(patch.additions, 1);
  assert.equal(patch.deletions, 1);
  await assert.rejects(worker.query({ ...q, revision: '0'.repeat(40) }), /listed/);
});

test('opening one package keeps history and revision blobs scoped to that package', async (t) => {
  const { create, write, root } = fixture(t);
  const parent = path.dirname(root);
  const git = (...args) => execFileSync('git', args, { cwd: parent, stdio: 'pipe' });
  git('init', '--quiet');
  const file = 'index.ts';
  fs.writeFileSync(path.join(parent, file), 'parent contents\n');
  write(file, 'package contents\n');
  git('add', '--', file, 'repo/' + file);
  const commit = (subject) =>
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-m',
      subject,
    );
  commit('initial files');
  fs.writeFileSync(path.join(parent, file), 'new parent contents\n');
  git('add', '--', file);
  commit('unrelated change');
  const snapshot = git('rev-parse', 'HEAD').toString().trim();
  write(file, 'updated package contents\n');
  git('add', '--', 'repo/' + file);
  commit('update package');
  const worker = create();
  await worker.load();
  const history = { type: 'history', path: file };
  const compare = { type: 'compare', path: file, revision: snapshot };
  const full = await worker.query(history);
  assert.deepEqual(
    full.map((entry) => entry.subject),
    ['update package', 'initial files'],
  );
  assert.ok(full.every((entry) => !entry.shallowSnapshot));
  await assert.rejects(worker.query(compare), /listed/);
  assert.throws(() => worker.query({ ...history, path: '../index.ts' }), /Invalid/);

  // Mark a real commit as the shallow checkout boundary without any network access.
  fs.writeFileSync(path.join(parent, '.git', 'shallow'), snapshot + '\n');
  const [latest, boundary] = await worker.query(history);
  assert.equal(latest.subject, 'update package');
  assert.equal(latest.author, 'Fixture');
  assert.equal(boundary.hash, snapshot);
  assert.equal(boundary.shallowSnapshot, true);
  assert.equal(boundary.subject, '');
  assert.equal(boundary.author, '');
  const diff = await worker.query(compare);
  assert.equal(diff.rows.find((row) => row.type === 'remove').text, 'package contents');
  assert.equal(diff.rows.find((row) => row.type === 'add').text, 'updated package contents');
});

test(
  'continuous index follows edits, deletions, new directories, ignore rules and pause',
  { timeout: 60000 },
  async (t) => {
    const { root, write, create } = fixture(t);
    write('app.ts', "import './lib'; export const initial=42;");
    write('lib.ts', 'export const oldValue=0;');
    const updates = [];
    const worker = create(undefined, (state) => {
      if (state.workspace) updates.push(state.workspace);
    });
    async function next(check) {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const workspace = updates.find(check);
        if (workspace) {
          updates.length = 0;
          return workspace;
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      assert.fail(JSON.stringify({ monitor: worker.status(), updates }));
    }
    const first = await worker.load();
    assert.equal(first.changes, undefined);
    assert.equal(worker.status().enabled, true);
    write('lib.ts', 'export const newValue = 7;');
    const edited = await next((w) => w.changes.modified.includes('lib.ts'));
    assert.equal(edited.summary.reused, 1);
    assert.equal(
      (await worker.query({ type: 'search', mode: 'symbols', query: 'newValue' }))[0].path,
      'lib.ts',
    );
    assert.equal((await worker.query({ type: 'search', mode: 'symbols', query: 'oldValue' })).length, 0);
    fs.unlinkSync(path.join(root, 'lib.ts'));
    const removed = await next((w) => w.changes.removed.includes('lib.ts'));
    assert.deepEqual(removed.changes.affected, ['app.ts']);
    assert.equal(removed.summary.edges, 0);
    worker.status(false);
    fs.mkdirSync(path.join(root, 'feature'));
    write('feature/index.ts', 'export function paused(){}');
    await new Promise((resolve) => setTimeout(resolve, 850));
    assert.equal(worker.status().enabled, false);
    assert.equal((await worker.query({ type: 'search', mode: 'symbols', query: 'paused' })).length, 0);
    worker.status(true);
    await next((w) => w.changes.added.includes('feature/index.ts'));
    write('feature/.gitignore', 'index.ts');
    await next((w) => w.changes.removed.includes('feature/index.ts'));
    assert.equal((await worker.query({ type: 'search', mode: 'symbols', query: 'paused' })).length, 0);
    write('lib.ts', 'export const restored=1');
    const restored = await next((w) => w.changes.added.includes('lib.ts'));
    assert.equal(restored.summary.edges, 1);
  },
);
