import { TraceMap, traceSegment, decodedMappings } from '@jridgewell/trace-mapping';
import type { MappedPoint } from './mapTypes';
import { maxMapBytes } from './mapTypes';

export class MapError extends Error {}
const invalid = 'Choose a valid, unsectioned version 3 source map.';
const affected = 'This source map names a different generated script.';
const safeLabel = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 4096 &&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value);

// Normalize relative build prefixes and common virtual source labels only.
// The result is used for an indexed suffix search. No URL is dereferenced.
function suffix(raw: string) {
  let path: string;
  try {
    path = decodeURIComponent(raw).replace(/\\/g, '/');
  } catch {
    return;
  }
  if (!safeLabel(path) || /[?#]/.test(path)) return;
  path = path
    .replace(/^webpack:\/\/[^/]*\//, '')
    .replace(/^file:\/\/\//, '')
    .replace(/^[A-Za-z]:\//, '');
  if (path.includes(':') || path.startsWith('//')) return;
  const parts: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  if (!parts.length || parts[parts.length - 1].length > 256) return;
  return parts.join('/');
}

function checkMappings(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 2 * 1024 * 1024) throw new MapError(invalid);
  // Reject truncation, invalid arity, and oversized VLQs before allocating
  // decoded ranges. Valid segments contain one, four or five signed fields.
  let count = 0,
    fields = 0,
    digits = 0;
  for (let i = 0; i <= value.length; i++) {
    const char = value[i];
    if (char === ',' || char === ';' || i === value.length) {
      if (++count > 150000) throw new MapError('Limit the map to 150,000 segments and line breaks.');
      if (
        digits ||
        (fields === 0 && (char === ',' || value[i - 1] === ',')) ||
        (fields !== 0 && fields !== 1 && fields !== 4 && fields !== 5)
      )
        throw new MapError(invalid);
      fields = 0;
    } else {
      if (++digits > 7 || !/^[A-Za-z0-9+/]$/.test(char)) throw new MapError(invalid);
      if (/^[A-Za-f]$/.test(char)) {
        if (digits === 7 && char > 'D') throw new MapError(invalid);
        fields++;
        digits = 0;
      }
    }
  }
}

// Keep only labels and encoded mappings in this worker. Never expose
// sourcesContent, names, custom fields or parser diagnostics to the UI.
export function loadSourceMap(text: string, filename: string, script: string) {
  if (!text || text.length > maxMapBytes || new TextEncoder().encode(text).byteLength > maxMapBytes)
    throw new MapError('Choose a source map up to 4 MiB.');
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new MapError(invalid);
  }
  if (
    raw?.version !== 3 ||
    raw.sections !== undefined ||
    !Array.isArray(raw.sources) ||
    !raw.sources.length ||
    raw.sources.length > 4096 ||
    !raw.sources.every(safeLabel) ||
    !safeLabel(raw.sourceRoot ?? '')
  )
    throw new MapError(invalid);
  const generated = raw.file ?? filename.replace(/\.map$/i, '');
  const target = safeLabel(generated) && suffix(generated);
  if (!target || !(script === target || script.endsWith('/' + target) || target.endsWith('/' + script)))
    throw new MapError(affected);
  checkMappings(raw.mappings);
  const sources: string[] = raw.sources;
  const root: string = raw.sourceRoot ?? '';
  const map = new TraceMap({
    version: 3,
    mappings: raw.mappings,
    names: [],
    sources: sources.map((_, i) => String(i)),
  });
  for (const line of decodedMappings(map))
    for (const segment of line) {
      if (
        segment[0] < 0 ||
        segment[0] > 2000000 ||
        (segment.length > 1 &&
          (segment[1]! < 0 ||
            segment[1]! >= sources.length ||
            segment[2]! < 0 ||
            segment[2]! >= 2000000 ||
            segment[3]! < 0 ||
            segment[3]! >= 2000000))
      )
        throw new MapError(invalid);
    }
  return (line: number, column: number): MappedPoint | undefined => {
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) return;
    const segment = traceSegment(map, line - 1, column - 1);
    if (!segment || segment.length === 1) return;
    const source = sources[segment[1]];
    if (!source) return;
    const path = suffix(
      !root || /^(?:[a-z]+:|[/\\])/i.test(source) ? source : root.replace(/\/$/, '') + '/' + source,
    );
    if (path) return { path, line: segment[2] + 1, column: segment[3] + 1 };
  };
}
