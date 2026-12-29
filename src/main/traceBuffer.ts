import { joinTrace, type RecordedTrace, TraceError } from '../shared/otlp.js';
import type { TraceSummary } from '../shared/telemetry.js';

const maxTraces = 128;
const maxSpans = 2048;
const maxSize = 2 * 1024 * 1024;
type Entry = { trace: RecordedTrace; size: number };
function weight(trace: RecordedTrace) {
  // Cap variable-length strings too. A resource's service name can be
  // repeated across thousands of exported spans on the wire back to the UI.
  return trace.spans.reduce(
    (n, s) =>
      n +
      160 +
      2 *
        (s.name.length +
          s.service.length +
          (s.nameKey?.length ?? 0) +
          (s.serviceKey?.length ?? 0) +
          (s.source?.file.length ?? 0) +
          (s.revision?.length ?? 0)),
    96,
  );
}

export class TraceBuffer {
  private records = new Map<string, Entry>();
  private size = 0;
  private spans = 0;
  private errors = 0;
  private evicted = 0;
  counts() {
    return { traces: this.records.size, spans: this.spans, errors: this.errors, evicted: this.evicted };
  }
  list(): TraceSummary[] {
    return this.capture().map(({ id, duration, spans, missing, errors }) => ({
      id,
      duration,
      name: spans[0].name,
      service: spans[0].service,
      spans: spans.length,
      missing,
      errors,
    }));
  }
  capture(id?: string) {
    if (id === undefined) return [...this.records.values()].reverse().map((r) => r.trace);
    const entry = this.records.get(id);
    if (!entry) throw new TraceError('Trace no longer buffered. Choose another trace.');
    return [entry.trace];
  }
  append(fragments: RecordedTrace[]) {
    if (fragments.length > maxTraces) throw new TraceError('Too many traces in one batch.');
    // Stage the entire batch, including eviction. A cycle or conflicting
    // span in any trace rejects the request without discarding good data.
    const next = new Map(this.records);
    let { size, spans, errors, evicted } = this;
    for (const fragment of fragments) {
      const previous = next.get(fragment.id);
      const trace = previous ? joinTrace(previous.trace, fragment) : fragment;
      const bytes = weight(trace);
      size += bytes - (previous?.size ?? 0);
      spans += trace.spans.length - (previous?.trace.spans.length ?? 0);
      errors += trace.errors - (previous?.trace.errors ?? 0);
      next.delete(trace.id);
      next.set(trace.id, { trace, size: bytes });
    }
    for (const [id, entry] of next) {
      if (next.size <= maxTraces && size <= maxSize && spans <= maxSpans) break;
      if (next.size === fragments.length) throw new TraceError('One batch exceeds the trace buffer.');
      next.delete(id);
      evicted++;
      size -= entry.size;
      spans -= entry.trace.spans.length;
      errors -= entry.trace.errors;
    }
    this.records = next;
    this.size = size;
    this.spans = spans;
    this.errors = errors;
    this.evicted = evicted;
  }
}
