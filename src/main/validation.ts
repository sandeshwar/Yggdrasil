import { isAffectedQuery } from '../shared/affected.js';
import { isSentinelQuery } from '../shared/sentinel.js';
import { validCssFolder, rules as cssRules } from '../shared/cssParity/rules.js';
import { validPackage } from '../shared/reach.js';
import { validPlan } from '../shared/simulation.js';
import { validBoundaries } from '../shared/boundaries.js';
import { isRecall } from '../shared/recall.js';
import { isEvolutionQuery } from '../shared/evolution.js';
import { isDataflowQuery } from '../shared/dataflow/validate.js';
import { isTimelineQuery } from '../shared/timeline.js';
import { isKnowledgeQuery } from '../shared/knowledge/validate.js';
import { fullRevision, isReviewProofQuery } from '../shared/reviewProof.js';
import { isWorkingQuery } from '../shared/working.js';
import { isReviewQuery } from '../shared/review.js';
import type { Query } from '../shared/platform.js';
import { validIndexedPath as validPath, validLine } from '../shared/indexValidation.js';

function integer(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
export function validate(value: unknown): asserts value is Query {
  if (value && typeof value === 'object') {
    const q = value as Query;
    switch (q.type) {
      case 'reach':
        if (
          q.seed &&
          typeof q.seed === 'object' &&
          (q.entry === undefined || validPath(q.entry)) &&
          ('path' in q.seed ? validPath(q.seed.path) : validPackage(q.seed.name))
        )
          return;
        break;
      case 'traceSource':
        if (validPath(q.path) && validLine(q.line) && fullRevision(q.revision) && !/^0+$/.test(q.revision))
          return;
        break;
      case 'fileVersion':
        if (validPath(q.path)) return;
        break;
      case 'overview':
        if ([10, 30, 75].includes(q.limit)) return;
        break;
      case 'simulation':
        if (validPlan(q)) return;
        break;
      case 'boundaries':
        if (validBoundaries(q.policy)) return;
        break;
      case 'cssParity':
        if (
          validCssFolder(q.dir) &&
          (q.ruleId === undefined ||
            (typeof q.ruleId === 'string' && Object.prototype.hasOwnProperty.call(cssRules, q.ruleId))) &&
          (q.severity === undefined || ['error', 'warning', 'info'].includes(q.severity)) &&
          Object.keys(q).every((key) => ['type', 'dir', 'ruleId', 'severity'].includes(key))
        )
          return;
        break;
      case 'systems':
        if ((q.dir === '' || validPath(q.dir)) && q.linked === undefined) return;
        break;
      case 'evolution':
        if (isEvolutionQuery(q)) return;
        break;
      case 'dataflow':
        if (isDataflowQuery(q)) return;
        break;
      case 'knowledge':
        if (isKnowledgeQuery(q)) return;
        break;
      case 'timeline':
        if (isTimelineQuery(q)) return;
        break;
      case 'catalog':
        return;
      case 'reviewProof':
        if (isReviewProofQuery(q)) return;
        break;
      case 'working':
        if (isWorkingQuery(q)) return;
        break;
      case 'review':
        if (isReviewQuery(q)) return;
        break;
      case 'sentinel':
        if (isSentinelQuery(q)) return;
        break;
      case 'atlas':
        if (
          (q.dir === undefined || q.dir === '' || validPath(q.dir)) &&
          Object.keys(q).every((key) => key === 'type' || key === 'dir')
        )
          return;
        break;
      case 'architecture':
        if (q.dir === '' || validPath(q.dir)) return;
        break;
      case 'list':
        if ((q.dir === '' || validPath(q.dir)) && integer(q.offset, 0, 100000000)) return;
        break;
      case 'compare':
        if (
          validPath(q.path) &&
          typeof q.revision === 'string' &&
          /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(q.revision)
        )
          return;
        break;
      case 'recall':
        if (isRecall(q)) return;
        break;
      case 'semantic':
        if (
          (q.dir === undefined || q.dir === '' || validPath(q.dir)) &&
          (q.withMemory === undefined || typeof q.withMemory === 'boolean') &&
          typeof q.query === 'string' &&
          q.query.length <= 256 &&
          !/[\x00-\x1f]/.test(q.query)
        )
          return;
        break;
      case 'investigate':
        if (
          typeof q.query === 'string' &&
          q.query.trim() &&
          q.query.length <= 256 &&
          !/[\x00-\x1f]/.test(q.query)
        )
          return;
        break;
      case 'inspect':
      case 'detail':
      case 'history':
        if (validPath(q.path)) return;
        break;
      case 'impact':
        if (validPath(q.path) && (q.excludeTypes === undefined || typeof q.excludeTypes === 'boolean'))
          return;
        break;
      case 'symbolImpact':
        if (
          validPath(q.path) &&
          typeof q.symbol === 'string' &&
          q.symbol.trim() &&
          q.symbol.length <= 256 &&
          !/[\x00-\x1f]/.test(q.symbol) &&
          (q.excludeTypes === undefined || typeof q.excludeTypes === 'boolean')
        )
          return;
        break;
      case 'affected':
        if (isAffectedQuery(q)) return;
        break;
      case 'source':
        if (validPath(q.path) && validLine(q.start) && integer(q.count, 1, 500)) return;
        break;
      case 'textSearch':
      case 'search':
        if (
          (q.type === 'textSearch' || ['files', 'symbols', 'text'].includes(q.mode)) &&
          (q.dir === undefined || q.dir === '' || validPath(q.dir)) &&
          typeof q.query === 'string' &&
          q.query.length <= 256 &&
          !q.query.includes('\0')
        )
          return;
        break;
      case 'trace':
        if (
          validPath(q.path) &&
          validPath(q.target) &&
          (q.excludeTypes === undefined || typeof q.excludeTypes === 'boolean')
        )
          return;
        break;
      case 'graph':
        if ((q.path === null || validPath(q.path)) && integer(q.depth, 1, 4)) return;
        break;
    }
  }
  throw new Error('Invalid workspace request.');
}
