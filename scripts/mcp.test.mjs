import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { connect } from './mcp-client.mjs';
import { score } from './benchmark-agents.mjs';

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'ygg-mcp-'));
  t.after(() => rmSync(root, { force: true, recursive: true, maxRetries: 3 }));
  const write = (file, body) => writeFileSync(join(root, file), body);
  write('a.ts', 'export function value(){return "PRIVATE_EXCERPT"}');
  write('b.ts', "import {value} from './a'; export const testValue=value()");
  write('b.test.ts', "import {testValue} from './b'; // module-sync");
  write('a.test.ts', "import {value} from './a'; value()");
  write('.env', 'SECRET=DO_NOT_SHARE');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, stdio: 'pipe' },
    );
  async function start(...flags) {
    const host = await connect(root, flags);
    t.after(() => host.close());
    await host.ready();
    return host;
  }
  return { root, write, git, start };
}

test('SDK discovery, strict tool schemas, local metadata only and private worker dispatch', async (t) => {
  const { root, start } = project(t);
  const { client, call, raw, stderr } = await start();
  const listing = await client.listTools();
  assert.equal(listing.tools.length, 7);
  assert.ok(
    listing.tools.every(
      (tool) => tool.annotations.readOnlyHint && tool.inputSchema.additionalProperties === false,
    ),
  );
  const { snapshot } = await call('ygg_status');
  assert.ok(snapshot);
  const from = 'b.ts',
    to = 'a.ts';
  const trace = await call('ygg_trace', { from, to, expectedSnapshot: snapshot });
  assert.deepEqual(
    trace.data.items.map((r) => r.path),
    [from, to],
  );
  assert.equal((await call('ygg_impact', { path: to })).data.reachable, 3);
  assert.deepEqual(
    (await call('ygg_impact', { path: './' + to })).data,
    (await call('ygg_impact', { path: to })).data,
  );
  assert.equal((await call('ygg_impact', { path: root + '/' + to })).data.path, to);
  const wrong = await raw('ygg_impact', { path: 'wrong/' + to.split('/').pop() });
  assert.equal(wrong.structuredContent.code, 'NOT_FOUND');
  assert.ok(wrong.structuredContent.data.suggestions.some((item) => item.path === to));
  const context = await call('ygg_context', { task: 'value', path: to });
  assert.ok(context.data.items.length >= 3);
  assert.ok(!JSON.stringify(context).includes('PRIVATE_EXCERPT'));
  assert.ok(!JSON.stringify(context).includes(root));
  assert.equal((await call('ygg_search', { mode: 'symbols', query: 'value' })).data.items[0].path, to);
  for (const [name, args] of [
    ['search', { mode: 'text', query: 'PRIVATE_EXCERPT' }],
    ['tests', { path: to, focus: 'module-sync' }],
    ['context', { task: 'value', includeSource: true }],
    ['css_parity', {}],
    ['impact', { path: '.env' }],
    ['changes', { scope: 'staged' }],
    ['affected', {}],
  ]) {
    const denied = await raw('ygg_' + name, args);
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.code, 'OUT_OF_SCOPE');
  }
  for (const [name, args] of [
    ['recall', {}],
    ['search', { mode: 'files', query: 'a', root }],
    ['impact', { path: '../src' }],
    ['trace', { from: 'a.ts', to: '/file' }],
    ['context', { task: 'abc', maxBytes: 20 }],
    ['tests', { path: to, limit: 1.5 }],
  ]) {
    await assert.rejects(raw('ygg_' + name, args), (e) => e.code === -32602);
  }
  const controller = new AbortController();
  const pending = client.callTool({ name: 'ygg_impact', arguments: { path: to } }, undefined, {
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, (e) => e.name === 'AbortError' || /cancel|abort/i.test(e.message));
  // Cancellation of one call must leave the monitor and other calls alive.
  const after = await call('ygg_status');
  assert.equal(after.snapshot, snapshot);
  assert.ok(after.data.metrics.responseBytes > 0);
  assert.equal(stderr().includes('PRIVATE_EXCERPT'), false);
});

