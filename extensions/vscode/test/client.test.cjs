'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { connect } = require('../client.cjs');

const policy = {
  node: '/trusted/node',
  installation: '/trusted/app',
  script: '/trusted/app/scripts/mcp.mjs',
  root: '/workspace/idea $(echo bad)',
};
const ready = {
  schemaVersion: 1,
  mode: 'status',
  snapshot: 'abc',
  partial: false,
  truncated: false,
  reasons: [],
  data: { ready: true },
};

async function transport(t, options = {}) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const frames = [];
  child.stdin.on('data', (chunk) => frames.push(JSON.parse(chunk)));
  let spawn;
  const client = connect({ ...policy, ...options }, (...args) => {
    spawn = args;
    return child;
  });
  t.after(() => client.dispose());
  const send = (object) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...object }) + '\n');
  const reply = (result) => send({ id: frames.at(-1).id, result });
  const init = client.initialize();
  assert.equal(frames[0].method, 'initialize');
  send({ method: 'notifications/message', params: { data: 'never display' } });
  reply({
    serverInfo: { name: 'yggdrasil' },
    protocolVersion: frames[0].params.protocolVersion,
    capabilities: { tools: {} },
  });
  await init;
  assert.equal(frames[1].method, 'notifications/initialized');
  return { client, spawn, child, reply, send, frames };
}

test('stdio uses fixed argv without a shell, pinning mode and reading structured content through split UTF-8 frames', async (t) => {
  const { client, spawn, child, frames, reply } = await transport(t);
  const [exe, args, opts] = spawn;
  assert.equal(exe, policy.node);
  assert.deepEqual(args, [policy.script, policy.root]);
  assert.equal(opts.shell, false);
  assert.equal(opts.cwd, policy.installation);
  assert.equal(opts.env.NODE_OPTIONS, undefined);
  const status = client.call('ygg_status');
  assert.deepEqual(frames.at(-1).params, { name: 'ygg_status', arguments: {} });
  const body = Buffer.from(
    JSON.stringify({
      jsonrpc: '2.0',
      id: frames.at(-1).id,
      result: {
        content: [{ type: 'text', text: '🚫' }],
        structuredContent: ready,
      },
    }) + '\n',
  );
  const offset = body.indexOf('🚫') + 2;
  child.stdout.write(body.subarray(0, offset));
  child.stdout.write(body.subarray(offset));
  assert.deepEqual(await status, ready);
  const read = client.call('ygg_tests', { path: 'a.ts', expectedSnapshot: 'abc' });
  reply({ structuredContent: { ...ready, mode: 'static', snapshot: 'different', data: { items: [] } } });
  await assert.rejects(read, /Evidence changed/);
  const changed = client.call('ygg_tests', { path: 'a.ts', expectedSnapshot: 'abc' });
  reply({
    isError: true,
    structuredContent: { code: 'STALE_SNAPSHOT' },
    content: [{ text: 'fixture secret' }],
  });
  await assert.rejects(changed, /Evidence changed/);
  assert.deepEqual((await transport(t, { source: true, git: true })).spawn[1], [
    policy.script,
    policy.root,
    '--source',
    '--git',
  ]);
});

test('unknown schemas, text fallback alone, mismatched modes and malformed status never provide evidence', async (t) => {
  const { client, reply } = await transport(t);
  for (const payload of [
    undefined,
    { ...ready, schemaVersion: 2 },
    { ...ready, mode: 'static' },
    { ...ready, data: { ready: 'yes' } },
    { ...ready, snapshot: '' },
  ]) {
    const call = client.call('ygg_status');
    reply({ structuredContent: payload, content: [{ text: 'fixture secret' }] });
    await assert.rejects(call, /unavailable/);
  }
});

