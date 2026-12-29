import { displayFlags } from './display.mjs';
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const temp = await mkdtemp(join(tmpdir(), 'workspace-control-'));
const root = join(temp, 'storefront'),
  catalog = join(temp, 'catalog');
let app, page;
async function capture(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await mkdir(root);
  await mkdir(catalog);
  const original =
    "import {price} from './price';\nexport function total(){return price(3)}\nexport function order(){return fetch('/api/orders/3')}\n";
  await writeFile(join(root, 'cart.ts'), original);
  await writeFile(join(root, 'price.ts'), 'export function price(count:number){return count*4}');
  await writeFile(join(catalog, 'orders.ts'), "app.get('/api/orders/:id', getOrder)");
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(temp, 'profile')],
    chromiumSandbox: true,
    timeout: 40000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  const map = page.getByRole('region', { name: 'System map' });
  await page.locator('.ym-card').first().waitFor();
  await tab('Architecture');
  await map.waitFor();
  const facts = await page.evaluate(() => window.yggdrasil.query({ type: 'systems', dir: '' }));
  for (const kind of ['calls', 'reads', 'references', 'delivers'])
    assert(
      facts.links.some((l) => l.kind === kind),
      'Demo missing ' + kind + ' · ' + JSON.stringify(facts.links),
    );
  await capture('systems');
  await button('CSS parity').click();
  const css = page.getByRole('region', { name: 'CSS parity' });
  const color = css
    .locator('article')
    .filter({ hasText: 'hardcoded-color' })
    .filter({ hasText: 'styles/components.css' })
    .first();
  await color.waitFor();
  await capture('css-parity');
  await color.getByTitle('Open in Source').click();
  assert.match(await page.locator('.cm-activeLine').innerText(), /color:/);
  await tab('Architecture');
  await button('Systems').click();
  await map.waitFor();
  await page.getByLabel('System category').selectOption('database');
  await map.waitFor();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await capture('database-dark');
  await page.getByLabel('Theme', { exact: true }).selectOption('light');
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
    },
    [root, catalog],
  );
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('storefront', { exact: true }).waitFor();
  await tab('Architecture');
  await button('Link repository to systems').click();
  await page.getByText('catalog', { exact: false }).first().waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.querySelector('.sys-map')?.textContent?.includes('orders'));
  await button('Refactoring simulator').click();
  await page.getByRole('combobox', { name: 'Operation', exact: true }).selectOption('add');
  await page.getByLabel('Original file', { exact: true }).fill('price.ts');
  await page.getByLabel('Imported file', { exact: true }).fill('cart.ts');
  await button('Add to plan').click();
  await page.getByText(/New group · 2 files/).waitFor();
  await page.getByRole('combobox', { name: 'Operation', exact: true }).selectOption('move');
  await page.getByLabel('Original file', { exact: true }).fill('cart.ts');
  await page.getByLabel('New path', { exact: true }).fill('shop/cart.ts');
  await button('Add to plan').click();
  await page.getByText('Check relative import after move').waitFor();
  await capture('refactoring');
  await button('Reset plan').click();
  await page.getByText('Cyclic groups · 0', { exact: true }).waitFor();
  await tab('Review');
  await button('Live agents').click();
  await page.evaluate(async () => {
    const workspace = (await window.yggdrasil.recent()).find((project) => project.name === 'storefront').id;
    await window.yggdrasil.query({
      workspace,
      type: 'recall',
      action: 'save',
      draft: {
        title: 'Pricing policy',
        note: 'Check totals. Private test detail.',
        refs: [{ path: 'cart.ts', line: 2 }],
      },
    });
  });
  await button('Start local feed').click();
  const url = await page.locator('.live-connect code').first().textContent();
  async function register(name) {
    await page.getByLabel('Agent name').fill(name);
    await page.getByRole('combobox', { name: 'Advisory plans' }).selectOption('submit');
    if (name === 'Cart') {
      await button('Review repository memory').click();
      await page.getByLabel('Saved memory').selectOption({ label: 'Pricing policy' });
      await page.getByLabel('Summary to share').fill('Check totals.');
      await button('Add decision').click();
      await button('Issue token and share with Cart').click();
    } else await button('Issue token').click();
    const token = await page.getByLabel('Agent token').inputValue();
    await button('Dismiss token').click();
    return token;
  }
  const a = await register('Cart'),
    b = await register('Pricing');
  const coordinate = (token, payload) =>
    JSON.parse(
      execFileSync(process.execPath, ['scripts/agent-coordinate.mjs'], {
        input: JSON.stringify(payload),
        stdio: 'pipe',
        env: { ...process.env, YGGDRASIL_FEED: url, YGGDRASIL_TOKEN: token },
      }),
    );
  const { decisions } = coordinate(a, { action: 'decisions' });
  assert.equal(decisions.length, 1);
  assert.deepEqual(decisions[0], {
    id: decisions[0].id,
    summary: 'Check totals.',
    refs: [{ path: 'cart.ts', line: 2 }],
  });
  const stopSharing = button('Stop sharing Check totals. with Cart');
  await stopSharing.click();
  await stopSharing.waitFor({ state: 'detached' });
  assert.throws(() => coordinate(a, { action: 'decisions' }), /403/);
  const { baseRevision } = coordinate(a, { action: 'plans' });
  const submit = (token, paths, intent) =>
    coordinate(token, { action: 'submit', baseRevision, paths, intent });
  submit(a, ['cart.ts'], 'Check order calculation');
  const plans = submit(b, ['cart.ts', 'price.ts'], 'Check product prices');
  assert.deepEqual(plans.overlaps, [{ path: 'cart.ts', actors: ['Cart', 'Pricing'] }]);
  assert.deepEqual(plans.dependencies, [{ from: 'cart.ts', to: 'price.ts' }]);
  const advisory = page.getByRole('region', { name: 'Advisory plans' });
  await advisory.getByText('Write overlap').waitFor();
  await advisory.getByText('Possible dependency conflict').waitFor();
  const send = (token, event) =>
    execFileSync(process.execPath, ['scripts/agent-event.mjs'], {
      input: JSON.stringify(event) + '\n',
      env: { ...process.env, YGGDRASIL_FEED: url, YGGDRASIL_TOKEN: token },
    });
  const update = {
    action: 'edit',
    outcome: 'ok',
    summary: 'Added price validation',
    path: 'cart.ts',
    line: 2,
  };
  send(a, update);
  send(b, { ...update, summary: 'Updated discount logic' });
  send(a, { action: 'test', outcome: 'failed', summary: 'Discount regression' });
  await page.getByText('Multiple writers').waitFor();
  await page.getByText('Discount regression', { exact: true }).first().waitFor();
  await capture('live-agents');
  await button('Revoke Pricing').click();
  await page.getByText(/Revoked · 1/).waitFor();
  await advisory.getByText('Write overlap').waitFor({ state: 'detached' });
  assert.equal(coordinate(a, { action: 'plans' }).plans.length, 1);
  await button('Stop feed').click();
  await button('Start local feed').waitFor();
  await button('Replay snapshot').click();
  await page.getByText('Agent snapshot', { exact: true }).waitFor();
  await button('Next failure').click();
  await page.getByText('Discount regression', { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  assert.equal(await readFile(join(root, 'cart.ts'), 'utf8'), original);
  console.log(
    'Verified system contracts, linked repositories, refactoring simulation, live agent streaming, approved decisions, advisory conflicts, revocation, overlaps and replay.',
  );
} catch (error) {
  if (page) {
    await capture('control-error');
    console.error((await page.locator('body').innerText()).slice(0, 1350));
  }
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true });
}
