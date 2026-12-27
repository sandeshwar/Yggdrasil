import { displayFlags } from './display.mjs';
// Verify the normal package without enabling a main process inspector.
// A fresh demo SQLite snapshot confirms that renderer, preload and worker ran.
import { getCurrentFuseWire, FuseState, FuseV1Options } from '@electron/fuses';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { readDemo } from './demo.mjs';
import metadata from '../package.json' with { type: 'json' };
const name = metadata.productName;
const binary =
  process.platform === 'darwin'
    ? join(name + '.app', 'Contents', 'MacOS', name)
    : name + (process.platform === 'win32' ? '.exe' : '');
const executable = resolve('release', name + '-' + process.platform + '-' + process.arch, binary);
const wire = await getCurrentFuseWire(executable);
for (const fuse of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) {
  assert.equal(wire[FuseV1Options[fuse]], FuseState.DISABLE, fuse);
}
const expected = readDemo().length;
const profile = await mkdtemp(join(tmpdir(), 'release-check-'));
const indexes = join(profile, 'indexes');
const child = spawn(executable, [...displayFlags, '--user-data-dir=' + profile], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const exit = once(child, 'exit');
let messages = '';
child.stderr.on('data', (data) => (messages = (messages + data.toString()).slice(-1000)));
try {
  let loaded = false;
  const deadline = Date.now() + 35000;
  while (!loaded && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await delay(300);
    const file = (await readdir(indexes).catch(() => [])).find((file) => file.endsWith('.sqlite'));
    if (!file) continue;
    const db = new DatabaseSync(join(indexes, file), { readOnly: true });
    try {
      const summary = db.prepare('SELECT summary FROM metadata').get()?.summary;
      loaded = !!summary && JSON.parse(summary).files === expected;
    } catch {
      /* Snapshot is still being committed. */
    } finally {
      db.close();
    }
  }
  assert(loaded, 'Failed to index the bundled demo using a clean profile. ' + messages);
  console.log('Verified release fuses and startup through indexing ' + expected + ' demo files.');
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  await exit;
  clearTimeout(timeout);
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
