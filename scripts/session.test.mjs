import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { Session } from '../dist-electron/main/main/session.js';
import { projectSnapshot } from '../dist-electron/main/main/assistant/projectChecks.js';
import { Repositories } from '../dist-electron/main/main/assistant/repositories.js';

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
    for (const [dir, found] of [
      ['feature', 1],
      ['other', 0],
    ]) {
      const scoped = (query) => worker.query({ ...query, dir });
      assert.equal((await scoped({ type: 'search', mode: 'symbols', query: 'paused' })).length, found);
      assert.equal((await scoped({ type: 'textSearch', query: 'paused' })).hits.length, found);
    }
    write('feature/.gitignore', 'index.ts');
    await next((w) => w.changes.removed.includes('feature/index.ts'));
    assert.equal((await worker.query({ type: 'search', mode: 'symbols', query: 'paused' })).length, 0);
    write('lib.ts', 'export const restored=1');
    const restored = await next((w) => w.changes.added.includes('lib.ts'));
    assert.equal(restored.summary.edges, 1);

    // A regular file can share a name with an excluded directory.
    write('build', 'initial');
    await next((w) => w.changes.added.includes('build'));
    write('build', 'updated script');
    await next((w) => w.changes.modified.includes('build'));
    assert.deepEqual(await worker.query({ type: 'source', path: 'build', start: 1, count: 1 }), [
      'updated script',
    ]);
    fs.unlinkSync(path.join(root, 'build'));
    await next((w) => w.changes.removed.includes('build'));
    fs.mkdirSync(path.join(root, 'build'));
    write('build/output.ts', 'export const ignoredOutput = 1;');
    write('added.ts', 'export const added = 1;');
    await next((w) => w.changes.added.includes('added.ts'));
    await assert.rejects(worker.query({ type: 'detail', path: 'build/output.ts' }), /not in the active/);
    // Directory names can also resemble excluded regular files.
    fs.mkdirSync(path.join(root, 'schema.db'));
    write('schema.db/read.ts', 'export const record=1;');
    await next((w) => w.changes.added.includes('schema.db/read.ts'));
    write('schema.db/read.ts', 'export const record=2;');
    await next((w) => w.changes.modified.includes('schema.db/read.ts'));
    fs.renameSync(path.join(root, 'schema.db'), path.join(root, 'build', 'schema.db'));
    await next((w) => w.changes.removed.includes('schema.db/read.ts'));
    write('schema.db', 'ignored');
    write('sentinel.ts', 'export const marker=1;');
    await next((w) => w.changes.added.includes('sentinel.ts'));
    await assert.rejects(worker.query({ type: 'detail', path: 'schema.db' }), /not in the active/);
  },
);

