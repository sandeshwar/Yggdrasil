import type { Detail, Hit, SearchMode } from './platform.js';
import { looksLikeTest } from './reports/index.js';
import type { IncompleteSearch } from './search.js';
import { codeWindows } from './inspection.js';
import type { SemanticResults } from './meaning.js';

export type InvestigationQuery = { type: 'investigate'; query: string };
export interface ResearchIndex {
  summary?(): { warnings?: string[]; unresolved?: number };
  search(
    mode: SearchMode,
    query: string,
    limit: number,
    dir?: string,
    onIncomplete?: IncompleteSearch,
    allowRead?: (bytes: number, path: string) => boolean,
  ): Hit[];
  /** Files that best answer a question. Names only if text is false. */
  find?(
    query: string,
    limit: number,
    dir?: string,
    text?: boolean,
    budget?: number,
    failed?: (path: string) => void,
  ): Pick<SemanticResults, 'hits' | 'partial'>;
  detail(path: string): Detail;
  readSource(path: string): string;
}
export type Lead = {
  path: string;
  line: number;
  reason: string;
  test: boolean;
  terms: string[];
};
export type Link = { from: string; to: string; line: number; typeOnly: boolean };
export type Investigation = {
  terms: string[];
  matches: Lead[];
  related: Lead[];
  imports: Link[];
  duplicates: { path: string; line: number; otherPath: string; otherLine: number }[];
  scanned: number;
  partial: boolean;
};
const filler = new Set(
  'how does where what with which from that this about would should could been into when through find code show explain trace used using work works why the and are for can who file files implementation implement please our get'.split(
    ' ',
  ),
);

// Search identifiers as written. Also try the component words of camel/snake names
// so a feature can be followed across language and naming conventions.
export function keywords(query: string) {
  const words = query.match(/[$\p{ID_Continue}\u200c\u200d]+/gu) ?? [];
  const parts = words.flatMap((word) => word.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[_ ]+/));
  const result = new Map<string, string>();
  for (const word of [...words, ...parts]) {
    const key = word.toLowerCase();
    if ([...word].length < 3 || word.length > 80 || result.has(key) || filler.has(key)) continue;
    result.set(key, word);
    if (result.size === 5) break;
  }
  return [...result.values()];
}

