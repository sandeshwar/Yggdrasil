import type { Platform, Progress, Query, Results, Workspace } from '../../shared/platform.js';
import type { Action } from './worker.js';
import { select, type Selection } from './files.js';

type Listener = (progress: Progress) => void;
type Pending = { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: number };

class BrowserSession {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private pending = new Map<number, Pending>();
  private serial = 0;
  private closed = false;

  constructor(onProgress: Listener) {
    this.worker.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data.progress) {
        onProgress(data.progress);
        return;
      }
      const wait = this.pending.get(data.id);
      if (!wait) return;
      clearTimeout(wait.timer);
      this.pending.delete(data.id);
      if (data.error) wait.reject(new Error(data.error));
      else wait.resolve(data.result);
    };
    this.worker.onerror = () => this.close('Could not start the browser index. Reload the page.');
    this.worker.onmessageerror = () => this.close('Browser worker communication failed.');
  }

  call<T>(action: Action): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Reopen the workspace.'));
    if (this.pending.size >= 128) return Promise.reject(new Error('Index busy. Retry shortly.'));
    const id = ++this.serial;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(
        () => this.close('Index timed out. Try a smaller folder.'),
        'query' in action ? 30_000 : 180_000,
      );
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        this.worker.postMessage({ id, action });
      } catch {
        this.close('Could not send selected files to the local worker.');
      }
    });
  }

  close(message = 'Workspace closed.') {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    this.pending.clear();
  }
}

function chooseFolder(signal: AbortSignal): Promise<Selection | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    if (!('webkitdirectory' in input)) {
      reject(new Error('Folder selection is unavailable in this browser. Use the desktop app.'));
      return;
    }
    input.type = 'file';
    input.webkitdirectory = true;
    input.hidden = true;
    document.body.append(input);
    const cancel = () => {
      input.remove();
      resolve(null);
    };
    signal.addEventListener('abort', cancel, { once: true });
    input.oncancel = cancel;
    input.onchange = () => {
      try {
        resolve(input.files?.length ? select(input.files) : null);
      } catch (error) {
        reject(error);
      } finally {
        input.remove();
      }
    };
    input.click();
  });
}

const listeners = new Set<Listener>();
let current: { id: string; session: BrowserSession } | undefined;
let opening: AbortController | undefined;

// Build in a fresh worker. Failed imports and cancellations leave the active index usable.
async function open(id: string) {
  if (id !== 'demo' && id !== 'pick') throw new Error('Please choose a local folder.');
  opening?.abort();
  const controller = new AbortController();
  opening = controller;
  const { signal } = controller;
  let next: BrowserSession | undefined;
  try {
    const selection = id === 'demo' ? null : await chooseFolder(signal);
    if ((id === 'pick' && !selection) || signal.aborted) return null;
    next = new BrowserSession((progress) => listeners.forEach((fn) => fn(progress)));
    signal.addEventListener('abort', () => next?.close('Indexing cancelled.'), { once: true });
    const workspace = await next.call<Workspace>({ selection });
    if (signal.aborted) return null;
    current?.session.close();
    current = { id, session: next };
    return workspace;
  } catch (error) {
    next?.close();
    if (signal.aborted) return null;
    throw error;
  } finally {
    if (controller === opening) opening = undefined;
  }
}

const browser: Platform = {
  async recent() {
    return [];
  },
  open,
  async refresh() {
    if (!current) throw new Error('Open a workspace first.');
    const result = await open(current.id);
    if (!result) throw new Error('Refresh cancelled.');
    return result;
  },
  cancel() {
    opening?.abort();
  },
  onProgress(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  async query<Q extends Query>(query: Q) {
    if (!current) throw new Error('Open a workspace first.');
    return current.session.call<Results[Q['type']]>({ query });
  },
};

export default browser;
