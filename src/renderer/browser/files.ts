import ignore, { type Ignore } from 'ignore';
import { EXCLUDED_DIRS, EXCLUDED_FILE, MAX_BYTES } from '../../shared/exclusions.js';

export const MAX_FILES = 10_000;
export const MAX_TOTAL = 32 * 1024 * 1024;
const advice = 'Select a smaller folder or use the desktop app.';

export interface Selection {
  name: string;
  files: Map<string, Blob>;
  skipped: number;
}

function permitted(path: string, size: number) {
  const parts = path.split('/');
  const name = parts.pop();
  return (
    size <= MAX_BYTES &&
    name &&
    !EXCLUDED_FILE.test(name) &&
    path.length <= 4096 &&
    !/[\x00-\x1f\\:]/.test(path) &&
    name !== '.' &&
    name !== '..' &&
    parts.every((dir) => dir && dir !== '.' && dir !== '..' && !EXCLUDED_DIRS.has(dir))
  );
}

/** Discard generated directories and sensitive paths before cloning any file handles. */
export function select(input: FileList | File[]): Selection {
  const files = new Map<string, Blob>();
  if (input.length > 100_000) throw new Error('Too many selected files. ' + advice);
  const name = input[0]?.webkitRelativePath.split('/')[0];
  if (!name) throw new Error('This browser did not provide a folder path.');
  for (const file of Array.from(input)) {
    if (!file.webkitRelativePath.startsWith(name + '/')) continue;
    const path = file.webkitRelativePath.slice(name.length + 1);
    if (!permitted(path, file.size)) {
      if (path === '.gitignore' || path.endsWith('/.gitignore')) {
        if (file.size > MAX_BYTES && permitted(path, 0)) {
          throw new Error('Oversized ignore file. ' + advice);
        }
      }
      continue;
    }
    files.set(path, file);
    if (files.size > 20_000) throw new Error('Too many candidate files. ' + advice);
  }
  return { name, files, skipped: input.length - files.size };
}

const decoder = new TextDecoder('utf-8', { fatal: true });
async function read(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) throw new Error('Binary data');
  return decoder.decode(bytes);
}

type Rule = { dir: string; matcher: Ignore };
function ignored(path: string, rules: Rule[]) {
  for (let i = rules.length - 1; i >= 0; i--) {
    const { dir, matcher } = rules[i];
    const match = matcher.test(path.slice(dir.length));
    if (match.ignored || match.unignored) return match.ignored;
  }
  return false;
}

/** Resolve nested ignore rules before reading source. Rules cannot resurrect excluded directories. */
export async function* sources({ files }: Selection) {
  const directories = new Map<string, Rule[] | null>();
  let total = 0;
  let count = 0;
  for (const path of [...files.keys()].sort()) {
    const segments = path.split('/');
    segments.pop();
    let dir = '';
    let rules: Rule[] | null = [];
    for (const part of ['', ...segments]) {
      dir += part ? part + '/' : '';
      if (!directories.has(dir)) {
        if (dir && ignored(dir, rules)) {
          directories.set(dir, null);
        } else {
          const config = files.get(dir + '.gitignore');
          if (config) {
            total += config.size;
            if (total > MAX_TOTAL) throw new Error('Workspace exceeds 32 MiB. ' + advice);
            try {
              // The picker exposes exact relative names, without Git or volume settings.
              rules = [...rules, { dir, matcher: ignore({ ignoreCase: false }).add(await read(config)) }];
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
    if (!rules || ignored(path, rules)) continue;
    const file = files.get(path)!;
    if (path !== dir + '.gitignore') total += file.size;
    if (total > MAX_TOTAL || ++count > MAX_FILES) {
      throw new Error('Browser limits are 10,000 files and 32 MiB. ' + advice);
    }
    let body: string;
    try {
      body = await read(file);
    } catch {
      // Binary, non-UTF-8, missing and no longer accessible files.
      continue;
    }
    yield { path, body, bytes: file.size };
  }
}
