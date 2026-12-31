function record(value: unknown) {
  if (typeof value === 'object' && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
}

// Node 24 enables these conditions for both import and require by default.
const nodeConditions = new Set(['node', 'node-addons', 'module-sync', 'default']);

// Conditions are ordered. A nested branch without a matching condition
// permits the next sibling, while an explicit null blocks all fallbacks.
function selectExport(value: unknown, loader: string, depth = 0): string | null | undefined {
  if (typeof value === 'string' || value === null) return value;
  const conditions = record(value);
  if (!conditions || depth >= 16) return null;
  const keys = Object.keys(conditions);
  // Node rejects array-index property names since they reorder conditions.
  if (keys.some((key) => /^(0|[1-9]\d{0,9})$/.test(key) && Number(key) < 0xffffffff)) return null;
  for (const key of keys) {
    if (key !== loader && !nodeConditions.has(key)) continue;
    const selected = selectExport(conditions[key], loader, depth + 1);
    if (selected !== undefined) return selected;
  }
}

// Node picks the pattern with the longest prefix, then the longest key.
function selectPattern(map: Record<string, unknown>, request: string) {
  let best: { key: string; prefix: string; match: string } | undefined;
  for (const key of Object.keys(map)) {
    const [prefix, suffix, extra] = key.split('*');
    if (suffix === undefined || extra !== undefined) continue;
    if (request.length < key.length || !request.startsWith(prefix) || !request.endsWith(suffix)) continue;
    if (
      best &&
      (best.prefix.length > prefix.length ||
        (best.prefix.length === prefix.length && best.key.length >= key.length))
    )
      continue;
    best = { key, prefix, match: request.slice(prefix.length, request.length - suffix.length) };
  }
  return best;
}

function lookup(map: Record<string, unknown>, request: string, loader: string) {
  if (Object.prototype.hasOwnProperty.call(map, request) && !request.includes('*'))
    return selectExport(map[request], loader);
  const pattern = selectPattern(map, request);
  if (!pattern) return;
  return selectExport(map[pattern.key], loader)?.replaceAll('*', () => pattern.match);
}

function inPackage(entry?: string | null) {
  if (!entry || entry.length > 4096 || !entry.startsWith('./') || entry.includes('\\')) return;
  if (
    entry
      .slice(2)
      .split('/')
      .some((part) => !part || part === '..' || part === '.' || part.toLowerCase() === 'node_modules')
  )
    return;
  return entry;
}

// Missing or unsupported mappings must never fall through to a legacy main
// or an implicit index file.
export function packageExport(exports: unknown, loader: string, subpath = ''): string | undefined {
  const map = record(exports);
  const keys = Object.keys(map ?? {});
  if (map && keys.some((key) => key.startsWith('.'))) {
    if (keys.some((key) => !key.startsWith('.'))) return;
    return inPackage(lookup(map, subpath ? './' + subpath : '.', loader));
  }
  return subpath ? undefined : inPackage(selectExport(exports, loader));
}

/** Resolve a private "#name" to a path in the package or the name of another package. */
export function packageImport(imports: unknown, loader: string, specifier: string): string | undefined {
  const map = record(imports);
  if (!map || !/^#[^/]/.test(specifier)) return;
  const entry = lookup(map, specifier, loader);
  if (!entry || entry.startsWith('./')) return inPackage(entry);
  return entry.length <= 4096 && /^[@\w]/.test(entry) && !entry.includes(':') ? entry : undefined;
}
