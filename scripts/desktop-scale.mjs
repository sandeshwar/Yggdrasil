import { displayFlags } from './display.mjs';
// Exercise built Electron UI with an isolated user profile and generated checkout.
// Build first. On Linux use a display that supports Chromium's normal sandbox.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const width = Number(process.argv[2] ?? 100);
assert(Number.isSafeInteger(width) && width >= 2 && width <= 500);
const count = 10 * 100 * width;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-desktop-scale-'));
const profile = path.join(temp, 'profile');
const root = path.join(temp, 'scale-workspace');
const durations = {};
const errors = [];
const pad = (n, length) => String(n).padStart(length, '0');
const folder = (i) =>
  'area' + pad(Math.floor(i / (100 * width)), 2) + '/team' + pad(Math.floor(i / width) % 100, 3);
const filename = (i) => folder(i) + '/order' + pad(i % width, 3) + '.ts';
const symbol = (i) => 'calculateOrder' + i;
const changed = 'updatedScaleOrder';
function moduleText(i, name = symbol(i)) {
  const next = (i + 1) % count;
  return `import { ${symbol(next)} as fallback } from '../../${filename(next).slice(0, -3)}';
export function ${name}(quantity: number, retry = true): number {
  if (quantity < 0 && retry) return fallback(-quantity, false);
  return quantity * ${1 + (i % 97)};
}
`;
}

async function measure(name, fn) {
  const start = performance.now();
  const result = await fn();
  durations[name] = +(performance.now() - start).toFixed(2);
  return result;
}

let app;
let page;
// Renderer timer gaps and progress are direct evidence of event-loop activity,
// not a frame-rate measurement. Exclude fixture generation and app startup.
async function startProbe() {
  await page.evaluate(() => {
    const intervals = [];
    let last = performance.now();
    let updates = 0;
    let indexed = 0;
    const beat = () => {
      const now = performance.now();
      intervals.push(now - last);
      last = now;
    };
    const timer = setInterval(beat, 50);
    const unsubscribe = window.yggdrasil.onProgress(({ phase, done }) => {
      updates++;
      if (phase === 'Updating index') indexed = done;
    });
    window.finishProbe = () => {
      clearInterval(timer);
      unsubscribe();
      beat();
      intervals.sort((a, b) => a - b);
      return {
        progressEvents: updates,
        indexed,
        timerSamples: intervals.length - 1,
        p95GapMs: +intervals[Math.ceil(intervals.length * 0.95) - 1].toFixed(2),
        maxGapMs: +intervals.at(-1).toFixed(2),
      };
    };
  });
}

async function finishProbe() {
  const probe = await page.evaluate(() => window.finishProbe());
  assert(probe.progressEvents >= 2);
  assert.equal(probe.indexed, count);
  assert(probe.timerSamples > 0);
  return probe;
}

const painted = () =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
async function stats(reused) {
  await page.locator('footer.status button[title="Workspace details"]').click();
  const dialog = page.locator('dialog[open]');
  const values = await dialog.locator('.stats strong').allInnerTexts();
  assert.deepEqual(values, Array(3).fill(count.toLocaleString('en-US')));
  assert((await dialog.innerText()).includes(reused.toLocaleString('en-US') + ' reused'));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
}

