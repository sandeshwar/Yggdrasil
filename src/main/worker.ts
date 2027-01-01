import type { WorkerQuery } from './session.js';
import { runAnalysis } from '../shared/analysisQuery.js';
import { createHash } from 'node:crypto';
import { checkTraceSource } from './analysis/traceSource.js';
import { overview } from './analysis/overview.js';
import { DirectoryMonitor } from './core/monitor.js';
import { simulate } from '../shared/simulation.js';
import { checkBoundaries } from '../shared/boundaries.js';
import { auditCss } from './analysis/cssParity.js';
import { systems } from '../shared/systems.js';
import { evolution } from './analysis/evolution.js';
import { timeline } from './analysis/timeline.js';
import { reviewProof } from './analysis/reviewProof.js';
import { working } from './analysis/working.js';
import { review } from './analysis/review.js';
import { workerData, parentPort } from 'node:worker_threads';
import { WorkspaceIndex } from './core/index.js';
import {
  PAGE_SIZE,
  GRAPH_LIMIT,
  RESULT_LIMIT,
  type Query,
  type Results,
  type Progress,
} from '../shared/platform.js';
import { fileImpact, tracedPath } from '../shared/traversal.js';
import { compare } from './analysis/compare.js';
import { affected } from './analysis/affected.js';
import { sentinel } from './analysis/sentinel.js';
import { usesOf } from '../shared/symbolImpact.js';
import { history, revisionText } from './analysis/gitAnalysis.js';

const readAgent = workerData.agentAccess ? (await import('./agents/read.js')).agentRead : undefined;
const port = parentPort!;
const { root, dbPath, signal } = workerData;
const index = new WorkspaceIndex(root, dbPath, workerData.profileKey);
let entry: string | null = null;
const monitor = workerData.continuous
  ? new DirectoryMonitor(
      root,
      (paths) => port.postMessage({ dirty: paths }),
      () => port.postMessage({ monitor: monitor?.state() }),
    )
  : undefined;
if (monitor)
  Object.assign(index.incremental, { watch: monitor.watch, begin: monitor.begin, end: monitor.end });
const cancelled = () => Atomics.load(signal as Int32Array, 0) !== 0;
let last = 0;
function report(progress: Progress) {
  if (Date.now() - last >= 60 || progress.done === progress.total) {
    last = Date.now();
    port.postMessage({ progress });
  }
}

function execute(q: Query): Results[keyof Results] {
  switch (q.type) {
    case 'reach':
      return index.reach(q);
    case 'traceSource':
      return checkTraceSource(root, index, q);
    case 'fileVersion':
      return createHash('sha256').update(index.readSource(q.path)).digest('hex');
    case 'overview':
      return overview(index, root, q.limit);
    case 'cssParity':
      return auditCss(index, q.dir, q);
    case 'systems':
      return systems(index.sources(q.dir), q);
    case 'simulation':
      return simulate(index.sources(''), index.resolvedImports(), q);
    case 'boundaries':
      return checkBoundaries(
        index.sources(''),
        index.resolvedImports(),
        q.policy,
        index.summary().warnings?.length,
      );
    case 'semantic':
      return index.semantic(q.query, q.withMemory, q.dir);
    case 'recall':
      return index.recall(q);
    case 'evolution':
      return evolution(root, q);
    case 'timeline':
      return timeline(root, q);
    case 'catalog':
      return index.catalog('local');
    case 'reviewProof':
      return reviewProof(root, index, q);
    case 'working':
      return working(root, index, q);
    case 'review':
      return review(root, index, q);
    case 'atlas':
      return index.atlas(q.dir ?? '');
    case 'architecture':
      return index.architecture(q.dir, GRAPH_LIMIT);
    case 'list':
      return index.list(q.dir, q.offset, PAGE_SIZE);
    case 'detail':
      return index.detail(q.path);
    case 'textSearch': {
      const coverage: { incomplete: boolean; limited?: boolean } = { incomplete: false };
      const hits = index.search('text', q.query, RESULT_LIMIT, q.dir, (_, reason) => {
        coverage.incomplete = true;
        if (reason === 'limit') coverage.limited = true;
      });
      return { hits, ...coverage };
    }
    case 'search':
      return index.search(q.mode, q.query, RESULT_LIMIT, q.dir);
    case 'source':
      return index.source(q.path, q.start, q.count);
    case 'graph':
      return index.graph(q.path, q.depth, GRAPH_LIMIT);
    case 'impact':
      index.language(q.path);
      return fileImpact(index, q.path, q.excludeTypes);
    case 'symbolImpact':
      return usesOf(index, q.path, q.symbol, q.excludeTypes);
    case 'affected':
      return affected(root, index, q);
    case 'sentinel':
      return sentinel(root, index, q);
    case 'trace':
      return tracedPath(index, q.path, q.target, q.excludeTypes);
    case 'compare': {
      const text = index.readSource(q.path);
      return compare(revisionText(root, q.path, q.revision), text);
    }
    case 'history':
      index.language(q.path);
      return history(root, q.path);
    default:
      return runAnalysis(index, q);
  }
}

port.on(
  'message',
  ({
    id,
    query,
    hints,
    enabled,
  }: {
    id: number;
    query: WorkerQuery | null;
    hints?: string[];
    enabled?: boolean;
  }) => {
    if (enabled !== undefined) {
      monitor?.enable(enabled);
      port.postMessage({ monitor: monitor?.state() });
      return;
    }
    try {
      if (query) {
        // Other sessions can commit to the same cache between requests or
        // during a multi-statement read. Never return mixed generations.
        const generation = index.incremental.generation;
        const changed = () => index.summary().updated !== generation;
        const rejectStale = () =>
          port.postMessage({
            id,
            stale: true,
            error: 'The workspace index changed. Refresh and retry.',
          });
        if (changed()) return rejectStale();
        let result;
        try {
          if (query.type === 'agentRead') {
            if (!readAgent) throw Error('OUT_OF_SCOPE');
            result = readAgent(root, index, workerData.agentAccess, query.request);
          } else if (query.type !== 'checkGeneration') result = execute(query);
        } catch (error) {
          if (changed()) return rejectStale();
          throw error;
        }
        // A successful note mutation was checked and committed atomically.
        // A later scan cannot turn that committed write into a failed request.
        const committed = query.type === 'recall' && query.action !== 'list';
        if (!committed && changed()) return rejectStale();
        port.postMessage({ id, result });
      } else {
        if (hints && !monitor?.state().enabled) {
          port.postMessage({ id });
          return;
        }
        const generation = index.incremental.generation;
        const summary = index.refresh(hints ? () => {} : report, cancelled, hints);
        const changes = index.incremental.changes;
        if (!hints) entry = index.hubs(1)[0] ?? index.firstPaths(1)[0] ?? null;
        else if (summary.updated !== generation) {
          try {
            if (entry) index.language(entry);
            else entry = index.firstPaths(1)[0] ?? null;
          } catch {
            entry = index.firstPaths(1)[0] ?? null;
          }
        }
        port.postMessage({
          id,
          monitor: monitor?.state(),
          result:
            hints && summary.updated === generation
              ? { unchanged: summary }
              : { summary, entry, ...(changes ? { changes } : {}) },
        });
      }
    } catch (e) {
      port.postMessage({
        id,
        monitor: monitor?.state(),
        error: e instanceof Error ? e.message : 'Index operation failed.',
      });
    }
  },
);
