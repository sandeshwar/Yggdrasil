import { displayFlags } from './display.mjs';
// Exercise all operations inside disposable project, profile and share directories.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron } from 'playwright-core';

const dir = await mkdtemp(join(tmpdir(), 'team-catalog-'));
const root = join(dir, 'web'),
  profile = join(dir, 'profile'),
  shared = join(dir, 'boards'),
  catalog = join(dir, 'catalog'),
  provider = join(dir, 'billing'),
  policy = join(dir, 'team.json');
const project = randomUUID();
let app, page;
async function shot(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  for (const folder of [root, shared, catalog, provider]) await mkdir(folder);
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'web', version: '1.0.0', dependencies: { '@store/billing': '^1.0.0' } }),
  );
  await writeFile(
    join(root, 'cart.ts'),
    "import {price} from '@store/billing';\nexport function total(){return price(12);}",
  );
  await writeFile(join(root, 'cart.test.ts'), "import {total} from './cart';\nconsole.log(total());");
  await writeFile(
    join(provider, 'package.json'),
    JSON.stringify({ name: '@store/billing', version: '1.4.0' }),
  );
  await writeFile(join(provider, 'index.ts'), 'export function price(amount:number) {return amount*1.12;}');
  await writeFile(
    join(catalog, 'billing.ygg.json'),
    execFileSync(process.execPath, ['scripts/yggdrasil.mjs', provider, 'catalog', 'billing', '--no-cache']),
  );
  app = await _electron.launch({
    args: ['.', ...displayFlags, '--user-data-dir=' + profile],
    chromiumSandbox: true,
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
      dialog.showMessageBox = async (_, opts) => ({
        response:
          opts.defaultId === 0 && ['Verify project access', 'Connect review board?'].includes(opts.title)
            ? 1
            : 0,
      });
    },
    [root, policy, shared, catalog],
  );
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await button('Pause automatic indexing').waitFor();
  await tab('Overview');
  await page.locator('.ov-files button[title="cart.ts"]').click();
  await button('Assign review').click();
  await page.locator('.team-setup summary').click();
  await button('Get public key').click();
  const key = await page.getByLabel('Your public key').inputValue();
  await writeFile(policy, JSON.stringify({ project, members: [{ name: 'Alex', role: 'reviewer', key }] }));
  await button('Connect with roster').click();
  await page.getByText(/Signed as/).waitFor();
  assert.equal(await page.getByLabel('Your name').inputValue(), 'Alex');
  assert(await page.getByLabel('Your name').evaluate((el) => el.readOnly));
  await page.getByRole('textbox', { name: 'Review note' }).fill('Check rounding in the cart.');
  await page.getByRole('spinbutton', { name: /Source line/ }).fill('2');
  await button('Request review').click();
  await button('Line 2').waitFor();
  const record = JSON.parse(
    await readFile(join(shared, 'Yggdrasil reviews', project, 'review-00001.json'), 'utf8'),
  );
  assert.equal(record.line, 2);
  assert(record.proof);
  assert.equal(record.author, 'Alex');
  await page.locator('.team-summary summary').click();
  await page.getByText('1 open · 0 blocked · 0 reviewed', { exact: true }).waitFor();
  await shot('signed-reviews');
  await tab('Architecture');
  await button('Catalog').click();
  await button('Import folder').click();
  await page.getByRole('button', { name: /@store\/billing/ }).click();
  await page.getByText('compatible', { exact: true }).waitFor();
  await shot('team-catalog');
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await shot('team-catalog-dark');
  await page.setViewportSize({ width: 1000, height: 720 });
  await button('Symbols').click();
  await page.getByRole('searchbox', { name: 'Search catalog' }).fill('price');
  await page.locator('.catalog .cat-row').filter({ hasText: 'price' }).waitFor();
  await shot('team-symbols');
  assert(await page.locator('.catalog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button('Clear imports').click();
  await page.getByRole('searchbox', { name: 'Search catalog' }).fill('price');
  await page.getByText('No symbol matches in this sample.').waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Verified managed review enrollment, signed annotations, reviewer workload, CLI snapshot import, version resolution and symbol search in light and dark themes.',
  );
} catch (e) {
  await shot('projects-error').catch(() => {});
  throw e;
} finally {
  await app?.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
