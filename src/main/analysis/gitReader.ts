import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { EXCLUDED_DIRS, EXCLUDED_FILE, MAX_BYTES } from '../../shared/exclusions.js';
import { validReviewPath } from '../../shared/review.js';
export const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LARGE = 'Comparison exceeds the local Git budget. Choose a smaller range or open a subfolder.';
export type ReadGit = (args: string[], failure: string) => string;

// Short-lived, read-only plumbing. Never diff a working tree path. That can
// invoke a repository's configured clean filter even with --no-ext-diff.
export function reader(root: string): ReadGit {
  const deadline = Date.now() + 14000;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  return (args, failure) => {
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
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      if (args[0] === 'cat-file' && result.includes(0)) throw new Error(failure);
      return new TextDecoder('utf-8', { fatal: true }).decode(result);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new Error('Install Git to compare local revisions.');
      if (code === 'ETIMEDOUT' || (code === 'ENOBUFS' && args[0] !== 'cat-file')) throw new Error(LARGE);
      throw new Error(failure);
    }
  };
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