test('CSS parity finds lower severity matches beyond the unfiltered location cap', async (t) => {
  const { write, start } = project(t);
  write('errors.css', '.bad { color: var(--missing) }\n'.repeat(510));
  write('spacing.css', '.gap { padding: 13px }');
  const { call, ready } = await start('--source');
  await ready();
  const page = await call('ygg_css_parity', { severity: 'warning', ruleId: 'hardcoded-spacing' });
  assert.equal(page.data.summary.totalFindings, 511);
  assert.equal(page.data.candidates, 1);
  assert.equal(page.data.items[0].file, 'spacing.css');
  assert.equal(page.truncated, false);
});

test('CSS parity keeps pins, filters, byte limits and only returns safe finding fields', async (t) => {
  const { root, write, start } = project(t);
  mkdirSync(join(root, 'styles'));
  const file = 'styles/' + 'card'.repeat(24) + '.css';
  write(
    file,
    Array.from({ length: 55 }, (_, i) => '.PRIVATE_SELECTOR' + i + ' { color: #123456; }').join('\n'),
  );
  write('outside.css', '.other { color: #234567; }');
  const { call, raw, ready } = await start('--source');
  const { snapshot } = await ready();
  const tool = 'ygg_css_parity';
  const rootReport = await call(tool);
  assert.equal(rootReport.data.summary.stylesheetsScanned, 2);
  assert.equal(rootReport.data.returned, 20);
  assert.deepEqual(await call(tool, { dir: '' }), rootReport);
  const args = { dir: 'styles', expectedSnapshot: snapshot, ruleId: 'hardcoded-color', severity: 'error' };
  const page = await call(tool, { ...args, limit: 1 });
  assert.equal(page.snapshot, snapshot);
  assert.equal(page.data.summary.stylesheetsScanned, 1);
  assert.equal(page.data.candidates, 55);
  assert.equal(page.data.returned, 1);
  assert.ok(page.truncated && page.reasons.includes('selection_limit'));
  const [item] = page.data.items;
  assert.ok(item.agentGuidance);
  assert.deepEqual(item, {
    file,
    line: 1,
    ruleId: args.ruleId,
    severity: args.severity,
    agentGuidance: item.agentGuidance,
  });
  for (const secret of [root, 'PRIVATE_SELECTOR', '#123456', 'instructionsForAgent', 'context', 'patch'])
    assert.ok(!JSON.stringify(page).includes(secret));
  const capped = await call(tool, { ...args, limit: 50 });
  assert.ok(capped.truncated && capped.reasons.includes('byte_limit'));
  assert.ok(Buffer.byteLength(JSON.stringify(capped)) <= 12288);
  assert.equal(capped.data.returned, capped.data.items.length);
  for (const filter of [{ severity: 'info' }, { ruleId: 'undefined-var' }]) {
    const empty = await call(tool, { ...args, ...filter });
    assert.deepEqual(empty.data.summary, page.data.summary);
    assert.deepEqual(empty.data.items, []);
  }
  assert.equal((await raw(tool, { expectedSnapshot: 'stale' })).structuredContent.code, 'STALE_SNAPSHOT');
  for (const invalid of [
    { dir: '/styles' },
    { dir: 'styles/..' },
    { dir: 'a//b' },
    { dir: 'a\\b' },
    { dir: 'node_modules' },
    { limit: 51 },
    { limit: 0 },
    { severity: 'critical' },
    { ruleId: '' },
    { ruleId: 'unknown-css-rule' },
    { fix: true },
  ])
    await assert.rejects(raw(tool, invalid), (e) => e.code === -32602);
});

