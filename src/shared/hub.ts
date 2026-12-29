import type { CatalogSymbol } from './catalog.js';
import type { BoardSnapshot } from './board.js';

export type HubProject = {
  id: string;
  revision: string;
  files: number;
  symbols: number;
  published: number;
  partial: boolean;
};
export type HubResult = {
  account: string;
  projects: HubProject[];
  hits: (CatalogSymbol & { project: string })[];
  more: boolean;
};
export type HubRequest = { workspace: string } & (
  { kind: 'connect' | 'disconnect' } | { kind: 'search'; term: string; project: string }
);
export type HubBridge = {
  request(input: HubRequest): Promise<HubResult | null>;
};
export type ServerBoard = Required<Pick<BoardSnapshot, 'team' | 'events'>> & {
  cursor: number;
  boardRevision: string;
  unchanged?: boolean;
};
export const hubName = (name: unknown): name is string =>
  typeof name === 'string' && /^@?[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(name);
export const hubTerm = (term: unknown): term is string =>
  typeof term === 'string' && term.length <= 120 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(term);
export const hubRevision = (revision: unknown): revision is string =>
  typeof revision === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision);
