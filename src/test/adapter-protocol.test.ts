// @vitest-environment node
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { NodeDebugger } from '../main/debugger/index.js';
import { stack } from '../main/debugger/adapterSource.js';
import { verifiedVersion, type Project } from '../main/debugger/source.js';
import { WorkspaceIndex } from '../main/core/index.js';
import type { DebugAction, DebugState } from '../shared/debugger.js';

vi.mock('node:net', () => ({ createConnection: vi.fn() }));

const project = { id: 'orders', name: 'Orders', location: 'fixture' };
const attach = { kind: 'adapter', adapter: 'go', port: 2345 } as const;

// Feed a complete read to the real DAP decoder without opening a listener.
function fixture(handle: (command: string, response: (body: object) => object) => object[]) {
  const socket = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    write(data: string) {
      const { command, seq } = JSON.parse(data.split('\r\n\r\n')[1]);
      const packets = handle(command, (body) => ({
        type: 'response',
        request_seq: seq,
        command,
        success: true,
        body,
      }));
      queueMicrotask(() =>
        socket.emit(
          'data',
          Buffer.concat(
            packets.map((packet) => {
              const text = JSON.stringify(packet);
              return Buffer.from('Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text);
            }),
          ),
        ),
      );
    },
  });
  vi.mocked(createConnection).mockReturnValue(socket as unknown as ReturnType<typeof createConnection>);
  const states: DebugState[] = [];
  const target = new NodeDebugger((s) => states.push(s));
  const source: Project = { project, root: process.cwd(), query: async () => ['line'] };
  return {
    run: (action: DebugAction) =>
      target.request(source, { workspace: project.id, connection: 'test', ...action }),
    last: () => states[states.length - 1],
    close: () => target.close(),
  };
}

it('orders removal of an old breakpoint before replacement with the same adapter ID', async () => {
  let first = true;
  const { run, last, close } = fixture((command, reply) => {
    if (command === 'attach') return [reply({}), { type: 'event', event: 'initialized' }];
    if (command !== 'setBreakpoints') return [reply({})];
    const row = { id: 4, verified: true, line: 1 };
    if (first) {
      first = false;
      return [reply({ breakpoints: [row] })];
    }
    return [
      { type: 'event', event: 'breakpoint', body: { reason: 'removed', breakpoint: row } },
      reply({ breakpoints: [row, { id: 5, verified: false }] }),
      {
        type: 'event',
        event: 'breakpoint',
        body: { reason: 'changed', breakpoint: { id: 5, verified: true, line: 3 } },
      },
    ];
  });
  try {
    await run(attach);
    await run({ kind: 'add', path: 'price.go', line: 1 });
    await run({ kind: 'add', path: 'price.go', line: 2 });
    expect(last().breakpoints.map((p) => p.bound)).toEqual([1, 3]);
  } finally {
    close();
  }
});

it('rejects attach if termination accompanies the last reply and permits retry', async () => {
  let fail = true;
  const { run, last, close } = fixture((command, reply) => {
    if (command !== 'attach') return [reply({})];
    const events = [reply({}), { type: 'event', event: 'initialized' }];
    if (fail) events.push({ type: 'event', event: 'terminated' });
    return events;
  });
  try {
    await expect(run(attach)).rejects.toThrow();
    expect(last().status).toBe('disconnected');
    fail = false;
    await run(attach);
    expect(last().status).toBe('attached');
  } finally {
    close();
  }
});

it('verifies DAP SHA256 against original bytes and preserves the text version for navigation', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dap-source-')));
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    const text = 'package main\n';
    const bytes = '\uFEFF' + text;
    const hash = (s: string) => createHash('sha256').update(s).digest('hex');
    const path = join(root, 'price.go');
    writeFileSync(path, bytes);
    index.refresh();
    const source: Project = {
      project,
      root,
      query: async (q) => {
        const { type, path, start, count } = q as {
          type: string;
          path: string;
          start: number;
          count: number;
        };
        if (type === 'detail') return index.detail(path);
        if (type === 'source') return index.source(path, start, count);
        if (type === 'fileVersion') return hash(index.readSource(path));
        throw new Error('Unexpected query');
      },
    };
    const stackFrames = [hash(bytes), hash(text)].map((checksum) => ({
      source: { path, checksums: [{ algorithm: 'SHA256', checksum }] },
      line: 1,
    }));
    const read = () =>
      stack(source, 'go', { stackFrames: [{ source: { path }, line: 1 }, ...stackFrames] }, () => true);
    expect(await read()).toMatchObject({
      hidden: 1,
      frames: [
        { depth: 0, hash: hash(text) },
        { depth: 1, hash: hash(text) },
      ],
    });
    const script = { path: 'price.go', hash: hash(bytes) };
    expect(verifiedVersion(source, script)).toBe(hash(text));
    writeFileSync(path, text);
    expect(await read()).toMatchObject({ hidden: 3, frames: [] });
    index.refresh();
    expect(verifiedVersion(source, script)).toBeUndefined();
    expect(await read()).toMatchObject({ hidden: 1, frames: [{ depth: 0 }, { depth: 2 }] });
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('retires previous stops before processing a new stop in the same read as a continue response', async () => {
  let resumed = false;
  const stop = (allThreadsStopped: boolean) => ({
    type: 'event',
    event: 'stopped',
    body: { threadId: 22, allThreadsStopped },
  });
  const { run, last, close } = fixture((command, reply) => {
    if (command === 'attach') return [reply({}), { type: 'event', event: 'initialized' }, stop(true)];
    if (command === 'threads')
      return [
        reply({
          threads: [
            { id: 11, name: 'worker' },
            { id: 22, name: 'main' },
          ],
        }),
      ];
    if (command === 'stackTrace') return [reply({ stackFrames: [] })];
    if (command === 'continue') {
      if (resumed) return [reply({ allThreadsContinued: false })];
      resumed = true;
      return [reply({}), stop(false)];
    }
    return [reply({})];
  });
  try {
    await run(attach);
    await vi.waitFor(() => expect(last().pause?.id).toBe(1));
    await run({ kind: 'resume', stop: 1 });
    await vi.waitFor(() => expect(last().pause?.id).toBe(2));
    await run({ kind: 'resume', stop: 2 });
    expect(last().status).toBe('attached');
  } finally {
    close();
  }
});
