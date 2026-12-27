// The diagnostic buffer never receives paths, request parameters, exception
// strings or stack traces. Running times include queueing in the worker.
export class SessionMetrics {
  private latency: number[] = [];
  private scans: number[] = [];
  private errors = 0;
  private total = 0;
  private completed = 0;
  observe(scan: boolean, elapsed: number, failed: boolean) {
    const bucket = scan ? this.scans : this.latency;
    if (bucket.length === 256) bucket.shift();
    bucket.push(Math.max(0, Math.round(elapsed)));
    this.total++;
    if (scan) this.completed++;
    if (failed) this.errors++;
  }
  summary() {
    const timings = (source: number[]) => {
      const sorted = [...source].sort((a, b) => a - b);
      return {
        samples: sorted.length,
        medianMs: sorted[Math.ceil(sorted.length / 2) - 1] ?? null,
        p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
      };
    };
    return {
      requests: this.total,
      scans: this.completed,
      errors: this.errors,
      query: timings(this.latency),
      refresh: timings(this.scans),
    };
  }
}
