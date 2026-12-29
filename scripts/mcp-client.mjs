// Real SDK client for integration checks and offline timing trials.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
export async function connect(root, flags = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./mcp.mjs', import.meta.url)), root, ...flags],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'yggdrasil-evaluation', version: '1.0.0' });
  let errors = '';
  transport.stderr?.on('data', (d) => {
    errors = (errors + d).slice(-2048);
  });
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const result = await raw(name, args);
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent;
  };
  async function ready(timeout = 60000) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      const status = await call('ygg_status');
      if (status.data.ready) return status;
      if (status.data.state === 'unavailable') throw new Error('Workspace unavailable');
      await sleep(50);
    }
    throw new Error('Index load timeout');
  }
  try {
    await client.connect(transport);
    return { client, ready, raw, call, close: () => client.close(), stderr: () => errors };
  } catch (e) {
    await client.close();
    throw e;
  }
}
