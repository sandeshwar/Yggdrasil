import { displayFlags } from './display.mjs';
// Run after npm run build. See docs/field-test.md for the pinned checkouts.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyze, createResolver } from '../dist-electron/main/main/languages/index.js';

const [vue, flask, django] = process.argv.slice(2).map((dir) => path.resolve(dir));
assert(django, 'Supply the Vue, Flask and Django checkout directories');
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 10_000_000 });
}
for (const [root, commit] of [
  [vue, '6eb29d345aa73746207f80c89ee8b37ff7b949c9'],
  [flask, 'ab8149664182b662453a563161aa89013c806dc9'],
  [django, '2d4add11fd57b05f7ea48e8b3e89e743c9871aa3'],
]) {
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), commit, 'Check the revision of ' + root);
  assert.equal(git(root, 'status', '--porcelain').trim(), '', 'Use a clean checkout of ' + root);
}
const files = [];
for (const name of git(django, 'ls-files', '-z').split('\0')) {
  if (name && (await lstat(path.join(django, name))).isFile()) files.push(name);
}
const resolve = createResolver(files);
const missing = [];
let count = 0;
const pairs = new Set();
for (const name of files) {
  if (!name.endsWith('.py')) continue;
  count++;
  const facts = analyze(name, await readFile(path.join(django, name), 'utf8'));
  for (const dep of facts.imports) {
    const target = resolve(name, dep.specifier, dep.member);
    assert.notEqual(target, name, 'Unexpected self-reference in ' + name);
    if (target) pairs.add(name + '\0' + target);
    else if (/^(?:django(?:\.|$)|\.)/.test(dep.specifier)) missing.push(name + ':' + dep.line);
  }
}
assert.deepEqual(missing, ['tests/sphinx/testdata/package/import_error.py:1']);
assert.equal(count, 2788);
assert.equal(pairs.size, 8374);
console.log('Django analyzer', { count, pairs: pairs.size, missing });

