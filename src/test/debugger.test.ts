// @vitest-environment node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { describe, it, expect, vi } from 'vitest';
import type { Debugger, Runtime } from 'node:inspector';
import { NodeDebugger } from '../main/debugger/index.js';
import { variable, script, type Project } from '../main/debugger/source.js';
import { WorkspaceIndex } from '../main/core/index.js';
import { localInspector, type DebugState, type DebugAction } from '../shared/debugger.js';

const endpoint = '/1b0b282f-9683-48a7-8d24-3182d91227f4';
const identity = { workspace: 'orders', connection: 'private1' };
const local = { project: { id: 'orders', name: 'orders', location: 'fixture' }, root: process.cwd() };
const denied = {
  ...local,
  query: async () => {
    throw new Error('No source outside the index.');
  },
};
describe('Inspector boundaries', () => {
  it('only accepts literal Node loopback URLs', async () => {
    expect(localInspector('ws://127.0.0.1:9229' + endpoint)).toBe(true);
    const target = new NodeDebugger(() => {});
    for (const url of [
      'wss://127.0.0.1:9229' + endpoint,
      'ws://localhost:9229' + endpoint,
      'ws://127.0.0.1:99999' + endpoint,
      'ws://127.0.0.1:80' + endpoint,
      'ws://127.0.0.1:9229@some.host' + endpoint,
      'ws://127.0.0.1:9229' + endpoint + '?file=abc',
      'ws://127.0.0.1:9229' + endpoint + '\n',
      'ws://127.0.0.1:9229/json/list',
      'ws://0.0.0.0:9229' + endpoint,
    ]) {
      expect(localInspector(url)).toBe(false);
      await expect(target.request(denied, { ...identity, kind: 'attach', url })).rejects.toThrow(
        'inspector URL',
      );
    }
    await expect(target.request(denied, { ...identity, workspace: 'stale', kind: 'pause' })).rejects.toThrow(
      'Invalid',
    );
  });
  it('never follows handshake redirects, drops state and allows retries', async () => {
    let count = 0;
    const server = createServer((_, res) => {
      count++;
      res.writeHead(302, { Location: endpoint });
      res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'ws://127.0.0.1:' + (server.address() as { port: number }).port + endpoint;
    const states: DebugState[] = [];
    const target = new NodeDebugger((state) => states.push(state));
    try {
      for (let i = 0; i < 2; i++)
        await expect(target.request(denied, { ...identity, kind: 'attach', url })).rejects.toThrow('attach');
      expect(count).toBe(2);
      expect(states.map((state) => state.status)).toEqual([
        'connecting',
        'disconnected',
        'connecting',
        'disconnected',
      ]);
    } finally {
      target.close();
      server.close();
    }
  });
  it('ignores synthetic, offset and out-of-project scripts', () => {
    const root = local.root;
    const data = {
      startLine: 0,
      startColumn: 0,
      url: pathToFileURL(join(root, 'src', 'cart.js')).href,
      hash: 'a'.repeat(64),
    } as Debugger.ScriptParsedEventDataType;
    expect(script(root, data)?.path).toBe('src/cart.js');
    for (const patch of [
      { hasSourceURL: true },
      { isLiveEdit: true },
      { startLine: 2 },
      { url: 'node:vm' },
      { url: pathToFileURL(join(root, '../other.js')).href },
      { url: data.url + '?x' },
      { hash: '' },
    ]) {
      expect(script(root, { ...data, ...patch })).toBeUndefined();
    }
  });
  it('shows bounded previews without object contents, getters or common credentials', () => {
    const property = (name: string, value: Runtime.RemoteObject) =>
      ({ name, value }) as Runtime.PropertyDescriptor;
    const secret = { type: 'string', value: 'private value' } as Runtime.RemoteObject;
    expect(variable('local', property('API_KEY', secret))?.value).toBe('[masked]');
    expect(variable('local', { ...property('read', secret), get: { type: 'function' } })).toBeUndefined();
    expect(
      variable('local', property('user', { type: 'object', objectId: 'private', description: 'private' }))
        ?.value,
    ).toBe('[Object]');
    expect(
      variable('local', property('s', { type: 'string', value: 'a'.repeat(8000) }))?.value.length,
    ).toBeLessThan(130);
  });
});

it.each(['', '\uFEFF'])(
  'attaches to Node, steps, checks source and revalidates locals with UTF-8 prefix %j',
  { timeout: 30000 },
  async (prefix) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'debug-workspace-')));
    const file = 'order sample.cjs';
    const src = [
      'function price(count, token) {',
      '  const total = count * 4;',
      '  const output = total + 1;',
      '  return output;',
      '}',
      'function checkout() {',
      '  return price(3, "private sentinel");',
      '}',
      'checkout();',
      'setInterval(checkout, 150);',
    ].join('\n');
    writeFileSync(join(root, file), prefix + src);
    const index = new WorkspaceIndex(root, ':memory:');
    const project: Project = {
      ...local,
      root,
      query: async (q) => {
        const { path, start, count } = q as { path: string; start: number; count: number };
        return index.source(path, start, count);
      },
    };
    const proc = spawn(process.execPath, ['--inspect-brk=127.0.0.1:0', join(root, file)], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    let state: DebugState;
    const target = new NodeDebugger((snapshot) => {
      state = snapshot;
    });
    const command = (action: DebugAction) => target.request(project, { ...identity, ...action });
    const pausedAt = async (line: number) => {
      await vi.waitFor(() => expect(state.pause?.frames[0]?.line).toBe(line), {
        timeout: 4500,
        interval: 25,
      });
      return state.pause!.id;
    };
    try {
      index.refresh();
      await vi.waitFor(() => expect(stderr).toMatch(/ws:\/\//), { timeout: 5000 });
      const url = stderr.match(/ws:\/\/[^\s]+/)![0];
      await command({ kind: 'attach', url });
      expect(state!.status).toBe('attached');
      await expect(command({ kind: 'attach', url })).rejects.toThrow('Disconnect');
      await expect(command({ kind: 'add', path: '../evil.js', line: 1 })).rejects.toThrow();
      await expect(command({ kind: 'add', path: 'missing.cjs', line: 1 })).rejects.toThrow();
      await expect(command({ kind: 'add', path: file, line: 100 })).rejects.toThrow();
      await expect(command({ kind: 'Runtime.evaluate' } as unknown as DebugAction)).rejects.toThrow(
        'Invalid',
      );
      await expect(
        target.request(project, { ...identity, kind: 'pause', connection: 'other' }),
      ).rejects.toThrow('Reconnect');
      await command({ kind: 'add', path: file, line: 3 });
      await command({ kind: 'start' });
      const initial = await pausedAt(9);
      await command({ kind: 'stepInto', stop: initial });
      const caller = await pausedAt(7);
      await command({ kind: 'resume', stop: caller });
      const stop = await pausedAt(3);
      expect(state!.pause?.frames[0]).toMatchObject({ name: 'price', path: file, depth: 0 });
      expect(state!.pause?.frames[1]?.name).toBe('checkout');
      expect(state!.breakpoints[0].bound).toBe(3);
      expect(state!.pause!.locals).toBeUndefined();
      await expect(command({ kind: 'resume', stop: initial })).rejects.toThrow('another stop');
      await command({ kind: 'locals', stop, index: 0 });
      expect(state!.pause!.locals?.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'count', value: '3' }),
          expect.objectContaining({ name: 'token', value: '[masked]' }),
          expect.objectContaining({ name: 'total', value: '12' }),
        ]),
      );
      expect(JSON.stringify(state!)).not.toContain('private sentinel');
      expect(JSON.stringify(state!)).not.toContain(root);
      await command({ kind: 'hide', stop });
      expect(state!.pause!.locals).toBeUndefined();
      expect(state!.pause!.frames[0].hash).toBe(createHash('sha256').update(src).digest('hex'));
      if (prefix) {
        // Even a change invisible in the decoded index must fail Node's byte check.
        writeFileSync(join(root, file), src);
        index.refresh();
        await expect(command({ kind: 'locals', stop, index: 0 })).rejects.toThrow(/no longer matches/);
      }
      writeFileSync(join(root, file), prefix + src.replace('const output = total + 1;', 'return 999;'));
      index.refresh();
      await expect(command({ kind: 'locals', stop, index: 0 })).rejects.toThrow(/no longer matches/);
      expect(state!.pause!.locals).toBeUndefined();
      expect(state!.pause!.id).toBe(stop);
      writeFileSync(join(root, file), prefix + src);
      index.refresh();
      await command({ kind: 'locals', stop, index: 0 });
      expect(state!.pause!.locals!.entries).toContainEqual(
        expect.objectContaining({ name: 'total', value: '12' }),
      );
      await command({ kind: 'stepOver', stop });
      const after = await pausedAt(4);
      expect(state!.pause?.locals).toBeUndefined();
      await command({ kind: 'remove', path: file, line: 3 });
      expect(state!.breakpoints).toHaveLength(0);
      await command({ kind: 'stepOut', stop: after });
      await vi.waitFor(() => expect((state.pause?.id ?? 0) > after).toBe(true), { timeout: 4000 });
      await command({ kind: 'resume', stop: state!.pause!.id });
      await vi.waitFor(() => expect(state.status).toBe('attached'), { timeout: 4000 });
      await command({ kind: 'pause' });
      await vi.waitFor(() => expect(state.status).toBe('paused'), { timeout: 4000 });
      await command({ kind: 'add', path: file, line: 3 });
      writeFileSync(join(root, file), prefix + src.replace('4', '5'));
      index.refresh();
      const previous = state!.pause!.id;
      await command({ kind: 'resume', stop: previous });
      await vi.waitFor(() => expect((state.pause?.id ?? 0) > previous).toBe(true), { timeout: 4000 });
      expect(state!.pause!.frames).toEqual([]);
      await command({ kind: 'detach' });
      expect(state!.status).toBe('disconnected');
      expect(state!.stops).toHaveLength(0);
    } finally {
      target.close();
      index.close();
      if (proc.exitCode === null && proc.signalCode === null) {
        const exit = once(proc, 'exit');
        proc.kill();
        await exit;
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
);
