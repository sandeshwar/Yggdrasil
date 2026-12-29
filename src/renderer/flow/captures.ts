import type { RecordedTrace } from '../../shared/otlp';
export const TRACE_PAGE_SIZE = 80;
export type Capture = {
  filename: string;
  live?: boolean;
  traces: RecordedTrace[];
  index: number;
  baseline?: number;
  service: string;
  selected: string;
  offset: number;
  active: boolean;
};

// Only the active workspace owns the recording. Background index updates may
// transfer it for that workspace. Manual refresh and workspace changes discard it.
export const captures = new WeakMap<object, Capture>();

export const activeValues = new WeakSet<object>();

export function suspendTrace(key: object) {
  const current = captures.get(key);
  if (current) captures.set(key, { ...current, active: false });
}

export function selectCallTree(session: object) {
  activeValues.delete(session);
  suspendTrace(session);
}

export function transferCapture(from: { id: string }, to: { id: string }) {
  const capture = captures.get(from);
  if (from.id === to.id && capture) captures.set(to, capture);
}

export function duration(ns: bigint) {
  if (ns < 1000n) return ns + ' ns';
  if (ns < 1_000_000n) return +(Number(ns) / 1e3).toFixed(2) + ' μs';
  if (ns < 1_000_000_000n) return +(Number(ns) / 1e6).toFixed(2) + ' ms';
  return +(Number(ns) / 1e9).toFixed(3) + ' s';
}
