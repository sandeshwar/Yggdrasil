import { displayFlags } from './display.mjs';
// A disposable Git worktree with a partially staged contract change.
// No remote, model provider or user project is involved.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const temp = await mkdtemp(join(tmpdir(), 'review-working-'));
const root = join(temp, 'orders');
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.hooksPath=.none',
      '-c',
      'user.name=Example',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { encoding: 'utf8' },
  );
const save = (path, text) => writeFile(join(root, path), text);
let app, page;
async function shot(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}

try {
  await mkdir(join(root, 'src'), { recursive: true });
  git('init', '-q', '-b', 'main');
  await save(
    'src/orders.ts',
    "export function find(id: string) { return store.find(id); }\napp.get('/api/orders/:id', find);\n",
  );
  for (const name of ['checkout', 'orders.test', 'returns'])
    await save('src/' + name + '.ts', "import { find } from './orders';\n");
  await save('src/old.sql', 'CREATE TABLE invoices(id INTEGER);\n');
  git('add', '--all');
  git('commit', '--quiet', '-m', 'Initial checkout');
  await save(
    'src/orders.ts',
    "export function find(id: string, region: string) { return store.find(id, region); }\napp.get('/v2/orders/:id', find);\n",
  );
  git('rm', '--quiet', 'src/old.sql');
  git('add', 'src/orders.ts');
  await save(
    'src/orders.ts',
    "export function find(id: string, region: string) { return store.find(id, region); }\napp.get('/v3/orders/:id', find);\n",
  );
  await save('src/extra.test.ts', "import { find } from './orders';\n");
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(temp, 'profile')],
    chromiumSandbox: true,
    timeout: 40000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const file = (name) => page.locator('.pr-item').filter({ hasText: name });
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('orders', { exact: true }).waitFor();
  await page.locator('.tabs').getByText('Review', { exact: true }).click();
  await button('Staged').click();
  const priority = page.getByLabel('Review priorities');
  await priority.getByText(/File removed/).waitFor();
  await priority.getByRole('button', { name: /src\/orders\.ts 4 direct importers/ }).waitFor();
  await shot('staged-priorities');
  await file('orders.ts').click();
  await page.getByText('Required parameters 1 → 2').waitFor();
  await page.getByText(/Snapshot only/).waitFor();
  assert.equal(await button('Ask Auri').count(), 0);
  await shot('staged-contracts');
  await button('Unstaged').click();
  await page.getByLabel('Review folder').fill('src');
  await button('Reload changes').click();
  await page.locator('.pr-caption').filter({ hasText: ' · src' }).waitFor();
  await file('orders.ts').click();
  await button('Open source').waitFor();
  await button('Ask Auri').waitFor();
  await page
    .getByLabel('Contract changes')
    .getByText(/v3\/orders/)
    .waitFor();
  await button('Mark reviewed').click();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await shot('unstaged-dark');
  // A Git-only change can leave the workspace source index untouched.
  // A request from that old list must not pair a new Git blob with it.
  git('add', 'src/extra.test.ts');
  await file('extra.test.ts').click();
  await page.getByText(/Reload changes and select the file again/).waitFor();
  await button('Reload changes').click();
  await file('orders.ts').waitFor();
  assert.equal(await file('extra.test.ts').count(), 0);
  await file('orders.ts').click();
  await page.getByTitle('Go to line 2').click();
  await page.locator('.cm-activeLine').filter({ hasText: '/v3/orders/' }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Verified staged and unstaged patches, contract signals, test changes, stale Git selection rejection and source navigation.',
  );
} catch (error) {
  await shot('working-error').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
