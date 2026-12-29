// @vitest-environment node
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer, type Socket, type AddressInfo } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NodeDebugger } from '../main/debugger/index.js';
import { WorkspaceIndex } from '../main/core/index.js';
import type { Project } from '../main/debugger/source.js';
import type { DebugAction, DebugState } from '../shared/debugger.js';

const identity = { workspace: 'orders', connection: 'tester' };
const app = { id: 'orders', name: 'Orders', location: 'fixture' };
const python = process.env.YGGDRASIL_TEST_PYTHON;
if (python)
  it(
    'attaches through debugpy to an isolated Python process, stops on the requested line and steps',
    { timeout: 30000 },
    async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ygg-dap-')));
      const path = 'price sample.py';
      writeFileSync(
        join(root, path),
        [
          'import debugpy',
          "print(debugpy.listen(('127.0.0.1',0))[1], flush=True)",
          'debugpy.wait_for_client()',
          'def price(items):',
          '    cost = items * 3',
          '    return cost',
          'print(price(4), flush=True)',
        ].join('\n'),
      );
      const index = new WorkspaceIndex(root, ':memory:');
      const project: Project = {
        root,
        project: app,
        query: async (q) => {
          const { type, path, start, count } = q as {
            type: string;
            path: string;
            start: number;
            count: number;
          };
          if (type === 'detail') return index.detail(path);
          if (type === 'source') return index.source(path, start, count);
          throw new Error('Unsupported query');
        },
      };
      const child = spawn(python, ['-Xfrozen_modules=off', join(root, path)], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '',
        error = '';
      child.stdout.on('data', (chunk) => {
        output += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        error += String(chunk);
      });
      let state: DebugState;
      const debuggerSession = new NodeDebugger((next) => {
        state = next;
      });
      const run = (action: DebugAction) => debuggerSession.request(project, { ...identity, ...action });
      try {
        index.refresh();
        await vi.waitFor(() => expect(output, error).toMatch(/^\d+\s/), { timeout: 12000 });
        await run({
          kind: 'adapter',
          adapter: 'python',
          port: Number(output.trim()),
          breakpoint: { path, line: 5 },
        });
        await vi.waitFor(() => expect(state.pause?.frames[0]).toMatchObject({ line: 5, path }), {
          timeout: 6000,
        });
        expect(state!.breakpoints[0].bound).toBe(5);
        await run({ kind: 'stepOver', stop: state!.pause!.id });
        await vi.waitFor(() => expect(state.pause?.frames[0]).toMatchObject({ line: 6, path }), {
          timeout: 4500,
        });
        await run({ kind: 'remove', line: 5, path });
        await run({ kind: 'resume', stop: state!.pause!.id });
        await vi.waitFor(() => expect(output.trim().split(/\s+/)[1]).toBe('12'), { timeout: 3000 });
      } finally {
        debuggerSession.close();
        if (child.pid && child.exitCode === null && !child.signalCode) {
          const exited = once(child, 'exit');
          child.kill();
          await exited;
        }
        index.close();
        rmSync(root, { force: true, recursive: true, maxRetries: 3 });
      }
    },
  );