test(
  'linked repository monitors aggregate status, refresh metadata and stop on pause or unlink',
  { timeout: 60000 },
  async (t) => {
    const { create, root, write } = fixture(t);
    write('app.ts', 'export const main = true');
    const primary = create(undefined, () => {});
    const events = [];
    const repos = new Repositories(
      () => primary,
      [],
      (event) => events.push(event),
    );
    const status = () => repos.status(primary.status());
    const wait = (check) => t.waitFor(check, { timeout: 10000, interval: 60 });
    const pulses = () => events.filter((s) => s.linked?.total > 0).map((s) => s.linked);
    const symbols = (session, query) => session.query({ type: 'search', mode: 'symbols', query });
    const first = fs.mkdtempSync(path.join(path.dirname(root), 'billing-'));
    const second = fs.mkdtempSync(path.join(path.dirname(root), 'orders-'));
    const bill = path.join(first, 'billing.ts');
    const manifest = path.join(second, 'package.json');
    const entry = path.join(second, 'new.ts');
    fs.writeFileSync(bill, 'export const oldRate = 1');
    fs.writeFileSync(manifest, '{"name":"orders","main":"index.ts"}');
    fs.writeFileSync(path.join(second, 'index.ts'), 'export const original = true');
    fs.writeFileSync(entry, 'export const replacement = true');
    try {
      await repos.bind(await primary.load());
      await repos.link(first);
      await repos.link(second);
      const billing = repos.resolve('r1');
      const orders = repos.resolve('r2');
      assert.equal(status().repositories, 3);
      assert.equal(status().watching, 3);
      assert.equal(status().limited, false);
      assert.equal(repos.list()[2].entry, 'index.ts');

      // Different workers can finish in either order.
      fs.writeFileSync(bill, 'export const currentRate = 125');
      fs.writeFileSync(manifest, '{"name":"@shop/orders","main":"./new.ts"}');
      await wait(() => {
        for (const alias of ['r1', 'r2'])
          assert.deepEqual(
            pulses().find((p) => p.alias === alias),
            { alias, total: 1 },
          );
      });
      for (const state of events) {
        assert.equal(state.id, primary.project.id);
        assert.equal(state.workspace, undefined);
        if (state.linked) assert.deepEqual(Object.keys(state.linked).sort(), ['alias', 'total']);
      }
      assert.equal((await symbols(billing, 'currentRate'))[0].path, 'billing.ts');
      assert.deepEqual(await symbols(billing, 'oldRate'), []);
      assert.equal(repos.list()[2].packageName, '@shop/orders');
      assert.equal(repos.list()[2].entry, 'new.ts');

      primary.status(false);
      repos.monitor(false);
      await wait(() => assert.equal(status().watching, 0));
      assert.ok([primary, billing, orders].every((worker) => !worker.status().enabled));
      events.length = 0;
      fs.unlinkSync(entry);
      fs.writeFileSync(bill, 'export const reconciledRate = 15');
      assert.deepEqual(await symbols(billing, 'reconciledRate'), []);
      assert.equal((await symbols(orders, 'replacement')).length, 1);
      assert.deepEqual(pulses(), []);

      primary.status(true);
      repos.monitor(true);
      await wait(() => {
        assert.equal(status().watching, 3);
        assert.deepEqual([...new Set(pulses().map((p) => p.alias))].sort(), ['r1', 'r2']);
        assert.equal(repos.list()[2].files, 2);
        assert.equal(repos.list()[2].entry, 'index.ts');
      });
      assert.equal((await symbols(billing, 'reconciledRate')).length, 1);
      assert.deepEqual(await symbols(orders, 'replacement'), []);

      repos.unlink('r1');
      assert.equal(status().repositories, 2);
      assert.equal(status().watching, 2);
      assert.equal(billing.status().enabled, false);
      await assert.rejects(symbols(billing, 'currentRate'), /offline/);
      events.length = 0;
      fs.writeFileSync(bill, 'export const detached = 9');
      fs.writeFileSync(entry, 'export const reconnected = true');
      await wait(() => assert.equal(repos.list()[1].entry, 'new.ts'));
      assert.deepEqual(pulses(), [{ alias: 'r2', total: 1 }]);

      // Linking and refreshing while paused must not start new watchers.
      primary.status(false);
      repos.monitor(false);
      await wait(() => assert.equal(status().watching, 0));
      await repos.link(first);
      const relinked = repos.resolve('r3');
      assert.equal(relinked.status().enabled, false);
      assert.equal((await symbols(relinked, 'detached')).length, 1);
      await repos.refresh('r3');
      assert.equal(repos.resolve('r3').status().enabled, false);
      assert.equal(status().watching, 0);
      events.length = 0;
      fs.writeFileSync(bill, 'export const latestInvoice = 18');
      primary.status(true);
      repos.monitor(true);
      await wait(() => assert.deepEqual(pulses(), [{ alias: 'r3', total: 1 }]));
      await wait(() => assert.equal(status().watching, 3));
      assert.equal((await symbols(repos.resolve('r3'), 'latestInvoice')).length, 1);
      repos.reset();
      assert.equal(orders.status().enabled, false);
      assert.equal(orders.status().watching, 0);
      await assert.rejects(symbols(orders, 'reconnected'), /offline/);
      assert.equal(primary.status().watching, 1);
    } finally {
      repos.reset();
    }
  },
);

