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

// O(spans + crossings log crossings). Do not infer missing parentage from
// timestamps. Clock skew and concurrent requests can invalidate time ordering.
export function servicePairs(traces: RecordedTrace[]) {
  const pairs = new Map<string, ServicePair>();
  let missing = 0,
    unnamed = 0,
    total = 0;
  const services = new Set<string>();
  traces.forEach((trace, index) => {
    const spans = new Map(trace.spans.map((s) => [s.id, s]));
    for (const child of trace.spans) {
      if (child.service === unknown) unnamed++;
      else services.add(child.service);
      if (!child.parent) continue;
      const parent = spans.get(child.parent);
      if (!parent) {
        missing++;
        continue;
      }
      if (parent.service === child.service || parent.service === unknown || child.service === unknown)
        continue;
      const key = JSON.stringify([parent.service, child.service]);
      const pair: ServicePair = pairs.get(key) ?? {
        from: parent.service,
        to: child.service,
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
  return { rows, missing, unnamed, total, services: services.size };
}

// Walk at most one trace in reverse. Within-service frames are deliberately
// omitted, while repeated visits to a service remain visible.
export function servicePath(crossing: Crossing) {
  const spans = new Map(crossing.trace.spans.map((s) => [s.id, s]));
  const path: RecordedSpan[] = [];
  let here: RecordedSpan | undefined = crossing.child;
  let remaining = spans.size;
  while (here && remaining-- > 0) {
    if (here.service !== path[path.length - 1]?.service) path.push(here);
    here = here.parent ? spans.get(here.parent) : undefined;
  }
  return path.reverse();
}

// No arbitrary filesystem access. Only the basename is sent to the local
// file index. Always check the full recorded suffix against returned paths.
export function traceFile(file: string) {
  const raw = file.replace(/\\/g, '/').replace(/[?#].*$/, '');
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
