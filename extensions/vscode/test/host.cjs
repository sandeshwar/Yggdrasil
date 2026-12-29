'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { connect } = require('../client.cjs');

// Separate integration check for an already built installation. Nothing is installed or built here.
test(
  'stdio client uses the real MCP host for saved context, ranked tests, search and refresh',
  { timeout: 30000 },
  async (t) => {
    const installation = path.resolve(__dirname, '../../..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg vscode-'));
    const script = path.join(installation, 'scripts/mcp.mjs');
    const file = 'value.ts';
    const caller = 'value.test.ts';
    fs.writeFileSync(path.join(root, file), 'export function increment(n: number) { return n + 1; }\n');
    fs.writeFileSync(
      path.join(root, caller),
      "import { increment } from './value';\nconsole.assert(increment(0) === 1);\n",
    );
    const client = connect({ node: process.execPath, installation, root, script, source: true });
    t.after(() => {
      client.dispose();
      fs.rmSync(root, { recursive: true, force: true });
    });
    await client.initialize();
    async function status() {
      for (let i = 0; i < 120; i++) {
        const result = await client.call('ygg_status');
        if (result.data.ready) return result.snapshot;
        assert.notEqual(result.data.state, 'unavailable');
        await wait(100);
      }
      assert.fail('Host is still indexing');
    }
    const expectedSnapshot = await status();
    const common = { expectedSnapshot, path: file, focus: 'increment' };
    const context = await client.call('ygg_context', {
      ...common,
      task: 'increment',
      line: 1,
      includeSource: true,
    });
    assert.equal(context.data.items[0].path, file);
    assert.match(context.data.items[0].text, /increment/);
    const tests = await client.call('ygg_tests', common);
    assert.equal(tests.data.items[0].path, caller);
    const matches = await client.call('ygg_search', {
      expectedSnapshot,
      mode: 'symbols',
      query: 'increment',
    });
    assert.equal(matches.data.items[0].path, file);
    await client.call('ygg_refresh');
    assert.notEqual(await status(), expectedSnapshot);
    await assert.rejects(client.call('ygg_tests', common), /Evidence changed/);
  },
);
