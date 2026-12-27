// Exercise real disk traversal, FTS and dependency resolution through the session worker.
import { Session } from '../dist-electron/main/main/session.js';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once, EventEmitter } from 'node:events';
const count = Number(process.argv[2] ?? 10000);
assert(Number.isSafeInteger(count) && count >= 1000 && count <= 1000000 && count % 1000 === 0);
const dir = mkdtempSync(join(tmpdir(), 'yggdrasil-scale-'));
const root = join(dir, 'src'),
  db = join(dir, 'index.sqlite');
const area = (i) => 'pkg' + Math.floor(i / 1000);
const file = (i) => area(i) + '/item' + i + '.ts';
const changes = new EventEmitter();
let session;
const times = {};
let start = performance.now();
const step = (label) => {
  const ms = Math.round(performance.now() - start);
  console.log(label, ms, 'ms', Math.round(process.memoryUsage().rss / 1048576), 'MiB RSS');
  times[label] = ms;
  start = performance.now();
};
try {
  for (let i = 0; i < count; i++) {
    if (!(i % 1000)) mkdirSync(join(root, area(i)), { recursive: true });
    writeFileSync(
      join(root, file(i)),
      `import '../${file((i + 1) % count)}';\nexport const item${i} = ${i};\n`,
    );
  }
  step('generation');
  const info = { id: 'bench', name: 'bench', location: root };
  let progress = 0;
  session = new Session(
    info,
    root,
    db,
    (p) => {
      if (p.done >= progress + 100000 || p.phase !== globalThis.lastPhase) {
        progress = p.done;
        console.log(p.phase, p.done, Math.round((performance.now() - start) / 1000), 's');
        globalThis.lastPhase = p.phase;
      }
    },
    (state) => changes.emit('state', state),
  );
  const initial = await session.load();
  step('index');
  assert.equal(initial.summary.files, count);
  assert.equal(initial.summary.symbols, count);
  assert.equal(initial.summary.edges, count);
  const mid = count / 2;
  const detail = await session.query({ type: 'detail', path: file(mid) });
  assert.equal(detail.imports[0].target, file(mid + 1));
  assert.equal(detail.dependents[0].path, file(mid - 1));
  step('detail');
  const hit = await session.query({ type: 'search', mode: 'symbols', query: 'item' + mid });
  assert(hit.some((r) => r.path === file(mid)));
  step('search');
  const timer = AbortSignal.timeout(180000);
  writeFileSync(
    join(root, file(mid)),
    `import '../${file(mid + 2)}';\nexport const changedScaleSymbol=42;\n`,
  );
  let update;
  while (!update) {
    const [state] = await once(changes, 'state', { signal: timer });
    assert(!state.error, state.error);
    update = state.workspace;
  }
  assert.equal(update.summary.reused, count - 1);
  assert.deepEqual(update.changes.modified, [file(mid)]);
  assert.equal((await session.query({ type: 'detail', path: file(mid) })).imports[0].target, file(mid + 2));
  assert.equal(
    (await session.query({ type: 'search', mode: 'symbols', query: 'changedScaleSymbol' }))[0].path,
    file(mid),
  );
  step('automaticUpdate');
  console.log(
    JSON.stringify({
      count,
      times,
      peakProcessMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      indexMiB: Math.round(statSync(db).size / 1048576),
    }),
  );
} finally {
  session?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
