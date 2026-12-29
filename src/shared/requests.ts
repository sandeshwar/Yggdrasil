import type { RecordedSpan, RecordedTrace } from './otlp.js';
import type { FleetHit } from './fleet.js';
import type { SystemNode } from './systems.js';

export type Crossing = { trace: RecordedTrace; index: number; parent: RecordedSpan; child: RecordedSpan };
export type ServicePair = {
  from: string;
  to: string;
  calls: Crossing[];
  failures: number;
  p95: bigint;
};
const unknown = 'Unknown service';

// A label can be shortened or sanitized. The optional key distinguishes
// original service names without exposing any discarded text.
export function serviceIdentity(span: RecordedSpan) {
  return JSON.stringify([span.service, span.serviceKey]);
}

// O(spans + crossings log crossings). Do not infer missing parentage from
// timestamps. Clock skew and concurrent requests can invalidate time ordering.
export function servicePairs(traces: RecordedTrace[]) {
  const pairs = new Map<string, ServicePair>();
  let missing = 0,
    unnamed = 0,
    total = 0;
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const trace of traces) {
    for (const span of trace.spans) {
      if (span.service === unknown) continue;
      const key = serviceIdentity(span);
      if (labels.has(key)) continue;
      labels.set(key, span.service);
      counts.set(span.service, (counts.get(span.service) ?? 0) + 1);
    }
  }
  // Number collisions once per capture so filters and paging keep the labels.
  const ordinals = new Map<string, number>();
  for (const [key, label] of labels) {
    if (counts.get(label) === 1) continue;
    const ordinal = (ordinals.get(label) ?? 0) + 1;
    ordinals.set(label, ordinal);
    labels.set(key, label + ' · ' + ordinal);
  }
  const serviceLabel = (span: RecordedSpan) => labels.get(serviceIdentity(span)) ?? unknown;
  traces.forEach((trace, index) => {
    const spans = new Map(trace.spans.map((s) => [s.id, s]));
    for (const child of trace.spans) {
      if (child.service === unknown) unnamed++;
      if (!child.parent) continue;
      const parent = spans.get(child.parent);
      if (!parent) {
        missing++;
        continue;
      }
      if (parent.service === unknown || child.service === unknown) continue;
      const from = serviceIdentity(parent);
      const to = serviceIdentity(child);
      if (from === to) continue;
      const key = JSON.stringify([from, to]);
      const pair: ServicePair = pairs.get(key) ?? {
        from: serviceLabel(parent),
        to: serviceLabel(child),
        calls: [],
        failures: 0,
        p95: 0n,
      };
      pair.calls.push({ trace, index, parent, child });
      total++;
      if (child.status === 'Error') pair.failures++;
      pairs.set(key, pair);
    }
  });
  const rows = Array.from(pairs.values());
  for (const row of rows) {
    row.calls.sort((a, b) =>
      a.child.duration === b.child.duration ? 0 : a.child.duration > b.child.duration ? -1 : 1,
    );
    row.p95 = row.calls[row.calls.length - Math.ceil(row.calls.length * 0.95)].child.duration;
  }
  rows.sort(
    (a, b) =>
      b.failures - a.failures || (b.p95 > a.p95 ? 1 : b.p95 < a.p95 ? -1 : b.calls.length - a.calls.length),
  );
  return { rows, missing, unnamed, total, services: labels.size, serviceLabel };
}

// Walk at most one trace in reverse. Within-service frames are deliberately
// omitted, while repeated visits to a service remain visible.
export function servicePath(crossing: Crossing) {
  const spans = new Map(crossing.trace.spans.map((s) => [s.id, s]));
  const path: RecordedSpan[] = [];
  let here: RecordedSpan | undefined = crossing.child;
  let remaining = spans.size;
  while (here && remaining-- > 0) {
    const previous = path[path.length - 1];
    if (!previous || serviceIdentity(here) !== serviceIdentity(previous)) path.push(here);
    here = here.parent ? spans.get(here.parent) : undefined;
  }
  return path.reverse();
}

// No arbitrary filesystem access. Only the basename is sent to the local
// file index. Always check the full recorded suffix against returned paths.
export function traceFile(file: string) {
  // Strip URL decorations before decoding. Escaped # and ? are filename
  // characters. Validate decoded separators and parent traversals below.
  let raw = file.replace(/[?#].*$/, '');
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Literal percent signs can occur in filesystem paths.
  }
  raw = raw.replace(/\\/g, '/');
  const pieces = raw.split('/').filter((part) => part && part !== '.');
  const name = pieces[pieces.length - 1];
  if (!name || name.length > 256 || pieces.includes('..') || /[\x00-\x1f]/.test(raw)) return;
  const full = pieces.join('/');
  const relative = !/^(?:[a-z]+:|\/)/i.test(raw);
  return {
    name,
    matches: (hit: FleetHit) =>
      hit.path === full || full.endsWith('/' + hit.path) || (relative && hit.path.endsWith('/' + full)),
  };
}

// Match only HTTP operations explicitly named in the recording. An inferred
// route is separate evidence from a span's own recorded source coordinates.
export function routeCandidates(span: RecordedSpan, nodes: SystemNode[], alias: string) {
  const request = /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE) (\/[^\s?#]*)/.exec(span.name);
  if (!request) return [];
  const parts = request[2].replace(/\/$/, '').split('/');
  return nodes.filter((item) => {
    if (item.kind !== 'route' || item.dynamic || item.method !== request[1] || (alias && item.repo !== alias))
      return false;
    const pattern = item.label.replace(/\/$/, '').split('/');
    return (
      parts.length === pattern.length &&
      pattern.every((piece, i) => piece === parts[i] || (piece.startsWith(':') && !!parts[i]))
    );
  });
}
