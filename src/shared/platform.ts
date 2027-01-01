import type { AffectedQuery, AffectedResult } from './affected.js';
import type { AtlasQuery, AtlasResult } from './atlas.js';
import type { SentinelQuery, SentinelResult } from './sentinel.js';
import type { Gaps } from './unresolved.js';
import type { SymbolImpactResult } from './symbolImpact.js';
import type { CatalogSource, CatalogShard } from './catalog.js';
import type { ReviewProofQuery, ReviewProofResult } from './reviewProof.js';
import type { BoardBridge } from './board.js';
import type { ReachQuery, ReachResult } from './reach.js';
import type { Overview, OverviewQuery } from './overview.js';
import type { TelemetryBridge, TraceSource, SourceCheck } from './telemetry.js';
import type { WorkingQuery, WorkingResult } from './working.js';
import type { FleetBridge } from './fleet.js';
import type { DebugBridge } from './debugger.js';
import type { FeedBridge } from './live.js';
import type { PlanQuery, PlanResult } from './simulation.js';
import type { BoundaryQuery, BoundaryReport } from './boundaries.js';
import type { CssParityQuery, CssParityReport } from './cssParity/types.js';
import type { SystemsQuery, SystemsResult } from './systems.js';
import type { RecallQuery, MemoryEntry } from './recall.js';
import type { SemanticQuery, SemanticResults } from './meaning.js';
import type { GitHubBridge } from './github.js';
import type { DataflowQuery, DataflowResult } from './dataflow.js';
import type { EvolutionQuery, EvolutionResult } from './evolution.js';
import type { LabBridge } from './diagnosis.js';
import type { Investigation, InvestigationQuery } from './investigate.js';
import type { TimelineQuery, TimelineResult } from './timeline.js';
import type { Inspection } from './inspection.js';
import type { KnowledgeQuery, KnowledgeResult } from './knowledge.js';
import type { ReviewQuery, ReviewResult } from './review.js';
import type { AssistantBridge } from './assistant.js';
// Only plain structured-cloneable values cross the renderer boundary.
// Paths in the protocol are relative to the active workspace, with POSIX separators.
export interface Progress {
  phase: string;
  done: number;
  total: number;
}
export interface Summary {
  frameworks?: Framework[];
  files: number;
  symbols: number;
  edges: number;
  /** Imports that name this workspace but lead to no indexed file. */
  unresolved?: number;
  skipped: number;
  languages: { name: string; count: number }[];
  updated: number;
  reused?: number;
  warnings?: string[];
}
export interface Entry {
  path: string;
  directory: boolean;
  language: string;
}
export interface Hit {
  path: string;
  line: number;
  label: string;
  kind: string;
}
export interface Detail {
  path: string;
  language: string;
  lines: number;
  bytes: number;
  symbols: { name: string; kind: string; line: number }[];
  imports: { specifier: string; line: number; target?: string; typeOnly?: boolean; loader?: 'require' }[];
  dependents: { path: string; line: number }[];
  truncated?: boolean;
}
export interface Graph {
  nodes: { path: string; language: string; count?: number }[];
  edges: { from: string; to: string; weight?: number }[];
  truncated: boolean;
}
export type SearchMode = 'files' | 'symbols' | 'text';
export interface Project {
  id: string;
  name: string;
  location: string;
}
export type ChangeSet = {
  added: string[];
  modified: string[];
  removed: string[];
  affected?: string[];
  total: number;
};
export type IndexStatus = {
  id: string;
  enabled: boolean;
  watching: number;
  limited: boolean;
  updating?: boolean;
  error?: string;
  workspace?: Workspace;
  // Linked updates cannot replace the active workspace or carry absolute paths.
  // An empty alias invalidates the whole linked set, e.g. after restoring saved links.
  linked?: { alias: string; total: number };
  repositories?: number;
};
export interface Workspace extends Project {
  changes?: ChangeSet;
  summary: Summary;
  entry: string | null;
}
export interface Change {
  hash: string;
  author: string;
  date: string;
  subject: string;
  shallowSnapshot?: boolean;
  // Marks the last listed file revision after a shorter Git retry.
  reducedWindow?: boolean;
  deleted?: boolean;
}
export interface Impact {
  affected: { path: string; depth: number }[];
  cycle: string[];
  truncated: boolean;
  /** Links the index could not follow. Absent when every local import resolved. */
  gaps?: Gaps;
}
export type Query =
  | SentinelQuery
  | AtlasQuery
  | AffectedQuery
  | ReachQuery
  | ({ type: 'traceSource' } & TraceSource)
  | { type: 'fileVersion'; path: string }
  | OverviewQuery
  | PlanQuery
  | BoundaryQuery
  | SystemsQuery
  | CssParityQuery
  | SemanticQuery
  | RecallQuery
  | InvestigationQuery
  | EvolutionQuery
  | DataflowQuery
  | KnowledgeQuery
  | TimelineQuery
  | ReviewProofQuery
  | { type: 'catalog' }
  | WorkingQuery
  | ReviewQuery
  | { type: 'inspect'; path: string }
  | { type: 'list'; dir: string; offset: number }
  | { type: 'search'; mode: SearchMode; query: string; dir?: string }
  | { type: 'textSearch'; query: string; dir?: string }
  | { type: 'detail'; path: string }
  | { type: 'source'; path: string; start: number; count: number }
  | { type: 'architecture'; dir: string }
  | { type: 'graph'; path: string | null; depth: number }
  | { type: 'compare'; path: string; revision: string }
  | { type: 'history'; path: string }
  | { type: 'impact'; path: string; excludeTypes?: boolean }
  | { type: 'symbolImpact'; path: string; symbol: string; excludeTypes?: boolean }
  | { type: 'trace'; path: string; target: string; excludeTypes?: boolean };
