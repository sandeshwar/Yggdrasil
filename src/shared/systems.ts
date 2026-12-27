import { extract } from './systems/extract.js';
import { connect } from './systems/connect.js';

export type SystemsQuery = { type: 'systems'; dir: string; linked?: string };
export type SystemDocument = { path: string; read: () => string };
export type SystemKind = 'request' | 'route' | 'table' | 'read' | 'write' | 'publisher' | 'subscriber';
export type SystemColumn = { name: string; type: string; line: number; primary?: boolean };
export type ForeignKey = { column?: string; table: string; target?: string; line: number };
export type SystemNode = {
  id: number;
  kind: SystemKind;
  label: string;
  path: string;
  line: number;
  repo: string;
  method?: string;
  dynamic?: boolean;
  columns?: SystemColumn[];
  references?: ForeignKey[];
  model?: string;
};
export type SystemLink = {
  from: number;
  to: number;
  kind: 'calls' | 'reads' | 'writes' | 'references' | 'delivers';
  // Links with the same origin and target key are alternatives. A topic
  // can have several subscribers without introducing an ambiguity.
  ambiguous: boolean;
  line: number;
  column?: string;
  target?: string;
};
export type SystemsResult = {
  version: 1;
  files: number;
  skipped: number;
  limited: boolean;
  nodes: SystemNode[];
  links: SystemLink[];
};
export const systemLimits = {
  paths: 120000,
  files: 4000,
  chars: 12000000,
  maxFile: 512 * 1024,
  tokens: 48000,
  nodes: 4000,
  links: 12000,
  comparisons: 160000,
  fields: 20000,
};
const eligible = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|java|kt|cs|rb|php|rs|sql|prisma)$/i;
const empty = (): SystemsResult => ({
  version: 1,
  files: 0,
  skipped: 0,
  limited: false,
  nodes: [],
  links: [],
});

// Restrict all reads to the adapter's lazy indexed documents. Parse static
// literals only. Neither repository code nor database/network clients run.
export function systems(documents: Iterable<SystemDocument>, query: SystemsQuery): SystemsResult {
  const result = empty();
  const prefix = query.dir ? query.dir + '/' : '';
  let remaining = systemLimits.chars;
  let paths = 0;
  let fields = 0;
  const deadline = performance.now() + 6000;
  for (const doc of documents) {
    if (
      ++paths > systemLimits.paths ||
      result.files + result.skipped >= systemLimits.files ||
      result.nodes.length >= systemLimits.nodes ||
      fields >= systemLimits.fields ||
      performance.now() > deadline
    ) {
      result.limited = true;
      break;
    }
    if (!eligible.test(doc.path) || !doc.path.startsWith(prefix)) continue;
    let body: string;
    try {
      body = doc.read();
    } catch {
      result.skipped++;
      continue;
    }
    remaining -= body.length;
    if (remaining < 0) {
      result.limited = true;
      break;
    }
    if (body.length > systemLimits.maxFile) {
      result.skipped++;
      continue;
    }
    result.files++;
    if (
      extract(doc.path, body, (item) => {
        const count = (item.columns?.length ?? 0) + (item.references?.length ?? 0);
        if (result.nodes.length >= systemLimits.nodes || fields + count > systemLimits.fields) return false;
        fields += count;
        result.nodes.push({ ...item, repo: 'r0', path: doc.path, id: result.nodes.length });
        return true;
      })
    )
      result.limited = true;
  }
  connect(result);
  return result;
}

// Rebuild links globally. A local route match can become ambiguous once
// another checkout contributes a handler with the same path.
export function combineSystems(groups: { repo: string; data: SystemsResult }[]): SystemsResult {
  const result = empty();
  let fields = 0;
  const limit = Math.max(1, Math.floor(systemLimits.nodes / Math.max(1, groups.length)));
  const fieldLimit = Math.max(1, Math.floor(systemLimits.fields / Math.max(1, groups.length)));
  for (const { repo, data } of groups) {
    result.files += data.files;
    result.skipped += data.skipped;
    result.limited ||= data.limited;
    let accepted = 0;
    const start = fields;
    for (const item of data.nodes) {
      fields += (item.columns?.length ?? 0) + (item.references?.length ?? 0);
      if (++accepted > limit || fields - start > fieldLimit) {
        result.limited = true;
        break;
      }
      result.nodes.push({ ...item, repo, id: result.nodes.length });
    }
  }
  connect(result);
  return result;
}
