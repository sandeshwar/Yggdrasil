import { isAbsolute, join, relative, sep } from 'node:path';
import { adapterFile, type Adapter, type SourcePoint, type DebugFrame } from '../../shared/debugger.js';
import { validate } from '../validation.js';
import { label, type Project } from './source.js';
import { object, type Body } from './adapterChannel.js';

export function validLine(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 2000000;
}

export async function checkPoint(project: Project, adapter: Adapter, loc: SourcePoint) {
  validate({ type: 'source', path: loc.path, start: loc.line, count: 1 });
  if (!adapterFile(adapter, loc.path)) throw new Error('Choose an indexed file for the selected runtime.');
  const rows = await project.query({ type: 'source', path: loc.path, start: loc.line, count: 1 });
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('Choose an existing source line.');
}

function sourcePath(root: string, source: Body) {
  const file = source.path;
  // Refuse virtual documents, path guessing, relative paths and source requests.
  if (
    (source.sourceReference !== undefined && source.sourceReference !== 0) ||
    typeof file !== 'string' ||
    file.length > 8192 ||
    !isAbsolute(file)
  )
    return;
  const path = relative(root, file).split(sep).join('/');
  if (join(root, path) !== file) return;
  try {
    validate({ type: 'source', path, start: 1, count: 1 });
    return path;
  } catch {
    return;
  }
}

export async function stack(project: Project, adapter: Adapter, reply: Body, current: () => boolean) {
  const frames: DebugFrame[] = [];
  const rows = reply.stackFrames;
  if (!Array.isArray(rows)) throw new Error('The adapter returned an invalid stack.');
  const lines = new Map<string, number>();
  const hashes = new Map<string, string>();
  for (const [depth, row] of rows.slice(0, 64).entries()) {
    if (frames.length === 24 || !current()) break;
    if (!object(row) || !object(row.source) || !validLine(row.line)) continue;
    const path = sourcePath(project.root, row.source);
    if (!path || !adapterFile(adapter, path)) continue;
    try {
      if (!lines.has(path)) {
        if (lines.size >= 8) continue;
        lines.set(path, 0);
        const detail: unknown = await project.query({ type: 'detail', path });
        if (!current()) break;
        if (!object(detail) || typeof detail.lines !== 'number' || detail.lines < 1) continue;
        // detail supplies the line count. The source query checks the file stamp.
        await checkPoint(project, adapter, { path, line: 1 });
        lines.set(path, detail.lines);
      }
      if (row.line > lines.get(path)!) continue;
      const checksums = row.source.checksums;
      if (checksums !== undefined) {
        if (!Array.isArray(checksums) || checksums.length > 16) continue;
        const sha = checksums.filter((v) => v?.algorithm === 'SHA256');
        if (sha.length) {
          if (!hashes.has(path)) {
            const hash = await project.query({ type: 'fileVersion', path });
            if (typeof hash !== 'string') continue;
            hashes.set(path, hash);
          }
          if (
            !sha.every((s) => typeof s.checksum === 'string' && hashes.get(path) === s.checksum.toLowerCase())
          )
            continue;
        }
      }
      frames.push({
        depth,
        path,
        hash: hashes.get(path),
        line: row.line,
        column: validLine(row.column) ? row.column : 1,
        name: label(row.name) || 'Anonymous',
      });
    } catch {
      // An edit, removal or missing index entry must not reveal an unverified path.
    }
  }
  const total =
    typeof reply.totalFrames === 'number' && Number.isSafeInteger(reply.totalFrames)
      ? Math.max(reply.totalFrames, rows.length)
      : rows.length;
  return { frames, hidden: total - frames.length };
}
