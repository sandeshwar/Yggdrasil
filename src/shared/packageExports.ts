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

// Exact package exports only. Missing or unsupported mappings must never
// fall through to a legacy main or an implicit index file.
export function packageExport(exports: unknown, loader: string, subpath = ''): string | undefined {
  const map = record(exports);
  const keys = Object.keys(map ?? {});
  let value = exports;
  if (map && keys.some((key) => key.startsWith('.'))) {
    if (keys.some((key) => !key.startsWith('.'))) return;
    value = map[subpath ? './' + subpath : '.'];
  } else if (subpath) return;
  const entry = selectExport(value, loader);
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
