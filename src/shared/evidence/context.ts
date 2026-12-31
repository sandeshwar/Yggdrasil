import { excerptChars, excerptLines, maxExcerpts } from '../inquiry.js';
import { investigate, keywords } from '../investigate.js';
import { knowledge } from '../knowledge.js';
import { focused } from '../knowledge/focus.js';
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
  matchLine?: number;
  typeOnly?: boolean;
  sourceOmitted?: 'input_limit' | 'source_unavailable';
  start?: number;
  end?: number;
  text?: string;
};
const implementations = 12;

function seeds(scope: Scope, q: ContextRequest, focus: Hit[]): Lead[] {
  const terms = keywords(q.task);
  if (!terms.length) {
    // Filler words can be real identifiers. Do not broaden a filler sentence
    // into a body search or accept longer names containing the requested word.
    const name = q.task.trim();
    if (name.length > 80 || !/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(name)) return [];
    const leads = new Map<string, Lead>();
    for (const { path, line, label } of scope.search('symbols', name).hits) {
      if (label === name && !leads.has(path)) leads.set(path, { path, line, evidence: ['symbol'] });
    }
    if (leads.size > implementations) scope.limit('investigation_limit');
    return [...leads.values()].slice(0, implementations);
  }
  if (scope.source) {
    // Only ask investigation for its ranked leads. Suppress the neighboring
    // files and duplicate scan, which would open unselected source files.
    const result = investigate(
      {
        search(mode, query) {
          if (mode === 'text' && query === q.focus) return focus;
          return scope.search(mode, query).hits;
        },
        find: (query, limit) => ({ hits: scope.find(query, limit), partial: false }),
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
      evidence: [
        reason.startsWith('Definition')
          ? 'symbol'
          : reason === 'File path'
            ? 'file'
            : reason.startsWith('Related meaning')
              ? 'meaning'
              : 'literal',
      ],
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
  const literal = [...candidates.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(looksLikeTest(a.path)) - Number(looksLikeTest(b.path)) ||
        a.path.localeCompare(b.path),
    )
    .map(({ path, line, evidence }): Lead => ({ path, line, evidence }));
  if (terms.length < 2) return literal.slice(0, implementations);
  const covering = scope
    .find(q.task, implementations * 2)
    .map(({ path, line, kind }): Lead => ({ path, line, evidence: [kind === 'path' ? 'file' : 'symbol'] }));
  const covered = new Set(covering.map((lead) => lead.path));
  return covering.concat(literal.filter((lead) => !covered.has(lead.path))).slice(0, implementations);
}

function taskSymbol(file: Detail, task: string, line?: number, focus?: string) {
  const symbols = line === undefined ? file.symbols : file.symbols.filter((s) => s.line === line);
  // An indexed name can contain punctuation or be a filler word such as "get".
  const identifier = task.trim();
  const exact = symbols.find((s) => s.name === focus) ?? symbols.find((s) => s.name === identifier);
  if (exact) return exact;
  // keywords lists whole identifiers before their camel-case and snake-case parts.
  for (const term of keywords(task)) {
    const key = term.toLowerCase();
    const symbol = symbols.find((s) => s.name === term) ?? symbols.find((s) => s.name.toLowerCase() === key);
    if (symbol) return symbol;
  }
}

function target(scope: Scope, file: Detail, q: ContextRequest, hits: Hit[]): Lead {
  const path = file.path;
  if (q.line !== undefined) return { path, line: q.line, evidence: ['explicit'] };
  // Explicit line numbers win. A unique focused declaration is stronger
  // evidence than a substring in an earlier comment or a longer name.
  if (scope.source && q.focus) {
    const exact = file.symbols.filter((s) => s.name === q.focus);
    if (exact.length === 1 && scope.validLocation(path, exact[0].line))
      return { path, line: exact[0].line, evidence: ['symbol'] };
  }
  const literal = hits.find((hit) => hit.path === path);
  if (literal) return { path, line: literal.line, evidence: ['literal'] };
  const symbol = taskSymbol(file, q.task);
  return symbol && scope.validLocation(path, symbol.line)
    ? { path, line: symbol.line, evidence: ['symbol'] }
    : { path, line: 1, evidence: ['explicit'] };
}

function select(scope: Scope, file: Detail, leads: Lead[], hits: Hit[], guessed: boolean) {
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
  // Without a path the target is a guess. Show the other good guesses before
  // the surroundings of the first one.
  const linked = new Set(file.dependents.map((item) => item.path));
  if (guessed)
    for (const lead of leads.slice(1, 6)) if (!linked.has(lead.path)) offer({ ...lead, role: 'match' });
  const caller = ({ path, line }: Location) => offer({ path, line, role: 'caller', evidence: ['import'] });
  if (callers.length) caller(callers[0]);
  let nextTest = 0;
  while (!checks && nextTest < tests.length) offer({ ...tests[nextTest++], role: 'test' });
  callers.slice(1).forEach(caller);
  for (const lead of leads.slice(1)) offer({ ...lead, role: 'match' });
  const dependencies = new Map<string, Detail['imports'][number]>();
  for (const dep of file.imports) {
    if (!dep.target) continue;
    const prior = dependencies.get(dep.target);
    if (!prior || (prior.typeOnly && !dep.typeOnly)) dependencies.set(dep.target, dep);
  }
  for (const [path, dep] of dependencies) {
    offer({
      path,
      line: 1,
      role: 'dependency',
      evidence: ['import'],
      ...(scope.validLocation(file.path, dep.line) ? { importLine: dep.line } : {}),
      ...(dep.typeOnly ? { typeOnly: true } : {}),
    });
  }
  for (const test of tests.slice(nextTest)) offer({ ...test, role: 'test' });
  const fields = {
    path: file.path,
    // The caller named no file, so this one is only the best of several leads.
    ...(guessed ? { guessed: true } : {}),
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
function callers(scope: Scope, items: Item[], docs: Map<string, Document>, q: ContextRequest) {
  const root = items[0];
  const file = docs.get(root.path)?.detail;
  if (!file?.dependents.some((d) => d.path !== root.path && docs.has(d.path))) return;
  scope.check();
  const query = { type: 'knowledge', path: root.path, line: root.line, direction: 'in', depth: 1 } as const;
  const snapshot = knowledge(
    {
      detail(path) {
        const file = docs.get(path)!.detail;
        return { ...file, dependents: file.dependents.filter((d) => docs.has(d.path)) };
      },
      readSource: (path) => docs.get(path)!.body,
    },
    query,
  );
  scope.check();
  if (snapshot.truncated) scope.limit('knowledge_limit');
  if (snapshot.mode !== 'calls') return;
  // The interactive cursor can default to the first callable. Only attribute
  // a call to a unique declaration at the anchor, refocusing without more IO.
  const name = taskSymbol(file, q.task, root.line, q.focus)?.name;
  const choices = snapshot.nodes.filter(
    (node) =>
      node.path === root.path &&
      node.callable &&
      (!name || node.label === name) &&
      ((node.line <= root.line && root.line <= node.endLine) || node.signatureLines?.includes(root.line)),
  );
  if (choices.length !== 1) return;
  const symbol = choices[0].id;
  const graph = snapshot.root === symbol ? snapshot : focused(snapshot, { ...query, symbol });
  if (graph.truncated) scope.limit('knowledge_limit');
  const sites = new Map<string, number>();
  for (const { edge } of graph.steps) {
    const site = graph.edges[edge];
    if (site.to === graph.root && !sites.has(site.path) && scope.validLocation(site.path, site.line))
      sites.set(site.path, site.line);
  }
  for (const item of items) {
    const line = sites.get(item.path);
    if (!line || item === root) continue;
    if (item.role === 'caller') item.importLine = item.line;
    if (item.role === 'test') {
      const direct = file.dependents.find((d) => d.path === item.path);
      if (direct && scope.validLocation(item.path, direct.line)) item.importLine = direct.line;
    }
    if (item.role === 'match' || item.evidence.includes('literal')) item.matchLine = item.line;
    if (item.role === 'match') item.role = 'caller';
    item.line = line;
    item.evidence.unshift('static_call');
  }
  const first = items.findIndex((i) => i.role === 'caller' && sites.has(i.path));
  const slot = items[1]?.role === 'test' ? 2 : 1;
  if (first > slot) [items[slot], items[first]] = [items[first], items[slot]];
}

function windowAt(body: string, line: number) {
  const start = Math.max(1, line - Math.floor(excerptLines / 2));
  const last = start + excerptLines - 1;
  const lines = body.split(/\r\n|[\r\n]/, last).slice(start - 1);
  return { start, lines };
}

function excerpt(scope: Scope, { start, lines }: ReturnType<typeof windowAt>, line: number, budget: number) {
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

function attach(scope: Scope, file: Detail, items: Item[], q: ContextRequest, maxBytes: number) {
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
  callers(scope, items, docs, q);
  // Reserve whole anchor lines for the leading citations before extending
  // any window. An unusually long target can use space the others don't need.
  const reserved = items.slice(0, 3);
  let space = maxBytes - 512 - bytes(file.path) - bytes(reserved);
  const windows = [];
  for (const item of items) {
    const doc = docs.get(item.path);
    if (!doc) continue;
    scope.check();
    const window = windowAt(doc.body, item.line);
    const text = window.lines[item.line - window.start];
    let held = 0;
    if (reserved.includes(item) && text?.length <= excerptChars) {
      const cost = bytes({ start: item.line, end: item.line, text });
      if (cost <= space) held = cost;
    }
    space -= held;
    windows.push({ item, window, held });
  }
  for (const { item, window, held } of windows) {
    scope.check();
    space += held;
    const range = excerpt(scope, window, item.line, space);
    if (!range) continue;
    Object.assign(item, range);
    space -= bytes(range);
  }
  return skippedLarge;
}

export function context(scope: Scope, q: ContextRequest): EvidenceResult {
  if (q.line !== undefined && q.path === undefined) throw new Error('OUT_OF_SCOPE');
  const explicit = q.path !== undefined ? scope.detail(q.path, q.line) : undefined;
  const hits = scope.source && q.focus ? scope.search('text', q.focus, explicit).hits : [];
  const leads = explicit ? [target(scope, explicit, q, hits)] : seeds(scope, q, hits);
  if (!leads.length) {
    scope.incomplete('no_match');
    return scope.result({}, []);
  }
  const file = explicit ?? scope.detail(leads[0].path, leads[0].line);
  scope.checkTarget(file.path);
  if (file.truncated) scope.limit('detail_limit');
  const { items, candidates, fields } = select(
    scope,
    file,
    leads,
    hits,
    !explicit && keywords(q.task).length > 1,
  );
  const maxBytes = q.maxBytes ?? defaultBytes;
  const skippedLarge = scope.source ? attach(scope, file, items, q, maxBytes) : 0;
  return scope.result({ ...fields, ...(skippedLarge ? { skippedLarge } : {}) }, items, candidates, maxBytes);
}
