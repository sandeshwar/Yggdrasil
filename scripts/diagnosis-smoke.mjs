import { displayFlags } from './display.mjs';
// Full desktop protocol including actual index workers, WASM isolation and file writes.
// Only native dialogs and the model server are fixtures.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { _electron } from 'playwright-core';

const dir = await mkdtemp(join(tmpdir(), 'diagnosis-'));
const shop = join(dir, 'shop'),
  pricing = join(dir, 'pricing');
const cart = join(shop, 'cart.ts'),
  price = join(pricing, 'index.ts');
const caller =
  "import { price } from '@demo/pricing';\nexport function total(quantity: number) {\n  return price(quantity + 1);\n}\n";
const callee = 'export function price(quantity: number) {\n  return quantity * 3;\n}\n';
const requests = [];
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests.push(raw);
  const content = JSON.stringify({
    summary:
      'The cart adds an extra unit before calling the pricing library. Pricing also uses the old rate of 3. Four units cost 15 instead of 16.',
    evidence: [
      {
        title: 'Extra unit',
        path: 'r0/cart.ts',
        line: 3,
        detail: 'This passes five units for an order of four.',
      },
      { title: 'Unit price', path: 'r1/index.ts', line: 2, detail: 'The multiplier is 3.' },
    ],
    checks: ['Check the total for zero units and four units.'],
    edits: [
      {
        index: 0,
        before: 'price(quantity + 1)',
        after: 'price(quantity)',
        reason: 'Pass the requested quantity unchanged.',
      },
      { index: 1, before: 'quantity * 3', after: 'quantity * 4', reason: 'Use the agreed unit price of 4.' },
    ],
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
let app, page;
async function capture(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
async function original() {
  assert.equal(await readFile(cart, 'utf8'), caller);
  assert.equal(await readFile(price, 'utf8'), callee);
}
try {
  await mkdir(shop);
  await mkdir(pricing);
  await writeFile(cart, caller);
  await writeFile(price, callee);
  await writeFile(join(shop, 'other.ts'), 'export const privateSentinel=10;');
  await writeFile(join(pricing, 'package.json'), JSON.stringify({ name: '@demo/pricing', main: 'index.ts' }));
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
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(
    ({ dialog }, roots) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [roots.shift()] });
      let dialogs = 0;
      dialog.showMessageBox = async (_win, opts) => ({
        response:
          opts.defaultId === 0 &&
          opts.cancelId === 0 &&
          opts.detail.includes('cart.ts') &&
          opts.detail.includes('index.ts') &&
          ++dialogs > 1
            ? 1
            : 0,
      });
    },
    [shop, pricing],
  );
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('shop', { exact: true }).waitFor();
  await button('Auri').click();
  await button('Diagnose a bug').click();
  await page.getByLabel('Bug report').fill('Four items at 4 each total 15. Expected 16.');
  await page.locator('.auri-connect summary').click();
  await page.getByLabel('Chat Completions endpoint').fill(endpoint);
  await page.getByPlaceholder('Model identifier').fill('fixture');
  await page.locator('input[type=password]').fill('fixture-only');
  await page.locator('.auri-connect summary').click();
  await button('Link repository').click();
  await page.locator('.lab-repo').filter({ hasText: '@demo/pricing' }).waitFor();
  await page.getByLabel('Trace a symbol or phrase').fill('price');
  await button('Trace locally').click();
  await page.locator('.lab-chain').first().waitFor();
  for (const name of ['r0/cart.ts L1', 'r1/index.ts']) {
    await page.locator('.lab-chain').getByRole('button', { name, exact: true }).first().click();
    assert.equal(await page.getByLabel('Allow edits', { exact: true }).isChecked(), false);
    await page.getByLabel('Allow edits', { exact: true }).check();
    await button('Add excerpt').click();
  }
  await page.locator('.lab').evaluate((el) => (el.scrollTop = 0));
  await capture('trace-repositories');
  assert.equal(requests.length, 0);
  await button('Ask for diagnosis').click();
  const apply = button('Apply verified changes…');
  await apply.waitFor();
  assert.equal(await apply.isDisabled(), true);
  assert.equal(requests.length, 1);
  const payload = JSON.parse(requests[0]);
  const { files } = JSON.parse(payload.messages[1].content);
  assert.deepEqual(
    files.map((f) => [f.path, f.text, f.editable]),
    [
      ['r0/cart.ts', caller, true],
      ['r1/index.ts', callee, true],
    ],
  );
  for (const forbidden of ['privateSentinel', 'fixture-only', dir]) assert(!requests[0].includes(forbidden));
  const probe = page.getByRole('textbox', { name: 'Local check', exact: true });
  await capture('model-diagnosis');
  await button('Edit proposal locally').click();
  assert.equal(
    await page.getByRole('textbox', { name: 'Local revision for r0/cart.ts' }).inputValue(),
    caller.replace('quantity + 1', 'quantity'),
  );
  await button('Review local changes (2)').click();
  await apply.waitFor();
  await probe.fill("import { total } from 'r0/cart';\nassert(total(4) > 0);");
  await button('Run isolated check').click();
  await page.getByText(/already passes/).waitFor();
  assert.equal(await apply.isDisabled(), true);
  await button('Revise investigation').click();
  assert.equal(requests.length, 1);
  await button('Ask for diagnosis').click();
  await apply.waitFor();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  await probe.fill("import { total } from 'r0/cart';\n\nassert(total(4) === 16);\nassert(total(0) === 0);");
  await button('Run isolated check').click();
  await page.locator('.lab-outcome .failed').waitFor();
  await page.locator('.lab-outcome .passed').waitFor();
  assert.equal(await apply.isEnabled(), true);
  await original();
  await capture('verified-fix');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await capture('verified-dark');
  await apply.click();
  await page.waitForFunction(() => !document.querySelector('.lab .primary')?.disabled);
  await original();
  await apply.click();
  await button('Undo last edit').waitFor();
  assert.equal(await readFile(cart, 'utf8'), caller.replace('quantity + 1', 'quantity'));
  assert.equal(await readFile(price, 'utf8'), callee.replace('* 3', '* 4'));
  await button('Undo last edit').click();
  await button('Undo last edit').waitFor({ state: 'detached' });
  await original();
  await button('Diagnose a bug').click();
  await page.locator('.lab-repo').filter({ hasText: '@demo/pricing' }).waitFor();
  await button('Unlink r1').click();
  await page.locator('.lab-repo').nth(1).waitFor({ state: 'detached' });
  assert.equal(requests.length, 2);
  assert.deepEqual(errors, []);
  console.log(
    'Cross-repository diagnosis, isolated before/after checks, declined write, batch apply, refresh, undo and unlink passed.',
  );
} catch (e) {
  await capture('diagnosis-error');
  if (page)
    console.error(
      (
        await page
          .locator('.auri')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1250),
    );
  throw e;
} finally {
  await app?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