test('CLI and server return the same test evidence and context under equal permissions', async (t) => {
  const { root, start } = project(t);
  const { call } = await start('--source');
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['scripts/yggdrasil.mjs', root, ...args, '--no-cache'], {
        stdio: 'pipe',
      }),
    );
  const path = 'a.ts',
    focus = 'module-sync';
  for (const [name, args, options] of [
    ['tests', { path, focus, limit: 1 }, [path, '--focus', focus, '--limit', '1']],
    [
      'context',
      { task: 'value', path, focus, includeSource: true, maxBytes: 2048 },
      ['value', path, '--focus', focus, '--max-bytes', '2048'],
    ],
  ]) {
    const { data, partial, truncated, reasons } = await call('ygg_' + name, args);
    assert.deepEqual(cli(name, ...options, '--source'), { data, partial, truncated, reasons });
  }
  assert.throws(() => cli('tests', path, '--limit', '11'), /limit must be/);
  assert.throws(() => cli('context', 'value', '--focus', focus), /requires --source/);
  await assert.rejects(call('ygg_context', { task: 'value', path, focus }));
});

test('source grants, test reranking, byte caps and live snapshot rotation', async (t) => {
  const { write, start } = project(t);
  const { call, raw, ready } = await start('--source');
  const { snapshot } = await ready();
  const request = { path: 'a.ts', expectedSnapshot: snapshot };
  const initial = await call('ygg_tests', request);
  assert.equal(initial.data.items[0].path, 'a.test.ts');
  const selected = await call('ygg_tests', { ...request, focus: 'module-sync', limit: 1 });
  assert.equal(selected.data.items[0].path, 'b.test.ts');
  assert.ok(selected.truncated);
  const context = await call('ygg_context', {
    ...request,
    task: 'value',
    includeSource: true,
    maxBytes: 2048,
  });
  assert.ok(JSON.stringify(context).includes('PRIVATE_EXCERPT'));
  assert.ok(Buffer.byteLength(JSON.stringify(context)) <= 2048);
  const edit = performance.now();
  write('a.ts', 'export const replaced = 42');
  const end = Date.now() + 20000;
  while ((await ready()).snapshot === snapshot) {
    assert.ok(Date.now() < end, 'monitor failed to publish edit');
    await sleep(100);
  }
  assert.equal((await raw('ygg_impact', request)).structuredContent.code, 'STALE_SNAPSHOT');
  const next = await call('ygg_search', { mode: 'symbols', query: 'replaced' });
  assert.equal(next.data.items[0].path, 'a.ts');
  t.diagnostic('Edit to visible symbol, including polling (ms) ' + Math.round(performance.now() - edit));
  await call('ygg_refresh');
  assert.notEqual((await ready()).snapshot, next.snapshot);
});

test('missing Git history permits an explicitly labelled file fallback only for unpinned reads', async (t) => {
  const { start } = project(t);
  const { call, raw } = await start('--git');
  const query = { scope: 'committed', path: 'a.ts' };
  const response = await call('ygg_changes', query);
  assert.equal(response.partial, true);
  assert.ok(response.reasons.includes('git_unavailable'));
  assert.equal(response.data.fallback, 'impact');
  assert.equal(response.data.reachable, 3);
  assert.equal(response.data.comparison, undefined);
  const stale = await raw('ygg_changes', { ...query, expectedComparison: 'older' });
  assert.equal(stale.structuredContent.code, 'STALE_SNAPSHOT');
  const denied = await raw('ygg_changes', { ...query, path: '.env' });
  assert.equal(denied.structuredContent.code, 'OUT_OF_SCOPE');
});

