// @vitest-environment node
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Socket, type AddressInfo } from 'node:net';
import { mkdtempSync, realpathSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { NodeDebugger } from '../main/debugger/index.js';
import { WorkspaceIndex } from '../main/core/index.js';
import type { Project } from '../main/debugger/source.js';
import type { DebugAction, DebugState } from '../shared/debugger.js';

const go = process.env.YGGDRASIL_TEST_GO;
const dlv = process.env.YGGDRASIL_TEST_DLV;
const rustc = process.env.YGGDRASIL_TEST_RUSTC;
const dap = process.env.YGGDRASIL_TEST_LLDB_DAP;
const lldb = process.env.YGGDRASIL_TEST_LLDB_SERVER;
const java = process.env.YGGDRASIL_TEST_JAVA;
const javaLibraries = process.env.YGGDRASIL_TEST_JAVA_CP;
const fixtures = {
  go: {
    enabled: go && dlv,
    line: 5,
    name: 'Delve',
    path: 'main.go',
    source: [
      'package main',
      'import "fmt"',
      'func main() {',
      '    quantity := 4',
      '    cost := quantity * 3',
      '    fmt.Println(cost)',
      '}',
    ],
  },
  rust: {
    enabled: rustc && dap && lldb,
    line: 8,
    name: 'LLDB',
    path: 'main.rs',
    source: [
      'fn main() {',
      '    println!("ready");',
      '    for _ in 0..400 {',
      '        if std::path::Path::new("start").exists() { break; }',
      '        std::thread::sleep(std::time::Duration::from_millis(50));',
      '    }',
      '    let quantity=std::hint::black_box(4);',
      '    let cost=quantity*3;',
      '    println!("{}",cost);',
      '}',
    ],
  },
  java: {
    enabled: java && javaLibraries,
    line: 4,
    name: 'Microsoft Java Debug Core',
    path: 'Price.java',
    source: [
      'public class Price {',
      '    public static void main(String[] args) {',
      '        int quantity = 4;',
      '        int cost = quantity * 3;',
      '        System.out.println(cost);',
      '    }',
      '}',
    ],
  },
};

// The compiler and debug tools are test dependencies only, provided via
// absolute paths. Each test compiles and controls its own disposable process.
for (const adapter of ['go', 'rust', 'java'] as const) {
  const { enabled, name, path, source, line } = fixtures[adapter];
  it.skipIf(!enabled)('stops, steps and resumes using ' + name, { timeout: 120000 }, async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ygg-native-')));
    const dir = join(root, 'src');
    mkdirSync(dir);
    writeFileSync(join(dir, path), source.join('\n'));
    const binary = join(root, process.platform === 'win32' ? 'example.exe' : 'example');
    const index = new WorkspaceIndex(dir, ':memory:');
    const project: Project = {
      root: dir,
      project: { id: 'orders', name: 'Orders', location: dir },
      query: async (q) => {
        const { type, path, start, count } = q as {
          type: string;
          path: string;
          start: number;
          count: number;
        };
        if (type === 'detail') return index.detail(path);
        if (type === 'source') return index.source(path, start, count);
        throw new Error('Unexpected query');
      },
    };
    let state: DebugState;
    const controller = new NodeDebugger((next) => {
      state = next;
    });
    const run = (action: DebugAction) =>
      controller.request(project, { workspace: 'orders', connection: 'tester', ...action });
    const children: ChildProcessWithoutNullStreams[] = [];
    const server = createServer();
    let peer: Socket | undefined;
    let output = '',
      error = '';
    const env = {
      ...process.env,
      HOME: root,
      XDG_CONFIG_HOME: root,
      GOTOOLCHAIN: 'local',
      GOPROXY: 'off',
      GOWORK: 'off',
      GOENV: 'off',
    };
    function start(command: string, args: string[], cwd: string, capture = true) {
      const child = spawn(command, args, { env, cwd });
      children.push(child);
      child.stdin.on('error', () => {});
      child.on('error', (e) => {
        error += e.message;
      });
      child.stderr.on('data', (chunk) => {
        error += String(chunk);
      });
      if (capture)
        child.stdout.on('data', (chunk) => {
          output += String(chunk);
        });
      return child;
    }
    // Stdio DAP servers get a single-use local TCP endpoint, keeping their
    // native framing intact and never listening on external interfaces.
    async function expose(child: ChildProcessWithoutNullStreams) {
      server.once('connection', (socket) => {
        peer = socket;
        socket.on('error', () => {});
        child.stdout.pipe(socket);
        socket.pipe(child.stdin);
        server.close();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      return (server.address() as AddressInfo).port;
    }
    try {
      index.refresh();
      let port: number, targetPort: number | undefined;
      if (adapter === 'go') {
        execFileSync(go!, ['build', '-gcflags=all=-N -l', '-o', binary, path], {
          cwd: dir,
          env,
          timeout: 80000,
        });
        start(dlv!, ['exec', binary, '--headless', '--listen=127.0.0.1:0', '--api-version=2'], dir);
        const pattern = /API server listening at: 127[.]0[.]0[.]1:(\d+)/;
        await vi.waitFor(() => expect(output, error).toMatch(pattern), { timeout: 8000 });
        port = Number(pattern.exec(output)![1]);
      } else if (adapter === 'rust') {
        execFileSync(rustc!, ['-g', '-o', binary, path], { cwd: dir, env, timeout: 70000 });
        const child = start(binary, [], root);
        await vi.waitFor(() => expect(output, error).toContain('ready'), { timeout: 3000 });
        let chosen = '';
        const target = start(
          lldb!,
          ['gdbserver', '--pipe', '1', '127.0.0.1:0', '--attach', String(child.pid)],
          root,
          false,
        );
        target.stdout.on('data', (data) => {
          chosen += String(data);
        });
        await vi.waitFor(() => expect(chosen, error).toMatch(/^\d+\x00/), { timeout: 6000 });
        targetPort = parseInt(chosen, 10);
        port = await expose(start(dap!, [], root, false));
      } else {
        const child = start(
          java!,
          ['-cp', javaLibraries!, resolve('scripts/fixtures/JavaAdapterFixture.java')],
          dir,
          false,
        );
        await vi.waitFor(() => expect(error).toContain('Ready for DAP'), { timeout: 40000 });
        port = await expose(child);
        start(
          java!,
          ['-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:0', 'Price'],
          dir,
        );
        const pattern = /Listening for transport dt_socket at address: (\d+)/;
        await vi.waitFor(() => expect(output, error).toMatch(pattern), { timeout: 6000 });
        targetPort = Number(pattern.exec(output)![1]);
      }
      await run({ kind: 'adapter', adapter, port, targetPort, breakpoint: { path, line } });
      if (adapter === 'rust') writeFileSync(join(root, 'start'), '');
      await vi.waitFor(
        () => expect(state.pause?.frames[0], error + JSON.stringify(state)).toMatchObject({ path, line }),
        { timeout: 8000 },
      );
      await run({ kind: 'stepOver', stop: state!.pause!.id });
      await vi.waitFor(() => expect(state.pause?.frames[0], error).toMatchObject({ path, line: line + 1 }), {
        timeout: 6000,
      });
      await run({ kind: 'remove', path, line });
      await run({ kind: 'resume', stop: state!.pause!.id });
      await vi.waitFor(() => expect(output, error).toMatch(/\b12\r?\n/), { timeout: 5000 });
    } finally {
      controller.close();
      peer?.destroy();
      if (server.listening) server.close();
      for (const child of children.reverse()) {
        if (child.pid && child.exitCode === null && !child.signalCode) {
          const done = once(child, 'exit');
          child.kill('SIGKILL');
          await done;
        }
      }
      index.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
