import type { LogEvent } from './activity.js';
import type { Reference } from './assistant.js';

export type SharedDecision = { id: string; summary: string; refs: Reference[] };
export const decisionLimit = 8;
export const normalizeActor = (actor: string) => actor.replace(/ {2,}/g, ' ');
// Imported recordings can predate name normalization. Keep the raw value for filtering.
export const actorLabel = (actor: string) => actor.replace(/ {2,}/g, (spaces) => '␠'.repeat(spaces.length));
export type PlanAccess = 'view' | 'submit';
export type AgentPlan = {
  actor: string;
  id: string;
  baseRevision: string;
  intent: string;
  paths: string[];
  expires: number;
};
export type PlanSnapshot = {
  baseRevision: string;
  plans: AgentPlan[];
  overlaps: { path: string; actors: string[] }[];
  dependencies: { from: string; to: string }[];
  partial: boolean;
};
export type FeedAction =
  | { kind: 'start' | 'stop' | 'clear' | 'status' | 'snapshot' }
  | { kind: 'issue'; actor: string; plans?: PlanAccess; decisions?: SharedDecision[] }
  | { kind: 'unshare'; actor: string; id: string }
  | { kind: 'revoke'; actor: string };
export type FeedRequest = FeedAction & { workspace: string };
export type FeedSnapshot = {
  endpoint?: string;
  expires?: number;
  agents: {
    actor: string;
    enabled: boolean;
    count: number;
    last?: number;
    plans?: PlanAccess;
    decisions?: (Pick<SharedDecision, 'id' | 'summary'> & { citation: Reference })[];
  }[];
  coordination?: PlanSnapshot;
  total: number;
  dropped: number;
  events: LogEvent[];
  credential?: { actor: string; token: string };
};
export interface FeedBridge {
  request(input: FeedRequest): Promise<FeedSnapshot>;
  onChange(listener: (workspace: string) => void): () => void;
}
