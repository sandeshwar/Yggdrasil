import { similarity, type StaticModel } from 'mini-semantic-search';
import type { Hit } from './platform.js';
import { looksLikeTest } from './reports/index.js';

export type SemanticQuery = { type: 'semantic'; query: string; dir?: string; withMemory?: boolean };
export type SemanticHit = Hit & { score: number; matched: string[] };
export type SemanticResults = {
  memories?: string[];
  hits: SemanticHit[];
  partial: boolean;
  files: number;
  passages: number;
};
export type Definition = { name: string; line: number };
export type Document = { path: string; symbols: Iterable<Definition> };

const stop = new Set(
  'a an about all am and any are as at be by can code could do does file files find for from function get how i in is it me my of on or please project should show snippet that the their this to use used uses we what when where which who why will with would you src ts tsx js jsx index'.split(
    ' ',
  ),
);
export function terms(input: string) {
  const tokens =
    input
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/(\p{L})\d{3,}\b/gu, '$1')
      .toLowerCase()
      .match(/[\p{L}][\p{L}\p{N}]*/gu) ?? [];
  return [...new Set(tokens.filter((tok) => tok.length > 1 && tok.length <= 64 && !stop.has(tok)))];
}
// A cosine score is a retrieval signal, not a probability. Keep each passage
// small so a large module's unrelated declarations don't dilute a match.
const width = 12;
const cap = 180000;
const blockSize = 1024;
type Passage = { path: string; names: Definition[] };
export class SemanticIndex {
  private blocks: Int8Array[] = [];
  private passages: Passage[] = [];
  private files = 0;
  private partial = false;
  constructor(
    private model: StaticModel,
    docs: Iterable<Document>,
  ) {
    const deadline = performance.now() + 10000;
    // Generated paths and declarations often repeat the same tokens. Avoid
    // retokenizing identical passages within this build. Drop the cache once
    // the compact index is complete.
    const repeated = new Map<string, Float32Array>();
    let characters = 0;
    outer: for (const { path, symbols } of docs) {
      this.files++;
      let group: Definition[] = [];
      let total = 0;
      const add = () => {
        const name = terms(path.split('/').slice(-3).join(' ')).join(' ');
        const body = group.map((d) => terms(d.name).join(' ')).join(' ');
        const phrase = name + ' ' + body;
        let vec = repeated.get(phrase);
        if (!vec) {
          vec = model.embed(phrase);
          if (phrase.length <= 256 && repeated.size < 8192) repeated.set(phrase, vec);
        }
        const slot = this.passages.length % blockSize;
        if (!slot) this.blocks.push(new Int8Array(blockSize * model.dims));
        const block = this.blocks[this.blocks.length - 1];
        for (let j = 0; j < model.dims; j++) block[slot * model.dims + j] = Math.round(vec[j] * 127);
        this.passages.push({ path, names: group });
        group = [];
      };
      for (const def of symbols) {
        if (total++ === 240) {
          this.partial = true;
          break;
        }
        const name = def.name.slice(0, 128);
        characters += name.length;
        group.push({ name, line: def.line });
        if (group.length === width) add();
      }
      if (group.length || total === 0) add();
      characters += path.length;
      if (this.passages.length >= cap || characters > 16000000 || performance.now() > deadline) {
        this.partial = true;
        break outer;
      }
    }
  }
  related(query: string, memories: { title: string; note: string; id: string }[]) {
    const vector = this.model.embed(terms(query).join(' '));
    return memories
      .map(({ title, note, id }) => ({
        id,
        score: Math.max(
          similarity(vector, this.model.embed(terms(title).join(' '))),
          similarity(vector, this.model.embed(terms(note.slice(0, 800)).join(' '))),
        ),
      }))
      .filter((entry) => entry.score > 0.27)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((entry) => entry.id);
  }
  search(query: string, extras: Hit[] = []): SemanticResults {
    const tokens = terms(query);
    const hits: SemanticHit[] = [];
    const result = { partial: this.partial, files: this.files, passages: this.passages.length, hits };
    if (!query.trim()) return result;
    const vector = this.model.embed(tokens.join(' ') || query);
    const best = new Map<string, { score: number; passage: Passage }>();
    const dims = this.model.dims;
    const shortlist = 72;
    let floor = 0.12;
    for (let i = 0; i < this.passages.length; i++) {
      const block = this.blocks[Math.floor(i / blockSize)];
      const offset = (i % blockSize) * dims;
      let score = 0;
      for (let j = 0; j < dims; j++) score += block[offset + j] * vector[j];
      score /= 127;
      if (score <= floor) continue;
      const passage = this.passages[i];
      if ((best.get(passage.path)?.score ?? 0) >= score) continue;
      best.set(passage.path, { score, passage });
      if (best.size > shortlist * 2) {
        const sorted = [...best.values()].sort((a, b) => b.score - a.score);
        floor = sorted[shortlist - 1].score;
        for (const row of sorted.slice(shortlist)) best.delete(row.passage.path);
      }
    }
    function matches(label: string) {
      const names = new Set(terms(label));
      return tokens.filter((t) => names.has(t));
    }
    const similarityTo = (label: string) => similarity(vector, this.model.embed(terms(label).join(' ')));
    const candidates = new Map<string, SemanticHit>();
    const offer = (hit: Hit, weight: number, fromLabel: number) => {
      const matched = matches(hit.label + ' ' + hit.path);
      const overlap = matched.length / Math.max(tokens.length, 1);
      const exact = hit.label.toLowerCase() === query.trim().toLowerCase();
      const test = looksLikeTest(hit.path) && !tokens.some((t) => /^test|^spec/.test(t));
      const score = 0.48 * weight + 0.32 * fromLabel + 0.2 * overlap + (exact ? 0.45 : 0) - (test ? 0.07 : 0);
      if (score < 0.135 || (candidates.get(hit.path)?.score ?? 0) >= score) return;
      candidates.set(hit.path, { ...hit, score, matched });
    };
    for (const {
      score,
      passage: { names, path },
    } of best.values()) {
      const base = path.split('/').pop()!;
      offer({ path, line: 1, label: base, kind: 'path' }, score, similarityTo(base));
      for (const { name, line } of names)
        offer({ path, line, label: name, kind: 'definition' }, score, similarityTo(name));
    }
    for (const hit of extras) {
      const value = similarityTo(hit.label);
      offer(hit, Math.max(best.get(hit.path)?.score ?? 0, value), value);
    }
    const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    hits.push(...ranked.slice(0, 32));
    if (ranked.length > 32) result.partial = true;
    return result;
  }
}

// Keep literal identifier search available even when the vector budget is
// exhausted, and blend exact names with natural-language results.
export function semanticSearch(index: SemanticIndex, query: string, lookup: (word: string) => Hit[]) {
  const termsToFind = new Set<string>();
  if (/^[\p{L}_$][\p{L}\p{N}_$]{2,79}$/u.test(query.trim())) termsToFind.add(query.trim());
  for (const term of terms(query)
    .filter((t) => t.length >= 3)
    .slice(0, 4))
    termsToFind.add(term);
  return index.search(
    query,
    [...termsToFind].flatMap((word) => lookup(word).slice(0, 12)),
  );
}
