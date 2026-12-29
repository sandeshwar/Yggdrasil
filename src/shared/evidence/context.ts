import { excerptChars, excerptLines, maxExcerpts } from '../inquiry.js';
import { investigate, keywords } from '../investigate.js';
import { knowledge } from '../knowledge.js';
import type { Detail, Hit } from '../platform.js';
import { looksLikeTest } from '../reports/index.js';
import type { EvidenceRequest, EvidenceResult } from './read.js';
import { bytes, defaultBytes, Scope } from './scope.js';
import { rankTests } from './tests.js';

type ContextRequest = Extract<EvidenceRequest, { type: 'context' }>;
type Location = { path: string; line: number };
type Lead = Location & { evidence: string[] };
type Item = Lead & {
  role: 'target' | 'caller' | 'test' | 'match' | 'dependency';
  importLine?: number;
  typeOnly?: boolean;
  sourceOmitted?: 'input_limit' | 'source_unavailable';
  start?: number;
  end?: number;
  text?: string;
};
const implementations = 12;

function seeds(scope: Scope, q: ContextRequest, focus: Hit[]): Lead[] {
  const terms = keywords(q.task);
  if (!terms.length) return [];
  if (scope.source) {
    // Only ask investigation for its ranked leads. Suppress the neighboring
    // files and duplicate scan, which would open unselected source files.
    const result = investigate(
      {
        search(mode, query) {
          if (mode === 'text' && query === q.focus) return focus;
          return scope.search(mode, query).hits;
        },
        detail(path) {
          return { ...scope.detail(path), imports: [], dependents: [] };
        },
        readSource: () => '',
      },
      q.task,
    );
    if (result.partial) scope.limit('investigation_limit');
    return result.matches.map(({ path, line, reason }) => ({
      path,
      line,
      evidence: [reason.startsWith('Definition') ? 'symbol' : reason === 'File path' ? 'file' : 'literal'],
    }));
  }

  // Metadata cannot run the body search or duplicate scan in investigate.
  // Count each term once per file and prefer exact definitions for ties.
  const candidates = new Map<string, Lead & { score: number; best: number }>();
  for (const term of terms) {
    const seen = new Set<string>();
    for (const mode of ['symbols', 'files'] as const) {
      for (const { path, line, label } of scope.search(mode, term).hits) {
        if (seen.has(path)) continue;
        seen.add(path);
        const symbol = mode === 'symbols';
        const name = symbol ? label : path.slice(path.lastIndexOf('/') + 1).split('.')[0];
        const weight = (symbol ? 10 : 6) + (name.toLowerCase() === term.toLowerCase() ? 6 : 0);
        const item = candidates.get(path) ?? { path, line, score: 0, best: 0, evidence: [] };
        item.score += weight + 5;
        if (weight > item.best) {
          item.line = line;
          item.best = weight;
          item.evidence = [symbol ? 'symbol' : 'file'];
        }
        candidates.set(path, item);
      }
    }
  }
  if (candidates.size > implementations) scope.limit('investigation_limit');
  return [...candidates.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(looksLikeTest(a.path)) - Number(looksLikeTest(b.path)) ||
        a.path.localeCompare(b.path),
    )
    .slice(0, implementations)
    .map(({ path, line, evidence }) => ({ path, line, evidence }));
}

function target(scope: Scope, file: Detail, q: ContextRequest, hits: Hit[]): Lead {
  const path = file.path;
  if (q.line !== undefined) return { path, line: q.line, evidence: ['explicit'] };
  const literal = hits.find((hit) => hit.path === path);
  if (literal) return { path, line: literal.line, evidence: ['literal'] };
  const terms = keywords(q.task).map((word) => word.toLowerCase());
  const symbol = file.symbols.find((s) => terms.includes(s.name.toLowerCase()));
  return symbol && scope.validLocation(path, symbol.line)
    ? { path, line: symbol.line, evidence: ['symbol'] }
    : { path, line: 1, evidence: ['explicit'] };
}

function select(scope: Scope, file: Detail, leads: Lead[], hits: Hit[]) {
  const graph = scope.impact(file.path);
  const tests = rankTests(graph.affected, file.dependents, hits);
  const testPaths = new Set(tests.map((item) => item.path));
  const callers = file.dependents.filter((d) => !looksLikeTest(d.path) && d.path !== file.path);
  const items: Item[] = [];
  const seen = new Set<string>();
  let code = 0;
  let checks = 0;
  function offer(item: Item) {
    // A test that also matches a task term must retain its ranked slot and evidence.
    if (item.role !== 'test' && testPaths.has(item.path)) return;
    if (seen.has(item.path)) return;
    seen.add(item.path);
    if (item.role === 'test' ? checks >= 10 : code >= implementations) {
      scope.limit('selection_limit', false);
      return;
    }
    if (!scope.validLocation(item.path, item.line)) return;
    if (item.role === 'test') checks++;
    else code++;
    items.push(item);
  }
  offer({ ...leads[0], role: 'target' });
  const caller = ({ path, line }: Location) => offer({ path, line, role: 'caller', evidence: ['import'] });
  if (callers.length) caller(callers[0]);
  if (tests.length) offer({ ...tests[0], role: 'test' });
  callers.slice(1).forEach(caller);
  for (const lead of leads.slice(1)) offer({ ...lead, role: 'match' });
  for (const dep of file.imports) {
    if (dep.target)
      offer({
        path: dep.target,
        line: 1,
        role: 'dependency',
        evidence: ['import'],
        ...(scope.validLocation(file.path, dep.line) ? { importLine: dep.line } : {}),
        ...(dep.typeOnly ? { typeOnly: true } : {}),
      });
  }
  for (const test of tests.slice(1)) offer({ ...test, role: 'test' });
  const fields = {
    path: file.path,
    direct: graph.affected.filter((a) => a.depth === 1).length,
    reachable: graph.affected.length,
    tests: tests.length,
    ...(graph.truncated ? { lowerBound: true } : {}),
  };
  return { items, candidates: seen.size, fields };
}

