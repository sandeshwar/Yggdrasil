import type { Debugger, Runtime } from 'node:inspector';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LocalVariable, SourcePoint } from '../../shared/debugger.js';
import type { Session } from '../session.js';
import { validate } from '../validation.js';
import { readSourceFile } from '../core/files.js';

export type Project = Pick<Session, 'project' | 'root' | 'query'>;
export type Script = { path: string; hash: string };

export function label(value: unknown, max = 96) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
}
function point({ path, line }: SourcePoint) {
  validate({ type: 'source', path, start: line, count: 1 });
  if (!/\.[cm]?[jt]s$/i.test(path)) throw new Error('Choose an indexed JavaScript or TypeScript file.');
}

export function script(root: string, p: Debugger.ScriptParsedEventDataType): Script | undefined {
  // Do not honor sourceURL comments, inline offsets or source map URLs.
  if (
    typeof p.url !== 'string' ||
    !p.url.startsWith('file:///') ||
    p.url.length > 8192 ||
    p.hasSourceURL ||
    p.startLine !== 0 ||
    p.startColumn !== 0 ||
    p.isLiveEdit ||
    typeof p.hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(p.hash)
  )
    return;
  try {
    const path = relative(root, fileURLToPath(p.url)).split(sep).join('/');
    point({ path, line: 1 });
    if (pathToFileURL(join(root, path)).href !== p.url) return;
    return { path, hash: p.hash };
  } catch {
    return;
  }
}

export async function indexed(project: Project, loc: SourcePoint) {
  point(loc);
  const rows = await project.query({ type: 'source', path: loc.path, start: loc.line, count: 1 });
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('Choose an existing source line.');
}

// Protocol checksums cover original bytes. Navigation and stop history use
// the indexed text fingerprint, which excludes a leading UTF-8 BOM.
export function sourceVersions(project: Project, path: string) {
  const { bytes, text } = readSourceFile(project.root, path);
  const raw = createHash('sha256').update(bytes).digest('hex');
  const hash =
    bytes.length === Buffer.byteLength(text) ? raw : createHash('sha256').update(text).digest('hex');
  return { raw, hash };
}

export function verifiedVersion(project: Project, src: Script) {
  const { raw, hash } = sourceVersions(project, src.path);
  if (raw === src.hash) return hash;
}

const sensitive =
  /password|passwd|pwd|secret|token|cookie|credential|auth|key|session|bearer|signature|connectionstring|dsn/i;

export function variable(scope: string, property: Runtime.PropertyDescriptor): LocalVariable | undefined {
  if (
    typeof property?.name !== 'string' ||
    property.isOwn === false ||
    property.wasThrown ||
    property.get ||
    property.set
  )
    return;
  const item = property.value;
  if (!item) return;
  let value = 'unavailable';
  if (sensitive.test(property.name)) value = '[masked]';
  else if (item.type === 'object')
    value = item.subtype === 'null' ? 'null' : item.subtype === 'array' ? '[Array]' : '[Object]';
  else if (item.type === 'string' && typeof item.value === 'string')
    value = JSON.stringify(label(item.value, 120)) + (item.value.length > 120 ? '…' : '');
  else if (item.type === 'undefined') value = 'undefined';
  else if (item.type === 'function') value = '[Function]';
  else if (item.type === 'symbol') value = '[Symbol]';
  else if (typeof item.value === 'boolean' || typeof item.value === 'number') value = String(item.value);
  else if (item.type === 'bigint' || item.type === 'number') value = label(item.unserializableValue, 80);
  return { scope, name: label(property.name), value };
}
