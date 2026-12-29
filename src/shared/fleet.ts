import type { TraceSource, SourceCheck } from './telemetry.js';
import type { LinkedImpact } from './reach.js';
import type { Entry, Hit, SearchMode } from './platform.js';
import type { RepoInfo } from './repositories.js';

export type FleetAction =
  | ({ kind: 'deployment'; alias: string } & TraceSource)
  | { kind: 'impact'; alias: string; path: string }
  | { kind: 'find'; mode: SearchMode; query: string }
  | { kind: 'browse'; alias: string; dir: string; offset: number }
  | { kind: 'saved' | 'save' | 'restore' | 'restoreCached' | 'clearCache' | 'forget' };
export type FleetRequest = FleetAction & { workspace: string };
export type FleetHit = Hit & { repo: string };
export type FleetResponse =
  | SourceCheck
  | LinkedImpact
  | { kind: 'matches'; hits: FleetHit[]; partial: string[] }
  | { kind: 'entries'; entries: Entry[] }
  | {
      kind: 'links';
      saved: number;
      cachedBytes?: number;
      warning?: string;
      repos: RepoInfo[];
      cancelled?: boolean;
    };
export interface FleetBridge {
  request(req: FleetRequest): Promise<FleetResponse>;
}
export type FleetLocation = { repo: string; path: string; line: number };