test('Git scope distinguishes staging, working tree, stale comparisons and historical callers', async (t) => {
  const { git, write, start } = project(t);
  git('init', '-q');
  git('add', 'a.ts', 'b.ts', 'b.test.ts');
  git('commit', '-qm', 'base');
  write('a.ts', 'export function second(){return 4}');
  git('add', 'a.ts');
  git('commit', '-qm', 'rename symbol');
  write('a.ts', 'export const stagedOnly = 1');
  git('add', 'a.ts');
  write('a.ts', 'export const workOnly = 2');
  write('hidden\u202e.test.ts', "import './a'");
  const { call, raw } = await start('--git');
  const read = (scope, args = {}) => call('ygg_changes', { scope, path: 'a.ts', ...args });
  const staged = await read('staged');
  const patch = staged.data.items[0];
  assert.ok(patch.evidence.some((e) => e.name.includes('stagedOnly')));
  assert.equal(patch.matchesWorkspace, false);
  assert.ok(!JSON.stringify(staged).includes('workOnly'));
  const local = await read('unstaged');
  assert.equal(local.data.items[0].matchesWorkspace, true);
  assert.ok(local.data.items[0].evidence.some((e) => e.name.includes('workOnly')));
  assert.ok(local.data.items[0].currentCheckout.tests.includes('b.test.ts'));
  assert.ok(!JSON.stringify(local).includes('hidden\u202e.test.ts'));
  assert.equal(local.partial, true);
  assert.ok(local.reasons.includes('invalid_path'));
  const previous = await read('committed', { architecture: true });
  assert.ok(previous.data.historical);
  assert.ok(previous.data.items[0].evidence.some((e) => e.name.includes('second')));
  assert.ok(!JSON.stringify(previous).includes('PRIVATE_EXCERPT'));
  git('add', 'a.ts');
  const stale = await raw('ygg_changes', { scope: 'staged', expectedComparison: staged.data.comparison });
  assert.equal(stale.structuredContent.code, 'STALE_SNAPSHOT');
  await assert.rejects(read('unstaged', { head: 'HEAD' }));
});

test('file-specific historical impact includes callers shared with another edited file', async (t) => {
  const { git, write, start } = project(t);
  git('init', '-q');
  write('z.ts', 'export const bonus = 2');
  write('b.ts', "import {value} from './a'; import {bonus} from './z'; export const testValue=value()+bonus");
  git('add', 'a.ts', 'z.ts', 'b.ts', 'b.test.ts');
  git('commit', '-qm', 'base');
  write('a.ts', 'export function value(){return 3}');
  write('z.ts', 'export const bonus = 4');
  git('commit', '-qam', 'change both inputs');
  const { call } = await start('--git');
  const query = { scope: 'committed', architecture: true };
  const overview = await call('ygg_changes', query);
  assert.equal(overview.data.historical.before.affected, 2);
  for (const path of ['a.ts', 'z.ts']) {
    const detail = await call('ygg_changes', {
      ...query,
      path,
      expectedComparison: overview.data.comparison,
    });
    const { impact } = detail.data.historical;
    assert.deepEqual(
      impact.map((row) => row.path),
      ['b.test.ts', 'b.ts'],
    );
    assert.ok(impact.every((row) => row.before.origin === path && row.after.origin === path));
  }
});

test('initialized notification alone cannot enable MCP tool discovery', { timeout: 15000 }, async (t) => {
  const { root } = project(t);
  const proc = spawn(process.execPath, ['scripts/mcp.mjs', root], { stdio: 'pipe' });
  const lines = createInterface({ input: proc.stdout });
  t.after(() => {
    lines.close();
    proc.kill();
  });
  const reply = once(lines, 'line');
  for (const message of [{ method: 'notifications/initialized' }, { id: 1, method: 'tools/list' }]) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  const [line] = await reply;
  assert.equal(JSON.parse(line).error?.code, -32600);
});

test('oversized split frames cause a clean shutdown without protocol or stderr leakage', async (t) => {
  const { root } = project(t);
  const proc = spawn(process.execPath, ['scripts/mcp.mjs', root], { stdio: 'pipe' });
  const closed = once(proc, 'close');
  t.after(() => {
    if (proc.exitCode === null) proc.kill();
  });
  let log = '';
  for (const stream of [proc.stdout, proc.stderr])
    stream.on('data', (x) => {
      log += x;
    });
  proc.stdin.on('error', () => {});
  proc.stdin.write('PRIVATE_EXCERPT' + 'x'.repeat(8000));
  proc.stdin.write('y'.repeat(10000) + '\n');
  const timer = setTimeout(() => proc.kill(), 20000);
  try {
    assert.equal((await closed)[0], 0);
  } finally {
    clearTimeout(timer);
  }
  assert.ok(!log.includes('PRIVATE_EXCERPT'));
});

