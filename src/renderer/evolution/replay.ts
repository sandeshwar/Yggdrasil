import { applyCoverage, overlays, type Coverage } from './coverage';
import type { EvolutionFile, EvolutionResult } from '../../shared/evolution';

export const metrics = {
  churn: 'Churn',
  frequency: 'Change frequency',
  ownership: 'Ownership concentration',
  authors: 'Contributors',
  ...overlays,
};
export type Metric = keyof typeof metrics;
interface Activity {
  frame: number;
  author: string;
  additions: number;
  deletions: number;
  delta: number;
  uncounted: number;
  files: { path: string; lines: number }[];
}
interface Area {
  key: string;
  label: string;
  folder: boolean;
  baseline: number | null;
  activity: Activity[];
}

export interface Snapshot {
  area: Area;
  files: number | null;
  delta: number;
  additions: number;
  deletions: number;
  uncounted: number;
  churn: number;
  frequency: number;
  authors: number;
  ownership: number;
  contributions: Map<string, number>;
  reported: number;
  lines: number;
  missed: number;
  gap: number;
  complexity: number;
  exposure: number;
}

export function measure(area: Area, frame: number): Snapshot {
  const contributions = new Map<string, number>();
  let delta = 0,
    additions = 0,
    deletions = 0,
    frequency = 0,
    uncounted = 0,
    lead = 0;
  for (const event of area.activity) {
    if (event.frame > frame) break;
    delta += event.delta;
    additions += event.additions;
    deletions += event.deletions;
    frequency++;
    uncounted += event.uncounted;
    const count = (contributions.get(event.author) ?? 0) + 1;
    contributions.set(event.author, count);
    lead = Math.max(lead, count);
  }
  return {
    area,
    files: area.baseline === null ? null : area.baseline + delta,
    delta,
    additions,
    deletions,
    uncounted,
    churn: additions + deletions,
    frequency,
    authors: contributions.size,
    ownership: frequency ? Math.round((100 * lead) / frequency) : 0,
    contributions,
    reported: 0,
    lines: 0,
    missed: 0,
    gap: -1,
    complexity: -1,
    exposure: -1,
  };
}

// Resolve one folder at a time. Reverse the sparse edit log once to obtain
// the baseline inventory, then record only commits affecting each child.
// Memory scales with changed paths and children, not files × snapshots.
export function replay(history: EvolutionResult, dir: string) {
  const prefix = dir ? dir + '/' : '';
  function make(key: string, label: string, folder: boolean): Area {
    return { key, label, folder, baseline: history.tip === null ? null : 0, activity: [] };
  }
  const all = make(prefix, dir || 'Root', true);
  const areas = new Map<string, Area>();
  function child(path: string) {
    if (!path.startsWith(prefix)) return;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf('/');
    const label = slash < 0 ? rest : rest.slice(0, slash + 1);
    const key = prefix + label;
    if (!areas.has(key)) areas.set(key, make(key, label, slash >= 0));
    return areas.get(key)!;
  }
  for (const file of history.tip ?? []) {
    const area = child(file);
    if (area && area.baseline !== null && all.baseline !== null) {
      area.baseline++;
      all.baseline++;
    }
  }
  history.commits.forEach((commit, index) => {
    const frame = index + 1;
    function record(area: Area, path: string, delta: number, file?: EvolutionFile) {
      let event = area.activity[area.activity.length - 1];
      if (!event || event.frame !== frame) {
        event = {
          frame,
          author: commit.author,
          delta: 0,
          additions: 0,
          deletions: 0,
          uncounted: 0,
          files: [],
        };
        area.activity.push(event);
      }
      if (area.baseline !== null) area.baseline -= delta;
      event.delta += delta;
      const additions = file?.additions ?? 0;
      const deletions = file?.deletions ?? 0;
      event.additions += additions;
      event.deletions += deletions;
      if (file && file.kind !== 'text') event.uncounted++;
      event.files.push({ path, lines: additions + deletions });
    }
    for (const file of commit.files) {
      const next = child(file.path);
      const old = file.oldPath ? child(file.oldPath) : undefined;
      const gain = file.status === 'A' || file.status === 'R' ? 1 : file.status === 'D' ? -1 : 0;
      // A pure move records one commit per affected area and credits any
      // line edits to the destination once. Within an area its net size is zero.
      if (old && old !== next) record(old, file.oldPath!, -1);
      if (next) record(next, file.path, old === next ? 0 : gain, file);
      if (next || old)
        record(
          all,
          next ? file.path : file.oldPath!,
          (next ? gain : 0) - (old ? 1 : 0),
          next ? file : undefined,
        );
    }
  });
  const peaks = { churn: 0, frequency: 0, ownership: 100, authors: 0, gap: 100, complexity: 0, exposure: 0 };
  for (const area of areas.values()) {
    if (!area.activity.length) continue;
    const final = measure(area, history.commits.length);
    for (const key of ['churn', 'frequency', 'authors'] as const)
      peaks[key] = Math.max(peaks[key], final[key]);
  }
  return { areas, all, peaks };
}

export function atFrame(tape: ReturnType<typeof replay>, frame: number, metric: Metric, report?: Coverage) {
  const rows: Snapshot[] = [];
  for (const area of tape.areas.values()) {
    const row = measure(area, frame);
    if (row.files || row.frequency) rows.push(row);
  }
  const summary = measure(tape.all, frame);
  if (report) applyCoverage(report, summary, rows);
  rows.sort(
    (a, b) =>
      b[metric] - a[metric] ||
      b.churn - a.churn ||
      (b.files ?? 0) - (a.files ?? 0) ||
      a.area.key.localeCompare(b.area.key),
  );
  const peak =
    metric === 'exposure' || metric === 'complexity'
      ? Math.max(0, rows[0]?.[metric] ?? 0)
      : tape.peaks[metric];
  return { rows, summary, peak };
}

export function heat(value: number, peak: number, metric: Metric) {
  if (value < 0) return -1;
  if (!value || !peak) return 0;
  const ratio = metric === 'churn' ? Math.log1p(value) / Math.log1p(peak) : value / peak;
  return Math.max(1, Math.min(5, Math.ceil(5 * ratio)));
}

export function hottest(snapshot: Snapshot, frame: number) {
  const paths = new Map<string, { path: string; lines: number; frequency: number; last: number }>();
  for (const event of snapshot.area.activity) {
    if (event.frame > frame) break;
    for (const { path, lines } of event.files) {
      const row = paths.get(path) ?? { path, lines: 0, frequency: 0, last: 0 };
      row.lines += lines;
      row.frequency++;
      row.last = event.frame;
      paths.set(path, row);
    }
  }
  return [...paths.values()].sort(
    (a, b) => b.lines - a.lines || b.frequency - a.frequency || a.path.localeCompare(b.path),
  );
}
