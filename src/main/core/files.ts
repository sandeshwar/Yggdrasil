import fs from 'node:fs';
import path from 'node:path';
import { decodeSource, DirectoryRules } from '../../shared/discovery.js';
import { reader } from '../analysis/gitReader.js';

import { MAX_BYTES, EXCLUDED_DIRS, EXCLUDED_FILE } from '../../shared/exclusions.js';

// All paths crossing the index boundary are relative to a single, canonical workspace.
export function checkedPath(root: string, relative: string): string {
  if (
    !relative ||
    relative.includes('\\') ||
    relative.includes('\0') ||
    relative.split('/').some((part) => !part || part === '..' || part === '.')
  ) {
    throw new Error('Invalid workspace path.');
  }
  const absolute = path.resolve(root, relative);
  const fromRoot = path.relative(root, absolute);
  if (
    fromRoot === '..' ||
    fromRoot.startsWith('..' + path.sep) ||
    path.isAbsolute(fromRoot) ||
    fs.realpathSync.native(absolute) !== absolute
  ) {
    throw new Error('Path outside the workspace or a symbolic link.');
  }
  return absolute;
}

export function signature(stat: fs.Stats): string {
  return [stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':');
}

/** Never use a renderer-supplied path directly. Call only for a database row or discovered file. */
export function readText(root: string, relative: string, expected?: string): string {
  return readSourceFile(root, relative, expected).text;
}

// Debugger checksums cover the original bytes, including a possible UTF-8 BOM.
// Both representations must come from the same validated file descriptor.
export function readSourceFile(root: string, relative: string, expected?: string) {
  const absolute = checkedPath(root, relative);
  const fd = fs.openSync(
    absolute,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES || (expected !== undefined && signature(stat) !== expected)) {
      throw new Error('File has changed or exceeds the size limit.');
    }
    // Validate the actual opened object too, including against ancestor directory swaps.
    if (process.platform === 'linux' && fs.readlinkSync('/proc/self/fd/' + fd) !== absolute) {
      throw new Error('File moved during indexing.');
    }
    const buffer = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const bytesRead = fs.readSync(fd, buffer, offset, stat.size - offset, null);
      if (!bytesRead) throw new Error('File changed during read.');
      offset += bytesRead;
    }
    if (signature(fs.fstatSync(fd)) !== signature(stat)) throw new Error('File changed during read.');
    return { text: decodeSource(buffer), bytes: buffer };
  } finally {
    fs.closeSync(fd);
  }
}

type Candidate = { path: string; stamp: string; bytes: number };
export type ScanStats = { skipped: number; warnings: string[] };
export function warn(stats: ScanStats, message: string) {
  if (stats.warnings.length < 10) stats.warnings.push(message.slice(0, 300));
}

function ignoreCaseFor(root: string, dir: string) {
  try {
    return (
      reader(root)(['config', '--bool', '--get', 'core.ignorecase'], 'No case setting').trim() === 'true'
    );
  } catch {
    // Git is optional. Probe the existing ignore file without creating a file.
    const alt = fs.lstatSync(path.join(root, dir, '.GITIGNORE'), { throwIfNoEntry: false });
    if (!alt) return false;
    const actual = fs.lstatSync(path.join(root, dir, '.gitignore'));
    return actual.dev === alt.dev && actual.ino === alt.ino;
  }
}

export function* discover(
  root: string,
  stats: ScanStats,
  check: () => void,
  visit?: (directory: string) => void,
  unavailable?: (file: string) => void,
): Generator<Candidate> {
  const stack: { dir: string; rules: DirectoryRules }[] = [{ dir: '', rules: new DirectoryRules() }];
  let ignoreCase: boolean | undefined;
  while (stack.length) {
    check();
    let { dir, rules } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      const absolute = dir ? checkedPath(root, dir.slice(0, -1)) : root;
      visit?.(absolute);
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch (err) {
      if (!dir) throw err;
      stats.skipped++;
      warn(stats, 'Cannot access directory ' + dir);
      continue;
    }
    if (entries.some((entry) => entry.name === '.gitignore')) {
      try {
        const config = readText(root, dir + '.gitignore');
        ignoreCase ??= ignoreCaseFor(root, dir);
        rules = rules.extend(dir, config, ignoreCase);
      } catch {
        // Fail closed. A broken ignore file must not accidentally expose ignored material.
        stats.skipped++;
        warn(stats, 'Skipped directory with unreadable ' + dir + '.gitignore');
        continue;
      }
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      check();
      const name = entry.name;
      const file = dir + name;
      const directory = entry.isDirectory();
      if (
        /[\x00-\x1f\\:\uFFFD]/.test(name) ||
        file.length > 4096 ||
        (directory ? EXCLUDED_DIRS.has(name) : !entry.isFile() || EXCLUDED_FILE.test(name)) ||
        (!directory && rules.excludes(file))
      ) {
        stats.skipped++;
        continue;
      }
      if (directory) {
        const nested = rules.descend(file + '/');
        if (nested) stack.push({ dir: file + '/', rules: nested });
        else stats.skipped++;
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(path.join(root, file));
      } catch {
        stats.skipped++;
        unavailable?.(file);
        warn(stats, 'Cannot inspect ' + file);
        continue;
      }
      if (!stat.isFile() || stat.size > MAX_BYTES) {
        stats.skipped++;
        unavailable?.(file);
        continue;
      }
      yield { path: file, stamp: signature(stat), bytes: stat.size };
    }
  }
}
