// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import type { Project } from '../shared/platform';
import type { FeedSnapshot } from '../shared/live';
import type { TraceSnapshot } from '../shared/telemetry';

// Exercise the real main-process handlers, notifications and loopback receivers.
// Only the native window, folder chooser and indexing worker are simulated.
const frame = { url: pathToFileURL(join(process.cwd(), 'dist', 'index.html')).href };
const handlers = new Map<string, (event: unknown, arg: unknown) => unknown>();
const listeners = new Map<string, (event: unknown, arg: unknown) => void>();
const theme = { on: vi.fn(), themeSource: 'system' };
const send = vi.fn();
const pick = vi.fn<() => Promise<{ canceled: boolean; filePaths: string[] }>>();
const profile = mkdtempSync(join(tmpdir(), 'live-picker-'));
const ready = vi.fn();
vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => join(profile, 'data'),
    isPackaged: true,
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
  },
  ipcMain: { on: listeners.set.bind(listeners), handle: handlers.set.bind(handlers) },
  session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
  Menu: { setApplicationMenu: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  nativeTheme: theme,
  dialog: { showOpenDialog: pick },
  BrowserWindow: class {
    webContents = {
      mainFrame: frame,
      on: vi.fn(),
      send,
      isDestroyed: () => false,
      setWindowOpenHandler: vi.fn(),
    };
    on = vi.fn();
    once = vi.fn();
    isDestroyed = () => false;
    async loadFile() {
      ready();
    }
  },
}));
vi.mock('../main/session.js', () => ({
  Session: class {
    constructor(
      readonly project: Project,
      readonly root: string,
    ) {}
    status() {
      return { enabled: true, watching: 0, id: this.project.id };
    }
    async load() {
      return { ...this.project, summary: { files: 1 } };
    }
    async query() {
      throw new Error('File is not in the active workspace index.');
    }
    close = vi.fn();
  },
}));
async function invoke<T>(channel: string, arg: unknown) {
  return (await handlers.get(channel)!({ senderFrame: frame }, arg)) as T;
}
beforeAll(async () => {
  for (const folder of ['data', 'first', 'second']) mkdirSync(join(profile, folder), { mode: 0o700 });
  await import('../main/main.js');
  await vi.waitFor(() => expect(ready).toHaveBeenCalled(), { timeout: 5000 });
}, 25000);
afterAll(() => rmSync(profile, { recursive: true, force: true }));

