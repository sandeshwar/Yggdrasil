import { dataflow } from './dataflow.js';
import { inspect } from './inspection.js';
import { investigate, type ResearchIndex } from './investigate.js';
import { knowledge, type KnowledgeIndex } from './knowledge.js';
import type { Query, Results } from './platform.js';
import type { Neighbors } from './traversal.js';

export type AnalysisIndex = ResearchIndex & KnowledgeIndex & Neighbors;
type AnalysisQuery = Extract<Query, { type: 'investigate' | 'inspect' | 'dataflow' | 'knowledge' }>;

// Both hosts validate before dispatch. Only operations over indexed
// evidence belong here; storage and host-specific operations stay local.
export function runAnalysis<Q extends AnalysisQuery>(index: AnalysisIndex, q: Q): Results[Q['type']];
export function runAnalysis(index: AnalysisIndex, q: AnalysisQuery): Results[AnalysisQuery['type']] {
  switch (q.type) {
    case 'investigate':
      return investigate(index, q.query);
    case 'inspect':
      return inspect(index, q.path);
    case 'dataflow':
      return dataflow(index, q);
    case 'knowledge':
      return knowledge(index, q);
  }
}
