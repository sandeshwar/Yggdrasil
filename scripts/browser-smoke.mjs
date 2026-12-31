import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openTab } from './tabs.mjs';

const fixture = await mkdtemp(path.join(tmpdir(), 'ygg-browser-'));
const previewServer = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: false } });
let browser;
try {
  const endpoint = previewServer.resolvedUrls.local[0];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    chromiumSandbox: true,
  });
  const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (request) => {
    const { protocol, origin } = new URL(request.url());
    if (!['blob:', 'data:'].includes(protocol) && origin !== new URL(endpoint).origin)
      errors.push('Unexpected external request');
  });
  page.setDefaultTimeout(10000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const clickTab = (name) => openTab(page, name);
  const checkSurfaces = async () => {
    const violations = await page.evaluate(() =>
      Array.from(document.querySelectorAll('body *'))
        .filter((el) => {
          if (!el.getClientRects().length) return false;
          const style = getComputedStyle(el);
          return (
            /gradient/i.test(style.backgroundImage) ||
            style.boxShadow !== 'none' ||
            style.textShadow !== 'none'
          );
        })
        .map((el) => el.tagName + '.' + el.className),
    );
    assert.deepEqual(violations, []);
  };
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(endpoint);
  // The first map boots the browser worker and all language parsers.
  // Preserve renderer failures when the UI cannot finish startup on CI.
  try {
    await page.locator('.ym-card[aria-label="src/App.tsx"]').waitFor({ timeout: 30000 });
  } catch (error) {
    console.error('Demo startup failed', errors, (await page.locator('body').innerText()).slice(0, 600));
    throw error;
  }
  const theme = page.getByRole('combobox', { name: 'Theme' });
  const scheme = async (value) => {
    await page.waitForFunction(
      (expected) => getComputedStyle(document.documentElement).colorScheme === expected,
      value,
    );
  };
  const canvas = () => page.locator('.ym-scene canvas').evaluate((el) => el.toDataURL());
  assert.equal(await theme.inputValue(), 'system');
  await scheme('light');
  await checkSurfaces();
  // Exercise Chromium's native dialog and focus behavior, absent in jsdom.
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  assert.equal(
    await page
      .locator('.ym-card')
      .first()
      .evaluate((el) => getComputedStyle(el).transitionDuration),
    '0s',
  );
  await button('Skip to workspace').focus();
  await page.keyboard.press('Enter');
  await page.locator('main:focus').waitFor();
  await page.keyboard.press('Control+k');
  const finder = page.getByRole('dialog', { name: 'Search workspace' });
  await finder.locator('input:focus').waitFor();
  await finder.locator('.hits button').nth(1).waitFor();
  await page.locator('main').evaluate((main) => main.focus());
  assert.equal(await finder.locator('input:focus').count(), 1, 'The background must remain inert');
  await page.keyboard.press('ArrowDown');
  await finder.locator('.hits button:nth-child(2)[aria-current="true"]').waitFor();
  assert.match(await finder.getByRole('status').textContent(), /^2 of /);
  await page.keyboard.press('Escape');
  await page.locator('main:focus').waitFor();
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.locator('.quick').click();
  await button('Semantic').click();
  await page.getByPlaceholder('Describe what the code does…').fill('fetchData');
  await page.locator('.hits').getByText('fetchData', { exact: true }).first().waitFor();
  await page.getByPlaceholder('Describe what the code does…').fill('in:src formatCount');
  await page.locator('.hits').getByText('formatCount', { exact: true }).first().waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.quick:focus').waitFor();
  await button('Zoom in').click();
  const zoom = await page.getByTitle('Actual size').innerText();
  const lines = await canvas();
  await page.emulateMedia({ colorScheme: 'dark' });
  await scheme('dark');
  assert.notEqual(await canvas(), lines, 'System changes must repaint canvas connections');
  assert.equal(await page.getByTitle('Actual size').innerText(), zoom);
  await checkSurfaces();
  await theme.selectOption('light');
  await scheme('light');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await scheme('light');
  await theme.selectOption('system');
  await scheme('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await scheme('light');
  await theme.selectOption('dark');
  await page.reload();
  assert.equal(await theme.inputValue(), 'dark');
  await scheme('dark');
  await button('3D').click();
  await page.locator('.ym-orb').first().waitFor();
  const darkScene = await canvas();
  await theme.selectOption('light');
  await scheme('light');
  assert.notEqual(await canvas(), darkScene);
  await theme.selectOption('dark');
  await scheme('dark');
  await checkSurfaces();
  const [exported] = await Promise.all([page.waitForEvent('download'), button('Export map as SVG').click()]);
  assert.match(exported.suggestedFilename(), /\.svg$/);
  assert.equal(await exported.failure(), null);
  await button('2D').click();
  await page.locator('select[aria-label="Map scope"]').selectOption('2');
  await page.locator('.ym-card[aria-label="src/utils.ts"]').waitFor();
  await page.keyboard.press('Control+k');
  await checkSurfaces();
  await page.getByText('Symbols', { exact: true }).first().click();
  await page.locator('.search-input input').fill('Counter');
  await page.locator('.hits .current b').getByText('Counter', { exact: true }).first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.cm-activeLine').waitFor();
  assert.match(await page.locator('.cm-activeLine').innerText(), /Counter/);
  await page.keyboard.press('Control+f');
  await page.locator('.cm-search').waitFor();
  const query = page.locator('.cm-search input').first();
  await query.fill('Counter');
  await theme.selectOption('light');
  await theme.selectOption('dark');
  assert.equal(await query.inputValue(), 'Counter');
  await query.focus();
  await checkSurfaces();
  await page.keyboard.press('Escape');
  await page.getByTitle('Stack trace', { exact: true }).click();
  assert.ok(await page.locator('textarea').evaluate((node) => node === document.activeElement));
  await page.keyboard.press('Escape');
  await clickTab('Profile');
  const recording = {
    nodes: [
      { id: 1, children: [2], callFrame: { functionName: '(root)', url: '', lineNumber: -1 } },
      { id: 2, callFrame: { functionName: 'App', url: 'file:///local/project/src/App.tsx', lineNumber: 9 } },
    ],
    samples: [2, 2, 2, 2],
    timeDeltas: [500, 1200, 500, 1000],
  };
  await page.locator('input[aria-label="Select CPU profile"]').setInputFiles({
    name: 'sample.cpuprofile',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(recording)),
  });
  await checkSurfaces();
  await button('Open source').click();
  await page.locator('.cm-activeLine').waitFor();
  assert.match(await page.locator('.cm-activeLine').innerText(), /App/);
  await clickTab('Profile');
  await page.getByText('Hotspots', { exact: true }).waitFor();
  await page.setViewportSize({ width: 415, height: 780 });
  await clickTab('Map');
  await page.locator('.ym-card').first().waitFor();
  assert.equal(await page.locator('aside:visible').count(), 0);
  await checkSurfaces();
  await theme.selectOption('system');
  await scheme('light');
  await clickTab('Architecture');
  await page.getByRole('region', { name: 'System map' }).waitFor();
  assert.equal(await button('Link repository to systems').count(), 0);
  await checkSurfaces();
  await button('CSS parity').click();
  const css = page.getByRole('region', { name: 'CSS parity' });
  await css.locator('article').filter({ hasText: 'hardcoded-color' }).first().waitFor();
  await css
    .getByRole('button', { name: /styles\/components\.css:/ })
    .first()
    .waitFor();
  assert.equal(await css.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
  await checkSurfaces();
  // The overlay must never cover a keyboard-focused tab.
  const explorer = page.locator('.explorer');
  const toggleExplorer = page.getByTitle('Toggle explorer');
  await toggleExplorer.click();
  await explorer.locator('button').last().focus();
  await page.keyboard.press('Escape');
  await explorer.waitFor({ state: 'hidden' });
  assert.ok(await toggleExplorer.evaluate((el) => document.activeElement === el));
  const sourceTab = page.locator('.tabs').getByText('Source', { exact: true });
  await sourceTab.focus();
  await page.keyboard.press('Control+b');
  await explorer.locator('button:focus').waitFor();
  await explorer.getByTitle('Workspace details').focus();
  await page.keyboard.press('Tab');
  await explorer.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('main :focus').count());
  await button('Refactoring simulator').click();
  await page.locator('.sim-metrics').waitFor();
  await page.getByRole('combobox', { name: 'Operation' }).selectOption('move');
  await page.getByLabel('Original file').fill('src/format.ts');
  await page.getByLabel('New path').fill('src/text/format.ts');
  await button('Add to plan').click();
  await page.getByText('Check relative import after move').first().waitFor();
  assert.equal(await page.locator('.sim').evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
  await checkSurfaces();
  await clickTab('Zoom');
  await page.getByLabel('Item to explore').waitFor();
  await checkSurfaces();
  await clickTab('Flow');
  await page.locator('.flow-tree').getByText('titleCase', { exact: true }).waitFor();
  await checkSurfaces();
  await button('Data flow').click();
  await page.locator('.value-node').first().waitFor();
  await checkSurfaces();
  await button('Call tree').click();
  await button('Auri').click();
  await button('Investigate with Auri').click();
  await page.getByLabel('Investigation question').fill('How does useCounter work?');
  await button('Run investigation').click();
  await page.getByText('Local findings', { exact: true }).waitFor();
  await checkSurfaces();
  await button('Back to Auri').click();
  const chat = page.getByLabel('Ask Auri', { exact: true });
  await chat.fill('Where is useCounter used?');
  await chat.press('Enter');
  await page.locator('.auri-answer .auri-link').filter({ hasText: 'src/hooks.ts' }).first().waitFor();
  assert.equal(await chat.inputValue(), '');
  await chat.fill('useCounter');
  await button('Search with Auri').click();
  await page.locator('.auri-history').getByText('Where is useCounter used?').waitFor();
  await button('New chat').click();
  await button('Keep chat').click();
  await page.locator('.auri-history').waitFor();
  await button('New chat').click();
  await button('Start new chat').click();
  assert.equal(await page.locator('.auri-history,.auri-answer').count(), 0);
  assert.equal(await chat.inputValue(), '');
  await page.locator('.auri-checks').click();
  await page.getByText('Repeated blocks', { exact: true }).waitFor();
  assert.equal(await page.locator('.auri input[type=password]').count(), 0);
  await page.locator('.auri-research summary').click();
  await page.getByLabel('Feature or question').fill('useCounter');
  await page.getByLabel('Feature or question').press('Enter');
  await button('Preview src/hooks.ts').click();
  await page.locator('.research-preview pre').filter({ hasText: 'useCounter' }).waitFor();
  assert.equal(await button('Attach to request').count(), 0);
  assert.equal(await page.locator('.tabs').getByText('Review', { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => document.body.scrollWidth > window.innerWidth), false);
  await checkSurfaces();
  for (const width of [360, 760, 1024, 1121, 1280]) {
    await page.setViewportSize({ width, height: 780 });
    const overflow = await page
      .locator('.top,.auri,.auri-pin')
      .evaluateAll((elements) =>
        elements.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
      );
    assert.deepEqual(overflow, [], 'Dock and header must fit ' + width + 'px');
  }
  await page.getByTitle('Hide Auri').click();
  await clickTab('Map');
  await page.setViewportSize({ width: 1260, height: 780 });
  await page.locator('.explorer').waitFor();
  await page.getByLabel('Map scope').selectOption('all');
  await page.locator('.ym-card[aria-label="src/format.ts"]').click();
  const chosen = page.locator('.tree-item.chosen[title="src/format.ts"]');
  await chosen.waitFor();
  const applyFilter = async (path) => {
    await page.getByTitle('Filter map').click();
    if (path) await page.getByLabel('Path contains').fill(path);
    await button(path === '' ? 'Clear filters' : 'Apply filters').click();
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
  };
  for (const path of [undefined, 'format', '']) {
    await applyFilter(path);
    assert.equal(await chosen.count(), 1);
  }
  await applyFilter('src/utils.ts');
  await page.locator('.tree-item.chosen[title="src/utils.ts"]').waitFor();
  const jump = async (requested, expected) => {
    await page.keyboard.press('Control+k');
    const input = page.locator('.search-input input');
    await input.fill('src/format.test.ts:' + requested);
    await page.locator('.hits .current small').filter({ hasText: 'src/format.test.ts' }).waitFor();
    await input.press('Enter');
    await page
      .locator('.cm-activeLineGutter')
      .filter({ hasText: new RegExp('^' + expected + '$') })
      .waitFor();
  };
  await jump(9, 9);
  await page.locator('.cm-line').nth(1).click();
  await page.getByLabel('Go to line').fill('3');
  await jump(9, 9);
  assert.equal(await page.getByLabel('Go to line').inputValue(), '9');
  await jump(99999, 16);
  await page.getByText(/Line outside file/).waitFor();
  assert.equal(await page.locator('main > .sr-only').textContent(), 'Source · src/format.test.ts · line 16');
  await page.keyboard.press('Control+j');
  await button('Use selection').click();
  await page.getByTitle('Open src/format.test.ts at line 16', { exact: true }).waitFor();
  await page.getByTitle('Hide Auri').click();
  await clickTab('Impact');
  await page.getByTitle('Ask Auri about the impact of changing src/format.test.ts').click();
  await page.getByTitle('Open src/format.test.ts at line 16', { exact: true }).waitFor();
  await page.getByTitle('Hide Auri').click();
  await clickTab('Source');
  await page.locator('.cm-activeLine').waitFor();
  await page.setViewportSize({ width: 390, height: 765 });
  const inspector = page.locator('.inspector');
  const toggleInspector = page.getByTitle('Toggle inspector');
  await inspector.waitFor({ state: 'hidden' });
  await toggleInspector.click();
  await inspector.locator('button:focus').waitFor();
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'hidden' });
  assert.ok(await toggleInspector.evaluate((el) => el === document.activeElement));
  await toggleInspector.click();
  await inspector.locator('button:focus').waitFor();
  await page.keyboard.press('Shift+Tab');
  await inspector.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('main :focus').count());
  await toggleInspector.click();
  await page.locator('.tabs').getByText('Source', { exact: true }).focus();
  await inspector.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1260, height: 780 });
  await inspector.waitFor();
  await mkdir(path.join(fixture, 'lib'));
  await writeFile(path.join(fixture, 'lib/orders.py'), 'def orders():\n    return 12\n');
  await writeFile(path.join(fixture, 'main.py'), 'from lib.orders import orders\norders()\n');
  await writeFile(path.join(fixture, 'app.ts'), 'export function test(){}\n');
  await writeFile(path.join(fixture, 'mail.ts'), 'export function unsubscribeEmails(){}\n');
  await writeFile(
    path.join(fixture, 'issues.css'),
    '.row { color: var(--missing); }\n'.repeat(510) + '.last { color: var(--fallback, inherit); }',
  );
  await writeFile(path.join(fixture, '.env'), 'SECRET=should_be_excluded\n');
  await writeFile(path.join(fixture, '.gitignore'), 'private.txt\n');
  await writeFile(path.join(fixture, 'private.txt'), 'should_be_excluded\n');
  await page.locator('.workspace').click();
  const [input] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('.choice').first().click(),
  ]);
  await input.setFiles(fixture);
  await page.locator('.ym-card[aria-label="lib/orders.py"]').click();
  await clickTab('Impact');
  await page.locator('.insights .file-link').getByText('main.py', { exact: true }).waitFor();
  await checkSurfaces();
  const results = await page.evaluate(() =>
    window.yggdrasil.query({ type: 'search', mode: 'text', query: 'should_be_excluded' }),
  );
  assert.deepEqual(results, []);
  await page.locator('.quick').click();
  await button('Semantic').click();
  await page.getByPlaceholder('Describe what the code does…').fill('stop receiving newsletters');
  await page.locator('.hits').getByText('unsubscribeEmails', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  // A lower severity can be completely absent from the first 500 locations.
  await clickTab('Architecture');
  await button('CSS parity').click();
  await css.getByText('Page 1 of 20', { exact: true }).waitFor();
  await css.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await button('Next page').click();
  await css.getByText('Page 2 of 20', { exact: true }).waitFor();
  const toolbar = await css.locator('.cp-tools').boundingBox();
  const row = await css.locator('article').first().boundingBox();
  assert.ok(row.y >= toolbar.y + toolbar.height - 1 && row.y < 750);
  await css.getByRole('button', { name: /info 1/i }).click();
  await css.getByText(/CSS variable "--fallback"/).waitFor();
  assert.equal(await css.locator('article').count(), 1);
  for (const width of [360, 720, 1280]) {
    await page.setViewportSize({ width, height: 780 });
    assert.equal(await css.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
  }
  assert.deepEqual(errors, []);
  console.log(
    'Browser check passed for themes, demo, 3D, export, CPU profile, keyboard, dialog focus, reduced motion, responsive navigation, folder, exclusions and Python impact.',
  );
} finally {
  await browser?.close();
  await previewServer.close();
  await rm(fixture, { recursive: true, force: true });
}
