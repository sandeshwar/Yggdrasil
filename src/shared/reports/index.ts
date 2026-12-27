import { createReporter, type ReportPlugin } from './registry.js';

export { createReporter };
export type { Finding, ReportPlugin, ReportFinding } from './registry.js';

export function isLocalImport(language: string, specifier: string) {
  if (language === 'Python') return /^\.+[\p{L}_]/u.test(specifier);
  if (language === 'Rust') return /^(?:crate|super|self)::\w/.test(specifier);
  return specifier.startsWith('./') || specifier.startsWith('../');
}

const imports: ReportPlugin = {
  name: 'Local imports',
  analyze(detail) {
    const missing = detail.imports.filter(
      (item) => !item.target && isLocalImport(detail.language, item.specifier),
    );
    if (!missing.length) return [];
    const sample = missing[0].specifier
      .split(/[?#]/)[0]
      .replace(/[\x00-\x1F]/g, '')
      .slice(0, 80);
    return [
      {
        level: 'warning',
        title: 'Check unresolved local imports',
        description:
          'The index could not link ' +
          sample +
          (missing.length > 1 ? ' and other local imports' : '') +
          '. Check the spelling and relative path. Generated files, ignore rules or unsupported syntax can also explain missing links.',
        locations: missing.map((item) => ({ path: detail.path, line: item.line })),
      },
    ];
  },
};

export function looksLikeTest(path: string) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (!/\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|scala|swift|rb|php|cpp|cc|c|m|exs)$/i.test(base)) return false;
  return (
    /(?:^|\/)(?:__tests__|tests?|specs?)\//i.test(path) ||
    /(?:[._-](?:spec|test|tests)|^(?:test|spec)_[^/]+)\.[^.]+$/i.test(base) ||
    /(?:Tests?|TestCase|Spec)\.[^.]+$/.test(base)
  );
}

const tests: ReportPlugin = {
  name: 'Test selection',
  analyze(detail, impact) {
    const candidates = impact.affected
      .filter((item) => looksLikeTest(item.path))
      .sort((a, b) => a.depth - b.depth);
    if (!candidates.length) return [];
    const lines = new Map(detail.dependents.map((item) => [item.path, item.line]));
    return [
      {
        level: 'info',
        title: 'Review likely tests',
        description:
          'These files depend on the selected file and match test naming conventions. Start with the closest matches and confirm which behavior they exercise.' +
          (impact.truncated ? ' Only part of the dependency graph was searched.' : ''),
        locations: candidates.map(({ path }) => ({ path, line: lines.get(path) ?? 1 })),
      },
    ];
  },
};

const coupling: ReportPlugin = {
  name: 'Change scope',
  analyze(detail) {
    const folders = new Map<string, { path: string; line: number }>();
    const seen = new Set<string>();
    for (const ref of detail.dependents) {
      if (ref.path === detail.path || seen.has(ref.path) || looksLikeTest(ref.path)) continue;
      seen.add(ref.path);
      const dir = ref.path.slice(0, Math.max(0, ref.path.lastIndexOf('/')));
      if (!folders.has(dir)) folders.set(dir, ref);
    }
    if (seen.size < 8 || folders.size < 3) return [];
    return [
      {
        level: 'info',
        title: 'Review callers across folders',
        description:
          'Direct imports span ' +
          (detail.truncated ? 'at least ' : '') +
          folders.size +
          ' folders after excluding likely tests. Inspect a representative import in each before changing the public API. Folder boundaries only approximate ownership.',
        locations: [...folders.values()],
      },
    ];
  },
};

export const reportPlugins: readonly ReportPlugin[] = [imports, tests, coupling];
export const report = createReporter(reportPlugins);
