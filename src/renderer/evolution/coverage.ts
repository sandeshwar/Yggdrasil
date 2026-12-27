import { validReviewPath } from '../../shared/review';
import type { Snapshot } from './replay';

export const coverageLimit = 2 * 1024 * 1024;
type CoverageFile = { lines: Map<number, boolean>; complexity: number | null };
export type Coverage = { commit?: string; files: Map<string, CoverageFile>; skipped: number };
const invalid = 'Use Cobertura XML with relative class filenames and per-line hit counts.';

// Parse an inert XML document. No source roots, links, declarations or
// filesystem paths from the report are resolved or handed to the platform.
export function parseCoverage(text: string, tip: string[]): Coverage {
  if (text.length > coverageLimit) throw new Error('Choose a coverage report up to 2 MiB.');
  if (/<!\s*(?:DOCTYPE|ENTITY)|<\?(?!xml\s)/i.test(text))
    throw new Error('Remove XML DTDs, entity declarations and processing instructions before import.');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.documentElement.tagName !== 'coverage' || xml.querySelector('parsererror'))
    throw new Error(invalid);
  const tracked = new Set(tip);
  const files = new Map<string, CoverageFile>();
  let skipped = 0;
  const classes = xml.querySelectorAll('coverage > packages > package > classes > class');
  if (classes.length > 10000) throw new Error('Use a report with up to 10,000 classes.');
  for (const entry of Array.from(classes)) {
    const path = (entry.getAttribute('filename') ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!validReviewPath(path) || !tracked.has(path)) {
      skipped++;
      continue;
    }
    const lines = entry.querySelectorAll(':scope > lines > line');
    if (!lines.length) {
      skipped++;
      continue;
    }
    const record = files.get(path) ?? { lines: new Map<number, boolean>(), complexity: null };
    for (const line of Array.from(lines)) {
      const id = line.getAttribute('number') ?? '';
      const hits = line.getAttribute('hits') ?? '';
      if (!/^[1-9]\d{0,8}$/.test(id) || !/^\d{1,15}$/.test(hits)) throw new Error(invalid);
      // Classes in a file can share a source line. Count the line once and
      // consider it covered if any class reports a nonzero hit count.
      record.lines.set(+id, record.lines.get(+id) === true || +hits > 0);
    }
    const complexity = entry.getAttribute('complexity') ?? '';
    if (/^\d{1,8}(?:\.\d{1,8})?$/.test(complexity) && Number(complexity) > 0)
      record.complexity = Math.max(record.complexity ?? 0, Number(complexity));
    files.set(path, record);
  }
  if (!files.size)
    throw new Error(
      'No line coverage matched this Git inventory. Use workspace-relative filenames and check your folder scope.',
    );
  const commit = xml.documentElement.getAttribute('commit');
  return { files, skipped, ...(commit !== null ? { commit: commit.trim().toLowerCase() } : {}) };
}

export const overlays = {
  gap: 'Coverage gaps',
  complexity: 'Reported complexity',
  exposure: 'Change exposure',
};
export function applyCoverage(report: Coverage, summary: Snapshot, rows: Snapshot[]) {
  const byArea = new Map(rows.map((row) => [row.area.key, row]));
  const changes = new Map<string, number>();
  for (const event of summary.area.activity)
    for (const { path } of event.files) changes.set(path, (changes.get(path) ?? 0) + 1);
  const prefix = summary.area.key;
  for (const [path, file] of report.files) {
    if (!path.startsWith(prefix)) continue;
    const end = path.indexOf('/', prefix.length);
    const row = byArea.get(end < 0 ? path : path.slice(0, end + 1));
    if (!row) continue;
    let missed = 0;
    for (const covered of file.lines.values()) if (!covered) missed++;
    for (const area of [summary, row]) {
      area.reported++;
      area.lines += file.lines.size;
      area.missed += missed;
      area.gap = Math.round((100 * area.missed) / area.lines);
      if (file.complexity !== null) area.complexity = Math.max(area.complexity, file.complexity);
      area.exposure = Math.max(0, area.exposure) + missed * (changes.get(path) ?? 0);
    }
  }
}
