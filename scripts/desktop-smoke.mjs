import { displayFlags } from './display.mjs';
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const profile = await mkdtemp(path.join(tmpdir(), 'yggdrasil-desktop-'));
let app;
try {
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + profile],
    timeout: 30000,
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text().slice(0, 350));
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const capture = async (name) => {
    if (process.env.YGGDRASIL_SCREENSHOTS)
      await page.screenshot({ path: path.join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
  };
  try {
    await page.locator('.ym-card[aria-label="src/App.tsx"]').waitFor();
    assert.ok((await page.locator('.ym-card').count()) >= 7);
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    await page.evaluate(() => document.fonts.ready);
    const theme = page.getByRole('combobox', { name: 'Theme' });
    assert.equal(await theme.inputValue(), 'system');
    const chooseTheme = async (choice) => {
      await theme.selectOption(choice);
      await page.waitForFunction((value) => document.documentElement.dataset.theme === value, choice);
      if (process.env.YGGDRASIL_SCREENSHOTS) {
        await page.mouse.move(1, 1);
        await page.evaluate(() =>
          Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))),
        );
      }
      assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), choice);
    };
    await chooseTheme('light');
    await capture('map');
    await button('Help and shortcuts').click();
    await button('Preview diagnostics').click();
    const report = page.getByLabel('Diagnostic report');
    const details = JSON.parse(await report.innerText());
    assert(details.workspace.files >= 7);
    assert(details.index.requests > 0);
    assert(!JSON.stringify(details).includes('App.tsx'));
    await report.scrollIntoViewIfNeeded();
    await capture('support');
    await page.keyboard.press('Escape');
    await page.locator('.tabs').getByText('Architecture', { exact: true }).click();
    await button('Boundaries').click();
    const boundaries = page.getByLabel('Architecture boundaries');
    await boundaries.getByLabel('Rule ID').fill('ui');
    await boundaries.getByLabel('From', { exact: true }).fill('src/App.tsx');
    await boundaries.getByLabel('To', { exact: true }).fill('components');
    await button('Add rule').click();
    await boundaries.getByText('Errors found', { exact: true }).waitFor();
    assert((await boundaries.getByRole('button', { name: 'Ask Auri' }).count()) >= 1);
    await capture('boundaries');
    await page.locator('.tabs').getByText('Map', { exact: true }).click();
    await chooseTheme('dark');
    await capture('map-dark');
    await button('3D').click();
    await page.locator('.ym-orb').first().waitFor();
    await capture('spatial-dark');
    await chooseTheme('light');
    await capture('spatial');
    await button('2D').click();
    await page.locator('select[aria-label="Map scope"]').selectOption('architecture');
    await page.locator('.ym-card[aria-label="components"]').dblclick();
    await page.locator('.ym-card[aria-label="components/Button.tsx"]').waitFor();
    await page.locator('.quick').click();
    await page.locator('.search-input input').fill('src/App.tsx:10');
    await page.locator('.hits .current').click();
    await page.locator('.cm-content').getByText('Header', { exact: false }).first().waitFor();
    assert.match(await page.locator('.cm-activeLine').innerText(), /App/);
    await capture('source');
    await chooseTheme('dark');
    await capture('source-dark');
    await page.locator('.tabs').getByText('Impact').click();
    await button('Choose destination').click();
    await page.locator('.search-input input').fill('src/utils.ts');
    await page.locator('.hits .current').click();
    await page.locator('.trace .route').getByText('src/utils.ts').waitFor();
    await capture('impact-dark');
    await button('Show path on map').click();
    await page.locator('.ym-card[aria-label="src/utils.ts"]').waitFor();
    assert.equal(await page.locator('.ym-card').count(), 3);
    await page.locator('select[aria-label="Map scope"]').selectOption('1');
    await page.getByTitle('Filter map').click();
    await page.getByPlaceholder('File or folder name').fill('styles/');
    await button('Apply filters').click();
    await page.locator('.ym-card[aria-label="styles/global.css"]').waitFor();
    assert.equal(await page.locator('.ym-card').count(), 3);
    await page.getByTitle('Filter map').click();
    await button('Clear filters').click();
    await page.locator('.ym-card[aria-label="components/Card.tsx"]').waitFor();
    await page.getByTitle('Stack trace', { exact: true }).click();
    await page.locator('textarea').fill('at App (/workspace/src/App.tsx:14:5)');
    await page.locator('.hits .current').click();
    await page.locator('.cm-activeLine').waitFor();
    assert.equal(await page.locator('.pager input').inputValue(), '14');
    await assert.rejects(
      page.evaluate(() =>
        window.yggdrasil.query({ type: 'source', path: '../package.json', start: 1, count: 5 }),
      ),
      /Invalid workspace request/,
    );
    await assert.rejects(
      page.evaluate(() => window.yggdrasil.open('/')),
      /Unknown workspace/,
    );
    // Replace the native dialog in this isolated test process. Exercise the real index on this checkout.
    await app.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, process.cwd());
    await page.locator('.workspace').click();
    await page.locator('.choice').first().click();
    await page
      .locator('.workspace strong')
      .getByText(path.basename(process.cwd()), { exact: true })
      .waitFor();
    await page.locator('.ym-card').first().waitFor();
    assert.equal(await theme.inputValue(), 'dark');
    await capture('repo-dark');
    await page.locator('.quick').click();
    await page.locator('.search-input input').fill('package.json');
    await page.locator('.hits .current').click();
    await page.locator('.tabs').getByText('History').click();
    await page.getByTitle('Compare with workspace').first().click();
    // Loading and the empty comparison share layout styles. Wait for a completed result.
    await page
      .locator('.diff-pane .patch .add, .diff-pane .patch .remove')
      .or(page.getByText('No changes from this revision', { exact: true }))
      .first()
      .waitFor();
    await capture('compare-dark');
    await theme.selectOption('system');
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'system');
    const counts = await page.evaluate(async () => {
      const api = window.yggdrasil;
      const q = await api.query({ type: 'search', mode: 'symbols', query: 'WorkspaceIndex' });
      const history = await api.query({ type: 'history', path: 'package.json' });
      const { summary } = await api.refresh();
      return { found: q.some((hit) => hit.label === 'WorkspaceIndex'), history: history.length, summary };
    });
    assert.ok(counts.found);
    assert.ok(counts.history > 0);
    assert.ok(counts.summary.reused > 0);
    assert.deepEqual(errors, []);
    console.log('Desktop check passed', counts);
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(0, 1100), errors);
    await capture('desktop-error');
    throw e;
  }
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
