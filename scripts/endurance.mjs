// A disposable workspace and profile. Run after build:main. Default is a short
// rehearsal. A full day is 86400 seconds. Never write to a user's checkout.
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { Session } from '../dist-electron/main/main/session.js';

const seconds = Number(process.argv[2] ?? 60);
assert(Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400, 'Duration must be 1–86400 seconds');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ygg-endurance-')));
const root = join(dir, 'checkout'),
  file = join(root, 'current.ts'),
  db = join(dir, 'session.sqlite');
const events = new EventEmitter();
let session;
const started = performance.now();
const samples = [];
let saves = 0,
  opens = 0,
  queued = 0;
const current = () => Math.floor((performance.now() - started) / 1000);
const snapshot = () => ({
  elapsedSeconds: current(),
  saves,
  opens,
  lookups: queued,
  rssMiB: Math.ceil(process.memoryUsage().rss / 1048576),
  peakMiB: Math.ceil(process.resourceUsage().maxRSS / 1024),
  recentP95Ms: samples.length
    ? [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]
    : null,
});
async function open() {
  await session?.close();
  session = new Session(
    { id: 'stress', name: 'stress', location: root },
    root,
    db,
    () => {},
    (state) => events.emit('monitor', state),
  );
  const { summary } = await session.load();
  assert.equal(summary.files, 2001);
  if (opens) assert.equal(summary.reused, 2001);
  opens++;
}
try {
  mkdirSync(root);
  for (let i = 0; i < 2000; i++)
    writeFileSync(join(root, 'm' + i + '.ts'), 'export function item' + i + '() {return ' + i + ';}\n');
  writeFileSync(file, 'export const signal0=0;');
  await open();
  let lastLog = 0;
  do {
    const now = performance.now();
    const marker = 'signal' + ++saves + 'end';
    const signal = AbortSignal.timeout(30000);
    for (let i = 0; i < 5; i++) writeFileSync(file, 'export const ' + marker + '=' + i + ';');
    while (true) {
      const [state] = await once(events, 'monitor', { signal });
      assert(!state.error, state.error);
      if (state.workspace) break;
    }
    const lookups = await Promise.all(
      Array.from({ length: 8 }, () => session.query({ type: 'search', mode: 'symbols', query: marker })),
    );
    for (const rows of lookups) assert.equal(rows[0]?.path, 'current.ts');
    queued += lookups.length;
    samples.push(Math.round(performance.now() - now));
    if (samples.length > 512) samples.shift();
    if (saves % 20 === 0) await open();
    if (current() - lastLog >= 60) {
      console.log(JSON.stringify(snapshot()));
      lastLog = current();
    }
    await sleep(Math.max(0, 1000 - (performance.now() - now)));
  } while (current() < seconds);
  await open();
  console.log(JSON.stringify(snapshot()));
} finally {
  await session?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
