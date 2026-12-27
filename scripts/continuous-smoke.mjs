import { displayFlags } from './display.mjs';
// End-to-end checks run in a disposable worktree, with a fresh app profile.
import { _electron } from 'playwright-core';
import { mkdtemp, writeFile, mkdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const temp = await mkdtemp(join(tmpdir(), 'continuous-check-'));
const root = join(temp, 'marketplace');
let app, page;
const save = (file, text) => writeFile(join(root, file), text);
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test maintainer',
      '-c',
      'user.email=test@example.org',
      '-c',
      'commit.gpgsign=false',
      '-C',
      root,
      ...args,
    ],
    { stdio: 'pipe' },
  );
async function capture(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await mkdir(root);
  for (const dir of ['.github', 'shipping', 'checkout', 'tests']) await mkdir(join(root, dir));
  await save(
    '.github/CODEOWNERS',
    '* @platform\n/checkout/ @payments\n/shipping/ @logistics\n/tests/ @quality\n',
  );
  await save(
    'checkout/basket.ts',
    "import {tax} from './tax';\nexport function charge(n:number){return tax(n)+n;}",
  );
  await save('checkout/tax.ts', 'export function tax(n:number){return n*0.2;}');
  await save('shipping/rates.ts', 'export const rate = 3;\n');
  await save('tests/basket.test.ts', "import {charge} from '../checkout/basket';\nassert(charge(5)===6);");
  git('init');
  git('add', '.');
  git('commit', '-m', 'Start storefront');
  for (let i = 0; i < 12; i++) {
    await save(
      i % 3 === 0 ? 'shipping/rates.ts' : 'checkout/tax.ts',
      i % 3 === 0
        ? 'export const rate = ' + i + ';\n'
        : 'export function tax(n:number){return n*0.' + i + ';}\n' + '// updated policy\n'.repeat(i % 5),
    );
    git('commit', '-am', i % 3 === 0 ? 'Revise shipping rates' : 'Adjust tax policy');
  }
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(temp, 'profile')],
    chromiumSandbox: true,
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await button('Pause automatic indexing').waitFor();
  await tab('Overview');
  await page.locator('.ov-columns button').first().waitFor();
  assert.equal(await page.locator('.ov-columns button').count(), 12);
  await button('Maintainer').click();
  await page.getByLabel('Filter by owner').selectOption('@payments');
  await page.locator('.ov-files button[title="checkout/basket.ts"]').click();
  await page.locator('.ov-detail').getByText('tests/basket.test.ts', { exact: true }).waitFor();
  assert(
    await page
      .locator('.ov-columns i')
      .evaluateAll((nodes) => nodes.some((n) => n.offsetHeight > 10 && n.offsetWidth > 2)),
    'Change volume chart has no visible bars.',
  );
  await capture('maintainer');
  await page.getByLabel('Filter by owner').selectOption('');
  await button('Leadership').click();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await page.getByText('Team brief', { exact: false }).first().waitFor();
  await capture('leadership-dark');
  await page.getByLabel('Commit window').selectOption('10');
  await page.waitForFunction(() => document.querySelectorAll('.ov-columns button').length === 10);
  await page.getByLabel('Theme', { exact: true }).selectOption('light');
  await button('Developer').click();
  await save('checkout/tax.ts', 'export const untestedFeature=42;\n');
  await page.getByText('Last update', { exact: true }).first().waitFor();
  await capture('overview');
  await page.locator('.ov-detail button').first().click();
  await page.locator('.cm-content').getByText('untestedFeature', { exact: false }).first().waitFor();
  await button('Pause automatic indexing').click();
  await button('Resume automatic indexing').waitFor();
  await save('checkout/tax.ts', 'export const newPolicy=9;\n');
  await page.waitForTimeout(900);
  assert(!(await page.locator('.cm-content').getByText('newPolicy', { exact: false }).count()));
  await button('Resume automatic indexing').click();
  await page.locator('.cm-content').getByText('newPolicy', { exact: false }).first().waitFor();
  await unlink(join(root, 'checkout/tax.ts'));
  await page.waitForFunction(() => document.querySelector('footer.status')?.textContent.includes('4 files'));
  await button('Auri').click();
  await page.locator('.auri-changes summary').first().click();
  await page.locator('.auri-changes').getByText('Unresolved import', { exact: true }).first().waitFor();
  await page
    .locator('.auri-changes details summary')
    .filter({ hasText: 'Unresolved import' })
    .first()
    .click();
  await capture('auri-monitor');
  assert.deepEqual(errors, []);
  console.log(
    'Verified role views, real Git and CODEOWNERS, live edits, pause, resume, deletion and Auri importer review.',
  );
} catch (error) {
  await capture('continuous-error');
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