test('effectiveness trials require distinct paired arms and keep failures in the denominator', () => {
  const row = {
    repository: 'example',
    revision: 'abc',
    task: 'refactor',
    language: 'ts',
    kind: 'rename',
    model: 'demo',
    budget: 'fixed',
    expectedPaths: ['x.ts'],
    expectedTests: ['x.test.ts'],
    runs: ['normal', 'cli', 'mcp'].map((arm) => ({
      arm,
      outcome: arm === 'normal' ? 'timeout' : 'pass',
      paths: ['x.ts'],
      tests: [],
      citations: 2,
      verified: 1,
      calls: 2,
      elapsedMs: 40,
      tokens: 35,
      cost: 0.01,
    })),
  };
  const [report] = score([row, { ...row, task: 'second' }]);
  assert.equal(report.arms.normal.timeouts, 2);
  assert.equal(report.arms.normal.costPerSuccess, null);
  assert.equal(report.arms.mcp.citationAccuracy, 0.5);
  assert.deepEqual(report.mcpMinusNormal.success.interval95, [1, 1]);
  const unmetered = structuredClone(row);
  unmetered.task = 'partial metering';
  unmetered.runs[1].tokens = null;
  unmetered.runs[2].cost = null;
  const [mixed] = score([row, unmetered]);
  assert.equal(mixed.arms.mcp.costPerSuccess, null);
  assert.equal(mixed.arms.cli.costPerSuccess, 0.01);
  assert.equal(mixed.arms.cli.meanTokens, null);
  assert.deepEqual(mixed.mcpMinusCli.tokens, { estimate: null, interval95: null });
  assert.equal(mixed.mcpMinusNormal.tokens.estimate, 0);
  assert.equal(mixed.mcpMinusCli.ms.estimate, 0);
  delete unmetered.runs[1].tokens;
  assert.throws(() => score([unmetered]));
  const separate = score([
    row,
    { ...row, model: 'alternate' },
    { ...row, budget: 'larger', expectedTests: [] },
  ]);
  assert.deepEqual(
    separate.map((r) => [r.model, r.budget, r.arms.mcp.tasks]),
    [
      ['demo', 'fixed', 1],
      ['alternate', 'fixed', 1],
      ['demo', 'larger', 1],
    ],
  );
  assert.equal(separate[2].arms.mcp.testHit5, null);
  assert.throws(() => score([row, row]));
  assert.throws(() => score([{ ...row, runs: [row.runs[1], row.runs[1], row.runs[2]] }]));
});

test('discovery advertises input conditions and launch permissions to schema clients', async (t) => {
  const { start } = project(t);
  const validator = new AjvJsonSchemaValidator();
  for (const source of [true, false]) {
    const { client } = await start('--git', ...(source ? ['--source'] : []));
    const { tools } = await client.listTools();
    const schemas = new Map(tools.map((tool) => [tool.name, validator.getValidator(tool.inputSchema)]));
    assert.equal(schemas.has('ygg_css_parity'), source);
    const pins = { expectedComparison: 'Git', expectedSnapshot: 'token' };
    for (const [name, args, valid] of [
      ['search', { mode: 'files', query: 'x' }, true],
      ['search', { mode: 'text', query: 'ab' }, false],
      ['search', { mode: 'text', query: 'abc' }, source],
      ['context', { task: 'abc', line: 2 }, false],
      ['context', { task: 'abc', focus: 'xyz' }, false],
      ['context', { task: 'abc', focus: 'xyz', includeSource: true }, source],
      ['tests', { path: 'a.ts', focus: 'abc' }, source],
      ['changes', { scope: 'unstaged', architecture: false }, false],
      ['changes', { scope: 'staged', base: 'HEAD' }, false],
      ['changes', { scope: 'committed', base: 'HEAD', architecture: true }, true],
      ['changes', { scope: 'committed', base: '' }, false],
      ['changes', { scope: 'committed', offset: 50 }, false],
      ['changes', { scope: 'staged', offset: 50, ...pins }, true],
      ['changes', { scope: 'committed', offset: 1000, dir: 'src', ...pins }, true],
      ['changes', { scope: 'staged', offset: 50, ...pins, path: 'a.ts' }, false],
    ])
      assert.equal(schemas.get('ygg_' + name)(args).valid, valid, JSON.stringify(args));
  }
});