try {
  await measure('generate', async () => {
    fs.mkdirSync(profile);
    for (let i = 0; i < count; i++) {
      if (i % width === 0) fs.mkdirSync(path.join(root, folder(i)), { recursive: true });
      fs.writeFileSync(path.join(root, filename(i)), moduleText(i));
    }
  });
  console.error('Generated', count, 'TypeScript modules. Launching desktop.');
  const runtime = await measure('startupThroughDemo', async () => {
    const executablePath = process.env.YGGDRASIL_EXECUTABLE;
    app = await _electron.launch({
      executablePath,
      args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + profile],
      timeout: 30000,
      chromiumSandbox: true,
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
    page.on('console', (e) => {
      if (e.type() === 'error') errors.push(e.text().slice(0, 300));
    });
    await page.locator('.ym-card[aria-label="src/App.tsx"]').waitFor();
    const runtime = await app.evaluate(({ app }) => ({
      electron: process.versions.electron,
      node: process.version,
      profile: app.getPath('userData'),
    }));
    assert.equal(fs.realpathSync(runtime.profile), fs.realpathSync(profile));
    return { electron: runtime.electron, node: runtime.node };
  });
  // Stub only the OS picker in this isolated process. The rest of the flow
  // exercises normal UI events, context bridge, worker, SQL and rendering.
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await startProbe();
  await measure('openThroughMap', async () => {
    await page.locator('.choice').first().click();
    await page
      .locator('.workspace strong')
      .getByText('scale-workspace', { exact: true })
      .waitFor({ timeout: 300000 });
    await page.locator('.ym-card[aria-label^="area"]').first().waitFor();
    await painted();
  });
  const open = await finishProbe();
  await stats(0);
  console.error('Opened index', open);
  if (count <= 100000) {
    await measure('simulateCycleBreak', async () => {
      const result = await page.evaluate(
        ([from, to]) =>
          window.yggdrasil.query({
            type: 'simulation',
            excludeTypes: false,
            edits: [{ kind: 'remove', from, to }],
          }),
        [filename(0), filename(1)],
      );
      assert.equal(result.partial, false);
      assert.equal(result.before.cycles, 1);
      assert.equal(result.after.cycles, 0);
      assert.equal(result.affected, count);
    });
  }
  const scope = page.getByLabel('Map scope');
  const cards = page.locator('.ym-card');
  await measure('architecture', async () => {
    await scope.selectOption('architecture');
    await page.locator('.ym-card[aria-label="area07"]').waitFor();
    assert.equal(await cards.count(), 10);
    assert.match(await page.locator('.crumbs small').innerText(), /10 nodes.*10 links/);
    await painted();
  });
  await measure('drillIntoFolder', async () => {
    await page.locator('.ym-card[aria-label="area07"]').press('Enter');
    await page.locator('.ym-card[aria-label^="area07/team"]').first().waitFor();
    assert.equal(await cards.count(), 80);
    assert.match(await page.locator('.crumbs small').innerText(), /Partial · 80 nodes/);
    await painted();
  });
  await measure('switchTo3D', async () => {
    await page.getByRole('button', { name: '3D', exact: true }).click();
    await page.locator('.ym-orb').first().waitFor();
    assert.equal(await page.locator('.ym-orb').count(), 80);
    await painted();
  });
  const target = 742 * width + Math.floor(width / 2);
  const exact = symbol(target);
  await measure('symbolToSource', async () => {
    await page.locator('.quick').click();
    await page.locator('.finder-modes').getByText('Symbols', { exact: true }).click();
    await page.locator('.search-input input').fill(exact);
    await page.locator('.hits .current b').getByText(exact, { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.cm-activeLine').filter({ hasText: exact }).waitFor();
    assert.equal(await page.locator('.pager input').inputValue(), '2');
    assert.equal(await page.locator('.crumbs div.clip').getAttribute('title'), filename(target));
    await painted();
  });
  await measure('auriLocalChecks', async () => {
    await page.getByTitle('Ask Auri at cursor').click();
    await page.locator('.auri-checks').click();
    await page.locator('.auri').getByText('Repeated blocks', { exact: true }).waitFor();
    assert.match(await page.locator('.auri-pin').innerText(), /L2/);
    await painted();
  });
  await measure('featureSearch', async () => {
    await page.locator('.auri-research summary').click();
    await page.getByLabel('Feature or question').fill(exact);
    await page.getByLabel('Feature or question').press('Enter');
    await page.getByRole('button', { name: 'Preview ' + filename(target), exact: true }).waitFor();
    await page.locator('.auri-research summary').click();
    await painted();
  });
  await measure('knowledgeGraph', async () => {
    await page.locator('.auri').getByText('Trace static flow', { exact: true }).click();
    await page
      .locator('.flow-tree')
      .getByText(symbol(target + 1), { exact: true })
      .first()
      .waitFor();
    await page.getByRole('button', { name: 'Knowledge graph', exact: true }).click();
    await page.locator('.flow-graph').waitFor();
    await painted();
  });
  await page.getByTitle('Hide Auri').click();
  await page.locator('.tabs').getByText('Source', { exact: true }).click();
  await page.locator('.cm-activeLine').filter({ hasText: exact }).waitFor();
  fs.writeFileSync(path.join(root, filename(target)), moduleText(target, changed));
  await startProbe();
  await measure('refreshThroughChangedLine', async () => {
    await page.getByTitle('Refresh index', { exact: true }).click();
    await page.locator('.cm-activeLine').filter({ hasText: changed }).waitFor({ timeout: 120000 });
    assert.equal(await page.locator('.pager input').inputValue(), '2');
    await painted();
  });
  const refresh = await finishProbe();
  await stats(count - 1);
  const verified = await page.evaluate(
    async ({ old, name }) => {
      const find = (query) => window.yggdrasil.query({ type: 'search', mode: 'symbols', query });
      return { before: await find(old), after: await find(name) };
    },
    { old: exact, name: changed },
  );
  assert.deepEqual(verified.before, []);
  assert.equal(verified.after.length, 1);
  assert.equal(verified.after[0].path, filename(target));
  assert.equal(verified.after[0].line, 2);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({ runtime, count, reused: count - 1, open, refresh, milliseconds: durations }, null, 2),
  );
} catch (error) {
  console.error('Measurements before failure', durations, errors);
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(0, 1000));
  throw error;
} finally {
  try {
    await app?.close();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
