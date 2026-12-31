import { similarity, type StaticModel } from 'mini-semantic-search';
import type { Hit } from './platform.js';
import { passages, type Definition } from './passages.js';
import { queryStems, type Ranked } from './rank.js';
import { looksLikeTest } from './reports/index.js';
import { sameWord, wordPattern, words } from './words.js';

export type SemanticQuery = { type: 'semantic'; query: string; dir?: string; withMemory?: boolean };
export type SemanticHit = Hit & { score: number; matched: string[] };
export type SemanticResults = {
  memories?: string[];
  hits: SemanticHit[];
  /** Some files in scope have no vectors yet, so only their words were searched. */
  partial: boolean;
  /** More files matched than were returned. */
  more: boolean;
  files: number;
  passages: number;
};

/** The vectors of one file, one row per passage. */
export type Vectors = {
  passages: { line: number; names: Definition[] }[];
  data: Int8Array;
  /** The version of the file they describe, for storing them. */
  stamp?: string;
};
export type Document = { symbols: Definition[]; source?: string; stamp?: string };
export interface VectorStore {
  load(): Iterable<[path: string, vectors: Vectors]>;
  save(entries: [path: string, vectors: Vectors][]): void;
}

const inside = (path: string, dir: string) => !dir || path.startsWith(dir + '/');
// 256 bytes each, so at most about 75 MB.
const cap = 300000;
const isProse = (path: string) => /\.(?:md|mdx|txt|json|ya?ml|css|svg|html|xml)$/i.test(path);
const wantsTests = (query: string) => /\b(?:tests?|specs?)\b/i.test(query);

export class SemanticIndex {
  private files = new Map<string, Vectors>();
  private count = 0;
  private complete = new Set<string>();
  constructor(
    private model: StaticModel,
    private store?: VectorStore,
  ) {
    for (const [path, vectors] of store?.load() ?? []) this.keep(path, vectors);
  }

  private keep(path: string, vectors: Vectors) {
    this.files.set(path, vectors);
    this.count += vectors.passages.length;
  }

  private embed(path: string, { symbols, source, stamp }: Document): Vectors {
    const { dims } = this.model;
    const parts = passages(path, symbols, source);
    const data = new Int8Array(parts.length * dims);
    parts.forEach(({ text }, i) => {
      const vector = this.model.embed(text);
      for (let j = 0; j < dims; j++) data[i * dims + j] = Math.round(vector[j] * 127);
    });
    return {
      passages: parts.map(({ line, names }) => ({ line, names })),
      stamp,
      data,
    };
  }

  /**
   * Add missing files until the time runs out. The next call continues, so a
   * large repository becomes complete over a few searches.
   */
  extend(first: string[], all: () => Iterable<string>, read: (path: string) => Document, scope: Scope) {
    if (this.complete.has('') || this.complete.has(scope.dir)) return;
    const deadline = performance.now() + scope.budget;
    const added: [string, Vectors][] = [];
    const add = (path: string) => {
      if (this.files.has(path)) return true;
      if (this.count >= cap || performance.now() > deadline) return false;
      let doc: Document;
      try {
        doc = read(path);
      } catch {
        // The file changed after indexing. The next refresh picks it up.
        scope.failed?.(path);
        return true;
      }
      const vectors = this.embed(path, doc);
      this.keep(path, vectors);
      added.push([path, vectors]);
      return true;
    };
    let done = first.every(add);
    if (done)
      for (const path of all())
        if (!add(path)) {
          done = false;
          break;
        }
    if (done) this.complete.add(scope.dir);
    if (added.length) this.store?.save(added);
  }

  /** The best passage of each file in scope, and how much of the scope was searched. */
  closest(query: string, dir = '') {
    const { dims } = this.model;
    const vector = this.model.embed(query);
    const tests = wantsTests(query);
    const best = new Map<string, { score: number; passage: Vectors['passages'][number] }>();
    let count = 0;
    const partial = !this.complete.has('') && !this.complete.has(dir);
    const known = vector.some((value) => value !== 0);
    for (const [path, { passages, data }] of this.files) {
      if (!inside(path, dir)) continue;
      count += passages.length;
      if (!known) continue;
      let top = -Infinity;
      let at = 0;
      for (let i = 0; i < passages.length; i++) {
        let sum = 0;
        for (let j = 0, o = i * dims; j < dims; j++) sum += data[o + j] * vector[j];
        if (sum > top) {
          top = sum;
          at = i;
        }
      }
      const weight = !tests && looksLikeTest(path) ? 0.8 : isProse(path) ? 0.85 : 1;
      if (passages.length) best.set(path, { score: (top / 127) * weight, passage: passages[at] });
    }
    return { best, count, partial };
  }

