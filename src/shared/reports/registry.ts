import type { Detail, Impact } from '../platform.js';

export interface ReportFinding {
  plugin: string;
  level: 'info' | 'warning';
  title: string;
  description: string;
  locations: { path: string; line: number }[];
}

export type Finding = Omit<ReportFinding, 'plugin'>;
export interface ReportPlugin {
  name: string;
  analyze(detail: Readonly<Detail>, impact: Readonly<Impact>): readonly Finding[];
}

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !/[\x00-\x1F]/.test(value) && !!value.trim();

function rows<T extends object>(source: T[], limit: number): T[] {
  const copy = source.slice(0, limit).map((row) => Object.freeze({ ...row }));
  Object.freeze(copy);
  return copy;
}

// Freeze a bounded copy so a faulty extension cannot modify UI state or the next plugin's inputs.
function snapshot(detail: Detail, impact: Impact) {
  const file = Object.freeze({
    ...detail,
    imports: rows(detail.imports, 500),
    dependents: rows(detail.dependents, 500),
    symbols: rows(detail.symbols, 500),
    truncated:
      detail.truncated ||
      [detail.imports, detail.dependents, detail.symbols].some((list) => list.length > 500),
  });
  const cycle = impact.cycle.slice(0, 1501);
  Object.freeze(cycle);
  const graph = Object.freeze({
    affected: rows(impact.affected, 1500),
    cycle,
    truncated: impact.truncated || impact.affected.length > 1500 || impact.cycle.length > 1501,
  });
  const allowed = new Set([file.path, ...cycle]);
  for (const row of file.dependents) allowed.add(row.path);
  for (const row of graph.affected) allowed.add(row.path);
  for (const row of file.imports) if (row.target) allowed.add(row.target);
  return { file, graph, allowed };
}

function validate(
  plugin: string,
  result: Finding,
  paths: Set<string>,
  file: Detail,
): ReportFinding | undefined {
  const { level, title, description, locations } = result;
  if (
    (level !== 'info' && level !== 'warning') ||
    !text(title, 100) ||
    !text(description, 500) ||
    !Array.isArray(locations)
  )
    return;
  const evidence: ReportFinding['locations'] = [];
  for (const { path, line } of locations.slice(0, 20)) {
    if (!paths.has(path) || !text(path, 4096) || !Number.isSafeInteger(line) || line < 1) continue;
    if (
      line > (path === file.path ? file.lines : 2_000_000) ||
      /[\\:]/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      continue;
    if (!evidence.some((other) => other.path === path && other.line === line)) evidence.push({ path, line });
    if (evidence.length === 5) break;
  }
  if (evidence.length) return { plugin, level, title, description, locations: evidence };
}

/** Trusted build-time extensions only. Only reviewed application code can run here. */
export function createReporter(plugins: readonly ReportPlugin[]) {
  const registry = new Map<string, ReportPlugin['analyze']>();
  for (const plugin of plugins) {
    if (text(plugin?.name, 64) && typeof plugin.analyze === 'function' && !registry.has(plugin.name)) {
      registry.set(plugin.name, plugin.analyze);
    }
  }
  return function report(detail: Detail, impact: Impact): ReportFinding[] {
    const { file, graph, allowed } = snapshot(detail, impact);
    const findings: ReportFinding[] = [];
    for (const [name, analyze] of registry) {
      try {
        const results = analyze(file, graph);
        if (!Array.isArray(results)) continue;
        for (const result of results.slice(0, 3)) {
          const item = result && validate(name, result, allowed, file);
          if (item) findings.push(item);
          if (findings.length === 12) return findings;
        }
      } catch {
        // Preserve findings from other plugins if a check fails.
      }
    }
    return findings;
  };
}