test(
  'cached links require consent, reuse unchanged facts and reconcile offline changes before publishing',
  { timeout: 60000 },
  async (t) => {
    const { root, create, write } = fixture(t);
    const dir = path.dirname(root);
    const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
    const library = fs.mkdtempSync(path.join(dir, 'lib-'));
    write('app.ts', "import {add} from '@org/cart'");
    fs.writeFileSync(path.join(library, 'package.json'), '{"name":"@org/cart","main":"lib.ts"}');
    fs.writeFileSync(path.join(library, 'lib.ts'), 'export const add = 1');
    fs.writeFileSync(path.join(library, 'gone.ts'), 'export const old = 1');
    const primary = create();
    const repos = new Repositories(() => primary, [profile]);
    const request = (kind, consent = true) =>
      repos.fleet({ workspace: 'test', kind }, profile, async () => consent);
    try {
      await repos.bind(await primary.load());
      await repos.link(library);
      await request('save');
      repos.unlink('r1');
      assert.equal((await request('restoreCached', false)).cancelled, true);
      assert.equal((await request('saved')).cachedBytes, 0);
      const first = await request('restoreCached');
      assert.equal(first.repos[1].reused, 0);
      assert(first.cachedBytes > 0);
      const impact = await repos.fleet(
        { workspace: 'test', kind: 'impact', alias: 'r2', path: 'lib.ts' },
        profile,
        async () => false,
      );
      assert.equal(impact.groups[0].sites[0].path, 'app.ts');
      await assert.rejects(request('clearCache'), /Unlink/);
      repos.unlink('r2');
      fs.unlinkSync(path.join(library, 'gone.ts'));
      fs.writeFileSync(path.join(library, 'lib.ts'), 'export const revised = 12');
      const next = await request('restoreCached');
      assert.equal(next.repos[1].files, 2);
      assert.equal(next.repos[1].reused, 1);
      assert.deepEqual(await repos.source('r3', 'lib.ts', 1, 1), ['export const revised = 12']);
      assert.deepEqual(await repos.resolve('r3').query({ type: 'search', mode: 'files', query: 'gone' }), []);
      await repos.refresh('r3');
      assert.equal(repos.list()[1].reused, 2);
      repos.unlink('r3');
      await request('forget');
      assert((await request('saved')).cachedBytes > 0);
      assert((await request('clearCache', false)).cancelled);
      assert((await request('saved')).cachedBytes > 0);
      await request('clearCache');
      assert.equal((await request('saved')).cachedBytes, 0);
      assert(fs.existsSync(path.join(library, 'lib.ts')));
    } finally {
      repos.reset();
    }
  },
);

test('history distinguishes a deleted snapshot from an unreadable blob at a restored path', async (t) => {
  const { create, root, write } = fixture(t);
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root, stdio: 'pipe' },
    );
  git('init', '-q');
  const file = 'Ä [item].ts';
  for (const name of ['binary', 'delete', 'restore']) {
    if (name === 'delete') git('rm', '--', file);
    else write(file, name === 'restore' ? 'restored\n' : 'bad\0bytes');
    git('add', '--all');
    git('commit', '-qm', name);
  }
  const worker = create();
  await worker.load();
  const [restored, removed, binary] = await worker.query({ type: 'history', path: file });
  assert.equal(removed.deleted, true);
  const compare = (revision) => worker.query({ type: 'compare', path: file, revision });
  assert.equal((await compare(removed.hash)).additions, 1);
  assert.equal((await compare(restored.hash)).additions, 0);
  await assert.rejects(compare(binary.hash), /unavailable/);
});

test(
  'monitor publishes warning transitions and foreign commits while preserving idle generation pins',
  { timeout: 60000 },
  async (t) => {
    const { create, root, write } = fixture(t);
    write('app.ts', 'export const answer=42');
    const events = [];
    let reconciling = false;
    const worker = create(undefined, (status) => {
      if (status.updating) reconciling = true;
      else if (reconciling) {
        events.push(status);
        reconciling = false;
      }
    });
    const first = await worker.load();
    const wait = (check) =>
      t.waitFor(() => assert.ok(check(), JSON.stringify(events)), { timeout: 12000, interval: 50 });
    const pauseResume = async () => {
      events.length = 0;
      worker.status(false);
      worker.status(true);
      await wait(() => events.length > 0);
    };
    await pauseResume();
    assert.equal(events[0].workspace, undefined);
    const recall = { type: 'recall', workspace: 'test', generation: first.summary.updated };
    await worker.query({
      ...recall,
      action: 'save',
      draft: { title: 'Test', note: 'Answer', refs: [{ path: 'app.ts', line: 1 }] },
    });
    assert.deepEqual(await worker.query({ ...recall, scope: 'cases', action: 'list' }), []);
    fs.mkdirSync(path.join(root, 'broken'));
    write('broken/.gitignore', '\0');
    await wait(() => events.some((e) => e.workspace?.summary.warnings.length));
    await pauseResume();
    assert.equal(events[0].workspace, undefined);
    fs.unlinkSync(path.join(root, 'broken/.gitignore'));
    await wait(() => events.some((e) => e.workspace?.summary.warnings.length === 0));
    worker.status(false);
    fs.renameSync(path.join(root, 'app.ts'), path.join(root, 'renamed.ts'));
    const fresh = await create().load();
    events.length = 0;
    worker.status(true);
    await wait(() =>
      events.some(
        (e) => e.workspace?.summary.updated === fresh.summary.updated && e.workspace.entry === 'renamed.ts',
      ),
    );
  },
);

