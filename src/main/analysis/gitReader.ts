import { isUtf8 } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { MAX_BYTES } from '../../shared/exclusions.js';
import { streamGit } from './gitStream.js';
export { includedReviewPath as included } from '../../shared/review.js';
export const regular = (mode: string) => mode === '100644' || mode === '100755';
export const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A single NUL-delimited listing can describe many thousands of small files.
// Keep source reads, including cat-file batches, under the separate file cap.
const METADATA_MIB = 16;
const METADATA_BYTES = METADATA_MIB * 1024 * 1024;
// A patch or pin recheck often immediately repeats an oversized command.
// Remember only the transport hint, never its output or identity.
let lastOverflow: string | undefined;
const TIMEOUT = 'Git took too long to respond. Try a shorter range or a smaller folder.';
export type ReadGit = (args: string[], failure: string) => string;

// Only a successfully read blob containing NUL is confirmed binary. A missing
// object, size limit or UTF-8 decoding failure leaves the classification open.
export class GitBinaryError extends Error {}

export class GitLimitError extends Error {
  #output?: Buffer;
  constructor(
    readonly reason: 'timeout' | 'output',
    output?: Buffer,
  ) {
    super(
      reason === 'timeout'
        ? TIMEOUT
        : 'This Git listing exceeds ' +
            METADATA_MIB +
            ' MiB. Open a smaller folder to limit the files included.',
    );
    this.#output = output;
  }

