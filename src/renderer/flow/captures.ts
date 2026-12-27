import type { RecordedTrace } from '../../shared/otlp';
export const TRACE_PAGE_SIZE = 80;
export type Capture = {
  filename: string;
  traces: RecordedTrace[];
  index: number;
  service: string;
  selected: string;
  offset: number;
  active: boolean;
};

// Only the active workspace owns the recording. Background index updates may
// transfer it for that workspace. Manual refresh and workspace changes discard it.
export const captures = new WeakMap<object, Capture>();
export function transferCapture(from: { id: string }, to: { id: string }) {
  const capture = captures.get(from);
  if (from.id === to.id && capture) captures.set(to, capture);
}