test('unexpected IDs, oversized replies, invalid JSON and EOF close the client with no diagnostic leakage', async (t) => {
  for (const fault of [
    ({ send }) => send({ id: 99, result: { structuredContent: ready } }),
    ({ child }) => child.stdout.write('a'.repeat(65537)),
    ({ child }) => child.stdout.write('fixture secret\n'),
    ({ child }) => child.stdout.end(),
  ]) {
    const server = await transport(t);
    const call = server.client.call('ygg_status');
    fault(server);
    await assert.rejects(call, (error) => !error.message.includes('fixture secret'));
    assert.equal(server.client.closed, true);
    assert.equal(server.child.stdin.writableEnded, true);
  }
});

test('the host environment drops relative and workspace PATH entries', async (t) => {
  const path = require('node:path');
  const fs = require('node:fs');
  const root = fs.realpathSync.native(__dirname);
  const trusted = path.dirname(root);
  const original = process.env.PATH;
  try {
    process.env.PATH = [root, '.', 'bin', trusted].join(path.delimiter);
    const { spawn } = await transport(t, { root });
    assert.equal(spawn[2].env.PATH, trusted);
  } finally {
    process.env.PATH = original;
  }
});

test('a timed-out read retires only its own reply and leaves the index usable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client, frames, send, reply } = await transport(t);
  const slow = client.call('ygg_tests', { path: 'a.ts', expectedSnapshot: ready.snapshot });
  const { id } = frames.at(-1);
  t.mock.timers.tick(5000);
  await assert.rejects(slow, /index is busy/);
  assert.equal(client.closed, false);
  assert.equal(frames.at(-1).method, 'notifications/cancelled');
  assert.equal(frames.at(-1).params.requestId, id);
  const status = client.call('ygg_status');
  send({ id, result: { isError: true, structuredContent: { code: 'BUSY' } } });
  reply({ structuredContent: ready });
  assert.deepEqual(await status, ready);
  const read = client.call('ygg_tests', { path: 'a.ts', expectedSnapshot: ready.snapshot });
  const result = { ...ready, mode: 'static', data: { path: 'a.ts', items: [] } };
  reply({ structuredContent: result });
  assert.deepEqual(await read, result);
  assert.equal(client.closed, false);
  // A duplicate is still an unexpected message.
  send({ id, result: { structuredContent: result } });
  assert.equal(client.closed, true);
});

test('a timeout on the independent status channel still closes the transport', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { client } = await transport(t);
  const status = client.call('ygg_status');
  t.mock.timers.tick(5000);
  await assert.rejects(status, /unavailable/);
  assert.equal(client.closed, true);
});

test('a matching JSON-RPC invalid parameters error rejects just that request', async (t) => {
  const { client, frames, send, reply } = await transport(t);
  const read = client.call('ygg_context', { task: '' });
  send({ id: frames.at(-1).id, error: { code: -32602, message: 'PRIVATE DIAGNOSTIC' } });
  await assert.rejects(read, (error) => !error.message.includes('PRIVATE'));
  assert.equal(client.closed, false);
  const next = client.call('ygg_status');
  reply({ structuredContent: ready });
  assert.deepEqual(await next, ready);
});

test('a successful result must include the requested file or search mode', async (t) => {
  const { client, reply } = await transport(t);
  for (const [tool, args] of [
    ['ygg_context', { path: 'a.ts' }],
    ['ygg_tests', { path: 'a.ts' }],
    ['ygg_search', { mode: 'files' }],
  ]) {
    const read = client.call(tool, args);
    reply({ structuredContent: { ...ready, mode: 'static', data: { items: [{ path: 'unrelated.ts' }] } } });
    await assert.rejects(read, /Evidence changed/);
  }
});

test(
  'resolving a PATH alias cannot introduce an extra search directory',
  { skip: process.platform === 'win32' },
  async (t) => {
    const fs = require('node:fs');
    const path = require('node:path');
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ygg-path-')));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const entry = path.join(tmp, 'alias');
    const actual = path.join(tmp, 'dir:relative');
    fs.mkdirSync(actual);
    fs.symlinkSync(actual, entry);
    const original = process.env.PATH;
    try {
      process.env.PATH = [entry, tmp].join(path.delimiter);
      const { spawn } = await transport(t);
      assert.equal(spawn[2].env.PATH, tmp);
    } finally {
      process.env.PATH = original;
    }
  },
);
