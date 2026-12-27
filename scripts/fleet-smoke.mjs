import { commitSource } from './trace-fixture.mjs';
import { displayFlags } from './display.mjs';
// Exercise native IPC in isolated checkouts. Never uses private repositories,
// live telemetry, a model endpoint or a real application profile.
import { _electron } from 'playwright-core';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'distributed-check-'));
const root = join(temp, 'storefront'),
  catalog = join(temp, 'catalog');
let app, page;
async function shot(name) {
  if (page && process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
const hex = (number, size = 16) => number.toString(16).padStart(size, '0');
const trace = hex(345, 32);
let revision;
const attr = (key, stringValue) => ({ key, value: { stringValue } });
function span(service, id, parent, start, end, name, path, error) {
  return {
    resource: {
      attributes: [
        attr('service.name', service),
        ...(service === 'catalog' ? [attr('vcs.ref.head.revision', revision)] : []),
      ],
    },
    scopeSpans: [
      {
        spans: [
          {
            traceId: trace,
            spanId: hex(id),
            parentSpanId: parent ? hex(parent) : undefined,
            startTimeUnixNano: String(start * 1e6),
            endTimeUnixNano: String(end * 1e6),
            name,
            attributes: [attr('code.file.path', path), attr('code.line.number', '2')],
            status: { code: error ? 2 : 1 },
          },
        ],
      },
    ],
  };
}
try {
  await Promise.all([mkdir(root), mkdir(catalog)]);
  await writeFile(
    join(root, 'cart.ts'),
    "export async function submitOrder(id:string) {\n  return fetch('/api/orders/' + id);\n}\n",
  );
  await writeFile(
    join(catalog, 'orders.ts'),
    "import { getOrder } from './catalog';\napp.get('/api/orders/:id', getOrder);\n",
  );
  await writeFile(
    join(catalog, 'catalog.ts'),
    'export function getOrder(request) {\n  return store.find(request.params.id);\n}',
  );
  revision = commitSource(catalog);
  const recording = join(temp, 'orders.json');
  await writeFile(
    recording,
    JSON.stringify({
      resourceSpans: [
        span('edge', 1, 0, 0, 110, 'POST /checkout', '/deploy/cart.ts'),
        span('storefront', 2, 1, 4, 101, 'Submit order', '/deploy/cart.ts'),
        span('catalog', 3, 2, 6, 47, 'GET /api/orders/17', '/deploy/orders.ts'),
        span('catalog', 4, 2, 51, 95, 'GET /api/orders/21', '/deploy/orders.ts', true),
        span('cache', 5, 4, 59, 61, 'Read order', '/deploy/cache.go'),
      ],
    }),
  );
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
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('.ym-card').first().waitFor();
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
      dialog.showMessageBox = async (_, opts) => {
        const expected = [
          'Remember linked repositories?',
          'Open saved repositories?',
          'Forget saved repositories?',
        ].includes(opts.title);
        return { response: expected && opts.defaultId === 0 ? 1 : 0 };
      };
    },
    [root, catalog],
  );
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('storefront', { exact: true }).waitFor();
  await page.locator('.tabs').getByText('Architecture', { exact: true }).click();
  await button('Link repository to systems').click();
  await button('Repositories').click();
  await button('Save linked folders').click();
  await page.getByText('Saved folder paths locally.').waitFor();
  await page.locator('.sys-repos summary').click();
  await button('Unlink').click();
  await button('Confirm unlink').click();
  await button('Reopen 1 saved link').click();
  await page.getByText('Reopened saved repositories.').waitFor();
  await page.getByLabel('Search all repositories').fill('Order');
  await page.locator('.sys-filter').getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByText('2 matches', { exact: true }).waitFor();
  await page.locator('.fleet-match').filter({ hasText: 'getOrder' }).click();
  await page.locator('.sys-preview pre').filter({ hasText: 'store.find' }).waitFor();
  await shot('repositories');

  // Keep the original search and selected linked file open across index revisions.
  const results = page.locator('.fleet-results');
  const selected = results.locator('.fleet-match[aria-pressed=true][title="getOrder"]');
  const updated = page.locator('.fleet-code pre').filter({ hasText: 'store.findById' });
  const added = results.locator('.fleet-match[title="cancelOrder"]');
  const extra = join(catalog, 'cancel.ts');
  const pause = button('Pause automatic indexing');
  const resume = button('Resume automatic indexing');
  await pause.waitFor();
  assert.match(await pause.getAttribute('title'), /across 2 repositories/);
  await page.locator('footer.status').getByText('1 file', { exact: true }).waitFor();
  await page.locator('footer.status').getByText('1 symbol', { exact: true }).waitFor();
  await writeFile(
    join(catalog, 'catalog.ts'),
    'export function getOrder(request) {\n  return store.findById(request.params.id);\n}',
  );
  await updated.waitFor();
  await selected.waitFor();

  await pause.click();
  await resume.filter({ hasText: 'Paused' }).waitFor();
  await writeFile(extra, 'export function cancelOrder() { return false; }\n');
  // Keep observing through multiple debounce windows. Any appearance fails the test.
  await assert.rejects(added.waitFor({ state: 'attached', timeout: 1500 }), { name: 'TimeoutError' });
  assert.equal(await results.locator('.fleet-match').count(), 2);
  assert(await resume.isVisible());
  await resume.click();
  await pause.waitFor();
  await results.getByText('3 matches', { exact: true }).waitFor();
  await added.waitFor();
  await selected.waitFor();

  await unlink(extra);
  await results.getByText('2 matches', { exact: true }).waitFor();
  await added.waitFor({ state: 'detached' });
  await selected.waitFor();
  await updated.waitFor();
  assert.equal(await page.getByLabel('Search all repositories').inputValue(), 'Order');
  await button('Inspect with Auri').click();
  const preview = page.locator('.lab-preview');
  await preview.filter({ hasText: 'store.findById' }).waitFor();
  const edits = preview.getByRole('checkbox', { name: 'Allow edits', exact: true });
  await edits.check();
  const saveCatalog = (method) =>
    writeFile(
      join(catalog, 'catalog.ts'),
      'export function getOrder(request) {\n  return store.' + method + '(request.params.id);\n}',
    );
  await saveCatalog('lookupById');
  await preview.filter({ hasText: 'store.lookupById' }).waitFor();
  assert.equal(await edits.isChecked(), false);
  await button('Add excerpt').click();
  await saveCatalog('fetchById');
  await page.getByText(/Linked source may have changed/).waitFor();
  await button('Compare current lines for r2/catalog.ts').click();
  await preview.filter({ hasText: 'store.fetchById' }).waitFor();
  await page.getByText(/current range differs from the selected excerpt/).waitFor();
  assert.equal(await edits.isChecked(), false);
  await page.locator('.lab details[open] pre').filter({ hasText: 'store.lookupById' }).waitFor();
  await shot('linked-auri');
  await button('Hide Auri').click();
  await button('Requests').click();
  await page.getByLabel('Open OTLP trace').setInputFiles(recording);
  await page.getByText('storefront → catalog', { exact: true }).waitFor();
  await page.getByLabel('Service repository').selectOption('r2');
  await button('Match recorded file').click();
  await page.locator('.sys-preview pre').filter({ hasText: 'app.get' }).waitFor();
  await button('Check revision').click();
  await page.getByText('File and line match the reported revision.').waitFor();
  await button('Find HTTP handlers').click();
  await page.getByText(/1 inferred handler/).waitFor();
  await shot('requests');
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await shot('requests-dark');
  // Keep the selected request and mapping while the linked HTTP route changes.
  await writeFile(
    join(catalog, 'orders.ts'),
    "import { getOrder } from './catalog';\napp.get('/api/invoices/:id', getOrder);\n",
  );
  await page.getByText(/0 inferred handler/).waitFor();
  await page.locator('.sys-preview pre').filter({ hasText: '/api/invoices/' }).waitFor();
  assert.equal(await page.getByLabel('Service repository').inputValue(), 'r2');
  await button('Check revision').click();
  await page.getByText(/This file differs from the reported revision/).waitFor();
  await button('Inspect with Auri').click();
  await page.getByText(/This file differs from the reported revision/).waitFor();
  assert.equal(await page.locator('.lab-preview:visible').count(), 0);
  await shot('deployment-mismatch');
  await button('Caller · storefront').click();
  await button('Match recorded file').click();
  await page.locator('.sys-preview pre').filter({ hasText: 'fetch' }).waitFor();
  await button('Open waterfall').click();
  await page.locator('.recorded-row[aria-pressed=true]').filter({ hasText: '/api/orders/21' }).waitFor();
  await button('Clear trace').click();
  await page.locator('.tabs').getByText('Architecture', { exact: true }).click();
  await button('Repositories').click();
  await button('Forget saved links').click();
  await page.getByText('Saved paths removed.').waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Verified linked browsing and search, live updates, pause and resume, saved paths, Auri handoff, OTLP parentage, linked revision checks, mismatch rejection, mapped source, inferred routes and waterfall navigation.',
  );
} catch (error) {
  await shot('fleet-error').catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
