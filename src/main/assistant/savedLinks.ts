import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

const limit = 65536;
const failed = 'Could not access the saved repository list. Check the private application profile.';

function valid(root: unknown): root is string {
  return (
    typeof root === 'string' &&
    root.length <= 4096 &&
    isAbsolute(root) &&
    normalize(root) === root &&
    !/[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/.test(root)
  );
}

// Use a profile-only path derived from the actual session, never a renderer argument.
// A saved list is only a suggestion for the next native confirmation, not a grant.
export function savedLinks(profile: string, primary: string, max: number) {
  const id = createHash('sha256').update(primary).digest('hex');
  const file = join(profile, 'links-' + id + '.json');
  async function exists() {
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw new Error(failed);
    });
    if (!info) return false;
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
    )
      throw new Error(failed);
    return info;
  }
  function check(roots: unknown): asserts roots is string[] {
    if (
      !Array.isArray(roots) ||
      !roots.length ||
      roots.length > max ||
      !roots.every(valid) ||
      new Set(roots).size !== roots.length ||
      !valid(primary)
    )
      throw new Error('Invalid repository list. Choose the folders again.');
  }
  async function load() {
    const stat = await exists();
    if (!stat) return [];
    try {
      if (stat.size > limit) throw new Error();
      const config = JSON.parse(await readFile(file, 'utf8'));
      if (config?.version !== 1 || config.id !== id) throw new Error();
      const roots: unknown = config.roots;
      check(roots);
      return roots;
    } catch {
      throw new Error('Saved links could not be read. Forget saved links and link folders again.');
    }
  }
  async function save(roots: string[], current: () => void) {
    check(roots);
    const body = JSON.stringify({ version: 1, id, roots });
    if (Buffer.byteLength(body) > limit) throw new Error('The folder names are too long to save.');
    await exists();
    const tmp = file + '.' + randomUUID();
    await writeFile(tmp, body, { mode: 0o600, flag: 'wx' }).catch(() => {
      throw new Error(failed);
    });
    try {
      current();
      await rename(tmp, file).catch(() => {
        throw new Error(failed);
      });
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async function forget(current: () => void) {
    if (await exists()) {
      current();
      await unlink(file).catch(() => {
        throw new Error(failed);
      });
    }
  }
  return { load, save, forget, check: (roots: string[]) => check(roots) };
}
