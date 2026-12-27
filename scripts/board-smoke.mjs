import { displayFlags } from './display.mjs';
// Shared-folder and linked index workflows in disposable repositories.
import { _electron } from 'playwright-core';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'review-board-'));
const root = join(temp, 'client'),
  library = join(temp, 'ledger'),
  share = join(temp, 'checkout-review');
let app, page;
async function shot(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await Promise.all([root, library, share].map((folder) => mkdir(folder)));
  const checkout = join(root, 'checkout.ts');
  await writeFile(join(root, 'CODEOWNERS'), '*.ts @checkout\n');
  await writeFile(
    checkout,
    "import { tax } from '@payments/ledger';\nexport function pay(cost:number){return tax(cost);}",
  );
  await writeFile(join(root, 'checkout.test.ts'), "import { pay } from './checkout';\nconsole.log(pay(42));");
  await writeFile(join(library, 'package.json'), '{"name":"@payments/ledger","main":"ledger.ts"}');
  await writeFile(join(library, 'ledger.ts'), 'export function tax(price:number){return price*1.2;}');
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(temp, 'profile')],
    chromiumSandbox: true,
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const field = (name) =>
    name === 'Review note'
      ? page.getByRole('textbox', { name, exact: true })
      : name === 'Status'
        ? page.getByRole('combobox', { name, exact: true })
        : page.getByLabel(name, { exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(
    ({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] });
      dialog.showMessageBox = async (_, options) => ({
        response:
          options.defaultId === 0 &&
          [
            'Connect review board?',
            'Open and cache linked repositories?',
            'Remember linked repositories?',
            'Clear linked indexes?',
          ].includes(options.title)
            ? 1
            : 0,
      });
    },
    [root, share, library],
  );
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await button('Pause automatic indexing').waitFor();
  await tab('Overview');
  await page.locator('.ov-files button[title="checkout.ts"]').click();
  await button('Assign review').click();
  await button('Connect folder').click();
  await page.getByText(/New review ·/).waitFor();
  assert.equal(await field('Reviewer').inputValue(), '@checkout');
  await field('Your name').fill('Alex');
  await field('Review note').fill('Check handling of fractional amounts.');
  await button('Request review').click();
  await button('Post update').waitFor();
  const dir = join(share, 'Yggdrasil reviews');
  const first = JSON.parse(await readFile(join(dir, 'review-00001.json'), 'utf8'));
  assert(!JSON.stringify(first).includes('function pay'));
  assert(!JSON.stringify(first).includes(temp));
  await field('Review note').fill('Local note about rounding.');
  await writeFile(
    join(dir, 'review-00002.json'),
    JSON.stringify({
      ...first,
      sequence: 2,
      state: 'In review',
      author: 'Jo',
      note: 'Checking currency rounding.',
    }),
  );
  await button('Keep note and reload assignment').click();
  assert.equal(await field('Review note').inputValue(), 'Local note about rounding.');
  assert.equal(await field('Status').inputValue(), 'In review');
  await field('Status').selectOption('Blocked');
  await button('Post update').click();
  await page.locator('article').getByText('Local note about rounding.').waitFor();
  await shot('review-board');
  await field('Theme').selectOption('dark');
  await shot('review-board-dark');
  await writeFile(
    checkout,
    "import { tax } from '@payments/ledger';\nexport function pay(cost:number){return Math.round(tax(cost));}",
  );
  await page.getByText(/latest review covers different source/).waitFor();
  assert.equal(await field('Status').inputValue(), 'Requested');
  assert.equal((await readdir(dir)).length, 3);
  await button('Disconnect').click();
  await button('Connect folder').waitFor();
  await field('Theme').selectOption('light');
  await tab('Architecture');
  await button('Link repository to systems').click();
  await button('Repositories').click();
  await button('Save linked folders').click();
  await page.getByText('Saved folder paths locally.').waitFor();
  async function unlink() {
    await page.locator('.sys-repos summary').click();
    await button('Unlink').click();
    await button('Confirm unlink').click();
    await button('Reopen with disk cache').waitFor();
  }
  await unlink();
  await button('Reopen with disk cache').click();
  await page.getByText(/Disk cache · 0 reused/).waitFor();
  await unlink();
  await button('Reopen with disk cache').click();
  await page.getByText(/Disk cache · 2 reused/).waitFor();
  await page.getByTitle('Browse ledger').click();
  await page.locator('.fleet-item[title="ledger.ts"]').click();
  await button('Impact across repositories').click();
  const impact = page.getByLabel('Repository impact');
  await impact.getByText(/checkout.test.ts/).waitFor();
  await impact.getByRole('button').filter({ hasText: 'checkout.test.ts' }).click();
  await page.locator('.sys-preview pre').filter({ hasText: 'pay(42)' }).waitFor();
  await shot('package-impact');
  await unlink();
  await page.getByRole('button', { name: /Clear linked indexes/ }).click();
  await page.getByText('Linked indexes cleared.').waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Verified shared review assignments, preserved drafts, revision checks, cache reuse and removal, cross-package import and test navigation.',
  );
} catch (error) {
  await shot('board-error').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
