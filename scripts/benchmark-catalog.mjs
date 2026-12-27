// Synthetic portfolio and sustained saves in an isolated database. Run after build:main.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once, EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { readCatalog } from '../dist-electron/main/main/catalogFiles.js';
import { dependencyMap } from '../dist-electron/main/shared/catalog.js';
import { Session } from '../dist-electron/main/main/session.js';
const rounds = Number(process.argv[2] ?? 30);
assert(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 200);
const dir = mkdtempSync(join(tmpdir(), 'ygg-portfolio-'));
const root = join(dir, 'local'),
  catalog = join(dir, 'snapshots');
const events = new EventEmitter();
let session;
try {
  mkdirSync(root);
  mkdirSync(catalog);
  for (let n = 0; n < 500; n++) {
    const snapshot = {
      id: 'project-' + n,
      format: 1,
      created: Date.now(),
      files: 2000,
      symbols: 2600,
      partial: false,
      packages: [
        {
          name: 'pkg-' + n,
          path: 'package.json',
          version: '1.1.0',
          requires: n ? [{ name: 'pkg-' + (n - 1), range: '^1.0.0' }] : [],
        },
      ],
      definitions: Array.from({ length: 200 }, (_, index) => ({
        name: 'run' + n + '_' + index,
        path: 'src/project' + n + '.ts',
        line: index + 1,
      })),
    };
    writeFileSync(join(catalog, snapshot.id + '.ygg.json'), JSON.stringify(snapshot));
  }
  const first = performance.now();
  const shards = readCatalog(catalog);
  const graph = dependencyMap(shards);
  const summary = graph.impact(graph.modules.find((m) => m.name === 'pkg-0'));
  assert.equal(summary.partial, false);
  assert.equal(summary.paths.length, 499);
  const assembled = Math.round(performance.now() - first);
  assert.equal(
    shards.reduce((n, s) => n + s.definitions.length, 0),
    100000,
  );
  const count = 5000;
  for (let i = 0; i < count; i++)
    writeFileSync(join(root, 'module' + i + '.ts'), 'export const fn' + i + '=1;\n');
  const project = { id: 'local', name: 'local', location: root };
  session = new Session(
    project,
    root,
    join(dir, 'index.sqlite'),
    () => {},
    (state) => events.emit('update', state),
  );
  assert.equal((await session.load()).summary.files, count);
  const durations = [];
  for (let n = 0; n < rounds; n++) {
    const now = performance.now();
    const file = 'module' + n + '.ts';
    const signal = AbortSignal.timeout(30000);
    for (let save = 0; save < 10; save++) {
      writeFileSync(join(root, file), 'export const cycle' + n + 'save' + save + '=1;\n');
    }
    let workspace;
    while (!workspace) {
      const [state] = await once(events, 'update', { signal });
      assert(!state.error, state.error);
      workspace = state.workspace;
    }
    assert.equal(workspace.summary.reused, count - 1);
    const result = await session.query({ type: 'search', mode: 'symbols', query: 'cycle' + n + 'save' });
    assert.equal(result.length, 1);
    assert.equal(result[0].path, file);
    assert.equal(
      (await session.query({ type: 'search', mode: 'symbols', query: 'cycle' + n + 'save9' }))[0].path,
      file,
    );
    durations.push(Math.round(performance.now() - now));
  }
  durations.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      projects: shards.length,
      definitions: 100000,
      downstream: summary.paths.length,
      assemblyMs: assembled,
      files: count,
      rounds,
      writes: rounds * 10,
      medianMs: (durations[Math.floor((rounds - 1) / 2)] + durations[Math.floor(rounds / 2)]) / 2,
      p95Ms: durations[Math.ceil(rounds * 0.95) - 1],
      peakProcessMiB: Math.ceil(process.resourceUsage().maxRSS / 1024),
    }),
  );
} finally {
  await session?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