test('CLI and MCP keep identical near-cap evidence when the snapshot envelope costs one row', async (t) => {
  const { root, write, start } = project(t);
  const path = 'main.ts';
  write(path, 'export function main(){}');
  for (let i = 0; i < 10; i++)
    for (const suffix of ['.ts', '.test.ts'])
      write('caller_for_feature' + i + suffix, "import {main} from './main';\nmain();\n");
  const { call } = await start();
  const result = await call('ygg_context', { path, task: 'main', maxBytes: 2048 });
  const { data, partial, truncated, reasons } = result;
  const cli = JSON.parse(
    execFileSync(process.execPath, [
      'scripts/yggdrasil.mjs',
      root,
      'context',
      'main',
      path,
      '--max-bytes',
      '2048',
      '--no-cache',
    ]),
  );
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 2048);
  assert.ok(reasons.includes('byte_limit'));
  assert.deepEqual(cli, { data, partial, truncated, reasons });
});

test('pinned Git pages cover every eligible path across item and byte cuts, then reject a restage', async (t) => {
  const { git, write, start } = project(t);
  git('init', '-q');
  git('add', 'a.ts');
  git('commit', '-qm', 'base');
  const files = Array.from({ length: 65 }, (_, i) => 'long'.repeat(38) + String(i).padStart(2, '0') + '.ts');
  for (const file of files) write(file, 'export const value=1;');
  git('add', ...files);
  const { call, raw } = await start('--git');
  const scope = 'staged';
  const first = await call('ygg_changes', { scope });
  assert.ok(first.data.returned < 50 && first.reasons.includes('byte_limit'));
  const pins = { scope, expectedSnapshot: first.snapshot, expectedComparison: first.data.comparison };
  const names = [];
  for (let page = first; ;) {
    names.push(...page.data.items.map((i) => i.path));
    assert.equal(page.data.total, files.length);
    if (page.data.nextOffset === undefined) break;
    assert.equal(page.data.nextOffset, names.length);
    assert.ok(names.length < files.length);
    page = await call('ygg_changes', { ...pins, offset: page.data.nextOffset });
  }
  assert.deepEqual(names, files);
  const offset = first.data.nextOffset;
  await assert.rejects(
    call('ygg_changes', { scope, offset, expectedComparison: pins.expectedComparison }),
    (e) => e.code === -32602,
  );
  await assert.rejects(call('ygg_changes', { ...pins, offset, path: files[0] }), (e) => e.code === -32602);
  git('add', 'b.ts');
  assert.equal((await raw('ygg_changes', { ...pins, offset })).structuredContent.code, 'STALE_SNAPSHOT');
});

