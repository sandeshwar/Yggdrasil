// Local OTLP/JSON ExportTraceServiceRequest. Keep only the fields consumed by
// the viewer. Attributes, events, traceState and status messages may be sensitive.
export const MAX_TRACE_BYTES = 8 * 1024 * 1024;
export interface RecordedSpan {
  id: string;
  parent?: string;
  service: string;
  name: string;
  // Opaque identifiers only for names changed by display sanitization or clipping.
  serviceKey?: string;
  nameKey?: string;
  status: 'OK' | 'Error' | 'Unset';
  start: bigint;
  duration: bigint;
  depth: number;
  // A null revision records a malformed or conflicting claim. Never retain its raw value.
  revision?: string | null;
  source?: { file: string; line: number };
}
export interface RecordedTrace {
  id: string;
  start: bigint;
  duration: bigint;
  missing: number;
  errors: number;
  spans: RecordedSpan[];
}
export class TraceError extends Error {}
type Row = Record<string, unknown>;
function record(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new TraceError('Invalid OTLP object.');
  return value as Row;
}
function items(value: unknown): unknown[] {
  if (!Array.isArray(value))
    throw new TraceError('Expected OTLP JSON with resourceSpans, scopeSpans and spans.');
  return value;
}
function id(value: unknown, size: number) {
  if (
    typeof value !== 'string' ||
    value.length !== size ||
    !/^[a-fA-F0-9]+$/.test(value) ||
    /^0+$/.test(value)
  )
    throw new TraceError('Expected a nonzero 32-digit hex trace ID and 16-digit hex span IDs.');
  return value.toLowerCase();
}
function time(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) {
    const n = BigInt(value);
    if (n <= 0xffffffffffffffffn) return n;
  }
  throw new TraceError(
    'Expected unsigned Unix nanoseconds. Large timestamps must use decimal strings to preserve precision.',
  );
}
function status(value: unknown): RecordedSpan['status'] {
  const code = value === undefined ? undefined : record(value).code;
  if (code === undefined || code === 0 || code === 'STATUS_CODE_UNSET') return 'Unset';
  if (code === 1 || code === 'STATUS_CODE_OK') return 'OK';
  if (code === 2 || code === 'STATUS_CODE_ERROR') return 'Error';
  throw new TraceError('Invalid OTLP span status code.');
}

const revisions = new Set(['vcs.ref.head.revision', 'vcs.repository.ref.revision', 'vcs.revision']);
function attributes(value: unknown, inherited?: string | null) {
  let revision = inherited;
  const fields = new Map<string, unknown>();
  const attrs = items(value ?? []);
  if (attrs.length > 2048) throw new TraceError('Too many attributes on one resource or span.');
  for (const attr of attrs) {
    const { key, value } = record(attr);
    if (typeof key === 'string' && revisions.has(key)) {
      const raw = record(value).stringValue;
      const commit =
        typeof raw === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(raw) && !/^0+$/.test(raw)
          ? raw.toLowerCase()
          : null;
      revision = revision === undefined || revision === commit ? commit : null;
    } else if (
      key === 'service.name' ||
      key === 'code.file.path' ||
      key === 'code.filepath' ||
      key === 'code.line.number' ||
      key === 'code.lineno'
    ) {
      const data = record(value);
      fields.set(key, data.stringValue ?? data.intValue);
    }
  }
  return { fields, revision };
}
function location(attrs: Map<string, unknown>) {
  const file = attrs.get('code.file.path') ?? attrs.get('code.filepath');
  const raw = attrs.get('code.line.number') ?? attrs.get('code.lineno');
  if (
    typeof file !== 'string' ||
    !file ||
    file.length > 4096 ||
    /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(file)
  )
    return;
  const line = typeof raw === 'string' && /^\d{1,7}$/.test(raw) ? Number(raw) : raw;
  if (typeof line === 'number' && Number.isSafeInteger(line) && line > 0 && line <= 2_000_000)
    return { file, line };
}
function label(value: unknown, fallback: string) {
  return (
    (typeof value === 'string' &&
      value
        .slice(0, 320)
        .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim()) ||
    fallback
  );
}

export function sameOperation(a: RecordedSpan, b: RecordedSpan) {
  return (
    a.service === b.service && a.serviceKey === b.serviceKey && a.name === b.name && a.nameKey === b.nameKey
  );
}

// Trace IDs and span IDs have different scopes. Build parentage only within
// the same trace, even when services reported out of order or used clock offsets.
function order(traceId: string, byId: Map<string, RecordedSpan>): RecordedTrace {
  const roots: RecordedSpan[] = [];
  const children = new Map<string, RecordedSpan[]>();
  let missing = 0,
    errors = 0,
    start = 0xffffffffffffffffn,
    end = 0n;
  const chronological = [...byId.values()].sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : 0,
  );
  for (const span of chronological) {
    if (span.status === 'Error') errors++;
    if (span.start < start) start = span.start;
    if (span.start + span.duration > end) end = span.start + span.duration;
    if (span.parent && byId.has(span.parent)) {
      const group = children.get(span.parent) ?? [];
      group.push(span);
      children.set(span.parent, group);
    } else {
      roots.push(span);
      if (span.parent) missing++;
    }
  }
  // Iterative preorder avoids recursion on deep, untrusted parent chains.
  const spans: RecordedSpan[] = [];
  const stack = roots.reverse();
  while (stack.length) {
    const current = stack.pop()!;
    spans.push(current);
    const group = children.get(current.id) ?? [];
    for (let i = group.length - 1; i >= 0; i--) {
      group[i].depth = current.depth + 1;
      stack.push(group[i]);
    }
  }
  if (spans.length !== byId.size) throw new TraceError('Trace has a parent cycle. Check the span IDs.');
  return { id: traceId, spans, start, duration: end - start, missing, errors };
}

