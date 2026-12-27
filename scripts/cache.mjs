import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
function inside(root, dest) {
  const rel = path.relative(root, dest);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

export function cacheFile(root) {
  const cacheRoot =
    process.env.YGGDRASIL_CACHE_DIR || process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  if (!path.isAbsolute(cacheRoot)) throw new Error('Choose an absolute cache directory or use --no-cache.');
  const dir = path.join(cacheRoot, 'yggdrasil-cli');
  // Resolve existing ancestors first to reject an in-repo symlink destination
  // before creating even the cache directory.
  let existing = dir;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('Cache volume unavailable.');
    existing = parent;
  }
  const destination = path.resolve(fs.realpathSync.native(existing), path.relative(existing, dir));
  if (inside(root, dir) || inside(root, destination)) {
    throw new Error('Cache must be outside the workspace. Set YGGDRASIL_CACHE_DIR or use --no-cache.');
  }
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(destination);
  if (
    fs.realpathSync.native(destination) !== destination ||
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  ) {
    throw new Error('Use a private cache directory or --no-cache.');
  }
  const file = path.join(destination, createHash('sha256').update(root).digest('hex') + '.sqlite');
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Invalid cache file.');
  return file;
}
