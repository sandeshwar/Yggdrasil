// A cancelled read still owns the worker until it settles. Retiring the slot
// earlier would let repeated cancellations flood the synchronous worker.
type Job = { run: () => Promise<void>; cancel: (code: string) => void };
export class ReadQueue {
  private waiting = new Set<Job>();
  private active?: Job;
  private stopped = false;
  private cancelled = 0;
  private expired = 0;
  private queueMs = 0;
  private dispatched = 0;
  constructor(
    private readonly timeout = 5000,
    private readonly limit = 8,
  ) {}
  get stats() {
    return {
      queued: this.waiting.size,
      active: !!this.active,
      cancelled: this.cancelled,
      expired: this.expired,
      meanWaitMs: this.dispatched ? Math.round(this.queueMs / this.dispatched) : 0,
    };
  }
  submit<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('UNAVAILABLE'));
    if (signal.aborted) return Promise.reject(new Error('CANCELLED'));
    if (this.waiting.size >= this.limit) return Promise.reject(new Error('BUSY'));
    return new Promise<T>((resolve, reject) => {
      const queued = performance.now();
      let timer: ReturnType<typeof setTimeout>;
      let settled = false;
      const abort = () => job.cancel('CANCELLED');
      const clean = () => {
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      };
      const expire = () => job.cancel('BUSY');
      const job: Job = {
        cancel: (code) => {
          if (settled) return;
          if (code === 'CANCELLED') this.cancelled++;
          if (code === 'BUSY') this.expired++;
          this.waiting.delete(job);
          clean();
          reject(new Error(code));
        },
        run: async () => {
          clearTimeout(timer);
          const dispatched = performance.now();
          const delay = dispatched - queued;
          if (delay >= this.timeout) {
            expire();
            return;
          }
          this.queueMs += delay;
          this.dispatched++;
          timer = setTimeout(expire, this.timeout);
          try {
            const result = await read();
            // A worker message can run before the overdue timer after a host pause.
            if (performance.now() - dispatched >= this.timeout) expire();
            else resolve(result);
          } catch (e) {
            reject(e);
          } finally {
            clean();
          }
        },
      };
      this.waiting.add(job);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(expire, this.timeout);
      this.next();
    });
  }
  private next() {
    if (this.active || this.stopped) return;
    const job = this.waiting.values().next().value;
    if (!job) return;
    this.waiting.delete(job);
    this.active = job;
    void job.run().finally(() => {
      this.active = undefined;
      this.next();
    });
  }
  close() {
    this.stopped = true;
    this.active?.cancel('UNAVAILABLE');
    for (const job of this.waiting) job.cancel('UNAVAILABLE');
  }
}
