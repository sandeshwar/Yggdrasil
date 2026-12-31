import type { Hit } from './platform.js';
import { looksLikeTest } from './reports/index.js';
import { sameWord, stem, words } from './words.js';

/** Occurrences of one word stem, per file. */
export type StemMatches = {
  /** Relative strength of the body text in each file, 0 to 1. */
  body: Map<string, number>;
  symbols: { path: string; name: string; line: number }[];
};
export interface RankIndex {
  fileCount(): number;
  stem(text: string): StemMatches;
}
export type Ranked = Hit & { score: number; matched: string[] };

const stop = new Set(
  'a an about all am and any are as at be by can code could do does done file files find for from function get goes happen happens how i in into is it its make makes me my new no not of on or our out please project should show so some that the their them then there these this to use used uses using via want was we were what when where which who why will with work works would you your add implement implemented implementation change changes'.split(
    ' ',
  ),
);

export function queryStems(query: string) {
  const all = words(query).filter((word) => word.length > 2);
  const useful = all.filter((word) => !stop.has(word));
  return [...new Set((useful.length ? useful : all).map(stem))].slice(0, 10);
}

/**
 * Rank files by how well rare query words are covered across the path, the
 * declared names and the text. Every word counts once per place, so a
 * repeated word cannot outweigh a file that covers the whole question.
 */
export function rankFiles(index: RankIndex, query: string, limit: number): Ranked[] {
  const stems = queryStems(query);
  const total = Math.max(1, index.fileCount());
  const wantsTests = /\b(?:tests?|specs?)\b/i.test(query);
  type Row = { score: number; matched: string[]; line: number; label: string; kind: string; best: number };
  const rows = new Map<string, Row>();
  let sum = 0;
  for (const root of stems) {
    const { body, symbols } = index.stem(root);
    const names = new Map<string, { name: string; line: number; strength: number; count: number }>();
    for (const { path, name, line } of symbols) {
      const parts = words(name);
      // A short name made mostly of query words is a better match.
      const exact = parts.some((part) => sameWord(part, root));
      const strength = (exact ? 1 : 0.4) / Math.sqrt(Math.max(1, parts.length));
      const known = names.get(path);
      if (known) known.count++;
      if (!known) names.set(path, { name, line, strength, count: 1 });
      else if (strength > known.strength) Object.assign(known, { name, line, strength });
    }
    const files = new Set([...body.keys(), ...names.keys()]);
    const idf = Math.log(1 + (total - files.size + 0.5) / (files.size + 0.5));
    sum += idf;
    for (const path of files) {
      const parts = words(path.slice(0, path.lastIndexOf('.') > 0 ? path.lastIndexOf('.') : undefined));
      const base = words(path.slice(path.lastIndexOf('/') + 1));
      const inBase = base.some((part) => sameWord(part, root));
      const inPath = inBase || parts.some((part) => sameWord(part, root));
      const symbol = names.get(path);
      const value =
        1.2 * (body.get(path) ?? 0) +
        (inBase ? 1.6 : inPath ? 0.8 : 0) +
        (symbol ? 1.1 * symbol.strength + 0.15 * Math.min(4, Math.log2(symbol.count + 1)) : 0);
      const row = rows.get(path) ?? { score: 0, matched: [], line: 1, label: path, kind: 'path', best: 0 };
      row.score += idf * value;
      row.matched.push(root);
      if (symbol && idf * symbol.strength > row.best)
        Object.assign(row, {
          best: idf * symbol.strength,
          line: symbol.line,
          label: symbol.name,
          kind: 'definition',
        });
      rows.set(path, row);
    }
  }
  return [...rows]
    .map(([path, { score, matched, line, label, kind }]) => {
      const coverage = matched.length / Math.max(1, stems.length);
      const penalty =
        !wantsTests && looksLikeTest(path)
          ? 0.45
          : /\.(?:md|mdx|txt|json|ya?ml|css|svg)$/i.test(path)
            ? 0.6
            : 1;
      return {
        path,
        line,
        label: kind === 'path' ? path.slice(path.lastIndexOf('/') + 1) : label,
        kind,
        matched,
        score: ((score / Math.max(sum, 1e-6)) * (0.4 + 0.6 * coverage) * penalty) / 3,
      };
    })
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1))
    .slice(0, limit);
}
