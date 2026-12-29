// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type { Project } from '../shared/platform';
import type { FeedSnapshot } from '../shared/live';
import type { TraceSnapshot } from '../shared/telemetry';

// Exercise the real main-process handlers, notifications and loopback receivers.
// Only the native window, folder chooser and indexing worker are simulated.
const frame = { url: pathToFileURL(join(process.cwd(), 'dist', 'index.html')).href };
const handlers = new Map<string, (event: unknown, arg: unknown) => unknown>();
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
  ipcMain: { on: vi.fn(), handle: handlers.set.bind(handlers) },
  session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
  Menu: { setApplicationMenu: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  nativeTheme: { on: vi.fn() },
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
      for (const folder of ['data', 'first', 'second']) mkdirSync(join(profile, folder), { mode: 0o700 });
      await import('../main/main.js');
      await vi.waitFor(() => expect(ready).toHaveBeenCalled(), { timeout: 5000 });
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
      rmSync(profile, { recursive: true, force: true });
    }
  },
);