type Document = { detail: Detail; body: string };

// Restrict binding to the same checked documents selected for excerpts.
// No extra source reads, compiler cache or follow-up traversal per caller.
function callers(scope: Scope, items: Item[], docs: Map<string, Document>) {
  const root = items[0];
  if (!docs.has(root.path) || !items.some((i) => i.role === 'caller' && docs.has(i.path))) return;
  scope.check();
  const graph = knowledge(
    {
      detail(path) {
        const file = docs.get(path)!.detail;
        return { ...file, dependents: file.dependents.filter((d) => docs.has(d.path)) };
      },
      readSource: (path) => docs.get(path)!.body,
    },
    { type: 'knowledge', path: root.path, line: root.line, direction: 'in', depth: 1 },
  );
  scope.check();
  if (graph.truncated) scope.limit('knowledge_limit');
  if (graph.mode !== 'calls') return;
  // The interactive graph defaults to the first callable when the cursor
  // misses every body. That default is not evidence for the cited line.
  const selected = graph.nodes.find((node) => node.id === graph.root);
  if (
    !selected?.callable ||
    !(
      (selected.line <= root.line && root.line <= selected.endLine) ||
      selected.signatureLines?.includes(root.line)
    )
  )
    return;
  const sites = new Map<string, number>();
  for (const { edge } of graph.steps) {
    const site = graph.edges[edge];
    if (site.to === graph.root && !sites.has(site.path) && scope.validLocation(site.path, site.line))
      sites.set(site.path, site.line);
  }
  for (const item of items) {
    const line = sites.get(item.path);
    if (item.role === 'caller' && line) {
      item.importLine = item.line;
      item.line = line;
      item.evidence = ['static_call', 'import'];
    }
  }
  const first = items.findIndex((i) => i.role === 'caller' && sites.has(i.path));
  if (first > 1) [items[1], items[first]] = [items[first], items[1]];
}

function excerpt(scope: Scope, body: string, line: number, budget: number) {
  let start = Math.max(1, line - Math.floor(excerptLines / 2));
  const last = start + excerptLines - 1;
  const lines = body.split(/\r\n|[\r\n]/, last).slice(start - 1);
  // Shrink around the anchor by whole lines, including for escaped Unicode.
  while (lines.length && line >= start && line < start + lines.length) {
    const text = lines.join('\n');
    const range = { start, end: start + lines.length - 1, text };
    if (text.length <= excerptChars && bytes(range) <= budget) {
      if (text.trim()) return range;
      scope.incomplete('empty_excerpt');
      return;
    }
    scope.limit(text.length > excerptChars ? 'excerpt_limit' : 'byte_limit', false);
    if (line - start >= lines.length / 2) {
      lines.shift();
      start++;
    } else lines.pop();
  }
}

function attach(scope: Scope, file: Detail, items: Item[], maxBytes: number) {
  const docs = new Map<string, Document>();
  let skippedLarge = 0;
  for (const item of items) {
    if (docs.size === maxExcerpts) {
      scope.limit('excerpt_limit', false);
      break;
    }
    const detail = item.path === file.path ? file : scope.detail(item.path, item.line);
    if (!scope.reserve(detail.bytes)) {
      item.sourceOmitted = 'input_limit';
      skippedLarge++;
      continue;
    }
    const body = scope.readSource(item.path, item.role === 'target');
    if (body === undefined) item.sourceOmitted = 'source_unavailable';
    else docs.set(item.path, { detail, body });
  }
  callers(scope, items, docs);
  // Keep room for the envelope, counts and leading citations even under
  // the smallest byte budget. Unused space passes to the next excerpt.
  const reserved = items.slice(0, 3);
  let space = maxBytes - 512 - bytes(file.path) - bytes(reserved);
  for (const [i, item] of items.entries()) {
    const doc = docs.get(item.path);
    if (!doc) continue;
    scope.check();
    const range = excerpt(scope, doc.body, item.line, space / Math.max(1, reserved.length - i));
    if (!range) continue;
    Object.assign(item, range);
    space -= bytes(range);
  }
  return skippedLarge;
}

export function context(scope: Scope, q: ContextRequest): EvidenceResult {
  if (q.line !== undefined && q.path === undefined) throw new Error('OUT_OF_SCOPE');
  const explicit = q.path !== undefined ? scope.detail(q.path, q.line) : undefined;
  const hits = scope.source && q.focus ? scope.search('text', q.focus).hits : [];
  const leads = explicit ? [target(scope, explicit, q, hits)] : seeds(scope, q, hits);
  if (!leads.length) {
    scope.incomplete('no_match');
    return scope.result({}, []);
  }
  const file = explicit ?? scope.detail(leads[0].path, leads[0].line);
  if (file.truncated) scope.limit('detail_limit');
  const { items, candidates, fields } = select(scope, file, leads, hits);
  const maxBytes = q.maxBytes ?? defaultBytes;
  const skippedLarge = scope.source ? attach(scope, file, items, maxBytes) : 0;
  return scope.result({ ...fields, ...(skippedLarge ? { skippedLarge } : {}) }, items, candidates, maxBytes);
}