export function investigate(index: ResearchIndex, query: string): Investigation {
  if (!query.trim() || query.length > 256 || /[\x00-\x1f]/.test(query))
    throw new Error('Search one line of up to 256 characters.');
  const terms = keywords(query);
  if (!terms.length) throw new Error('Include a feature or identifier of at least three characters.');
  const result: Investigation = {
    terms,
    matches: [],
    related: [],
    imports: [],
    duplicates: [],
    scanned: 0,
    partial: !!index.summary?.().warnings?.length,
  };
  const found = new Map<string, { lead: Lead; best: number; weights: Map<string, number> }>();
  for (const term of terms) {
    const key = term.toLowerCase();
    for (const mode of ['symbols', 'files', 'text'] as const) {
      const hits = index.search(mode, term, 41, '', () => {
        result.partial = true;
      });
      if (hits.length > 40) result.partial = true;
      for (const hit of hits.slice(0, 40)) {
        const { path, line, label } = hit;
        // One vote per term per file. Repetitions in generated code must not
        // swamp a definition. Never return matching source in metadata.
        const name = mode === 'files' ? path.split('/').pop()!.split('.')[0] : label;
        const score =
          (mode === 'symbols' ? 10 : mode === 'files' ? 6 : 3) +
          (mode !== 'text' && name.toLowerCase() === key ? 6 : 0);
        const reason =
          mode === 'symbols'
            ? 'Definition · ' + label.slice(0, 100)
            : mode === 'files'
              ? 'File path'
              : 'Source match';
        let candidate = found.get(path);
        if (!candidate) {
          candidate = {
            lead: { path, line, reason, test: looksLikeTest(path), terms: [] },
            best: 0,
            weights: new Map(),
          };
          found.set(path, candidate);
        }
        if (score > candidate.best) {
          candidate.best = score;
          candidate.lead.line = line;
          candidate.lead.reason = reason;
        }
        if (!candidate.weights.has(term)) candidate.lead.terms.push(term);
        candidate.weights.set(term, Math.max(score, candidate.weights.get(term) ?? 0));
      }
    }
  }
  const score = (item: { weights: Map<string, number> }) =>
    [...item.weights.values()].reduce((a, b) => a + b + 5, 0);
  const candidates = [...found.values()].sort(
    (a, b) =>
      score(b) - score(a) ||
      Number(a.lead.test) - Number(b.lead.test) ||
      a.lead.path.localeCompare(b.lead.path),
  );
  if (candidates.length > 12) result.partial = true;
  // Single identifiers are best found literally. A question spreads its words
  // over a path, several names and the text.
  const literal = candidates.map((x) => x.lead);
  const ranked = terms.length > 1 ? (index.find?.(query, 24).hits ?? []) : [];
  const covering = ranked.map(({ path, line, label, kind, matched }): Lead => ({
    path,
    line,
    reason: !matched.length
      ? 'Related meaning · ' + label.slice(0, 100)
      : kind === 'definition'
        ? 'Definition · ' + label.slice(0, 100)
        : kind === 'path'
          ? 'File path'
          : 'Source match',
    test: looksLikeTest(path),
    terms: matched,
  }));
  const covered = new Set(covering.map((lead) => lead.path));
  result.matches = covering.concat(literal.filter((lead) => !covered.has(lead.path))).slice(0, 12);
  const matched = new Set(result.matches.map((x) => x.path));
  const neighbors = new Map<string, Lead>();
  const links: Link[] = [];
  const documents = new Map<string, Detail>();
  function nearby(path: string, line: number, reason: string) {
    if (!matched.has(path) && !neighbors.has(path))
      neighbors.set(path, { path, line, reason, test: looksLikeTest(path), terms: [] });
  }
  for (const item of result.matches) {
    const detail = index.detail(item.path);
    documents.set(item.path, detail);
    if (detail.truncated) result.partial = true;
    const short = item.path.split('/').pop();
    for (const ref of detail.dependents) {
      nearby(ref.path, ref.line, 'Imports ' + short);
    }
    for (const dep of detail.imports) if (dep.target) nearby(dep.target, 1, 'Imported by ' + short);
  }
  // Prefer a mix of tests and implementation neighbors for high fan-in hubs.
  const related = [...neighbors.values()];
  const preferred = related.filter((x) => x.test).slice(0, 3);
  result.related = [...preferred, ...related.filter((x) => !preferred.includes(x))].slice(0, 8);
  if (related.length > result.related.length) result.partial = true;
  for (const item of result.related) documents.set(item.path, index.detail(item.path));
  const windows = new Map<string, { path: string; line: number }>();
  let remaining = 768 * 1024;
  for (const [path, doc] of documents) {
    if (doc.truncated) result.partial = true;
    for (const dep of doc.imports) {
      if (!dep.target || !documents.has(dep.target)) continue;
      if (links.length >= 60) {
        result.partial = true;
        break;
      }
      links.push({ from: path, to: dep.target, line: dep.line, typeOnly: !!dep.typeOnly });
    }
    if (doc.bytes > remaining) {
      result.partial = true;
      continue;
    }
    remaining -= doc.bytes;
    let source: string;
    try {
      source = index.readSource(path);
    } catch {
      result.partial = true;
      continue;
    }
    result.scanned++;
    const sample = codeWindows(source);
    if (sample.partial) result.partial = true;
    const seen = new Set<string>();
    for (const [text, line] of sample.result) {
      const original = windows.get(text);
      if (!original) windows.set(text, { path, line });
      else if (!seen.has(original.path)) {
        seen.add(original.path);
        if (result.duplicates.length >= 10) {
          result.partial = true;
          break;
        }
        result.duplicates.push({ path, line, otherPath: original.path, otherLine: original.line });
      }
    }
  }
  result.imports = links;
  return result;
}

export function investigationBrief(data: Investigation) {
  const rows = (items: Lead[]) =>
    items.map(
      (item) =>
        '- ' + item.path + ':' + item.line + ' · ' + item.reason + (item.test ? ' · possible test' : ''),
    );
  return [
    'Feature investigation · ' + data.terms.join(' / '),
    'Ranked literal matches and static imports. Confirm behavior and test coverage separately.',
    ...(data.partial
      ? ['Results may be incomplete due to index warnings, unavailable source or analysis limits.']
      : []),
    '',
    'Matches',
    ...rows(data.matches),
    '',
    'Related files',
    ...rows(data.related),
    '',
    'Import evidence',
    ...data.imports.map(
      (link) => '- ' + link.from + ':' + link.line + ' → ' + link.to + (link.typeOnly ? ' (type only)' : ''),
    ),
    '',
    'Repeated six-line samples · ' + data.scanned + ' files checked',
    ...data.duplicates.map(
      (copy) => '- ' + copy.path + ':' + copy.line + ' ↔ ' + copy.otherPath + ':' + copy.otherLine,
    ),
    '',
    'Verify',
    '1. Follow the matching definitions and their callers in Flow.',
    [...data.matches, ...data.related].some((x) => x.test)
      ? '2. Inspect the suggested tests and run relevant cases in the project.'
      : '2. No likely tests in this sample. Check integration coverage and add a regression case if needed.',
    '3. Check the affected files in Impact before editing.',
    '',
  ].join('\n');
}
