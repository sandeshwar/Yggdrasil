import { validIndexedPath } from '../../shared/indexValidation.js';
import { CssOmissions } from '../../shared/cssParity/inputs.js';
import { decodeSource, DirectoryRules, readFailure } from '../../shared/discovery.js';
import { EXCLUDED_DIRS, EXCLUDED_FILE, MAX_BYTES } from '../../shared/exclusions.js';

export const MAX_FILES = 10_000;
export const MAX_TOTAL = 32 * 1024 * 1024;
const advice = 'Select a smaller folder or use the desktop app.';

export interface Selection {
  name: string;
  files: Map<string, Blob>;
  skipped: number;
  oversized?: string[] | null;
}

function permitted(path: string) {
  if (!validIndexedPath(path)) return false;
  const parts = path.split('/');
  return !EXCLUDED_FILE.test(parts.pop()!) && parts.every((dir) => !EXCLUDED_DIRS.has(dir));
}

/** Discard generated directories and sensitive paths before cloning any file handles. */
export function select(input: FileList | File[]): Selection {
  const files = new Map<string, Blob>();
  const oversized = new CssOmissions();
  if (input.length > 100_000) throw new Error('Too many selected files. ' + advice);
  const name = input[0]?.webkitRelativePath.split('/')[0];
  if (!name) throw new Error('This browser did not provide a folder path.');
  for (const file of Array.from(input)) {
    if (!file.webkitRelativePath.startsWith(name + '/')) continue;
    const path = file.webkitRelativePath.slice(name.length + 1);
    if (!permitted(path)) continue;
    if (file.size > MAX_BYTES) {
      if (path === '.gitignore' || path.endsWith('/.gitignore')) {
        throw new Error('Oversized ignore file. ' + advice);
      }
      oversized.add(path);
      continue;
    }
    files.set(path, file);
    if (files.size > 20_000) throw new Error('Too many candidate files. ' + advice);
  }
  return { name, files, skipped: input.length - files.size, oversized: oversized.paths };
}

async function read(file: Blob) {
  return decodeSource(new Uint8Array(await file.arrayBuffer()));
}

/** Resolve nested ignore rules before reading source. Only an entered directory may supply new rules. */
export async function* sources(
  { files, oversized }: Selection,
  warn: (message: string) => void,
  omissions: CssOmissions,
) {
  const directories = new Map<string, DirectoryRules | null>();
  let total = 0;
  let count = 0;
  // Only names cross the worker boundary for oversized files. Resolve nested
  // ignore rules before deciding whether their absence affects an audit.
  if (oversized === null) omissions.paths = null;
  for (const path of [...files.keys(), ...(oversized ?? [])].sort()) {
    const segments = path.split('/');
    segments.pop();
    let dir = '';
    let rules: DirectoryRules | null = new DirectoryRules();
    for (const part of ['', ...segments]) {
      dir += part ? part + '/' : '';
      if (!directories.has(dir)) {
        if (dir) rules = rules.descend(dir);
        if (!rules) {
          directories.set(dir, null);
        } else {
          const config = files.get(dir + '.gitignore');
          if (config) {
            total += config.size;
            if (total > MAX_TOTAL) throw new Error('Workspace exceeds 32 MiB. ' + advice);
            try {
              // The picker exposes exact relative names, without Git or volume settings.
              rules = rules.extend(dir, await read(config));
            } catch {
              throw new Error('Cannot read ' + dir + '.gitignore. Check folder permissions and encoding.');
            }
          }
          directories.set(dir, rules);
        }
      }
      rules = directories.get(dir)!;
      if (!rules) break;
    }
    if (!rules || rules.excludes(path)) continue;
    const file = files.get(path);
    if (!file || file.size > MAX_BYTES) {
      omissions.add(path);
      continue;
    }
    if (path !== dir + '.gitignore') total += file.size;
    if (total > MAX_TOTAL || ++count > MAX_FILES) {
      throw new Error('Browser limits are 10,000 files and 32 MiB. ' + advice);
    }
    let body: string;
    try {
      body = await read(file);
    } catch (error) {
      omissions.add(path);
      const warning = readFailure(path, error);
      if (warning) warn(warning);
      continue;
    }
    yield { path, body, bytes: file.size };
  }
}