export interface Results {
  sentinel: SentinelResult;
  atlas: AtlasResult;
  affected: AffectedResult;
  reach: ReachResult;
  fileVersion: string;
  traceSource: SourceCheck;
  overview: Overview;
  systems: SystemsResult;
  cssParity: CssParityReport;
  simulation: PlanResult;
  boundaries: BoundaryReport;
  semantic: SemanticResults;
  recall: MemoryEntry[];
  investigate: Investigation;
  inspect: Inspection;
  dataflow: DataflowResult;
  evolution: EvolutionResult;
  knowledge: KnowledgeResult;
  reviewProof: ReviewProofResult;
  catalog: CatalogShard;
  working: WorkingResult;
  review: ReviewResult;
  timeline: TimelineResult;
  list: Entry[];
  search: Hit[];
  textSearch: { hits: Hit[]; incomplete: boolean; limited?: boolean };
  detail: Detail;
  source: string[];
  architecture: Graph;
  graph: Graph;
  compare: Comparison;
  history: Change[];
  impact: Impact;
  symbolImpact: SymbolImpactResult;
  trace: { path: string[]; truncated: boolean; graph: Graph };
}
export type ThemePreference = 'light' | 'dark' | 'system';

export interface Platform {
  protection?(): Promise<'protected' | 'local' | 'locked'>;
  diagnostics?(workspace: string): Promise<Record<string, unknown>>;
  hub?: import('./hub.js').HubBridge;
  catalog?: CatalogSource;
  board?: BoardBridge;
  fleet?: FleetBridge;
  monitor?: {
    status(id: string, enabled?: boolean): Promise<IndexStatus>;
    subscribe(fn: (state: IndexStatus) => void): () => void;
  };
  debugger?: DebugBridge;
  feed?: FeedBridge;
  telemetry?: TelemetryBridge;
  github?: GitHubBridge;
  lab?: LabBridge;
  assistant?: AssistantBridge;
  setNativeTheme?(theme: ThemePreference): void;
  recent(): Promise<Project[]>;
  open(id: string): Promise<Workspace | null>;
  refresh(): Promise<Workspace>;
  cancel(): void;
  onProgress(fn: (progress: Progress) => void): () => void;
  query<Q extends Query>(request: Q): Promise<Results[Q['type']]>;
}
export const PAGE_SIZE = 100;
export const GRAPH_LIMIT = 80;
export const RESULT_LIMIT = 80;
export interface Framework {
  name: string;
  evidence: string[];
  detail: string;
}
export interface Comparison {
  rows: { type: 'gap' | 'add' | 'remove' | 'context'; text: string; before?: number; after?: number }[];
  additions: number;
  deletions: number;
  truncated: boolean;
}
