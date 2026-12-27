// Score lines within a retrieved file, independent of filenames and past fixes.
// Only counts and a generic description escape this module. The local query can
// contain credentials or a user's log, so never emit the terms themselves.
export type StatementHint = {
  line: number;
  matches: number;
  nearby: number;
  kind: string;
  strength: number;
};
const ignored = new Set(
  'the this that those with are into does not from was will when how has have and may before after new for too during due could would should error failure failed fail fails missing unexpected unexpectedly using what cannot used exception expected without where'.split(
    ' ',
  ),
);
function stem(token: string) {
  if (token.length < 5) return token;
  if (token.endsWith('ies')) return token.slice(0, -3) + 'y';
  return token.replace(/(?:ing|ed|s)$/, '').replace(/e$/, '');
}
function terms(text: string) {
  const words = text.match(/[\p{L}\p{N}_$]+/gu) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (word.length > 80) continue;
    const parts = word.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
    for (const part of [word, ...parts.split(/[_ $]+/)]) {
      const lower = part.toLowerCase();
      if (lower.length >= 3 && !ignored.has(lower) && !/^\d+$/.test(lower)) result.add(stem(lower));
    }
  }
  return result;
}

function kind(text: string) {
  if (/^\s*(?:#|\/\/|\/\*|\*|import\b|from\b|["']{3})/.test(text)) return '';
  if (/\b(?:throw|raise|panic|assert)\b/.test(text)) return 'Error or assertion';
  if (/\b(?:if|else|switch|case|while|elif|unless)\b|\?\?/.test(text)) return 'Condition';
  if (/^\s*(?:export\s+)?(?:async\s+)?(?:class|interface|function|def|type|enum|struct|func|fn)\b/.test(text))
    return 'Declaration';
  if (/\breturn\b/.test(text)) return 'Return statement';
  if (/[)\]$\w]\s*\(/.test(text)) return 'Possible call';
  if (/(?:^|[^=!<>])=(?![=>])/.test(text)) return 'Assignment';
  return 'Source line';
}

export const scanLines = 500;

export function localize(
  query: string,
  lines: string[],
  start: number,
  suggested: number,
): StatementHint | undefined {
  const wanted = terms(query.slice(0, 256));
  if (!wanted.size) return;
  const counts = new Map<string, number>();
  const rows = lines.slice(0, scanLines).map((line) => {
    if (!line.trim() || line.length > 1024) return { kind: '', hits: [] };
    const hits = [...terms(line)].filter((term) => wanted.has(term));
    for (const hit of hits) counts.set(hit, (counts.get(hit) ?? 0) + 1);
    return { kind: kind(line), hits };
  });
  const weight = (term: string) => Math.min(4, 1 + Math.log2((rows.length + 1) / (counts.get(term)! + 1)));
  let best = 0;
  let hint: StatementHint | undefined;
  for (const [i, row] of rows.entries()) {
    if (!row.kind || !row.hits.length) continue;
    const nearby = new Map<string, number>();
    for (let j = Math.max(0, i - 4); j <= Math.min(rows.length - 1, i + 4); j++) {
      if (j === i) continue;
      for (const hit of rows[j].hits) {
        if (!row.hits.includes(hit)) {
          const proximity = (rows[j].kind ? 1 : 0.6) / (1 + Math.abs(i - j));
          nearby.set(hit, Math.max(nearby.get(hit) ?? 0, proximity));
        }
      }
    }
    const direct = row.hits.reduce((sum, hit) => sum + weight(hit), 0);
    const surrounding = [...nearby].reduce((sum, [hit, proximity]) => sum + weight(hit) * proximity, 0);
    const boost = row.kind === 'Source line' ? 0 : row.kind === 'Declaration' ? 0.25 : 0.6;
    // Prefer the retrieved definition for equally supported statements.
    const score = direct + surrounding + boost + (i + start === suggested ? 0.45 : 0);
    if (score <= best) continue;
    best = score;
    hint = {
      line: start + i,
      matches: row.hits.length,
      nearby: nearby.size,
      kind: row.kind,
      strength: Math.min(8, row.hits.length * 2 + nearby.size),
    };
  }
  return hint;
}
