import type { RecordedSpan, RecordedTrace } from './otlp.js';

export type SpanTiming = { self: bigint; children: number; clipped: boolean };

// Self time here means wall-clock time uncovered by recorded direct children.
// Parallel calls can overlap. Subtract the union after clipping intervals to
// the parent because instrumentation clocks can disagree across machines.
export function traceTiming(trace: RecordedTrace) {
  const groups = new Map<string, RecordedSpan[]>();
  for (const span of trace.spans)
    if (span.parent) {
      const group = groups.get(span.parent) ?? [];
      group.push(span);
      groups.set(span.parent, group);
    }
  const timings = new Map<string, SpanTiming>();
  for (const span of trace.spans) {
    const end = span.start + span.duration;
    const children = groups.get(span.id) ?? [];
    let through = span.start,
      self = span.duration,
      clipped = false;
    children.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (const child of children) {
      const childEnd = child.start + child.duration;
      if (child.start < span.start || childEnd > end) clipped = true;
      const start = child.start > through ? child.start : through;
      const stop = childEnd < end ? childEnd : end;
      if (stop > start) {
        self -= stop - start;
        through = stop;
      }
    }
    timings.set(span.id, { self, children: children.length, clipped });
  }
  return timings;
}