  completeFields() {
    const end = this.#output?.lastIndexOf(0) ?? -1;
    if (!this.#output || end < 0) throw this;
    return metadata(this.#output.subarray(0, end + 1));
  }
}

// Only opt in for independent index rows or raw diff records. Inventories
// used for membership checks and paired trees must always be complete.
export function readListing(git: ReadGit, args: string[], failure: string) {
  try {
    return { raw: git(args, failure), truncated: false };
  } catch (error) {
    if (!(error instanceof GitLimitError) || error.reason !== 'output') throw error;
    return { raw: error.completeFields(), truncated: true };
  }
}

// Git paths are byte strings. Keep the NUL framing and ASCII record prefixes
// intact. Mark undecodable fields with U+FFFD (rejected by validReviewPath)
// and retain distinct byte values for matching raw, numstat and conflict rows.
// Buffer decoding also preserves a leading BOM when it is part of a filename.
function metadata(bytes: Buffer) {
  if (isUtf8(bytes)) return bytes.toString('utf8');
  const fields: string[] = [];
  let start = 0;
  for (;;) {
    const end = bytes.indexOf(0, start);
    const field = bytes.subarray(start, end < 0 ? bytes.length : end);
    fields.push(
      isUtf8(field)
        ? field.toString('utf8')
        : field
            .toString('latin1')
            .replace(/[\x80-\xff]/g, (byte) => '\uFFFD' + byte.charCodeAt(0).toString(16)),
    );
    if (end < 0) return fields.join('\0');
    start = end + 1;
  }
}

// Short-lived, read-only plumbing. Never diff a working tree path. That can
// invoke a repository's configured clean filter even with --no-ext-diff.
export function reader(root: string) {
  const deadline = Date.now() + 14000;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
  const flags = [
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
  ];
  function options() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(TIMEOUT);
    return {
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
    };
  }
  function run(args: string[], failure: string, listing: boolean, input?: string) {
    const config = options();
    try {
      return execFileSync('git', [...flags, ...args], {
        ...config,
        maxBuffer: listing ? METADATA_BYTES : MAX_BYTES,
        input,
        stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') throw new Error('Install Git to compare local revisions.');
      if (code === 'ETIMEDOUT') throw new GitLimitError('timeout');
      if (code === 'ENOBUFS' && listing) {
        const { stdout } = error as { stdout?: Buffer };
        throw new GitLimitError('output', stdout?.subarray(0, METADATA_BYTES));
      }
      throw new Error(failure);
    }
  }
  // Hash the bytes Git actually wrote, including omitted and undecodable
  // paths. On overflow discard the prefix and restart the entire command.
  // A failed process or incomplete field must never produce a comparison pin.
  function inventory(args: string[], failure: string, visit?: (field: string) => void) {
    const hash = createHash('sha256');
    const key = JSON.stringify([root, ...args]);
    let size = 0;
    let tail: Buffer = Buffer.alloc(0);
    function consume(chunk: Buffer) {
      size += chunk.length;
      hash.update(chunk);
      const end = chunk.lastIndexOf(0) + 1;
      if (end === 0) {
        if (tail.length + chunk.length > METADATA_BYTES) throw new GitLimitError('output');
        tail = Buffer.concat([tail, chunk]);
        return;
      }
      if (visit) {
        const complete = chunk.subarray(0, end);
        const fields = metadata(tail.length ? Buffer.concat([tail, complete]) : complete);
        for (let start = 0; start < fields.length;) {
          const next = fields.indexOf('\0', start);
          visit(fields.slice(start, next));
          start = next + 1;
        }
      }
      tail = Buffer.from(chunk.subarray(end));
    }
    let bytes: Buffer | undefined;
    if (key !== lastOverflow) {
      try {
        bytes = run(args, failure, true);
      } catch (error) {
        if (!(error instanceof GitLimitError) || error.reason !== 'output') throw error;
      }
    }
    if (bytes) consume(bytes);
    else {
      const status = streamGit([...flags, ...args], options(), consume);
      if (status === 'timeout') throw new GitLimitError('timeout');
      if (status !== 'complete') throw new Error(failure);
      lastOverflow = size > METADATA_BYTES ? key : undefined;
    }
    if (tail.length) throw new Error(failure);
    return hash.digest('hex');
  }
  const read: ReadGit = (args, failure) => {
    const optionsEnd = args.indexOf('--');
    const listing =
      args[0] !== 'cat-file' && args.slice(0, optionsEnd < 0 ? args.length : optionsEnd).includes('-z');
    const result = run(args, failure, listing);
    if (args[0] === 'cat-file') {
      if (result.includes(0)) throw new GitBinaryError(failure);
    } else if (listing) return metadata(result);
    // The suggestions list filters each ref with validRef, which rejects U+FFFD.
    else if (args[0] === 'for-each-ref') return result.toString('utf8');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(result);
    } catch {
      throw new Error(failure);
    }
  };
  // Only full object IDs selected from local trees enter stdin. Decode each
  // byte-counted record independently so a binary blob cannot shift framing.
  function blobs(ids: string[], binary?: Set<string>) {
    const failure = 'Cannot read these local Git blobs. Check the checkout and object availability.';
    if (!ids.length || ids.length > 512 || ids.some((id) => !HASH.test(id))) throw new Error(failure);
    const bytes = run(['cat-file', '--batch'], failure, false, ids.join('\n') + '\n');
    const result = new Map<string, string>();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let offset = 0;
    for (const id of ids) {
      const end = bytes.indexOf(10, offset);
      if (end < offset) throw new Error(failure);
      const header = bytes.toString('ascii', offset, end);
      const match = /^([0-9a-f]+) blob (\d+)$/.exec(header);
      if (!match || match[1] !== id) throw new Error(failure);
      offset = end + 1 + Number(match[2]);
      if (bytes[offset] !== 10) throw new Error(failure);
      const body = bytes.subarray(end + 1, offset++);
      if (body.includes(0)) binary?.add(id);
      else {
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

  // Size the requested objects before reading them. Include each batch
  // header and trailing newline in the per-command and page budgets.
  function pageBlobs(ids: string[]) {
    const text = new Map<string, string>();
    const binary = new Set<string>();
    if (!ids.length) return { text, binary };
    const failure = 'Cannot check the selected Git blobs.';
    if (ids.length > 2000 || ids.some((id) => !HASH.test(id))) throw new Error(failure);
    const sizes = run(['cat-file', '--batch-check'], failure, false, ids.join('\n') + '\n')
      .toString('ascii')
      .split('\n');
    let batch: string[] = [],
      bytes = 0,
      total = 0;
    function flush() {
      if (!batch.length) return;
      for (const [id, body] of blobs(batch, binary)) text.set(id, body);
      batch = [];
      bytes = 0;
    }
    for (const [i, id] of ids.entries()) {
      const match = /^([0-9a-f]+) blob (\d+)$/.exec(sizes[i]);
      if (!match || match[1] !== id) continue;
      const size = Number(match[2]) + sizes[i].length + 2;
      if (size > MAX_BYTES || total + size > METADATA_BYTES) continue;
      if (bytes + size > MAX_BYTES || batch.length === 512) flush();
      batch.push(id);
      bytes += size;
      total += size;
    }
    flush();
    return { text, binary };
  }
  return Object.assign(read, { blobs, pageBlobs, inventory });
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
