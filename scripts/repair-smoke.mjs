import { displayFlags } from './display.mjs';
// Full Electron round trip with real before/after WASM workers and a loopback
// provider that deliberately returns a wrong fix on the first attempt.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright-core';

const dir = await mkdtemp(join(tmpdir(), 'auri-repair-'));
const shop = join(dir, 'repair-shop');
const price = join(shop, 'price.js');
const original = 'export function price(q) { return q * 2; }\n';
const requests = [];
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests.push(raw);
  const content = JSON.stringify({
    summary: 'The multiplier is too low.',
    edits: [
      {
        index: 0,
        before: 'q * 2',
        after: requests.length === 1 ? 'q * 3' : 'q * 4',
        reason: 'Update the unit price.',
      },
    ],
    verified: true,
    probe: 'assert(true)',
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
let app, page;
async function capture(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await mkdir(shop);
  await writeFile(price, original);
  await writeFile(join(shop, 'credentials.json'), '{"secret":"privateSentinel"}');
  await writeFile(join(shop, 'package.json'), '{"type":"module"}');
  await writeFile(
    join(shop, 'price.test.js'),
    `import assert from 'node:assert/strict';
import {price} from './price.js';
import fs from 'node:fs';
assert.equal(fs.existsSync('credentials.json'),false);
assert.equal(price(4),16);`,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions';
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(dir, 'profile')],
    timeout: 40000,
    chromiumSandbox: true,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, shop) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [shop] });
    dialog.showMessageBox = async (_win, opts) => ({
      response:
        opts.defaultId === 0 &&
        opts.cancelId === 0 &&
        (opts.detail.includes('price.js') || opts.detail.includes('Run node --test twice'))
          ? 1
          : 0,
    });
  }, shop);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('repair-shop', { exact: true }).waitFor();
  await button('Auri').click();
  await button('Diagnose a bug').click();
  await page.getByLabel('Bug report').fill('Four items at 4 each should cost 16.');
  await page.locator('.auri-connect summary').click();
  await page.getByLabel('Chat Completions endpoint').fill(endpoint);
  await page.getByPlaceholder('Model identifier').fill('fixture');
  await page.locator('input[type=password]').fill('fixture-only');
  await page.locator('.auri-connect summary').click();
  await page.getByLabel('Trace a symbol or phrase').fill('price');
  await button('Trace locally').click();
  await button('Inspect r0/price.js line 1').first().click();
  await page.getByLabel('Allow edits', { exact: true }).check();
  await button('Add excerpt').click();

  const run = button('Run repair loop');
  const probe = page.getByLabel('Regression probe');
  await page.getByText('Resolve with Auri', { exact: true }).click();
  await probe.fill("import {price} from 'r0/price'; assert(price(4)===8);");
  await run.click();
  await page.getByText('No model request was sent.').waitFor();
  assert.equal(requests.length, 0);
  await button('Revise investigation').click();
  await page.getByText('Resolve with Auri', { exact: true }).click();
  await page.getByText('Generate regression tests', { exact: true }).click();
  await page.getByLabel('Arguments 1 · JSON array').fill('[4]');
  await page.getByLabel('Expected 1').fill('16');
  await page.getByLabel('Keep a passing case private').check();
  await page.getByLabel('Private arguments · JSON array').fill('[0]');
  await page.getByLabel('Private expected value').fill('0');
  await button('Generate test').click();
  await button('Use regression probe and private check').click();
  const guard = await page.getByLabel('Known-good behavior').inputValue();
  assert.match(guard, /assert\(subject\(0\) === 0\)/);
  const fixed = await probe.inputValue();
  assert.match(fixed, /assert\(subject\(4\) === 16\)/);
  await button('Test original locally').click();
  await page.locator('.lab-repair .lab-outcome .failed').waitFor();
  assert.equal(requests.length, 0);
  assert.equal(await readFile(price, 'utf8'), original);
  await capture('generated-test');
  await run.click();
  const apply = button('Apply verified changes…');
  await apply.waitFor();
  assert.equal(await apply.isEnabled(), true);
  assert.equal(await page.getByRole('textbox', { name: 'Local check', exact: true }).isEditable(), false);
  assert.equal(await page.getByRole('textbox', { name: 'Local check', exact: true }).inputValue(), fixed);
  assert.deepEqual(await page.locator('.lab-history .lab-outcome span').allTextContents(), [
    'failed',
    'passed',
  ]);
  await page.getByText('Private check · original passed · proposal passed').waitFor();
  assert.equal(requests.length, 2);
  for (const [i, raw] of requests.entries()) {
    for (const hidden of [
      'assert(subject(0) === 0)',
      'privateSentinel',
      'fixture-only',
      'price.test.js',
      dir,
      'assert(true)',
    ])
      assert(!raw.includes(hidden));
    const body = JSON.parse(JSON.parse(raw).messages[1].content);
    assert.equal(body.probe, fixed);
    assert.equal(body.files[0].text, original);
    assert.deepEqual(
      body.previous,
      i ? { status: 'failed', edits: [{ index: 0, before: 'q * 2', after: 'q * 3' }] } : undefined,
    );
  }
  assert.equal(await readFile(price, 'utf8'), original);
  await capture('repair');
  if (process.env.YGGDRASIL_TEST_IMAGE) {
    await page.getByText('Run project tests in Docker', { exact: true }).click();
    await page.getByLabel('Local Docker image').fill(process.env.YGGDRASIL_TEST_IMAGE);
    await button('Review project checks…').click();
    await page.getByText(/Proposal · passed · exit 0/).waitFor({ timeout: 125000 });
    await page.getByText(/Original · failed · exit/).waitFor();
    await capture('project-checks');
    assert.equal(await readFile(price, 'utf8'), original);
  }
  await apply.click();
  await button('Undo last edit').waitFor();
  assert.equal(await readFile(price, 'utf8'), original.replace('q * 2', 'q * 4'));
  await button('Undo last edit').click();
  await button('Undo last edit').waitFor({ state: 'detached' });
  assert.equal(await readFile(price, 'utf8'), original);
  await button('Pause automatic indexing').waitFor();
  await button('Diagnose a bug').waitFor();
  const discount = join(shop, 'discount.ts');
  await writeFile(discount, 'export function discount(amount: number) { return amount / 2; }\n');
  const summary = page.locator('.auri-changes > summary');
  await summary.getByText('Review', { exact: true }).waitFor();
  await summary.click();
  const lead = page.locator('.auri-changes > details').filter({ hasText: 'discount.ts' });
  await lead.locator('summary').click();
  await lead.getByText('No linked test found').waitFor();
  await capture('change-review');
  await button('Investigate change').click();
  await page.getByRole('checkbox', { name: 'Select discount.ts' }).waitFor();
  assert.match(await page.getByLabel('Investigation question').inputValue(), /discount\.ts/);
  await button('Back to Auri').click();
  await summary.click();
  await lead.locator('summary').click();
  await button('Test or repair').click();
  await page.locator('.lab-preview').getByText('r0/discount.ts', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Allow edits', { exact: true }).isChecked(), false);
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  console.log(
    'Verified paired test generation, private checks, isolated baseline, local preflight, failed attempt, retry, regression proof, staged review, apply and undo.' +
      (process.env.YGGDRASIL_TEST_IMAGE ? ' Local Docker suites passed.' : ''),
  );
} catch (error) {
  await capture('repair-error');
  if (page)
    console.error(
      (
        await page
          .locator('.auri')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1300),
    );
  throw error;
} finally {
  await app?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
