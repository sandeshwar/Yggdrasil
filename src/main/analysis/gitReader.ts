import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { EXCLUDED_DIRS, EXCLUDED_FILE, MAX_BYTES } from '../../shared/exclusions.js';
import { validReviewPath } from '../../shared/review.js';
export const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LARGE = 'Comparison exceeds the local Git budget. Choose a smaller range or open a subfolder.';
export type ReadGit = (args: string[], failure: string) => string;

// Short-lived, read-only plumbing. Never diff a working tree path. That can
// invoke a repository's configured clean filter even with --no-ext-diff.
export function reader(root: string) {
  const deadline = Date.now() + 14000;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  function run(args: string[], failure: string, input?: string) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(LARGE);
    try {
      const result = execFileSync(
        'git',
        [
          '--no-pager',
          '--literal-pathspecs',
          '--no-optional-locks',
          '--no-replace-objects',
          '-C',
          root,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'log.showSignature=false',
          '-c',
          'diff.submodule=short',
          ...args,
        ],
        {
          cwd: dirname(process.execPath),
          env: {
            ...env,
            LC_ALL: 'C',
            GIT_NO_LAZY_FETCH: '1',
            GIT_TERMINAL_PROMPT: '0',
            GIT_ALLOW_PROTOCOL: '',
          },
          windowsHide: true,
          timeout: Math.min(4000, remaining),
          maxBuffer: MAX_BYTES,
          input,
          stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        },
      );
      return result;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new Error('Install Git to compare local revisions.');
      if (code === 'ETIMEDOUT' || (code === 'ENOBUFS' && args[0] !== 'cat-file')) throw new Error(LARGE);
      throw new Error(failure);
    }
  }
  const read: ReadGit = (args, failure) => {
    const result = run(args, failure);
    if (args[0] === 'cat-file' && result.includes(0)) throw new Error(failure);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(result);
    } catch {
      throw new Error(failure);
    }
  };
  // Only full object IDs selected from local trees enter stdin. Decode each
  // byte-counted record independently so a binary blob cannot shift framing.
  function blobs(ids: string[]) {
    const failure = 'Cannot read these local Git blobs. Check the checkout and object availability.';
    if (!ids.length || ids.length > 512 || ids.some((id) => !HASH.test(id))) throw new Error(failure);
    const bytes = run(['cat-file', '--batch'], failure, ids.join('\n') + '\n');
    const result = new Map<string, string>();
    let offset = 0;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const id of ids) {
      const end = bytes.indexOf(10, offset);
      if (end < offset) throw new Error(failure);
      const header = bytes.toString('ascii', offset, end);
      const match = /^([0-9a-f]+) blob (\d+)$/.exec(header);
      if (!match || match[1] !== id) throw new Error(failure);
      offset = end + 1 + Number(match[2]);
      if (bytes[offset] !== 10) throw new Error(failure);
      const body = bytes.subarray(end + 1, offset++);
      if (!body.includes(0)) {
        try {
          result.set(id, decoder.decode(body));
        } catch {
          /* Skip non-UTF-8 source. */
        }
      }
    }
    if (offset !== bytes.length) throw new Error(failure);
    return result;
  }
  return Object.assign(read, { blobs });
}

export function included(path: string) {
  if (!validReviewPath(path)) return false;
  const parts = path.split('/');
  return !EXCLUDED_FILE.test(parts.pop()!) && !parts.some((name) => EXCLUDED_DIRS.has(name));
}

export function resolve(git: ReadGit, ref: string, field: string) {
  const error =
    'Cannot resolve the ' +
    field +
    ' revision. Use an available local branch, tag or commit. A shallow checkout may lack history.';
  const id = git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], error).trim();
  if (!HASH.test(id)) throw new Error(error);
  return id;
}