  similarTo(query: string) {
    const vector = this.model.embed(query);
    return (text: string) => similarity(vector, this.model.embed(words(text).join(' ')));
  }

  related(query: string, memories: { title: string; note: string; id: string }[]) {
    const score = this.similarTo(terms(query).join(' '));
    return memories
      .map(({ title, note, id }) => ({
        id,
        score: Math.max(score(terms(title).join(' ')), score(terms(note.slice(0, 800)).join(' '))),
      }))
      .filter((entry) => entry.score > 0.27)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((entry) => entry.id);
  }
}

const stop = new Set(
  'a an about all am and any are as at be by can code could do does file files find for from function get how i in is it me my of on or please project should show snippet that the their this to use used uses we what when where which who why will with would you src ts tsx js jsx index'.split(
    ' ',
  ),
);
export function terms(input: string) {
  const tokens = words(input.replace(/(\p{L})\d{3,}\b/gu, '$1')).filter((word) => /^\p{L}/u.test(word));
  return [...new Set(tokens.filter((tok) => tok.length > 1 && tok.length <= 64 && !stop.has(tok)))];
}

export type Scope = {
  dir: string;
  limit: number;
  /** Whether file contents may influence or appear in the results. */
  text: boolean;
  /** Milliseconds for adding vectors before answering with what is there. */
  budget: number;
  /** Told about files whose text no longer matches the index. */
  failed?: (path: string) => void;
};
/** What both the desktop and the browser index provide for a search by meaning. */
export interface MeaningSource {
  rank(query: string, limit: number, dir: string, text: boolean): Ranked[];
  paths(dir: string): Iterable<string>;
  fileCount(dir: string): number;
  /** Definitions with exactly this name. */
  named(name: string, dir: string): Hit[];
  definitions(path: string): Definition[];
  stamp?(path: string): string;
  readSource(path: string): string;
}

/** The line where the rarest words of a question come together. */
function locate(source: string, stems: string[]) {
  const lines = source.split(/\r\n|[\r\n]/);
  const found = stems
    .map((root) => {
      const pattern = wordPattern(root);
      return lines.flatMap((text, i) => (text.search(pattern) >= 0 ? [i] : []));
    })
    .filter((at) => at.length);
  const own = new Map<number, number>();
  for (const at of found) for (const i of at) own.set(i, (own.get(i) ?? 0) + 1 / Math.sqrt(at.length));
  let best = -1;
  let top = 0;
  for (const [i, value] of own) {
    let score = value;
    for (const near of [i - 2, i - 1, i + 1, i + 2]) score += 0.5 * (own.get(near) ?? 0);
    if (score > top || (score === top && i < best)) {
      top = score;
      best = i;
    }
  }
  if (best >= 0) return { line: best + 1, label: lines[best].trim().slice(0, 180) };
}

/** Names written as in code. A plain word counts only when it is the whole query. */
function identifiers(query: string) {
  const tokens = query.match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu) ?? [];
  if (tokens[0] === query.trim()) return tokens;
  return [...new Set(tokens)].filter((name) => /[\p{Ll}\p{N}]\p{Lu}|[^_]_[^_]/u.test(name)).slice(0, 4);
}

const candidates = 60;
const share = 0.35;
/** Below this, a file without any of the words is unrelated. */
const floor = 0.25;

/**
 * Answer a question with both words and meaning. Words find the names people
 * remember, meaning finds code that is described differently, and neither is
 * reliable enough to decide alone. Without a loaded model only words count.
 */
