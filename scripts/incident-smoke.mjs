// Exercise the full renderer → worker → Git path without a network or model.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const temp = await mkdtemp(join(tmpdir(), 'failure-'));
const root = join(temp, 'storefront');
let app, page;
const save = (name, body) => writeFile(join(root, name), body);
const git = (...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, stdio: 'pipe' },
  );
async function capture(name) {
  if (process.env.YGGDRASIL_SCREENSHOTS && page)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await mkdir(root);
  await save('cart.ts', "import {tax} from './tax';\nexport function charge(order){return tax(order)}");
  await save('cart.test.ts', "import {charge} from './cart';\ncharge({total:1});");
  const tax = (expression) => save('tax.ts', 'export function tax(order){\n  return ' + expression + ';\n}');
  await tax('(order?.total ?? 0) * 0.1');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Handle empty orders');
  await tax('order.total * 0.1');
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + join(temp, 'profile')],
    chromiumSandbox: true,
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await button('Pause automatic indexing').waitFor();
  await button('Auri').click();
  await button('Trace a failure').click();
  const log = page.getByLabel('Stack trace or build output');
  const failure =
    'TypeError: Cannot read properties of undefined (reading total)\n    at tax (/build/tax.ts:2:15)\n    at charge (/build/cart.ts:2:38)\n    at run (runner.js:4:7)';
  await log.fill(failure);
  await button('Trace locally').click();
  await page.getByText('Reported locations · 2 of 3 matched').waitFor();
  await page.getByText('Recent changes', { exact: true }).waitFor();
  await page.getByText('How to verify', { exact: true }).waitFor();
  const select = page.getByLabel('Select tax.ts', { exact: true });
  assert(!(await select.isChecked()));
  await page.getByLabel('Select cart.test.ts', { exact: true }).waitFor();
  await capture('incident');
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await capture('incident-dark');
  await select.check();
  await tax('order.total * 0.15');
  await page.getByText('The index changed. Trace again to review current source.').waitFor();
  assert.equal(await log.inputValue(), failure);
  assert.equal(await button('Continue in diagnosis').count(), 0);
  await button('Trace locally').click();
  await select.waitFor();
  assert(!(await select.isChecked()));
  await select.check();
  const question = page.getByLabel('Question for the model or diagnosis');
  assert(!(await question.inputValue()).includes('/build/'));
  await question.fill('Reproduce a missing order and test the fallback.');
  await button('Continue in diagnosis').click();
  await page.getByText('Evidence · 1 of 8').waitFor();
  assert.equal(
    await page.getByLabel('Bug report', { exact: true }).inputValue(),
    'Reproduce a missing order and test the fallback.',
  );
  assert.equal(await page.getByText(/· Read-only/).count(), 1);
  assert.deepEqual(errors, []);
  console.log(
    'Verified incident mapping, Git changes, tests, stale evidence reset and reviewed diagnosis handoff.',
  );
} catch (error) {
  await capture('incident-error').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
