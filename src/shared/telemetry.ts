import type { RecordedTrace } from './otlp.js';

export type TraceSource = { path: string; line: number; revision: string };
export type SourceCheck = {
  kind: 'deployment';
  outcome: 'match' | 'changed' | 'missing' | 'unavailable' | 'line' | 'stale';
  head?: string;
};

export type TraceAction =
  { kind: 'start' | 'rotate' | 'stop' | 'clear' | 'status' | 'list' } | { kind: 'capture'; trace?: string };
export type TraceRequest = TraceAction & { workspace: string };

export interface TraceSummary {
  id: string;
  service: string;
  name: string;
  duration: bigint;
  spans: number;
  errors: number;
  missing: number;
}
export interface TraceSnapshot {
  endpoint?: string;
  expires?: number;
  // Returned only by start and rotate. Never included in background notifications.
  token?: string;
  traces: number;
  spans: number;
  errors: number;
  evicted: number;
  rejected: number;
  recent?: TraceSummary[];
  capture?: RecordedTrace[];
}
export interface TelemetryBridge {
  request(input: TraceRequest): Promise<TraceSnapshot>;
  onChange(listener: (workspace: string) => void): () => void;
}
