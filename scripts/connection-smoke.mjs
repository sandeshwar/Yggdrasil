// Restart a disposable desktop profile. Only a synthetic key and loopback endpoint are used.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright-core';
import { displayFlags } from './display.mjs';

const dir = await mkdtemp(join(tmpdir(), 'auri-connection-'));
const profile = join(dir, 'profile');
const repo = join(dir, 'sample');
const stored = join(profile, 'auri-connection.json');
const key = 'synthetic-fixture-key';
const model = 'fixture-model';
const calls = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const data of req) body += data;
  calls.push({ path: req.url, auth: req.headers.authorization, body });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      req.method === 'GET' ? { data: [{ id: model }] } : { output_text: 'Connection restored.' },
    ),
  );
});
let app, page;
const button = (name) => page.getByRole('button', { name, exact: true });
const input = (label) => page.getByLabel(label, { exact: true });
async function start() {
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + profile],
    timeout: 40000,
    chromiumSandbox: true,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.locator('.ym-card').first().waitFor();
  await button('Auri').click();
  await page.locator('.auri-connect summary').click();
}
try {
  await mkdir(repo);
  await writeFile(join(repo, 'sample.ts'), 'export const answer = 42;\n');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await start();
  const protectedProfile = await page.evaluate(
    async () => (await window.yggdrasil.protection()) === 'protected',
  );
  await page.getByRole('combobox', { name: 'Provider' }).selectOption('responses');
  await input('Responses endpoint').fill(endpoint);
  await page.locator('.auri-connect input[type=password]').fill(key);
  await input('Model').fill(model);
  await button('Done').click();
  await button('Context').click();
  await input('Source excerpt').check();
  await button('Context').click();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, repo);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('sample', { exact: true }).waitFor();
  await button('Auri').click();
  await page.locator('.auri-connect summary').click();
  async function verify(hasKey) {
    assert.equal(await page.getByRole('combobox', { name: 'Provider' }).inputValue(), 'responses');
    assert.equal(await input('Responses endpoint').inputValue(), endpoint);
    assert.equal(await input('Model').inputValue(), model);
    assert.equal(await page.locator('.auri-connect input[type=password]').inputValue(), '');
    assert.equal(await button('Remove saved key').count(), Number(hasKey));
    assert.equal(await input('Source excerpt').isChecked(), false);
  }
  await verify(true);
  assert.equal(calls.length, 0);
  await app.close();
  const encoded = await readFile(stored, 'utf8');
  assert(!encoded.includes(key));
  if (protectedProfile) assert(!encoded.includes(endpoint) && !encoded.includes(model));
  await start();
  await verify(protectedProfile);
  assert.equal(calls.length, 0);
  await button('Fetch models').click();
  await button('Refresh models').waitFor();
  await button('Done').click();
  await button('Explain').click();
  await button('Send to model').click();
  await page.getByText('Connection restored.', { exact: true }).waitFor();
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/v1/models', '/v1/responses'],
  );
  for (const call of calls) {
    assert.equal(call.auth, protectedProfile ? 'Bearer ' + key : undefined);
    assert(!call.body.includes(key));
  }
  await page.locator('.auri-connect summary').click();
  await button('Clear settings').click();
  await app.close();
  await assert.rejects(readFile(stored), { code: 'ENOENT' });
  await start();
  await page.getByText('Set up a model', { exact: true }).waitFor();
  assert.equal(await input('Model').inputValue(), '');
  assert.equal(await page.getByRole('combobox', { name: 'Provider' }).inputValue(), 'chat');
  assert.equal(calls.length, 2);
  console.log(
    'Workspace switch, restart, model discovery, request and clear across a second restart passed. Protected profile:',
    protectedProfile,
  );
} finally {
  await app?.close().catch(() => {});
  server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