it('registers exactly the named preload channels and rejects other frames before reading arguments', () => {
  const bridge = readFileSync('src/preload/index.ts', 'utf8');
  const invoked = new Set(Array.from(bridge.matchAll(/ipcRenderer\.invoke\(['"]([^'"]+)/g), (m) => m[1]));
  const sent = new Set(Array.from(bridge.matchAll(/ipcRenderer\.send\(['"]([^'"]+)/g), (m) => m[1]));
  expect(new Set(handlers.keys())).toEqual(invoked);
  expect(new Set(listeners.keys())).toEqual(sent);
  const foreign = { senderFrame: { ...frame } };
  for (const handle of handlers.values())
    expect(() => handle(foreign, undefined)).toThrow(/Unknown renderer/);
  listeners.get('app:theme')!(foreign, 'dark');
  expect(theme.themeSource).toBe('system');
  listeners.get('app:theme')!({ senderFrame: frame }, 'dark');
  expect(theme.themeSource).toBe('dark');
});

it('permits demo feed status but guards local-only actions and stale workspace requests', async () => {
  pick.mockClear();
  await invoke('project:open', 'demo');
  await expect(invoke('feed:request', { workspace: 'demo', kind: 'status' })).resolves.toMatchObject({
    total: 0,
  });
  await expect(invoke('telemetry:request', { workspace: 'demo', kind: 'status' })).rejects.toThrow(
    /local workspace/,
  );
  await expect(invoke('lab:link', 'demo')).rejects.toThrow(/Cannot link/);
  await expect(invoke('catalog:open', 'demo')).rejects.toThrow(/Open a workspace/);
  await expect(invoke('hub:request', { workspace: 'demo', kind: 'connect' })).rejects.toThrow(
    /local checkout/,
  );
  await expect(invoke('lab:list', 'old')).rejects.toThrow(/Reopen/);
  for (const channel of ['github', 'debug', 'feed', 'telemetry', 'board', 'hub', 'fleet'])
    await expect(invoke(channel + ':request', { workspace: 'old' })).rejects.toThrow(/Reopen/);
  expect(pick).not.toHaveBeenCalled();
});

it.each(['refresh', 'pick'] as const)(
  'rejects a pending link picker when %s replaces the workspace session',
  async (kind) => {
    pick.mockResolvedValueOnce({ canceled: false, filePaths: [join(profile, 'first')] });
    const { id } = await invoke<Project>('project:open', 'pick');
    let finish!: (choice: Awaited<ReturnType<typeof pick>>) => void;
    pick.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = invoke('lab:link', id);
    if (kind === 'pick')
      pick.mockResolvedValueOnce({ canceled: false, filePaths: [join(profile, 'second')] });
    const next = await invoke<Project>('project:open', kind);
    expect(next.id === id).toBe(kind === 'refresh');
    finish({ canceled: false, filePaths: [join(profile, 'second')] });
    await expect(pending).rejects.toThrow(kind === 'refresh' ? /Retry/ : /Reopen/);
    expect(await invoke('lab:list', next.id)).toHaveLength(1);
  },
);

it(
  'refreshes live subscribers on picker cancellation and isolates them on a real switch',
  { timeout: 25000 },
  async () => {
    const open = () => invoke<Project | null>('project:open', 'pick');
    const choose = (name: string) => ({ canceled: false, filePaths: [join(profile, name)] });
    let workspace = '';
    const feed = (kind: string) => invoke<FeedSnapshot>('feed:request', { workspace, kind, actor: 'Runner' });
    const trace = (kind: string) => invoke<TraceSnapshot>('telemetry:request', { workspace, kind });
    const post = async (url: string, token: string, body: string) =>
      (
        await fetch(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body,
        })
      ).status;
    try {
      pick.mockResolvedValueOnce(choose('first'));
      workspace = (await open())!.id;
      const { endpoint } = await feed('start');
      const { credential } = await feed('issue');
      const receiver = await trace('start');
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith('feed:change', workspace);
        expect(send).toHaveBeenCalledWith('telemetry:change', workspace);
      });
      for (const cancel of [true, false]) {
        send.mockClear();
        let finish!: (choice: Awaited<ReturnType<typeof pick>>) => void;
        pick.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        const picking = open();
        expect(
          await post(
            endpoint!,
            credential!.token,
            JSON.stringify({ action: 'note', outcome: 'ok', summary: 'done' }),
          ),
        ).toBe(204);
        expect(
          await post(
            receiver.endpoint!,
            receiver.token!,
            readFileSync('scripts/fixtures/checkout.otlp.json', 'utf8'),
          ),
        ).toBe(200);
        await delay(350);
        expect(send).not.toHaveBeenCalledWith('feed:change', workspace);
        expect(send).not.toHaveBeenCalledWith('telemetry:change', workspace);
        finish(cancel ? { canceled: true, filePaths: [] } : choose('second'));
        const result = await picking;
        if (cancel) {
          expect(result).toBeNull();
          expect(send).toHaveBeenCalledWith('feed:change', workspace);
          expect(send).toHaveBeenCalledWith('telemetry:change', workspace);
          expect((await feed('snapshot')).events).toHaveLength(1);
          expect((await feed('status')).total).toBe(1);
          expect((await trace('list')).recent).toHaveLength(1);
          expect((await trace('status')).spans).toBe(6);
        } else {
          expect(send).not.toHaveBeenCalledWith('feed:change', workspace);
          expect(send).not.toHaveBeenCalledWith('telemetry:change', workspace);
          await expect(feed('snapshot')).rejects.toThrow(/Reopen/);
          workspace = result!.id;
          expect((await feed('snapshot')).events).toEqual([]);
          expect((await trace('list')).spans).toBe(0);
        }
      }
    } finally {
      if (workspace) await Promise.allSettled([feed('clear'), trace('clear')]);
    }
  },
);
