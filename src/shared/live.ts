import type { LogEvent } from './activity.js';
export type FeedAction =
  { kind: 'start' | 'stop' | 'clear' | 'status' | 'snapshot' } | { kind: 'issue' | 'revoke'; actor: string };
export type FeedRequest = FeedAction & { workspace: string };
export type FeedSnapshot = {
  endpoint?: string;
  expires?: number;
  agents: { actor: string; enabled: boolean; count: number; last?: number }[];
  total: number;
  dropped: number;
  events: LogEvent[];
  credential?: { actor: string; token: string };
};
export interface FeedBridge {
  request(input: FeedRequest): Promise<FeedSnapshot>;
  onChange(listener: (workspace: string) => void): () => void;
}
