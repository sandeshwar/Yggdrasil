import { displayFlags } from './display.mjs';
// End-to-end check with a disposable checkout and a local model fixture.
// Never uses application credentials, installed models or the caller's project.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { _electron } from 'playwright-core';

const dir = await mkdtemp(path.join(tmpdir(), 'auri-test-'));
const root = path.join(dir, 'sample');
const file = path.join(root, 'price.ts');
const before = 'return quantity * 3;';
const after = 'return quantity * 4;';
const working = 'export function price(quantity: number) {\n  ' + before + '\n}\n';
const received = [];
const lookups = [];
let app;
const server = createServer(async (req, res) => {
  let data = '';
  for await (const chunk of req) data += chunk;
  if (req.method === 'GET' && req.url === '/v1/models') {
    lookups.push({ data, auth: req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'local-fixture' }, { id: 'second-model' }] }));
    return;
  }
  received.push({ path: req.url, payload: JSON.parse(data), auth: req.headers.authorization });
  const content = JSON.stringify({
    answer: 'Check the price multiplier.',
    searches: ['cart'],
    verification: ['Check cart totals.'],
    findings: [{ title: 'Example', detail: 'Verify unit price.', path: 'price.ts', line: 2 }],
    edit: { before, after, reason: 'Use the new unit price.' },
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
let page;
async function capture(name) {
  if (process.env.YGGDRASIL_SCREENSHOTS)
    await page.screenshot({ path: path.join(process.env.YGGDRASIL_SCREENSHOTS, name + '.png') });
}
try {
  await mkdir(root);
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Local Check',
        '-c',
        'user.email=check@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, stdio: 'pipe' },
    );
  git('init', '--quiet');
  await writeFile(file, working.replace('* 3', '* 2'));
  await writeFile(
    path.join(root, 'cart.ts'),
    "import {price} from './price';\nexport function cart(){ return price(4); }",
  );
  git('add', '.');
  git('commit', '-qm', 'Start');
  await writeFile(file, working);
  git('commit', '-qam', 'New price');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  const executablePath = process.env.YGGDRASIL_EXECUTABLE;
  app = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...displayFlags, '--user-data-dir=' + path.join(dir, 'profile')],
    timeout: 40000,
    chromiumSandbox: true,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const tab = (name) => page.locator('.tabs').getByText(name, { exact: true }).click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.ym-card').first().waitFor();
  await button('Map lenses').click();
  await button('Coupling').click();
  await page.locator('.ym-lens-result').first().waitFor();
  await capture('coupling');
  await page.getByTitle('Close lenses').click();
  await button('3D').click();
  await page.locator('.ym-scene[data-lens="coupling"] .ym-orb').first().waitFor();
  await button('Map lenses').click();
  await button('Test links').click();
  await capture('links-3d');
  await button('Language').click();
  await page.getByTitle('Close lenses').click();
  await button('2D').click();
  await tab('Flow');
  await page.locator('.flow-tree').getByText('titleCase', { exact: true }).waitFor();
  await capture('flow');
  await button('Auri').click();
  await page.getByText('Set up a model', { exact: true }).waitFor();
  await capture('auri-setup');
  await page.getByLabel('Ask Auri', { exact: true }).fill('How is this entry point used?');
  await tab('Source');
  await page.locator('.cm-activeLine').waitFor();
  await page.getByTitle('Hide Auri').click();
  await button('Auri').click();
  assert.equal(
    await page.getByLabel('Ask Auri', { exact: true }).inputValue(),
    'How is this entry point used?',
  );
  await button('Context').click();
  await page.getByLabel('Source excerpt', { exact: true }).check();
  await button('Context').click();
  await page.getByLabel('Go to line').fill('10');
  await page.getByLabel('Go to line').press('Enter');
  await page.locator('.cm-activeLine').filter({ hasText: 'function App' }).waitFor();
  await button('Use selection').click();
  await page.locator('.auri-pin').filter({ hasText: 'L10' }).waitFor();
  assert.equal(await page.getByLabel('Source excerpt', { exact: true }).isChecked(), false);
  await page.getByTitle('Hide Auri').click();
  await tab('Flow');
  await page.locator('.flow-tree').getByText('titleCase', { exact: true }).waitFor();
  await page.getByTitle('Investigations').click();
  await page.getByLabel('Step name').fill('Trace the demo');
  await button('Add step').click();
  await page.getByText('Trace the demo', { exact: true }).first().waitFor();
  await button('Discuss').click();
  await page.getByLabel('Your name').fill('Reviewer');
  await page.getByLabel('Comment', { exact: true }).fill('Verify the call path.');
  await button('Start thread').click();
  await button('Reply').click();
  await page.getByLabel('Reply text').fill('Confirmed the source line.');
  await button('Post reply').click();
  await button('Resolve').click();
  await button('Reopen').waitFor();
  await capture('discussion');
  await page.keyboard.press('Escape');
  await button('Knowledge graph').click();
  await page.locator('.flow-graph').waitFor();
  await capture('knowledge');
  await button('Recorded trace').click();
  await page.getByLabel('Open OTLP trace').setInputFiles('scripts/fixtures/checkout.otlp.json');
  await page.locator('.recorded-row').nth(5).waitFor();
  await capture('trace');
  await button('Open source').click();
  await page.locator('.cm-activeLine').filter({ hasText: 'function App' }).waitFor();
  await tab('Flow');
  await page.locator('.recorded-row').nth(5).waitFor();
  await page.getByRole('combobox', { name: 'Service' }).selectOption('payments');
  assert.equal(await page.locator('.recorded-row').count(), 3);
  await button('Clear trace').click();
  await page.locator('.recorded-row').first().waitFor({ state: 'detached' });
  await button('Knowledge graph').click();
  await tab('Review');
  await button('Activity').click();
  await page.getByLabel('Open activity log').setInputFiles('scripts/fixtures/activity.json');
  await page.getByText('Counter change review', { exact: true }).waitFor();
  await button('Next failure').click();
  await page.getByText(/Rendering check failed/).waitFor();
  await capture('activity');
  await page.locator('.activity').getByText('Ask Auri', { exact: true }).click();
  await page.locator('.auri-pin').filter({ hasText: 'src/Counter.tsx' }).waitFor();
  await page.getByTitle('Hide Auri').click();
  await button('Clear log').click();
  await tab('Zoom');
  await button('City').click();
  await page.locator('[aria-label^="Code city"]').waitFor();
  await capture('city');
  await button('Matrix').click();
  await page.locator('table[aria-label^="Import counts"]').waitFor();
  await button('Treemap').click();
  await capture('treemap');
  await page.getByLabel('Item to explore').selectOption('src');
  await button('Explore').click();
  await page.getByLabel('Item to explore').selectOption('src/App.tsx');
  await button('Explore').click();
  await button('Follow calls').click();
  await page.locator('.flow-tree').getByText('Header', { exact: true }).waitFor();
  await app.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.locator('.workspace').click();
  await page.locator('.choice').first().click();
  await page.locator('.workspace strong').getByText('sample', { exact: true }).waitFor();
  await tab('Review');
  await button('Timeline').click();
  await button('Compare revision').waitFor();
  await capture('timeline');
  await button('Compare revision').click();
  await page.locator('.pr-item').filter({ hasText: 'price.ts' }).click();
  await button('Ask Auri').waitFor();
  await capture('review');
  await button('Ask Auri').click();
  await page.locator('.auri-pin').getByText('price.ts').waitFor();
  await page.locator('.auri-connect summary').click();
  await button('Context').click();
  await page.getByLabel('Source excerpt', { exact: true }).check();
  await page.getByLabel('Git diff', { exact: true }).check();
  await button('Context').click();
  await page.locator('input[type=password]').fill('discard-on-endpoint-change');
  await page.getByLabel('Chat Completions endpoint').fill(endpoint);
  assert.equal(await page.getByLabel('Source excerpt', { exact: true }).isChecked(), false);
  assert.equal(await page.getByLabel('Git diff', { exact: true }).isChecked(), false);
  assert.equal(await page.locator('input[type=password]').inputValue(), '');
  await page.locator('input[type=password]').fill('fixture-only');
  await button('Fetch models').click();
  const picker = page.getByRole('combobox', { name: 'Model', exact: true });
  await picker.selectOption('local-fixture');
  await button('Refresh models').click();
  await button('Refresh models').waitFor();
  assert.equal(await picker.inputValue(), 'local-fixture');
  assert.deepEqual(lookups, Array(2).fill({ data: '', auth: 'Bearer fixture-only' }));
  assert.equal(received.length, 0);
  await capture('auri-models');
  await button('Context').click();
  await page.getByLabel('Git diff', { exact: true }).check();
  await page.getByLabel('Source excerpt', { exact: true }).check();
  await button('Context').click();
  await page.locator('.auri-connect summary').click();
  await page.locator('.auri-research summary').click();
  await page.getByLabel('Feature or question').fill('How does cart work?');
  await page.locator('.auri-research').getByText('Find', { exact: true }).click();
  await button('Preview cart.ts').click();
  await page.locator('.research-preview pre').filter({ hasText: 'price(4)' }).waitFor();
  await capture('research');
  await button('Attach to request').click();
  await page.locator('.auri-research summary').click();
  await button('Preview request').click();
  await page.locator('.auri-preview pre').filter({ hasText: 'changedLines' }).waitFor();
  await button('Preview request').click();
  assert.equal(received.length, 0);
  await page
    .locator('.auri p')
    .filter({ hasText: 'Your question, file path' })
    .getByText(endpoint + '/chat/completions', { exact: true })
    .waitFor();
  await capture('auri');
  await page.getByTitle('Expand Auri').click();
  await page.locator('.auri-dock.expanded').waitFor();
  await page.getByTitle('Dock Auri').click();
  await button('Send to model').click();
  await button('Apply edit…').waitFor();
  assert.equal(received.length, 1);
  const { payload, auth } = received[0];
  assert.equal(received[0].path, '/v1/chat/completions');
  assert.equal(auth, 'Bearer fixture-only');
  assert(!JSON.stringify(payload).includes('fixture-only'));
  assert(!JSON.stringify(payload).includes(root));
  const sent = JSON.parse(payload.messages[1].content);
  assert.equal(sent.excerpt, working);
  assert.equal(sent.path, 'price.ts');
  assert.deepEqual(sent.attachments, [
    { path: 'cart.ts', start: 1, text: await readFile(path.join(root, 'cart.ts'), 'utf8') },
  ]);
  await page.getByLabel('Check cart totals.').check();
  await button('Search for cart').click();
  await button('Preview cart.ts').waitFor();
  assert.equal(received.length, 1);
  await page.locator('.auri-research summary').click();
  assert(
    JSON.parse(sent.evidence).changedLines.some((row) => row.type === 'add' && row.text.includes(before)),
  );
  await page.locator('.auri-answer').getByText('Example · price.ts L2').click();
  await page.locator('.cm-activeLine').filter({ hasText: before }).waitFor();
  await page.getByTitle('Hide Auri').click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
  await button('Apply edit…').waitFor();
  assert.equal(await page.getByLabel('Git diff', { exact: true }).isChecked(), true);
  await capture('edit');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await capture('edit-dark');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('light');
  await button('Follow up').click();
  assert.equal(await page.getByLabel('Previous answer', { exact: true }).isChecked(), true);
  await button('Preview request').click();
  await page.locator('.auri-preview pre').filter({ hasText: 'Check the price multiplier.' }).waitFor();
  await button('Preview request').click();
  assert.equal(await readFile(file, 'utf8'), working);
  await app.evaluate(({ dialog }) => {
    let asks = 0;
    dialog.showMessageBox = async (_win, opts) => ({
      response: opts.defaultId === 0 && opts.cancelId === 0 && ++asks > 1 ? 1 : 0,
    });
  });
  await button('Apply edit…').click();
  await page.waitForFunction(() => !document.querySelector('.auri-change button')?.disabled);
  assert.equal(await readFile(file, 'utf8'), working);
  await button('Apply edit…').click();
  await button('Undo last edit').waitFor();
  assert.equal(await readFile(file, 'utf8'), working.replace(before, after));
  await page.waitForFunction(
    () =>
      !document.querySelector('.auri-change button') &&
      !document.querySelector('input[type=password]')?.value,
  );
  await button('Undo last edit').click();
  await button('Undo last edit').waitFor({ state: 'detached' });
  assert.equal(await readFile(file, 'utf8'), working);
  await page.getByTitle('Hide Auri').click();
  await tab('Impact');
  await page.locator('.removal summary').click();
  await page.locator('.removal').getByText('1 matched call site').waitFor();
  await capture('removal');
  await tab('Review');
  await button('Activity').click();
  await button('Open recording').click();
  await page.getByText('Auri session', { exact: true }).waitFor();
  assert.equal(await page.locator('.activity-list button').count(), 4);
  await button('Next event').click();
  await page.getByText('Declined a file change', { exact: true }).waitFor();
  await button('Next event').click();
  await page.getByText('Applied a reviewed edit', { exact: true }).waitFor();
  await button('Next event').click();
  await page.getByText('Restored the previous file contents', { exact: true }).waitFor();
  await capture('recording');
  await button('Erase recording').click();
  await button('Open recording').waitFor({ state: 'detached' });
  assert.equal(received.length, 1);
  assert.deepEqual(errors, []);
  console.log(
    'Verified semantic zoom, flow, knowledge graph, Git review, Auri preview, opt-in model request, declined edit, apply and undo.',
  );
} catch (error) {
  if (page && !page.isClosed()) {
    await capture('exploration-failure');
    console.log((await page.locator('body').innerText()).slice(-1400));
  }
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