for (const trigger of ['a.js', 'c.js']) {
  test('rejects a foreign cache commit after reading ' + trigger + ' in a project snapshot', async (t) => {
    const { create, write } = fixture(t);
    write('a.js', 'exports.a=1');
    write('b.js', 'exports.b=1');
    write('c.js', 'exports.c=1');
    const reader = create();
    await reader.load();
    const writer = create();
    const revision = reader.indexRevision;
    const query = reader.query.bind(reader);
    reader.query = async (request) => {
      const result = await query(request);
      if (request.type === 'source' && request.path === trigger) {
        write('a.js', 'exports.a=222');
        write('b.js', 'exports.b=222');
        await writer.load();
      }
      return result;
    };
    const snapshot = () =>
      projectSnapshot(
        reader,
        [{ file: 'c.js', before: 'exports.c=1', after: 'exports.c=2' }],
        new AbortController().signal,
      );
    await assert.rejects(snapshot(), /index changed/i);
    assert.ok(reader.indexRevision > revision);
    reader.query = query;
    await reader.load();
    assert.deepEqual((await snapshot()).before.slice(0, 2), [
      ['a.js', 'exports.a=222'],
      ['b.js', 'exports.b=222'],
    ]);
  });
}

test('discards an incomplete delta after a second worker removed an entry', async (t) => {
  const { create, write, root } = fixture(t);
  write('a.js', 'exports.a=1');
  write('b.js', 'exports.b=1');
  const reader = create();
  await reader.load();
  fs.unlinkSync(path.join(root, 'a.js'));
  await create().load();
  write('b.js', 'exports.b=222');
  const latest = await reader.load();
  assert.equal(latest.changes, undefined);
  assert.equal(latest.entry, 'b.js');
  write('b.js', 'exports.b=3333');
  assert.equal((await reader.load()).changes.total, 1);
});

test('refresh cancellation after commit accepts the usable paused generation and clears the cancellation', async (t) => {
  const { OpenRequest } = await import('../dist-electron/main/main/openRequest.js');
  const { create, write } = fixture(t);
  write('price.ts', 'export const oldPrice = 2');
  const previous = create(undefined, () => {});
  previous.status(false);
  await previous.load();
  write('price.ts', 'export const newPrice = 4');
  const request = new OpenRequest();
  const candidate = (request.pending = create(undefined, () => {}));
  candidate.status(false);
  await candidate.load();
  // Gate on a committed primary, before the owner activates the replacement.
  request.cancel();
  assert.equal(request.acceptLoaded(), false);
  assert.equal(request.acceptLoaded(previous), true);
  assert.equal(candidate.status().enabled, false);
  assert.equal(
    (await candidate.query({ type: 'search', mode: 'symbols', query: 'newPrice' }))[0].path,
    'price.ts',
  );
  assert.equal((await candidate.query({ type: 'list', dir: '', offset: 0 })).length, 1);
  write('price.ts', 'export const newerPrice = 8');
  await candidate.load();
  assert.equal((await candidate.query({ type: 'search', mode: 'symbols', query: 'newerPrice' })).length, 1);
});

test('paused Finder distinguishes stale text evidence from a clean miss and keeps valid matches', async (t) => {
  const { create, write } = fixture(t);
  write('a.ts', 'export const quokka = "onlyHere"');
  write('b.ts', 'export const quokka = 1');
  const session = create(undefined, () => {});
  session.status(false);
  await session.load();
  const search = (query) => session.query({ type: 'textSearch', query });
  assert.equal((await search('quokka')).hits.length, 2);
  write('a.ts', 'export const quokka = "onlyHere"; // changed');
  assert.deepEqual(await search('onlyHere'), { hits: [], incomplete: true });
  const mixed = await search('quokka');
  assert.equal(mixed.incomplete, true);
  assert.deepEqual(
    mixed.hits.map((hit) => hit.path),
    ['b.ts'],
  );
  assert.deepEqual(await search('absentTerm'), { hits: [], incomplete: false });
  await session.load();
  assert.equal((await search('onlyHere')).incomplete, false);
});
