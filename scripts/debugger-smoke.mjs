import { displayFlags } from './display.mjs';
// Exercise the packaged app or a local build against a temporary Node process.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const dir = await realpath(await mkdtemp(join(tmpdir(), 'node-inspector-')));
const root = join(dir, 'orders');
const file = join(root, 'invoice.cjs');
const source = [
  'function price(quantity, token) {',
  '  const subtotal = quantity * 4;',
  '  const total = subtotal + 1;',
  '  return total;',
  '}',
  'function checkout() {',
  '  return price(3, "temporary");',
  '}',
  'console.log(checkout());',
].join('\n');
const waitFor = async (condition, failure) => {
  const deadline = Date.now() + 15000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(failure);
    await delay(50);
  }
};
let child, app, page;
const capture = async (name) => {
  if (process.env.YGGDRASIL_SCREENSHOTS && page)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
};
try {
  await mkdir(root);
  await writeFile(file, source);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'invoice.ts'), 'export const price = 1;\nexport const quantity = 3;\n');
  const map = join(dir, 'invoice.cjs.map');
  await writeFile(
    map,
    JSON.stringify({
      version: 3,
      file: 'invoice.cjs',
      sources: ['../src/invoice.ts'],
      names: [],
      mappings: ';;AACA;AADA',
      sourcesContent: ['This payload should be ignored.'],
    }),
  );
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(dir, 'profile')],
    timeout: 40000,
    chromiumSandbox: true,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const status = (text) => page.locator('.live-debug').getByText(text, { exact: true }).waitFor();
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('orders', { exact: true }).waitFor();
  await page.locator('.tabs').getByText('Flow', { exact: true }).click();
  await button('Live debugger').click();
  const field = page.getByLabel('Node inspector URL');
  await field.fill('ws://example.invalid:9229/');
  assert.equal(await button('Attach debugger').isEnabled(), false);
  let stderr = '',
    stdout = '';
  child = spawn(process.execPath, ['--inspect-brk=127.0.0.1:0', file], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (bytes) => {
    stderr += String(bytes);
  });
  child.stdout.on('data', (bytes) => {
    stdout += String(bytes);
  });
  const target = /ws:\/\/127\.0\.0\.1:\d+\/[\da-f-]{36}/;
  await waitFor(() => target.test(stderr), 'No temporary Node inspector available.');
  await field.fill(stderr.match(target)[0]);
  await button('Attach debugger').click();
  await status('Attached');
  await button('Set breakpoint on line 3').click();
  await status('Pending script load');
  await button('Start waiting target').click();
  await status('Paused');
  await status('Bound at line 3');
  await button('Step into').click();
  await status('#0 · checkout');
  await button('Resume').click();
  await status('#0 · price');
  await button('Inspect locals').click();
  await status('[masked]');
  await status('12');
  await page.getByLabel('Choose source map').setInputFiles(map);
  await status('src/invoice.ts · L2 · C1');
  await status('export const quantity = 3;');
  assert.equal(await page.getByText('This payload should be ignored.').count(), 0);
  await capture('debugger');
  await button('Step over').click();
  await page.locator('.debug-panel').getByText('invoice.cjs · L4', { exact: true }).waitFor();
  assert.equal(await page.getByText('[masked]').count(), 0);
  await button('Clear breakpoint on line 3').click();
  await status('Breakpoints · 0');
  await status('src/invoice.ts · L1 · C1');
  await status('export const price = 1;');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await capture('debugger-dark');
  assert.equal(stdout, '');
  // Node resumes a paused process when its last inspector disconnects.
  // No extra resume or termination command should be sent.
  await button('Disconnect and open source').click();
  await page.locator('.cm-activeLine').waitFor();
  assert.equal(await page.locator('.pager input').inputValue(), '4');
  await waitFor(() => stdout.trim() === '13', 'Node did not continue after debugger disconnect.');
  assert.equal(await readFile(file, 'utf8'), source);
  assert.deepEqual(errors, []);
  console.log(
    'Verified loopback attach, breakpoints, execution stops, masked locals, steps, source links and release on disconnect.',
  );
} catch (error) {
  await capture('debugger-error');
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1100),
    );
  throw error;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  await app?.close();
  await rm(dir, { recursive: true, force: true });
}
