import { sameOperation, type RecordedSpan, type RecordedTrace } from './otlp.js';
import { traceTiming } from './traceTiming.js';

type Group = {
  representative: RecordedSpan;
  calls: number;
  errors: number;
  elapsed: bigint;
  self: bigint;
  clipped: boolean;
};

export type OperationChange = {
  current?: Group;
  baseline?: Group;
  parent?: RecordedSpan;
  selfDelta: bigint;
  durationDelta: bigint;
  errorDelta: number;
};

// Parsed traces are in parent-first order. Intern each complete ancestry path
// as an integer, keeping even a 10,000-span chain linear in memory. Repeated
// calls in one path form a group. Sibling arrival order is not an identity.
export function compareTraces(trace: RecordedTrace, baseline: RecordedTrace) {
  const keys = new Map<string, number>();
  const groups = new Map<number, { current?: Group; baseline?: Group; parent?: RecordedSpan }>();
  const bySpan = new Map<string, number>();
  function add(recording: RecordedTrace, side: 'current' | 'baseline') {
    const seen = new Map<string, { span: RecordedSpan; id: number }>();
    const timing = traceTiming(recording);
    for (const span of recording.spans) {
      const parent = span.parent ? seen.get(span.parent) : undefined;
      // Do not equate orphan spans, anonymous names or their descendants
      // across recordings. Such matches could hide a missing operation.
      const orphan = span.parent && !parent;
      const anonymous = span.service === 'Unknown service' || span.name === 'Unnamed span';
      const key = JSON.stringify([
        parent?.id ?? 0,
        span.service,
        span.serviceKey,
        span.name,
        span.nameKey,
        orphan || anonymous ? [side, span.id] : null,
      ]);
      const id = keys.get(key) ?? keys.size + 1;
      keys.set(key, id);
      seen.set(span.id, { span, id });
      if (side === 'current') bySpan.set(span.id, id);
      const row = groups.get(id) ?? { parent: parent?.span };
      const item = row[side] ?? {
        representative: span,
        elapsed: 0n,
        self: 0n,
        calls: 0,
        errors: 0,
        clipped: false,
      };
      const times = timing.get(span.id)!;
      if (span.status === 'Error') {
        if (!item.errors) item.representative = span;
        item.errors++;
      }
      item.self += times.self;
      item.elapsed += span.duration;
      item.calls++;
      item.clipped ||= times.clipped;
      row[side] = item;
      groups.set(id, row);
    }
  }
  add(trace, 'current');
  add(baseline, 'baseline');
  const operations = new Map<number, OperationChange>();
  let added = 0,
    removed = 0,
    repeated = 0,
    clipped = false;
  for (const [key, row] of groups) {
    const { current: now, baseline: prior } = row;
    if (!prior) added++;
    if (!now) removed++;
    if ((now?.calls ?? 0) > 1 || (prior?.calls ?? 0) > 1) repeated++;
    if (now?.clipped || prior?.clipped) clipped = true;
    operations.set(key, {
      ...row,
      selfDelta: (now?.self ?? 0n) - (prior?.self ?? 0n),
      durationDelta: (now?.elapsed ?? 0n) - (prior?.elapsed ?? 0n),
      errorDelta: (now?.errors ?? 0) - (prior?.errors ?? 0),
    });
  }
  const rows = [...operations.values()].sort(
    (a, b) =>
      b.errorDelta - a.errorDelta || (a.selfDelta === b.selfDelta ? 0 : a.selfDelta > b.selfDelta ? -1 : 1),
  );
  return {
    added,
    removed,
    repeated,
    clipped,
    rows,
    selected: (spanId: string) => operations.get(bySpan.get(spanId) ?? 0),
  };
}

export function baselineIndex(traces: RecordedTrace[], index: number) {
  // Clock skew can put a disconnected child before the actual root.
  const root = traces[index].spans.find((span) => !span.parent);
  let best = -1,
    score = -1;
  for (const [i, trace] of traces.entries()) {
    if (index === i) continue;
    const first = trace.spans.find((span) => !span.parent);
    const related = root && first && sameOperation(first, root);
    const rank =
      (related ? 8 : 0) + (trace.missing ? 0 : 4) + (trace.errors ? 0 : first?.status === 'OK' ? 2 : 1);
    if (rank > score) {
      best = i;
      score = rank;
    }
  }
  return best;
}
