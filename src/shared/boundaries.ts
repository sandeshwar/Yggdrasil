/** Declarative import boundaries over the indexed, resolved workspace graph. */
export type BoundaryRule = {
  id: string;
  from: string;
  to: string;
  severity?: 'error' | 'warning';
  allow?: string[];
  excludeTypes?: boolean;
};
export type BoundaryPolicy = { version: 1; rules: BoundaryRule[] };
export type BoundaryQuery = { type: 'boundaries'; policy: BoundaryPolicy };
type Link = { from: string; to: string; line: number; typeOnly: boolean };
export type BoundaryReport = {
  version: 1;
  files: number;
  imports: number;
  warnings: number;
  errors: number;
  indexWarnings: number;
  partial: boolean;
  missing: string[];
  rules: { id: string; violations: number; allowed: number }[];
  findings: (Link & { id: string; severity: 'error' | 'warning' })[];
};
export const policyLimit = 64 * 1024;
const inScope = (file: string, path: string) => file === path || file.startsWith(path + '/');
function scope(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    path.trim() === path &&
    !/[\x00-\x1f\\:*?\[\]\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path.split('/').every((p) => p && p !== '.' && p !== '..')
  );
}
export function validBoundaries(value: unknown): value is BoundaryPolicy {
  const policy = value as Partial<BoundaryPolicy> | null;
  if (
    !policy ||
    policy.version !== 1 ||
    !Array.isArray(policy.rules) ||
    !policy.rules.length ||
    policy.rules.length > 64 ||
    Object.keys(policy).some((k) => k !== 'version' && k !== 'rules')
  )
    return false;
  const ids = new Set<string>();
  for (const rule of policy.rules) {
    if (
      !rule ||
      typeof rule.id !== 'string' ||
      !/^[a-zA-Z0-9_.-]{1,64}$/.test(rule.id) ||
      ids.has(rule.id) ||
      !scope(rule.from) ||
      !scope(rule.to) ||
      rule.from === rule.to ||
      (rule.severity !== undefined && rule.severity !== 'error' && rule.severity !== 'warning') ||
      (rule.excludeTypes !== undefined && typeof rule.excludeTypes !== 'boolean') ||
      Object.keys(rule).some((k) => !['id', 'from', 'to', 'severity', 'allow', 'excludeTypes'].includes(k))
    )
      return false;
    ids.add(rule.id);
    if (rule.allow !== undefined) {
      if (
        !Array.isArray(rule.allow) ||
        rule.allow.length > 8 ||
        new Set(rule.allow).size !== rule.allow.length
      )
        return false;
      for (const p of rule.allow) if (!scope(p) || !p.startsWith(rule.to + '/')) return false;
    }
  }
  return new TextEncoder().encode(JSON.stringify(policy)).length <= policyLimit;
}

export function parseBoundaries(text: string): BoundaryPolicy {
  if (new TextEncoder().encode(text).length > policyLimit) throw new Error('The policy exceeds 64 KiB.');
  let policy: unknown;
  try {
    policy = JSON.parse(text);
  } catch {
    throw new Error('The policy must be valid JSON.');
  }
  if (!validBoundaries(policy))
    throw new Error(
      'Use version 1 and 1–64 rules with unique IDs and workspace-relative source and target paths. See docs/boundaries.md for supported fields.',
    );
  return policy;
}

// Visit only exact component prefixes. Never treat path strings as regexes,
// read files, or expand globs from an imported policy.
function prefixes(path: string, visit: (part: string) => void) {
  for (let i = path.indexOf('/'); i >= 0 && i <= 512; i = path.indexOf('/', i + 1)) visit(path.slice(0, i));
  if (path.length <= 512) visit(path);
}
export function checkBoundaries(
  files: Iterable<{ path: string }>,
  imports: Iterable<Link>,
  policy: BoundaryPolicy,
  indexWarnings = 0,
): BoundaryReport {
  if (!validBoundaries(policy)) throw new Error('Invalid boundary policy.');
  const report: BoundaryReport = {
    version: 1,
    files: 0,
    imports: 0,
    warnings: 0,
    errors: 0,
    indexWarnings,
    partial: indexWarnings > 0,
    missing: [],
    rules: policy.rules.map(({ id }) => ({ id, violations: 0, allowed: 0 })),
    findings: [],
  };
  const from = new Map<string, number[]>(),
    missing = new Set<string>();
  for (const [i, rule] of policy.rules.entries()) {
    missing.add(rule.from);
    missing.add(rule.to);
    for (const path of rule.allow ?? []) missing.add(path);
    const indexes = from.get(rule.from);
    if (indexes) indexes.push(i);
    else from.set(rule.from, [i]);
  }
  let remaining = 128 * 1024 * 1024;
  for (const { path } of files) {
    if (report.files >= 1_000_000 || (remaining -= path.length) < 0) {
      report.partial = true;
      break;
    }
    report.files++;
    if (missing.size) prefixes(path, (prefix) => missing.delete(prefix));
  }
  report.missing = [...missing];
  report.partial ||= report.missing.length > 0;
  let previous = '',
    applicable: number[] = [];
  let work = 16_000_000;
  for (const link of imports) {
    if (report.imports >= 2_000_000 || (remaining -= link.from.length + link.to.length) < 0) {
      report.partial = true;
      break;
    }
    if (previous !== link.from) {
      previous = link.from;
      applicable = [];
      prefixes(previous, (prefix) => {
        const indexes = from.get(prefix);
        if (indexes) applicable.push(...indexes);
      });
    }
    if ((work -= applicable.length) < 0) {
      report.partial = true;
      break;
    }
    report.imports++;
    for (const i of applicable) {
      const { to, id, allow, excludeTypes, severity = 'error' } = policy.rules[i];
      if ((excludeTypes && link.typeOnly) || !inScope(link.to, to)) continue;
      if (allow?.some((path) => inScope(link.to, path))) {
        report.rules[i].allowed++;
        continue;
      }
      report.rules[i].violations++;
      if (severity === 'warning') report.warnings++;
      else report.errors++;
      if (report.findings.length < 200)
        report.findings.push({
          id,
          severity,
          from: link.from,
          to: link.to,
          line: link.line,
          typeOnly: link.typeOnly,
        });
    }
  }
  return report;
}
