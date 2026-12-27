import { displayFlags } from './display.mjs';
// Disposable Git history and read-only fixtures. Exercise compiled desktop
// handlers, semantic assets and renderer state with native dialogs stubbed.
import { _electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
const dir = await mkdtemp(join(tmpdir(), 'engineering-'));
const root = join(dir, 'storefront');
let app, page;
const requests = [];
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  const data = JSON.parse(raw);
  const body = JSON.parse(data.messages[1].content);
  requests.push({ body, raw });
  const ref = body.catalog[1];
  const content = JSON.stringify(
    requests.length === 1
      ? { read: [1] }
      : {
          answer: 'The caller delegates the price calculation to the shared pricing module.',
          findings: [
            {
              path: ref.path,
              line: ref.start,
              title: 'Price calculation',
              detail: 'Verify the discounted rate.',
            },
            { path: 'excluded.ts', line: 1, title: 'Unknown file', detail: 'Unapproved' },
          ],
          verification: ['Check the zero-quantity case.'],
        },
  );
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
const capture = async (name) => {
  if (process.env.YGGDRASIL_SCREENSHOTS && page)
    await page.screenshot({ path: join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
};
try {
  await mkdir(root);
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Maintainer',
        '-c',
        'user.email=maintainer@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, stdio: 'pipe' },
    )
      .toString()
      .trim();
  git('init', '-q');
  const commit = (msg) => {
    git('add', '.');
    git('commit', '-qm', msg);
  };
  await writeFile(
    join(root, 'cart.ts'),
    "import {price} from './pricing';\nexport function total(q: number) { return price(q) }\n",
  );
  const price = (rate) =>
    writeFile(join(root, 'pricing.ts'), 'export function price(q:number){\n  return q * ' + rate + ';\n}\n');
  await price(3);
  commit('Calculate order totals');
  const base = git('rev-parse', 'HEAD');
  await writeFile(join(root, 'mail.ts'), 'export function unsubscribeEmails(){ return false }\n');
  await writeFile(join(root, 'invoice.ts'), 'export function generateInvoice(order:number){ return order }');
  commit('Handle email preferences');
  await price(4);
  commit('Apply the new price');
  const head = git('rev-parse', 'HEAD');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + join(dir, 'profile')],
    timeout: 40000,
    chromiumSandbox: true,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  const theme = page.getByRole('combobox', { name: 'Theme' });
  await page.locator('.ym-card').first().waitFor();
  await tab('Flow');
  await button('Data flow').click();
  await page.locator('.value-node[aria-pressed=true]').first().waitFor();
  await page.locator('.value-code .here').first().waitFor();
  await capture('data-flow');
  await page.locator('.value-node').last().click();
  await theme.selectOption('dark');
  await capture('data-flow-dark');
  await theme.selectOption('light');
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('storefront', { exact: true }).waitFor();
  await page.locator('.quick').click();
  await button('Semantic').click();
  await page.getByPlaceholder('Describe what the code does…').fill('stop receiving newsletters');
  await page.locator('.hits').getByText('unsubscribeEmails', { exact: true }).waitFor();
  await capture('semantic');
  await page.keyboard.press('Escape');
  await button('Auri').click();
  await button('Investigate with Auri').click();
  await page.getByLabel('Memory title').fill('Pricing policy');
  await page.getByLabel('Repository note').fill('Internal-only policy sentinel');
  await button('Save memory').click();
  await page.getByText('Saved to repository memory.').waitFor();
  const question = page.getByLabel('Investigation question');
  await question.fill('Pricing sentinel total price');
  await button('Run investigation').click();
  await page.getByLabel('Select pricing.ts', { exact: true }).check();
  await question.fill('How does total use price?');
  assert.equal(await button('Investigate with model').count(), 0);
  assert.equal(await button('Continue in diagnosis').count(), 0);

  await button('Run investigation').click();
  await page.locator('.inquiry-report').getByText('Local findings').waitFor();
  assert.equal(await page.getByLabel('Select pricing.ts', { exact: true }).isChecked(), false);
  await page.locator('.auri-connect summary').click();
  await page
    .getByLabel('Chat Completions endpoint')
    .fill('http://127.0.0.1:' + server.address().port + '/v1/chat/completions');
  await page.getByPlaceholder('Model identifier').fill('test-model');
  await page.locator('.auri-connect summary').click();
  for (const file of ['pricing.ts', 'cart.ts'])
    await page.getByLabel('Select ' + file, { exact: true }).check();
  assert.equal(requests.length, 0);
  await button('Investigate with model').click();
  await page.getByText('Model findings', { exact: true }).waitFor();
  await capture('investigation');
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map((r) => r.body.excerpts.length),
    [1, 2],
  );
  assert.deepEqual(requests[0].body.catalog.map((r) => r.path).sort(), ['cart.ts', 'pricing.ts']);
  assert(requests.every((r) => !r.raw.includes('sentinel') && !r.raw.includes(dir)));
  assert.equal(await page.getByText('Unknown file').count(), 0);
  await button('Continue in diagnosis').click();
  await page.getByText('Evidence · 2 of 8').waitFor();
  assert.equal(await page.getByText(/· Read-only/).count(), 2);
  await button('Back to Auri').click();
  await page.getByTitle('Refresh index').click();
  await page.locator('.auri-dock:not(.expanded)').waitFor();
  await button('Investigate with Auri').click();
  await page.getByText('Pricing policy', { exact: true }).click();
  await page.getByText('Internal-only policy sentinel').waitFor();
  await button('Delete memory').click();
  await button('Confirm delete').click();
  await page.getByText('Pricing policy', { exact: true }).waitFor({ state: 'detached' });
  await page.getByTitle('Hide Auri').click();
  await tab('Review');
  await button('Compare architecture').click();
  const evidence = page.getByLabel('Architecture comparison');
  await evidence.getByText('Unchanged files that depend on changed paths').click();
  await evidence.locator('.pr-dependent').filter({ hasText: 'cart.ts' }).waitFor();
  await capture('committed-impact');
  await button('Hide architecture').click();
  await page.getByText('Check test coverage', { exact: true }).click();
  await page.getByLabel('Review coverage XML').setInputFiles({
    name: 'pricing.xml',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<coverage commit="' +
        head +
        '"><packages><package><classes><class filename="pricing.ts"><lines><line number="2" hits="0"/></lines></class></classes></package></packages></coverage>',
    ),
  });
  await page.getByText('1 missed', { exact: true }).click();
  await button('Jump to missed line 2').click();
  assert.equal(await page.locator('.patch [data-gap="2"]:focus').count(), 1);
  await capture('coverage-at-head');
  await button('Time machine').click();
  await page.locator('.ev-map .ev-tile').first().waitFor();
  await page.getByLabel('Heatmap metric').selectOption('ownership');
  await button('Previous snapshot').click();
  await button('Next snapshot').click();
  await capture('evolution');
  await page.getByLabel('Open Cobertura report').setInputFiles({
    name: 'coverage.xml',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<coverage><packages><package><classes><class filename="cart.ts" complexity="4"><lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class></classes></package></packages></coverage>',
    ),
  });
  await page.getByText(/Report revision unverified/).waitFor();
  await button('Clear coverage').click();
  await app.evaluate(
    (_, { head, base }) => {
      const pull = {
        number: 5,
        title: 'Apply the new price',
        state: 'open',
        head: { sha: head, ref: 'new-price' },
        base: { sha: base, ref: 'main' },
        user: { login: 'maintainer' },
        additions: 1,
        deletions: 1,
        changed_files: 1,
        updated_at: '2026-05-02T14:35:09Z',
      };
      const file = {
        filename: 'pricing.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: '@@ -1,3 +1,3 @@\n export function price(q:number){\n-  return q * 3;\n+  return q * 4;\n }',
      };
      const job = {
        id: 777,
        name: 'Cart total',
        head_sha: head,
        status: 'completed',
        conclusion: 'failure',
        output: { summary: 'Expected total 12, received 16.', annotations_count: 1 },
      };
      const note = {
        path: 'pricing.ts',
        title: 'Review unit price',
        message: 'This assertion still uses the old rate.',
        start_line: 2,
        end_line: 2,
        annotation_level: 'failure',
      };
      const routes = {
        pulls: [pull],
        'pulls/5': pull,
        'pulls/5/files': [file],
        ['commits/' + head + '/check-runs']: { check_runs: [job] },
        ['commits/' + head + '/status']: { sha: head, statuses: [] },
        'check-runs/777': job,
        'check-runs/777/annotations': [note],
      };
      globalThis.fetch = async (url) => {
        const request = new URL(String(url));
        if (request.origin !== 'https://api.github.com') throw new Error('Unexpected origin');
        const response = routes[request.pathname.replace('/repos/acme/shop/', '')];
        return response ? Response.json(response) : new Response('', { status: 404 });
      };
    },
    { head, base },
  );
  await button('GitHub').click();
  await page.getByPlaceholder('owner/repository').fill('acme/shop');
  await button('List pull requests').click();
  await page.locator('.gh-item').first().click();
  await page.getByLabel('GitHub patch').waitFor();
  await capture('github');
  await button('CI checks').click();
  await button('Load annotations (1)').click();
  await button('View annotated patch').waitFor();
  await capture('checks');
  await button('View annotated patch').click();
  await page.locator('[data-annotation]').first().waitFor();
  await button('Review patch with Auri').click();
  await page.locator('.auri-pin').filter({ hasText: 'pricing.ts' }).waitFor();
  await button('Context').click();
  await page.getByLabel('Git diff', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Git diff', { exact: true }).isChecked(), false);
  await button('Context').click();
  assert.equal(requests.length, 2);
  assert.equal(git('status', '--porcelain'), '');
  assert.deepEqual(errors, []);
  console.log(
    'Verified semantic retrieval, local and model investigation, memory, data flow, Git playback and GitHub CI review.',
  );
} catch (error) {
  await capture('five-error');
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-1100),
    );
  throw error;
} finally {
  await app?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
