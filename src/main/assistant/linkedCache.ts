import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const key = (root: string) => createHash('sha256').update(root).digest('hex');
const allowed = /^[0-9a-f]{64}\.sqlite(?:-wal|-shm|-journal)?$/;
const refusal = 'Linked index storage is not private or contains unexpected files.';
const maximum = 12;

// Each primary checkout owns a separate namespace. Forgetting a linked index
// never touches a database used when that folder is opened as a primary.
export function linkedCache(profile: string, primary: string) {
  async function directory(create: boolean) {
    const dir = join(await realpath(profile), 'linked-indexes-' + key(primary));
    if (create)
      await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw new Error(refusal);
      });
    const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' || create) throw new Error(refusal);
    });
    if (!stat) return;
    if (
      !stat.isDirectory() ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
    )
      throw new Error(refusal);
    return dir;
  }
  async function inspect(create = false) {
    const dir = await directory(create);
    const files: string[] = [];
    let bytes = 0;
    if (dir) {
      const entries = await readdir(dir);
      if (entries.length > maximum * 4) throw new Error(refusal);
      for (const name of entries) {
        if (!allowed.test(name)) throw new Error(refusal);
        const file = join(dir, name);
        const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
          // SQLite may remove its own sidecars between readdir and lstat.
          if (error.code !== 'ENOENT') throw new Error(refusal);
        });
        if (!stat) continue;
        if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()))
          throw new Error(refusal);
        files.push(file);
        bytes += stat.size;
      }
    }
    return { dir, files, bytes };
  }
  return {
    async file(root: string) {
      const { dir, files } = await inspect(true);
      const file = join(dir!, key(root) + '.sqlite');
      if (!files.includes(file) && files.filter((f) => f.endsWith('.sqlite')).length >= maximum)
        throw new Error('Linked index storage is full. Clear cached indexes before reopening.');
      return file;
    },
    async bytes() {
      return (await inspect()).bytes;
    },
    async clear(current: () => void) {
      const { files } = await inspect();
      for (const file of files) {
        current();
        await unlink(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT')
            throw new Error('Could not clear all linked indexes. Close other windows and retry.');
        });
      }
    },
  };
}
