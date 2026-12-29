import fs from 'node:fs';
import { join, dirname, isAbsolute, basename, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { checkedPath } from '../core/files.js';
import { MAX_BYTES } from '../../shared/exclusions.js';
import type { Change } from './edits.js';

type Identity = { name: string; ino: number; dev: number; digest: string };
type Entry = {
  root: string;
  file: string;
  mode: number;
  uid: number;
  gid: number;
  original: Identity;
  replacement: Identity;
};
type Stage = { name: string; stat: fs.Stats };
type Pair = { change: Change; recovery: Stage; proposed: Stage };
const digest = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const unsafe = 'Auri recovery requires manual inspection. No further files will be replaced.';
function reference(copy: Stage, body: string): Identity {
  return { name: copy.name, ino: copy.stat.ino, dev: copy.stat.dev, digest: digest(body) };
}

function syncDirectory(dir: string) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dir, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function fingerprint(path: string, expected: Entry) {
  const stat = fs.lstatSync(path);
  if (
    !stat.isFile() ||
    stat.size > MAX_BYTES ||
    stat.nlink !== 1 ||
    stat.uid !== expected.uid ||
    stat.gid !== expected.gid ||
    fs.realpathSync.native(path) !== path ||
    stat.mode & 0o7000
  )
    throw new Error(unsafe);
  const fd = fs.openSync(
    path,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size)
      throw new Error(unsafe);
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const n = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!n) throw new Error(unsafe);
      offset += n;
    }
    if (fs.fstatSync(fd).ctimeMs !== stat.ctimeMs) throw new Error(unsafe);
    return { stat, digest: digest(buffer) };
  } finally {
    fs.closeSync(fd);
  }
}
function matches(value: ReturnType<typeof fingerprint>, record: Identity) {
  return value.stat.ino === record.ino && value.stat.dev === record.dev && value.digest === record.digest;
}

function validateEntry(row: Entry) {
  if (
    !isAbsolute(row.root) ||
    typeof row.file !== 'string' ||
    row.file.split('/').some((part) => !part || part === '.' || part === '..') ||
    !Number.isInteger(row.mode) ||
    row.mode < 0 ||
    row.mode > 0o777 ||
    !(row.mode & 0o200) ||
    (process.getuid && row.uid !== process.getuid()) ||
    /[\x00-\x1f\\:]/.test(row.file)
  )
    throw new Error(unsafe);
  const path = join(row.root, row.file);
  for (const ref of [row.original, row.replacement]) {
    if (
      !/^[a-f0-9]{64}$/.test(ref.digest) ||
      !/^\.auri-[\da-f-]{36}\.tmp$/.test(basename(ref.name)) ||
      dirname(ref.name) !== dirname(path)
    )
      throw new Error(unsafe);
  }
}

function destination(row: Entry) {
  return checkedPath(row.root, row.file);
}

function state(row: Entry) {
  const path = destination(row);
  const installed = fingerprint(path, row);
  if ((installed.stat.mode & 0o777) !== row.mode) throw new Error(unsafe);
  if (installed.digest === row.original.digest) return false;
  if (!matches(installed, row.replacement) || !matches(fingerprint(row.original.name, row), row.original))
    throw new Error(unsafe);
  return true;
}

// The journal never contains source. Original bytes stay beside the target,
// staged before the journal is published. No renderer can supply these paths.
export class EditJournal {
  readonly file: string;
  constructor(private directory: string) {
    this.file = join(directory, 'auri-pending-v1.json');
  }
  begin(targets: Pair[]) {
    const rows: Entry[] = targets.map(({ change, recovery, proposed }) => ({
      root: change.root,
      file: change.file,
      uid: change.uid,
      gid: change.gid,
      mode: change.mode,
      original: reference(recovery, change.before),
      replacement: reference(proposed, change.after),
    }));
    if (fs.existsSync(this.file))
      throw new Error('An interrupted edit awaits recovery. Restart the app and review the pending changes.');
    const tmp = this.file + '.' + randomUUID();
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, JSON.stringify(rows));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      for (const dir of new Set(rows.map((row) => dirname(row.original.name)))) syncDirectory(dir);
      fs.linkSync(tmp, this.file);
      syncDirectory(this.directory);
    } finally {
      fs.unlinkSync(tmp);
    }
  }
  finish() {
    fs.unlinkSync(this.file);
    try {
      syncDirectory(this.directory);
    } catch {
      // The transaction is already complete. A late directory sync failure
      // cannot safely start a second transaction.
    }
  }
  private entries(): Entry[] | undefined {
    const stat = fs.lstatSync(this.file, { throwIfNoEntry: false });
    if (!stat) return;
    if (
      !stat.isFile() ||
      stat.size > 256 * 1024 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
    )
      throw new Error(unsafe);
    const data: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!Array.isArray(data) || !data.length || data.length > 5) throw new Error(unsafe);
    data.forEach(validateEntry);
    return data;
  }
  // Compare the recorded destinations without opening other checkouts. An
  // unavailable volume must not block unrelated single-file Apply or Undo.
  blocks(absolute: string) {
    return this.entries()?.some(({ root, file }) => relative(join(root, file), absolute) === '');
  }
  read() {
    const rows = this.entries();
    rows?.forEach(destination);
    return rows;
  }
  recover(restore: boolean) {
    const rows = this.read();
    if (!rows) return;
    // Preflight the whole batch. Repeat the checks before each rename. Any
    // conflict keeps both the journal and the remaining backups for inspection.
    rows.forEach(state);
    for (const row of rows) {
      if (restore && state(row)) {
        const original = row.original.name;
        const fd = fs.openSync(original, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
        let restorePrivacy = false;
        try {
          const staged = fs.fstatSync(fd);
          if (
            staged.ino !== row.original.ino ||
            staged.dev !== row.original.dev ||
            !staged.isFile() ||
            staged.nlink !== 1
          )
            throw new Error(unsafe);
          // Staging already synced the contents. Windows preserves the final
          // mode during staging and cannot flush a read-only handle.
          if ((staged.mode & 0o7777) !== row.mode) {
            fs.fchmodSync(fd, row.mode);
            restorePrivacy = true;
            fs.fsyncSync(fd);
            if ((fs.fstatSync(fd).mode & 0o7777) !== row.mode) throw new Error(unsafe);
          }
          if (!state(row)) throw new Error(unsafe);
          fs.renameSync(original, destination(row));
          restorePrivacy = false;
        } finally {
          // A failed rename leaves a backup for the next recovery attempt.
          // Reset permissions on the verified handle, even if the path moved.
          try {
            if (restorePrivacy) fs.fchmodSync(fd, 0o600);
          } finally {
            fs.closeSync(fd);
          }
        }
        syncDirectory(dirname(original));
      }
    }
    // Once the user accepts the final state, remove the recovery prompt
    // before deleting the copies it references.
    this.finish();
    for (const row of rows)
      for (const ref of [row.original, row.replacement]) {
        if (fs.existsSync(ref.name) && matches(fingerprint(ref.name, row), ref)) fs.unlinkSync(ref.name);
      }
  }
}
