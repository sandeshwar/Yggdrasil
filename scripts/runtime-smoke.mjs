import { commitSource } from './trace-fixture.mjs';
import { displayFlags } from './display.mjs';
// Exercise the actual Electron bridge and an authenticated loopback exporter.
// No recording, endpoint, or token is taken from the user's profile.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temporary = await mkdtemp(join(tmpdir(), 'runtime-check-'));
const root = join(temporary, 'storefront');
let app, page;
async function shot(name) {
  if (!page || !process.env.YGGDRASIL_SCREENSHOTS) return;
  // Never include a revealed token in test artifacts, even on failure.
  if (await page.getByLabel('Authorization', { exact: true }).count()) return;
  await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  const { resourceSpans } = JSON.parse(await readFile('scripts/fixtures/checkout.otlp.json', 'utf8'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(
    join(root, 'src/App.tsx'),
    '// fixture\n'.repeat(9) + 'export function Checkout(){ return null; }\n',
  );
  const revision = commitSource(root);
  resourceSpans[0].resource.attributes.push({
    key: 'vcs.ref.head.revision',
    value: { stringValue: revision },
  });
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      ...displayFlags,
      '--user-data-dir=' + join(temporary, 'profile'),
    ],
    chromiumSandbox: true,
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await button('Pause automatic indexing').waitFor();
  await tab('Flow');
  await button('Recorded trace').click();
  await button('Live traces').click();
  await button('Start receiver').click();
  await button('Reveal token').click();
  const endpoint = await page.getByLabel('POST endpoint').inputValue();
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/v1\/traces$/);
  const authorization = await page.getByLabel('Authorization', { exact: true }).inputValue();
  assert(/^Bearer [a-f0-9]{64}$/.test(authorization));
  await button('Hide token').click();
  const send = (group, access = authorization) =>
    fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', authorization: access },
      body: JSON.stringify({ resourceSpans: [group] }),
    }).then(async (response) => {
      await response.text();
      return response.status;
    });
  assert.equal(await send(resourceSpans[0], 'Bearer wrong'), 401);
  assert.equal(await send(resourceSpans[1]), 200);
  await page
    .locator('.trace-rows')
    .getByText(/Partial/)
    .waitFor();
  assert.equal(await send(resourceSpans[0]), 200);
  await page
    .locator('.trace-counts')
    .getByText(/1 trace · 6 spans · 3 errors/)
    .waitFor();
  await button('Stop live traces').waitFor();
  await shot('live-traces');
  const baseline = structuredClone(resourceSpans);
  for (const group of baseline) {
    for (const span of group.scopeSpans[0].spans) {
      span.traceId = 'a'.repeat(32);
      span.status = { code: 1 };
    }
    assert.equal(await send(group), 200);
  }
  await page
    .locator('.trace-counts')
    .getByText(/2 traces · 12 spans · 3 errors/)
    .waitFor();
  await button('Inspect all').click();
  await page.locator('.flow-controls select').first().selectOption('1');
  await page.getByText(/6 of 6 spans/).waitFor();
  await button('Longest self time').click();
  await page.locator('.recorded-selection').getByText('submit payment', { exact: true }).waitFor();
  await button('Next error').click();
  await page.locator('.recorded-selection').getByText('POST /checkout', { exact: true }).waitFor();
  await button('Next error').click();
  await page.locator('.recorded-selection').getByText('authorize', { exact: true }).waitFor();
  await button('Parent span').click();
  await page.locator('.recorded-selection').getByText('POST /checkout', { exact: true }).waitFor();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await shot('trace-timing-dark');
  await button('Compare traces').click();
  await page.getByText(/0 → 3 errors/).waitFor();
  await page
    .locator('.recorded-selection')
    .getByText(/Baseline OK/)
    .waitFor();
  await shot('trace-comparison');
  await button('Check revision').click();
  await page.getByText('File and line match the reported revision.').waitFor();
  await shot('deployment-check');
  await button('Investigate span').click();
  const incident = page.locator('.auri-dock');
  await incident.getByText('Source matched the recorded deployment revision at handoff.').waitFor();
  await incident.getByText(/Baseline · OK · 120 ms elapsed/).waitFor();
  assert.doesNotMatch(await incident.innerText(), /POST \/checkout|0123456789abcdef/);
  await shot('deployment-incident');
  await button('Hide Auri').click();
  await button('Open source').click();
  await page.locator('.cm-content').getByText('Checkout', { exact: false }).first().waitFor();
  await tab('Architecture');
  await button('Requests').click();
  await page.getByText('storefront → payments', { exact: true }).waitFor();
  await button('Live traces').click();
  await button('Rotate token').click();
  await button('Reveal token').waitFor();
  assert.equal(await send(resourceSpans[0]), 401);
  await button('Stop live traces').click();
  await button('Start receiver').waitFor();
  await button('Clear buffer').click();
  await button('Confirm clear').click();
  await button('Clear trace').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(
    'Verified loopback trace intake, out-of-order merge, token rotation, self time, baseline comparison, deployment revision, local Auri handoff, source navigation, service pairs, stop and clear.',
  );
} catch (error) {
  await shot('runtime-error').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(temporary, { recursive: true, force: true, maxRetries: 4 });
}