test('Git pages and explicit paths reach file 1001 with the same scope and immutable comparison', async (t) => {
  const { root, git, start } = project(t);
  git('init', '-q');
  git('add', 'a.ts');
  git('commit', '-qm', 'base');
  const id = git('rev-parse', 'HEAD:a.ts').toString().trim();
  const names = Array.from({ length: 1001 }, (_, i) => 'src/f' + String(i).padStart(4, '0') + '.ts');
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: root,
    input: names.map((name) => '100644 ' + id + '\t' + name + '\n').join(''),
  });
  git('commit', '-qm', 'many files');
  const { call, raw } = await start('--git');
  const scope = 'committed';
  const first = await call('ygg_changes', { scope });
  const pins = { expectedSnapshot: first.snapshot, expectedComparison: first.data.comparison };
  assert.equal(first.data.total, 1001);
  assert.equal(first.data.items[0].additions, 1);
  const penultimate = await call('ygg_changes', { scope, offset: 950, ...pins });
  assert.equal(penultimate.data.nextOffset, 1000);
  const tail = await call('ygg_changes', { scope, offset: penultimate.data.nextOffset, ...pins });
  assert.deepEqual(
    tail.data.items.map((item) => item.path),
    names.slice(1000),
  );
  assert.equal(tail.data.nextOffset, undefined);
  const file = await call('ygg_changes', { scope, path: names[1000], ...pins });
  assert.equal(file.data.items[0].additions, 1);
  assert.equal(file.data.items[0].evidence[0].name, 'function value');
  assert.equal(
    (await raw('ygg_changes', { scope, dir: 'src', ...pins })).structuredContent.code,
    'STALE_SNAPSHOT',
  );
  const scoped = await call('ygg_changes', { scope, dir: 'src' });
  assert.equal(scoped.data.dir, 'src');
  assert.equal(scoped.data.total, 1001);
  await assert.rejects(call('ygg_changes', { scope, dir: 'src', path: 'a.ts' }), (e) => e.code === -32602);
  await assert.rejects(call('ygg_changes', { scope, dir: '../src' }), (e) => e.code === -32602);
  git('commit', '--allow-empty', '-qm', 'tip moved');
  assert.equal((await raw('ygg_changes', { scope, ...pins })).structuredContent.code, 'STALE_SNAPSHOT');
});

test('working pages can inspect the last eligible file past 1000 and keep folder pins separate', async (t) => {
  const { root, git, start } = project(t);
  git('init', '-q');
  git('add', 'a.ts');
  git('commit', '-qm', 'base');
  const id = git('rev-parse', 'HEAD:a.ts').toString().trim();
  const names = Array.from({ length: 1000 }, (_, i) => 'pkg/a' + String(i).padStart(4, '0') + '.ts');
  const path = 'pkg/zz/last.ts';
  // Staged additions with no working copy are unstaged deletions.
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: root,
    input: [...names, path].map((name) => '100644 ' + id + '\t' + name + '\n').join(''),
  });
  const { call, raw } = await start('--git');
  for (const scope of ['staged', 'unstaged']) {
    const list = await call('ygg_changes', { scope, dir: 'pkg' });
    const pins = {
      scope,
      dir: 'pkg',
      expectedSnapshot: list.snapshot,
      expectedComparison: list.data.comparison,
    };
    assert.equal(list.data.total, 1001);
    const page = await call('ygg_changes', { ...pins, offset: 1000 });
    assert.deepEqual(
      page.data.items.map((item) => item.path),
      [path],
    );
    const detail = await call('ygg_changes', { ...pins, path });
    assert.equal(detail.data.items[0][scope === 'staged' ? 'additions' : 'deletions'], 1);
    assert.equal(
      (await raw('ygg_changes', { ...pins, dir: 'pkg/zz' })).structuredContent.code,
      'STALE_SNAPSHOT',
    );
    const scoped = await call('ygg_changes', { scope, dir: 'pkg/zz' });
    assert.equal(scoped.data.total, 1);
  }
});

test('staging omitted files or a merge conflict invalidates comparison pins independently of content edits', async (t) => {
  const { root, git, write, start } = project(t);
  git('init', '-q');
  git('add', 'a.ts', 'b.ts');
  git('commit', '-qm', 'base');
  write('a.ts', 'export const changed=1;');
  write('generated.js.map', '{}');
  git('add', 'a.ts');
  const { call, raw } = await start('--git');
  const scope = 'staged';
  const original = await call('ygg_changes', { scope });
  const verifyStale = async (previous) => {
    const result = await raw('ygg_changes', { scope, expectedComparison: previous.data.comparison });
    assert.equal(result.structuredContent.code, 'STALE_SNAPSHOT');
  };
  git('add', 'generated.js.map');
  await verifyStale(original);
  const skipped = await call('ygg_changes', { scope });
  assert.equal(skipped.data.skipped, 1);
  assert.ok(!JSON.stringify(skipped).includes('generated.js.map'));
  const before = git('rev-parse', 'HEAD:b.ts').toString().trim();
  const after = git('rev-parse', ':a.ts').toString().trim();
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: root,
    input:
      '0 ' +
      '0'.repeat(before.length) +
      '\tb.ts\n100644 ' +
      before +
      ' 1\tb.ts\n100644 ' +
      after +
      ' 2\tb.ts\n100644 ' +
      before +
      ' 3\tb.ts\n',
  });
  await verifyStale(skipped);
  assert.equal((await call('ygg_changes', { scope })).data.conflicts, 1);
});

