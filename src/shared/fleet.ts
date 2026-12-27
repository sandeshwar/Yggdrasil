import type { Entry, Hit, SearchMode } from './platform.js';
import type { RepoInfo } from './repositories.js';

export type FleetAction =
  | { kind: 'find'; mode: SearchMode; query: string }
  | { kind: 'browse'; alias: string; dir: string; offset: number }
  | { kind: 'saved' | 'save' | 'restore' | 'forget' };
export type FleetRequest = FleetAction & { workspace: string };
export type FleetHit = Hit & { repo: string };
export type FleetResponse =
  | { kind: 'matches'; hits: FleetHit[]; partial: string[] }
  | { kind: 'entries'; entries: Entry[] }
  | { kind: 'links'; saved: number; repos: RepoInfo[]; cancelled?: boolean };
export interface FleetBridge {
  request(req: FleetRequest): Promise<FleetResponse>;
}
export type FleetLocation = { repo: string; path: string; line: number };