export function find(index: MeaningSource, meanings: SemanticIndex | undefined, query: string, scope: Scope) {
  const { dir, limit, text } = scope;
  const files = index.fileCount(dir);
  const result: SemanticResults = { hits: [], files, passages: 0, partial: false, more: false };
  if (!query.trim()) return result;
  const stems = queryStems(query);
  const lexical = index.rank(query, 300, dir, text);
  const sources = new Map<string, string | undefined>();
  const read = (path: string) => {
    if (!text) return;
    if (!sources.has(path)) {
      let source;
      try {
        source = index.readSource(path);
      } catch {
        // Keep the hit. Opening it reports that the file has changed.
        scope.failed?.(path);
      }
      sources.set(path, source);
    }
    return sources.get(path);
  };
  // The text index matches parts of words. Discount files where "sign" only
  // occurs inside "signature".
  const present = (path: string, matched: string[]) => {
    const source = read(path);
    if (source === undefined) return matched;
    const parts = words(path);
    return matched.filter(
      (root) => parts.some((part) => sameWord(part, root)) || source.search(wordPattern(root)) >= 0,
    );
  };
  const checked = lexical.map((hit, i) => {
    if (i >= candidates || !text) return hit;
    const matched = present(hit.path, hit.matched);
    return { ...hit, matched, score: hit.score * (matched.length / hit.matched.length) };
  });
  meanings?.extend(
    lexical.slice(0, candidates).map((hit) => hit.path),
    () => index.paths(dir),
    (path) => ({
      stamp: index.stamp?.(path),
      symbols: index.definitions(path),
      ...(text ? { source: index.readSource(path) } : {}),
    }),
    scope,
  );
  const { best, count, partial } = meanings?.closest(query, dir) ?? {
    best: new Map() as ReturnType<SemanticIndex['closest']>['best'],
    count: 0,
    partial: true,
  };
  Object.assign(result, { passages: count, partial });
  const topWords = checked.reduce((max, hit) => Math.max(max, hit.score), 0);
  let topMeaning = 0;
  for (const { score } of best.values()) topMeaning = Math.max(topMeaning, score);
  const strength = Math.max(topMeaning, topWords) || 1;
  const known = new Map(checked.filter((hit) => hit.score > 0).map((hit) => [hit.path, hit]));
  // Someone who writes a whole name wants its definition.
  const exact = identifiers(query).flatMap((name) => index.named(name, dir));
  const owners = new Map<string, Hit>();
  for (const hit of exact) if (!owners.has(hit.path)) owners.set(hit.path, hit);
  const ranked: { path: string; score: number }[] = [];
  for (const path of new Set([...owners.keys(), ...known.keys(), ...best.keys()])) {
    const meaning = best.get(path)?.score ?? 0;
    const hit = known.get(path);
    if (!hit && meaning < floor && !owners.has(path)) continue;
    const score =
      (1 - share) * (topMeaning > 0 ? Math.max(0, meaning) / topMeaning : 0) +
      share * (hit ? hit.score / topWords : 0);
    ranked.push({ path, score: (score + Number(owners.has(path))) * strength });
  }
  ranked.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  result.more = ranked.length > limit;
  const similar = meanings?.similarTo(query) ?? (() => 0);
  const covers = (name: string) => {
    const parts = words(name);
    return stems.filter((root) => parts.some((part) => sameWord(part, root))).length;
  };
  for (const { path, score } of ranked.slice(0, limit)) {
    const hit = known.get(path);
    const near = best.get(path)?.passage.names ?? [];
    const options = near.concat(hit?.kind === 'definition' ? { name: hit.label, line: hit.line } : []);
    const owner = owners.get(path);
    let name: Definition | undefined = owner && { name: owner.label, line: owner.line };
    let quality = -Infinity;
    for (const option of owner ? [] : options) {
      const value = covers(option.name) * 2 + similar(option.name);
      if (value > quality) [name, quality] = [option, value];
    }
    const matched = present(
      path,
      stems.filter((root) => text || hit?.matched.includes(root)),
    );
    // An unrelated name around the words is less use than the words themselves.
    if (name && !owner && !covers(name.name) && matched.length * 2 >= stems.length) name = undefined;
    const source = name ? undefined : read(path);
    const line = source === undefined ? undefined : locate(source, stems);
    result.hits.push({
      path,
      score,
      matched,
      ...(name
        ? { line: name.line, label: name.name, kind: 'definition' }
        : line
          ? { ...line, kind: 'text' }
          : { line: 1, label: path.slice(path.lastIndexOf('/') + 1), kind: 'path' }),
    });
  }
  return result;
}