const profile = await mkdtemp(path.join(tmpdir(), 'ygg-oss-'));
let app;
try {
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + profile],
    chromiumSandbox: true,
    timeout: 30000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const capture = async (name) => {
    if (process.env.YGGDRASIL_SCREENSHOTS)
      await page.screenshot({ path: path.join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
  };
  async function open(dir) {
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, dir);
    await page.locator('.workspace').click();
    const t = performance.now();
    await page.locator('.choice').first().click();
    await page.locator('.workspace strong').getByText(path.basename(dir), { exact: true }).waitFor();
    await page.locator('.ym-card').first().waitFor();
    console.log(
      path.basename(dir),
      'open to map (ms)',
      Math.round(performance.now() - t),
      await page.locator('.status').innerText(),
    );
  }
  async function search(query) {
    await page.locator('.quick').click();
    await page.locator('.search-input input').fill(query);
    await page.locator('.hits .current').click();
    await page.locator('.cm-activeLine').waitFor();
  }
  await page.locator('.ym-card').first().waitFor();
  await open(vue);
  await page.getByLabel('Map scope').selectOption('all');
  await page.locator('.ym-card').nth(79).waitFor();
  const clipped = await page
    .locator('.ym-card strong,.ym-card small')
    .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.innerText));
  assert.deepEqual(clipped, []);
  await button('3D').click();
  await page.locator('.ym-orb').first().waitFor();
  const hidden = await page.locator('.ym-orb:not(:has(.ym-tag))').first().getAttribute('aria-label');
  await button('Find on map').click();
  const finder = page.getByRole('combobox', { name: 'Find on map' });
  await finder.fill(hidden);
  await finder.press('Enter');
  await page.locator('.ym-orb[aria-pressed="true"] .ym-tag').waitFor();
  assert.equal(await page.locator('.ym-orb[aria-pressed="true"]').getAttribute('aria-label'), hidden);
  await button('2D').click();
  const entry = 'packages/vue/src/index.ts';
  const ref = 'packages/reactivity/src/ref.ts';
  await search(entry + ':22:4');
  await page.locator('.cm-activeLine').filter({ hasText: 'InternalRenderFunction' }).waitFor();
  const imports = page.locator('.inspector details').first();
  assert.match(await imports.innerText(), /@vue\/compiler-dom/);
  assert.match(await imports.innerText(), /Type · L22/);
  await capture('vue-source');
  await tab('Impact');
  await button('Choose destination').click();
  await page.locator('.search-input input').fill(ref);
  await page.locator('.hits .current').click();
  const route = page.locator('.trace .route');
  await route.getByText('packages/runtime-core/src/component.ts').waitFor();
  await page.getByLabel('Include type-only imports and exports').uncheck();
  await route.getByText('packages/runtime-dom/src/index.ts').waitFor();
  assert.equal(await route.locator('.wrap').count(), 5);
  await route.getByText(ref).click();
  await page.locator('.inspector h2').getByText('ref.ts').waitFor();
  await tab('Impact');
  const total = page.locator('.stats strong').first();
  await total.filter({ hasText: /^418$/ }).waitFor();
  await page.getByLabel('Include type-only imports and exports').check();
  await total.filter({ hasText: /^439$/ }).waitFor();
  await page.getByText('Change brief', { exact: true }).click();
  await page.locator('.areas').getByText('packages/runtime-core/').waitFor();
  await capture('vue-brief');
  // Exercise the same download button a reviewer uses and inspect the plain text result.
  const saved = path.join(profile, 'review.txt');
  await app.evaluate(({ session }, saved) => {
    session.defaultSession.once('will-download', (_, item) => item.setSavePath(saved));
  }, saved);
  await button('Download brief').click();
  let brief;
  for (let attempt = 0; attempt < 100; attempt++) {
    brief = await readFile(saved, 'utf8').catch(() => '');
    if (brief.includes('confirm test coverage.')) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  console.log(brief);
  assert.match(brief, /9 direct, 430 indirect/);
  assert(!brief.includes(vue));
  await page.getByTitle('Show likely tests').click();
  assert.equal(await page.getByLabel('Dependency group').inputValue(), 'tests');
  assert.equal(await page.locator('.affected-filter span').innerText(), '188 matches');
  await page.getByLabel('Filter affected files').fill('/ref.spec.ts');
  await page
    .locator('.affected-filter span')
    .filter({ hasText: /^1 match(es)?$/ })
    .waitFor();
  await button('Trace').click();
  await page
    .locator('.insights button[aria-expanded=true]')
    .locator('../..')
    .locator('.route')
    .getByText(ref, { exact: true })
    .waitFor();
  await page.getByTitle('Stack trace', { exact: true }).click();
  await page
    .locator('textarea')
    .fill(
      'at createRef (/Users/Test App/vue core/' +
        ref +
        ':59:4)\n at foo (/packages/foo/src/ref.ts:54:2)\n at setup (/Users/test/vue/' +
        entry +
        ':30:2)',
    );
  await page.getByText(/2 results .*1 unmatched or ambiguous/).waitFor();
  await page.locator('.hits .current').click();
  await page.locator('.cm-activeLine').filter({ hasText: 'export function ref(value' }).waitFor();
  await tab('Flow');
  await page.locator('.flow-tree').getByText('createRef', { exact: true }).first().waitFor();
  await capture('vue-flow');
  await page.locator('.flow-root').getByText('Ask Auri').click();
  await page.locator('.auri-pin').getByText(ref, { exact: true }).waitFor();
  await page.locator('.auri-checks').click();
  await page.locator('.auri-metric').filter({ hasText: '9 direct · 439 total dependents' }).waitFor();
  await capture('vue-auri');
  await page.locator('.auri-research summary').click();
  await page.getByLabel('Feature or question').fill('Where does createRef work?');
  await page.getByLabel('Feature or question').press('Enter');
  await button('Preview ' + ref).click();
  await page.locator('.research-preview pre').filter({ hasText: 'function createRef' }).waitFor();
  await capture('vue-research');
  await page.getByTitle('Hide Auri').click();
  await tab('Review');
  await button('Timeline').click();
  await button('Compare revision').waitFor();
  await capture('vue-timeline');
  await button('Compare revision').click();
  await page.locator('.pr-item').first().waitFor();
  await capture('vue-review');
  await open(path.join(vue, 'packages/reactivity'));
  await search('src/ref.ts:59');
  await tab('History');
  await page.getByText('Snapshot at the history boundary').waitFor();
  await button('Compare').last().click();
  await page.locator('.diff-pane .positive').waitFor();
  assert.equal(await page.locator('.diff-pane .positive').innerText(), '+0');
  assert.equal(await page.locator('.diff-pane .negative').innerText(), '−0');
  await open(flask);
  await search('tests/test_json.py:10');
  await page.locator('.cm-activeLine').filter({ hasText: 'from flask import json' }).waitFor();
  await imports.locator('[title="src/flask/json/__init__.py"]').click();
  await page.locator('.inspector .path [title="src/flask/json/__init__.py"]').waitFor();
  await search('src/flask/cli.py:941');
  await page.locator('.inspector h2').getByText('cli.py').waitFor();
  await tab('Flow');
  await page.locator('.flow-tree').getByText('show_server_banner', { exact: true }).first().waitFor();
  await capture('flask-flow');
  assert.deepEqual(errors, []);
  console.log('Vue and Flask workflows passed');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
