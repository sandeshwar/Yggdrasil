import type { Access, AgentRead } from './agents/tools.js';
import type { EvidenceResult } from '../shared/evidence/read.js';
import { SessionMetrics } from './metrics.js';
import { Worker } from 'node:worker_threads';
import type {
  IndexStatus,
  Progress,
  Query,
  Workspace,
  Project,
  Results,
  Summary,
} from '../shared/platform.js';
import { validate } from './validation.js';

// Internal worker request, never accepted by the public query validator.
export type WorkerQuery = Query | { type: 'checkGeneration' } | { type: 'agentRead'; request: AgentRead };
type ScanResult = Pick<Workspace, 'summary' | 'entry' | 'changes'>;
type Pending = {
  started: number;
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  query: WorkerQuery | null;
  hints?: string[];
};

// Each workspace owns its worker, SQL connection, cancellation flag and pending requests.
export class Session {
  readonly metrics = new SessionMetrics();
  private readonly worker: Worker;
  private readonly flag = new Int32Array(new SharedArrayBuffer(4));
  private pending = new Map<number, Pending>();
  private serial = 0;
  private revision = 0;
  get indexRevision() {
    return this.revision;
  }
  private closed = false;
  private termination?: Promise<number>;
  private monitoring = { enabled: false, watching: 0, limited: false };
  private requested?: boolean;
  private updating = false;
  private next?: string[];
  private error?: string;
  status(enabled?: boolean): IndexStatus {
    if (enabled !== undefined && !this.closed && this.onUpdate) {
      this.requested = this.monitoring.enabled = enabled;
      this.worker.postMessage({ enabled });
    }
    return { ...this.monitoring, id: this.project.id, updating: this.updating, error: this.error };
  }
  private async reconcile(paths: string[]) {
    if (this.updating) {
      const queued = this.next;
      this.next =
        queued && (!queued.length || !paths.length || queued.length + paths.length > 256)
          ? []
          : [...(queued ?? []), ...paths];
      return;
    }
    if (this.closed || !this.monitoring.enabled) return;
    this.updating = true;
    this.error = undefined;
    this.onUpdate?.(this.status());
    let workspace: Workspace | undefined;
    let unchanged: Summary | undefined;
    try {
      const data = await this.call<ScanResult | { unchanged: Summary } | undefined>(null, paths);
      if (data && 'unchanged' in data) unchanged = data.unchanged;
      else if (data) workspace = { ...this.project, ...data };
    } catch {
      this.error = 'Automatic refresh failed. Check workspace access and refresh manually.';
    } finally {
      this.updating = false;
      if (!this.closed) this.onUpdate?.({ ...this.status(), workspace }, unchanged);
      const next = this.next;
      this.next = undefined;
      if (next) void this.reconcile(next);
    }
  }

  constructor(
    readonly project: Project,
    readonly root: string,
    dbPath: string,
    onProgress: (p: Progress) => void,
    private onUpdate?: (status: IndexStatus, unchanged?: Summary) => void,
    profileKey?: import('./protection.js').ProfileKey,
    private readonly agentAccess?: Access,
  ) {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { root, dbPath, profileKey, agentAccess, signal: this.flag, continuous: !!onUpdate },
      resourceLimits: { maxOldGenerationSizeMb: 1536, stackSizeMb: 8 },
    });
    this.worker.on('message', ({ id, progress, error, result, monitor, dirty, stale }) => {
      if (this.closed) return;
      // A queued scan can report its old setting after the user has paused.
      if (monitor && (this.requested === undefined || monitor.enabled === this.requested))
        this.monitoring = monitor;
      if (dirty) {
        void this.reconcile(dirty);
        return;
      }
      if (!id && monitor) {
        this.onUpdate?.(this.status());
        return;
      }
      if (progress) {
        onProgress(progress);
        return;
      }
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      this.metrics.observe(!entry.query, performance.now() - entry.started, !!error);
      // Advance before dispatching the next queued read. Preserve pins on a
      // successful no-op, while a failed scan may have changed the index.
      if (stale || (!entry.query && (error || (result && !result.unchanged)))) this.revision++;
      if (error) entry.reject(new Error(stale && this.agentAccess ? 'STALE_SNAPSHOT' : error));
      else entry.resolve(result);
      this.dispatchNext();
    });
    this.worker.once('error', (e) => this.close(e instanceof Error ? e.message : 'Internal index error.'));
    this.worker.once('exit', () => this.close('Index stopped. Reopen the workspace.'));
  }

  private call<T>(query: WorkerQuery | null, hints?: string[]): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Index offline. Reopen the workspace.'));
    if (this.pending.size >= 128) return Promise.reject(new Error('Index busy. Please retry.'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        started: performance.now(),
        resolve: (value) => resolve(value as T),
        reject,
        query,
        hints,
      });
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
      this.worker.postMessage({ id, query: entry.query, hints: entry.hints });
    } catch {
      this.close('Cannot communicate with index. Reopen the workspace.');
    }
  }

  async load(): Promise<Workspace> {
    const data = await this.call<ScanResult>(null);
    this.error = undefined;
    return { ...this.project, ...data };
  }

  agentRead(request: AgentRead) {
    if (!this.agentAccess) throw Error('OUT_OF_SCOPE');
    return this.call<EvidenceResult>({ type: 'agentRead', request });
  }

  checkGeneration() {
    return this.call<void>({ type: 'checkGeneration' });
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

  // Only the owner of a successfully loaded replacement may acknowledge a
  // late cancellation. Otherwise the next monitor scan would be cancelled too.
  acceptCommittedLoad() {
    if (!this.closed) Atomics.store(this.flag, 0, 0);
  }

  close(message = 'Workspace closed.') {
    if (this.closed) return this.termination;
    this.closed = true;
    this.monitoring = { enabled: false, watching: 0, limited: false };
    this.updating = false;
    if (this.onUpdate && message !== 'Workspace closed.') {
      this.error = 'Index offline. Reopen workspace.';
      this.onUpdate(this.status());
    }
    this.cancel();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      this.metrics.observe(!entry.query, performance.now() - entry.started, true);
      entry.reject(new Error(message));
    }
    this.pending.clear();
    this.termination = this.worker.terminate();
    return this.termination;
  }
}