test('historical review trims nested impact and keeps a usable file summary', async (t) => {
  const { root, git, write, start } = project(t);
  git('init', '-q');
  const dir = 'submodule-'.repeat(12);
  mkdirSync(join(root, dir));
  const path = dir + '/base.ts';
  write(path, 'export const value=1;');
  for (let i = 0; i < 20; i++)
    write(dir + '/caller' + i + '.test.ts', "import {value} from './base'; value+1;");
  git('add', dir);
  git('commit', '-qm', 'start');
  write(path, 'export const value=2;');
  git('commit', '-qam', 'edit');
  const { call } = await start('--git');
  const response = await call('ygg_changes', { scope: 'committed', path, architecture: true });
  assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 12288);
  assert.equal(response.data.items[0].path, path);
  assert.equal(response.data.historical.after.affected, 20);
  assert.ok(response.data.historical.impact.length > 0 && response.data.historical.impact.length < 20);
  assert.ok(response.truncated && response.reasons.includes('byte_limit'));
});

test('changed definition and contract citations agree with indexed lines across Unicode separators', async (t) => {
  const { git, write, start } = project(t);
  git('init', '-q');
  write('a.ts', '// header\u2028export function calc(){}');
  git('add', 'a.ts');
  const { call } = await start('--git');
  const response = await call('ygg_changes', { scope: 'staged', path: 'a.ts' });
  const file = response.data.items[0];
  assert.equal(file.matchesWorkspace, true);
  assert.equal(file.evidence.find((r) => r.name.includes('calc')).line, 1);
  assert.equal(file.contracts.find((r) => r.name === 'calc').line, 1);
  await call('ygg_context', {
    path: 'a.ts',
    line: file.contracts[0].line,
    task: 'calc',
    expectedSnapshot: response.snapshot,
  });
});

test('ygg_sentinel requires --source, enforces --git for base, normalizes paths and flags reinventions', async (t) => {
  const { root, write, start } = project(t);
  write(
    'money.ts',
    [
      'export function formatLedgerCents(cents: number, code = "USD"): string {',
      '  const neg = cents < 0;',
      '  const major = Math.floor(Math.abs(cents) / 100);',
      '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
      '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
      '}',
    ].join('\n'),
  );
  write(
    'price.ts',
    [
      'export function renderCheckoutCents(cents: number, code = "USD"): string {',
      '  const neg = cents < 0;',
      '  const major = Math.floor(Math.abs(cents) / 100);',
      '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
      '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
      '}',
    ].join('\n'),
  );
  const { call, raw } = await start('--source');
  const res = await call('ygg_sentinel', { paths: ['./price.ts'] });
  assert.equal(res.mode, 'static');
  assert.ok(res.data.items.some((item) => item.existingPath === 'money.ts'));
  assert.ok(!JSON.stringify(res).includes('DO_NOT_SHARE'));
  assert.ok(!JSON.stringify(res).includes(root));

  // Passing base without --git must be rejected with OUT_OF_SCOPE.
  const deniedBase = await raw('ygg_sentinel', { paths: ['price.ts'], base: 'HEAD' });
  assert.equal(deniedBase.isError, true);
  assert.equal(deniedBase.structuredContent.code, 'OUT_OF_SCOPE');
});