type Packet = { seq: number; command: string; arguments: Record<string, unknown> };
let projectRoot: string;
const content = Array(20).fill('source').join('\n');
const hash = createHash('sha256').update(content).digest('hex');
beforeAll(() => {
  projectRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'ygg-adapter-')));
  writeFileSync(join(projectRoot, 'price.go'), content);
});
afterAll(() => rmSync(projectRoot, { recursive: true, force: true }));
function setup() {
  const states: DebugState[] = [];
  const target = new NodeDebugger((state) => states.push(state));
  const query = vi.fn<Project['query']>(async (q) => {
    const { type, path, start } = q as { type: string; path: string; start: number };
    if (!path.match(/^price[.](go|py|rs|java)$/)) throw new Error('Missing file');
    if (type === 'detail')
      return { path, language: 'Go', lines: 20, bytes: 200, imports: [], dependents: [], symbols: [] };
    if (type === 'source') return start <= 20 ? ['source'] : [];
    if (type === 'fileVersion') return hash;
    throw new Error('Unexpected query');
  });
  const project: Project = { root: projectRoot, project: app, query };
  const run = (action: DebugAction) => target.request(project, { ...identity, ...action });
  return { run, target, query, states, last: () => states[states.length - 1] };
}
function encode(body: object) {
  const message = JSON.stringify({ seq: 100, ...body });
  return Buffer.from('Content-Length: ' + Buffer.byteLength(message) + '\r\n\r\n' + message);
}
function reply(p: Packet, body: object = {}) {
  return encode({ type: 'response', request_seq: p.seq, command: p.command, success: true, body });
}
function event(name: string, body: object = {}) {
  return encode({ type: 'event', event: name, body });
}
const stopped = event('stopped', { reason: 'breakpoint', threadId: 22, allThreadsStopped: true });
async function fixture(handle?: (port: Socket, p: Packet) => void) {
  const context = setup();
  const commands: Packet[] = [];
  let peer: Socket;
  const server = createServer((socket) => {
    peer = socket;
    socket.on('error', () => {});
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const pos = buffer.indexOf('\r\n\r\n');
        if (pos < 0) return;
        const len = Number(buffer.toString('ascii', 0, pos).split(':')[1]);
        const end = pos + 4 + len;
        if (end > buffer.length) return;
        const packet = JSON.parse(buffer.toString('utf8', pos + 4, end)) as Packet;
        commands.push(packet);
        buffer = buffer.subarray(end);
        if (handle) {
          handle(socket, packet);
          continue;
        }
        const { command, arguments: args } = packet;
        if (command === 'initialize') {
          const greeting = reply(packet, { supportsConfigurationDoneRequest: true });
          socket.write(greeting.subarray(0, 3));
          setTimeout(() => socket.write(greeting.subarray(3)), 3);
        } else if (command === 'attach') {
          socket.write(Buffer.concat([reply(packet), event('initialized')]));
        } else if (command === 'setBreakpoints') {
          const rows = args.breakpoints as { line: number }[];
          socket.write(
            reply(packet, {
              breakpoints: rows.map(({ line }) => ({ id: 100 + line, line, verified: line !== 10 })),
            }),
          );
        } else if (command === 'threads') {
          socket.write(
            reply(packet, {
              threads: [
                { id: 11, name: 'Worker' },
                { id: 22, name: 'Débogage 🟠' },
              ],
            }),
          );
        } else if (command === 'stackTrace') {
          const source = { path: join(projectRoot, 'price.go') };
          const frame = { id: 100, name: args.threadId === 22 ? 'total' : 'tax', source, line: 4, column: 3 };
          socket.write(
            reply(packet, {
              stackFrames: [
                { ...frame, source: { ...source, checksums: [{ algorithm: 'SHA256', checksum: hash }] } },
                { ...frame, source: { path: join(projectRoot, '..', 'external.go') }, name: 'sensitive' },
                { ...frame, source: { path: 'price.go' } },
                { ...frame, source: { path: join(projectRoot, 'missing.go') } },
                { ...frame, source: { ...source, sourceReference: 42 } },
                {
                  ...frame,
                  source: { ...source, checksums: [{ algorithm: 'SHA256', checksum: 'a'.repeat(64) }] },
                },
                { ...frame, line: 21 },
                { ...frame, source: { path: join(projectRoot, 'other.py') } },
                { ...frame, line: 12, name: 'handler' },
              ],
              totalFrames: 11,
            }),
          );
        } else if (command === 'pause') socket.write(Buffer.concat([reply(packet), stopped]));
        else if (command === 'stepIn')
          socket.write(Buffer.concat([event('continued'), stopped, reply(packet)]));
        else if (command !== 'disconnect') socket.write(reply(packet));
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const close = () => {
    context.target.close();
    peer?.destroy();
    server.close();
  };
  return { ...context, commands, port, close, send: (data: Buffer) => peer.write(data) };
}
it.each([
  ['java', 'java', { hostName: '127.0.0.1', port: 5055 }],
  ['rust', 'lldb-dap', { 'gdb-remote-hostname': '127.0.0.1', 'gdb-remote-port': 5055 }],
  ['go', 'go', { host: '127.0.0.1', mode: 'remote' }],
  ['python', 'debugpy', { subProcess: false, justMyCode: true }],
] as const)('restricts the %s profile to trusted local attach settings', async (adapter, type, options) => {
  const { run, port, last, commands, close } = await fixture();
  try {
    const request = {
      kind: 'adapter' as const,
      adapter,
      port,
      ...(adapter === 'java' || adapter === 'rust' ? { targetPort: 5055 } : {}),
      launch: 'forbidden',
      host: 'elsewhere',
      processId: 42,
    };
    await run(request);
    expect(last()).toMatchObject({ status: 'attached', adapter });
    expect(commands.map((p) => p.command)).toEqual(['initialize', 'attach', 'configurationDone']);
    expect(commands[1].arguments).toEqual({
      name: 'Yggdrasil',
      request: 'attach',
      type,
      ...options,
      ...(adapter === 'python' ? { connect: { host: '127.0.0.1', port } } : {}),
      ...(adapter === 'go' ? { port } : {}),
    });
    await expect(run(request)).rejects.toThrow(/Disconnect/);
    await run({ kind: 'detach' });
    await vi.waitFor(() =>
      expect(commands[3]).toMatchObject({ command: 'disconnect', arguments: { terminateDebuggee: false } }),
    );
    expect(last()).toMatchObject({ status: 'disconnected', stops: [], breakpoints: [] });
  } finally {
    close();
  }
});
it(
  'controls paused threads without crossing index boundaries or exposing adapter object IDs',
  { timeout: 15000 },
  async () => {
    const { run, port, last, close, commands, query, states, send } = await fixture();
    const path = 'price.go';
    try {
      await run({ kind: 'adapter', adapter: 'go', port, breakpoint: { path, line: 10 } });
      expect(commands.map((p) => p.command)).toEqual([
        'initialize',
        'attach',
        'setBreakpoints',
        'configurationDone',
      ]);
      expect(last().breakpoints).toEqual([{ path, line: 10, bound: undefined }]);
      send(event('breakpoint', { reason: 'changed', breakpoint: { id: 110, line: 11, verified: true } }));
      await vi.waitFor(() => expect(last().breakpoints[0]?.bound).toBe(11));
      await run({ kind: 'add', path, line: 8 });
      expect(commands[4].arguments).toMatchObject({
        source: { path: join(projectRoot, path) },
        breakpoints: [{ line: 10 }, { line: 8 }],
      });
      await run({ kind: 'remove', path, line: 10 });
      expect(commands[5].arguments.breakpoints).toEqual([{ line: 8 }]);
      await run({ kind: 'pause' });
      await vi.waitFor(() => expect(last().pause?.frames).toHaveLength(2), { timeout: 3000 });
      expect(last().pause).toMatchObject({
        frames: [
          { name: 'total', line: 4, path, depth: 0 },
          { name: 'handler', line: 12, path, depth: 8 },
        ],
        hidden: 9,
        threads: { selected: 1, names: ['Worker', 'Débogage 🟠'], allStopped: true },
      });
      expect(JSON.stringify(states)).not.toMatch(/sensitive|sourceReference|external[.]go|threadId/);
      expect(JSON.stringify(query.mock.calls)).not.toContain('external.go');
      const stop = last().pause!.id;
      await run({ kind: 'thread', index: 0, stop });
      expect(last().pause?.frames[0]).toMatchObject({ name: 'tax' });
      expect(last().stops).toHaveLength(1);
      const count = commands.length;
      for (const invalid of [
        { kind: 'thread', index: 3, stop },
        { kind: 'start' },
        { kind: 'locals', stop, index: 0 },
        { kind: 'resume', stop: 0 },
        { kind: 'add', path: '../other.go', line: 4 },
        { kind: 'add', path: 'price.py', line: 4 },
        { kind: 'add', path, line: 23 },
        { kind: 'evaluate' },
        { kind: 'launch' },
        { kind: 'runInTerminal' },
      ])
        await expect(run(invalid as DebugAction)).rejects.toThrow();
      expect(commands).toHaveLength(count);
      await run({ kind: 'stepInto', stop });
      await vi.waitFor(() => expect(last().pause?.id).toBe(2), { timeout: 3000 });
      expect(commands.find((c) => c.command === 'stepIn')?.arguments).toEqual({ threadId: 11 });
      await expect(run({ kind: 'stepOut', stop })).rejects.toThrow();
      await run({ kind: 'resume', stop: 2 });
      expect(last().status).toBe('attached');
      expect(last().pause).toBeUndefined();
      send(event('terminated'));
      await vi.waitFor(() => expect(last().status).toBe('disconnected'));
    } finally {
      close();
    }
  },
);
it('refuses unknown profiles, bad ports, extra target ports and invalid initial locations before connecting', async () => {
  const { run } = setup();
  const attach = { kind: 'adapter', adapter: 'python', port: 5678 };
  for (const patch of [
    { port: 0 },
    { port: 512 },
    { port: 65536 },
    { port: '5678' },
    { port: 4.1 },
    { adapter: 'node' },
    { targetPort: 5055 },
    { adapter: 'java' },
    { adapter: 'rust', targetPort: 5678 },
    { breakpoint: { path: '../other.py', line: 3 } },
    { breakpoint: { path: 'price.py', line: 99 } },
  ])
    await expect(run({ ...attach, ...patch } as DebugAction)).rejects.toThrow();
});
it.each([
  ['reverse request', encode({ type: 'request', command: 'runInTerminal', arguments: { args: ['never'] } })],
  ['oversized packet', Buffer.from('Content-Length: 2097153\r\n\r\n')],
  ['repeated header', Buffer.from('Content-Length: 15\r\nContent-Length: 15\r\n\r\n')],
  ['mismatched response', encode({ type: 'response', request_seq: 1, command: 'evaluate', success: true })],
  ['broken JSON', Buffer.from('Content-Length: 2\r\n\r\n{{')],
  ['bad UTF-8', Buffer.from([...Buffer.from('Content-Length: 1\r\n\r\n'), 255])],
] as const)('disconnects on %s and never issues the requested operation', async (_, data) => {
  const { run, port, last, commands, close } = await fixture((socket) => socket.write(data));
  try {
    await expect(run({ kind: 'adapter', adapter: 'python', port })).rejects.toThrow();
    expect(last().status).toBe('disconnected');
    expect(commands.map((p) => p.command)).toEqual(['initialize']);
  } finally {
    close();
  }
});

const partial = (threadId: number) => event('continued', { threadId, allThreadsContinued: false });

it.each([false, undefined])(
  'keeps the selected worker controllable when the other continues with allThreadsContinued=%s',
  async (allThreadsContinued) => {
    const { run, port, last, send, commands, close } = await fixture();
    try {
      await run({ kind: 'adapter', adapter: 'go', port });
      send(stopped);
      await vi.waitFor(() => expect(last().status).toBe('paused'));
      const stop = last().pause!.id;
      await run({ kind: 'thread', stop, index: 0 });
      send(event('continued', { threadId: 22, allThreadsContinued }));
      await vi.waitFor(() => expect(last().pause?.threads).toMatchObject({ selected: 0, allStopped: false }));
      expect(last().pause?.frames[0].name).toBe('tax');
      await expect(run({ kind: 'thread', stop, index: 1 })).rejects.toThrow();
      await run({ kind: 'resume', stop });
      expect(commands.find((c) => c.command === 'continue')?.arguments).toEqual({ threadId: 11 });
      expect(last().status).toBe('attached');
    } finally {
      close();
    }
  },
);

it.each(['threads', 'stackTrace', 'continue'] as const)(
  'selects the remaining paused worker on partial continuation during %s',
  async (stage) => {
    let late: (() => void) | undefined;
    const { run, port, last, commands, states, send, close } = await fixture((socket, packet) => {
      if (packet.command === 'attach') {
        socket.write(Buffer.concat([reply(packet), event('initialized')]));
      } else if (packet.command === 'threads') {
        if (stage === 'threads') socket.write(partial(22));
        socket.write(
          reply(packet, {
            threads: [
              { id: 11, name: 'worker' },
              { id: 22, name: 'main' },
            ],
          }),
        );
      } else if (packet.command === 'stackTrace') {
        const answer = () => socket.write(reply(packet, { stackFrames: [] }));
        if (stage === 'stackTrace' && packet.arguments.threadId === 22) {
          late = answer;
          socket.write(partial(22));
        } else answer();
      } else if (packet.command === 'continue') {
        socket.write(reply(packet, { allThreadsContinued: false }));
      } else if (packet.command !== 'disconnect') socket.write(reply(packet));
    });
    try {
      await run({ kind: 'adapter', adapter: 'go', port });
      send(stopped);
      if (stage === 'continue') {
        await vi.waitFor(() => expect(last().pause?.threads?.selected).toBe(1));
        await run({ kind: 'resume', stop: last().pause!.id });
      }
      await vi.waitFor(() => expect(last().pause?.threads).toMatchObject({ selected: 0, allStopped: false }));
      expect(commands.filter((c) => c.command === 'stackTrace').map((c) => c.arguments.threadId)).toEqual(
        stage === 'threads' ? [11] : [22, 11],
      );
      if (stage === 'stackTrace') {
        expect(late).toBeDefined();
        late!();
      }
      if (stage === 'continue') {
        await run({ kind: 'resume', stop: last().pause!.id });
        expect(commands.filter((c) => c.command === 'continue').map((c) => c.arguments.threadId)).toEqual([
          22, 11,
        ]);
      } else send(event('continued', { threadId: 11, allThreadsContinued: true }));
      await vi.waitFor(() => expect(last().status).toBe('attached'));
      expect(last().pause).toBeUndefined();
      if (stage !== 'continue') expect(states.some((s) => s.pause?.threads?.selected === 1)).toBe(false);
    } finally {
      close();
    }
  },
);

it('moves focus off an exited thread and drops the pause after the last suspended thread exits', async () => {
  const { run, port, last, send, commands, close } = await fixture();
  try {
    await run({ kind: 'adapter', adapter: 'go', port });
    send(stopped);
    await vi.waitFor(() => expect(last().pause?.threads?.selected).toBe(1));
    const prior = last().pause!.id;
    send(event('thread', { reason: 'exited', threadId: 22 }));
    await vi.waitFor(() => expect(last().pause?.frames[0]?.name).toBe('tax'));
    await expect(run({ kind: 'resume', stop: prior })).rejects.toThrow();
    send(event('thread', { reason: 'exited', threadId: 11 }));
    await vi.waitFor(() => expect(last().status).toBe('attached'));
    expect(commands.some((c) => c.command === 'continue')).toBe(false);
  } finally {
    close();
  }
});

it.each(['changed', 'removed'] as const)(
  'keeps a breakpoint %s event coalesced with the replacement response',
  async (reason) => {
    const change = (reason: string) =>
      event('breakpoint', { reason, breakpoint: { id: 4, verified: true, line: 2 } });
    const { run, port, last, send, close } = await fixture((socket, packet) => {
      if (packet.command === 'attach') socket.write(Buffer.concat([reply(packet), event('initialized')]));
      else if (packet.command === 'setBreakpoints') {
        socket.write(
          Buffer.concat([
            reply(packet, { breakpoints: [{ id: 4, line: 1, verified: reason === 'removed' }] }),
            change(reason),
          ]),
        );
      } else if (packet.command !== 'disconnect') socket.write(reply(packet));
    });
    try {
      await run({ kind: 'adapter', adapter: 'go', port });
      await run({ kind: 'add', path: 'price.go', line: 1 });
      await vi.waitFor(() =>
        expect(last().breakpoints).toEqual([
          { path: 'price.go', line: 1, bound: reason === 'changed' ? 2 : undefined },
        ]),
      );
      send(change(reason === 'removed' ? 'changed' : 'removed'));
      await vi.waitFor(() => expect(last().breakpoints[0].bound).toBe(reason === 'removed' ? 2 : undefined));
    } finally {
      close();
    }
  },
);