function* requests(text: string): Generator<unknown> {
  try {
    yield JSON.parse(text);
    return;
  } catch {
    /* Collector file exporters can emit one request per line. */
  }
  let count = 0;
  for (const [line] of text.matchAll(/[^\r\n]+/g)) {
    if (!line.trim()) continue;
    if (++count > 10_000) throw new TraceError('Limit the file to 10,000 OTLP requests.');
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      throw new TraceError('Invalid JSON. Select OTLP JSON or newline-delimited OTLP requests.');
    }
    yield request;
  }
}

// Each service can export a separate fragment of a trace. Rebuild parent
// links on copies so a bad fragment cannot alter an earlier good capture.
export function joinTrace(previous: RecordedTrace, fragment: RecordedTrace): RecordedTrace {
  if (previous.id !== fragment.id) throw new TraceError('The trace IDs differ.');
  const spans = new Map<string, RecordedSpan>();
  for (const item of previous.spans) spans.set(item.id, { ...item, depth: 0 });
  for (const item of fragment.spans) {
    const prior = spans.get(item.id);
    if (!prior) {
      spans.set(item.id, { ...item, depth: 0 });
      continue;
    }
    if (
      prior.parent !== item.parent ||
      prior.start !== item.start ||
      prior.duration !== item.duration ||
      prior.status !== item.status ||
      !sameOperation(prior, item) ||
      prior.revision !== item.revision ||
      prior.source?.line !== item.source?.line ||
      prior.source?.file !== item.source?.file
    )
      throw new TraceError('Conflicting span IDs in live trace.');
  }
  return spans.size === previous.spans.length ? previous : order(previous.id, spans);
}

export function parseOTLP(
  text: string,
  singleRequest = false,
  identify: (name: string) => string = () => crypto.getRandomValues(new Uint32Array(4)).join('-'),
): RecordedTrace[] {
  if (!text || text.length > MAX_TRACE_BYTES || new TextEncoder().encode(text).byteLength > MAX_TRACE_BYTES)
    throw new TraceError('Choose a non-empty OTLP trace up to 8 MiB.');
  const traces = new Map<string, Map<string, RecordedSpan>>();
  const services = new Set<string>();
  // Intern exact names for the duration of this import. Only bounded keys
  // cross the worker boundary. Live uploads supply a stable key across batches.
  const keys = new Map<string, string>();
  function key(raw: unknown, display: string) {
    if (typeof raw !== 'string' || !raw || raw === display) return;
    let id = keys.get(raw);
    if (id === undefined) {
      id = identify(raw);
      keys.set(raw, id);
    }
    return id;
  }
  let total = 0,
    groups = 0;
  for (const request of singleRequest ? [JSON.parse(text)] : requests(text)) {
    for (const group of items(record(request).resourceSpans)) {
      if (++groups > 20_000) throw new TraceError('Too many OTLP resource or scope groups.');
      const resource = record(group);
      const meta = attributes(record(resource.resource ?? {}).attributes);
      const rawService = meta.fields.get('service.name');
      const service = label(rawService, 'Unknown service');
      const serviceKey = key(rawService, service);
      services.add(typeof rawService === 'string' && rawService ? rawService : service);
      if (services.size > 256) throw new TraceError('Limit the file to 256 services.');
      for (const scope of items(resource.scopeSpans ?? resource.instrumentationLibrarySpans)) {
        if (++groups > 20_000) throw new TraceError('Too many OTLP resource or scope groups.');
        for (const entry of items(record(scope).spans)) {
          if (++total > 10_000) throw new TraceError('Limit the file to 10,000 spans.');
          const row = record(entry);
          const trace = id(row.traceId, 32),
            span = id(row.spanId, 16);
          const parent = row.parentSpanId;
          const start = time(row.startTimeUnixNano),
            end = time(row.endTimeUnixNano);
          if (end < start) throw new TraceError('A span ends before it starts.');
          const found = traces.get(trace) ?? new Map<string, RecordedSpan>();
          if (found.has(span)) throw new TraceError('Duplicate span ID in one trace.');
          const { fields, revision } = attributes(row.attributes, meta.revision);
          const name = label(row.name, 'Unnamed span');
          const nameKey = key(row.name, name);
          found.set(span, {
            id: span,
            service,
            start,
            duration: end - start,
            depth: 0,
            parent:
              parent === undefined || parent === '' || parent === '0000000000000000'
                ? undefined
                : id(parent, 16),
            name,
            ...(serviceKey && { serviceKey }),
            ...(nameKey && { nameKey }),
            status: status(row.status),
            source: location(fields),
            ...(revision !== undefined && { revision }),
          });
          traces.set(trace, found);
          if (traces.size > 500) throw new TraceError('Limit the file to 500 traces.');
        }
      }
    }
  }
  if (!total) throw new TraceError('No OTLP spans in this file.');
  return Array.from(traces, ([traceId, spans]) => order(traceId, spans));
}
