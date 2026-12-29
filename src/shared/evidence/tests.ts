import { validLine } from '../indexValidation.js';
import { looksLikeTest } from '../reports/index.js';
import type { Detail, Hit, Impact } from '../platform.js';

export type RankedTest = {
  path: string;
  depth: number;
  line: number;
  evidence: string[];
  uncertain?: boolean;
};

// Stable sorting preserves breadth-first order for ties. A literal is a
// location to inspect, never proof of an assertion or even executable code.
export function rankTests(
  affected: Impact['affected'],
  dependents: Detail['dependents'],
  hits: Pick<Hit, 'path' | 'line'>[],
): RankedTest[] {
  const matches = new Map<string, number>();
  for (const { path, line } of hits) {
    if (validLine(line) && line < (matches.get(path) ?? Infinity)) matches.set(path, line);
  }
  const imports = new Map(dependents.filter((d) => validLine(d.line)).map(({ path, line }) => [path, line]));
  const candidates = new Map<string, RankedTest>();
  for (const { path, depth } of affected) {
    if (!looksLikeTest(path) || candidates.has(path)) continue;
    const literal = matches.get(path);
    // Directory-only matches include fixtures, helpers and support code.
    const uncertain = !looksLikeTest(path.slice(path.lastIndexOf('/') + 1));
    candidates.set(path, {
      path,
      depth,
      line: literal ?? imports.get(path) ?? 1,
      evidence: literal ? ['literal', 'import_path'] : ['import_path'],
      ...(uncertain ? { uncertain: true } : {}),
    });
  }
  return [...candidates.values()].sort(
    (a, b) => Number(matches.has(b.path)) - Number(matches.has(a.path)) || a.depth - b.depth,
  );
}
