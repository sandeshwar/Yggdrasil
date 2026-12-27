import { Worker } from 'node:worker_threads';
import type { Progress, Query, Workspace, Project, Results } from '../shared/platform.js';
import { validate } from './validation.js';

type Pending = {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  query: Query | null;
};

// Each workspace owns its worker, SQL connection, cancellation flag and pending requests.
export class Session {
  private readonly worker: Worker;
  private readonly flag = new Int32Array(new SharedArrayBuffer(4));
  private pending = new Map<number, Pending>();
  private serial = 0;
  private closed = false;

  constructor(
    readonly project: Project,
    readonly root: string,
    dbPath: string,
    onProgress: (p: Progress) => void,
  ) {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { root, dbPath, signal: this.flag },
      resourceLimits: { maxOldGenerationSizeMb: 1536, stackSizeMb: 8 },
    });
    this.worker.on('message', ({ id, progress, error, result }) => {
      if (this.closed) return;
      if (progress) {
        onProgress(progress);
        return;
      }
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (error) entry.reject(new Error(error));
      else entry.resolve(result);
      this.dispatchNext();
    });
    this.worker.once('error', (e) => this.close(e instanceof Error ? e.message : 'Internal index error.'));
    this.worker.once('exit', () => this.close('Index stopped. Reopen the workspace.'));
  }

  private call<T>(query: Query | null): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Index offline. Reopen the workspace.'));
    if (this.pending.size >= 128) return Promise.reject(new Error('Index busy. Please retry.'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, query });
      if (this.pending.size === 1) this.dispatchNext();
    });
  }

  // The worker executes synchronously. Only charge time to a running request.
  private dispatchNext() {
    const next = this.pending.entries().next();
    if (next.done || this.closed) return;
    const [id, entry] = next.value;
    entry.timer = setTimeout(
      () => this.close('Index timed out. Reopen the workspace.'),
      entry.query ? 30000 : 1800000,
    );
    try {
      this.worker.postMessage({ id, query: entry.query });
    } catch {
      this.close('Cannot communicate with index. Reopen the workspace.');
    }
  }

  async load(): Promise<Workspace> {
    const data = await this.call<Pick<Workspace, 'summary' | 'entry'>>(null);
    return { ...this.project, ...data };
  }

  query(q: unknown) {
    validate(q);
    if (q.type === 'recall' && q.workspace !== this.project.id)
      throw new Error('Workspace changed. Reopen Auri.');
    return this.call<Results[keyof Results]>(q);
  }

  cancel() {
    Atomics.store(this.flag, 0, 1);
  }

  close(message = 'Workspace closed.') {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
    this.pending.clear();
    void this.worker.terminate();
  }
}
