import type { EditJournal } from './journal.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkedPath, readText, signature } from '../core/files.js';
import { compare } from '../analysis/compare.js';
import { MAX_BYTES, EXCLUDED_DIRS, EXCLUDED_FILE } from '../../shared/exclusions.js';
import type { Proposal } from './provider.js';
import type { Suggestion } from '../../shared/assistant.js';

export interface Change {
  root: string;
  file: string;
  before: string;
  after: string;
  id: string;
  mode: number;
  inode: number;
  device: number;
  absolute: string;
  stamp: string;
  uid: number;
  gid: number;
}

function snapshot(root: string, file: string) {
  if (
    !path.isAbsolute(root) ||
    /[\x00-\x1f\x7f:\u202a-\u202e\u2066-\u2069]/.test(file) ||
    file.split('/').some((name) => EXCLUDED_DIRS.has(name.toLowerCase())) ||
    EXCLUDED_FILE.test(path.basename(file))
  )
    throw new Error('Excluded file.');
  const absolute = checkedPath(root, file);
  const stat = fs.lstatSync(absolute);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    !(stat.mode & 0o200) ||
    stat.size > MAX_BYTES ||
    stat.mode & 0o7000 ||
    (process.getuid && process.getuid() !== stat.uid)
  )
    throw new Error('Only ordinary, unlinked files owned by you can be edited.');
  fs.accessSync(absolute, fs.constants.W_OK);
  const text = readText(root, file, signature(stat));
  const last = fs.lstatSync(absolute);
  if (signature(last) !== signature(stat) || stat.dev !== last.dev || last.nlink !== 1)
    throw new Error('File changed while reading.');
  const bom = stat.size === Buffer.byteLength(text) + 3;
  return {
    text,
    bom,
    absolute,
    stamp: signature(stat),
    mode: stat.mode & 0o777,
    inode: stat.ino,
    device: stat.dev,
    uid: stat.uid,
    gid: stat.gid,
  };
}
export function prepareEdit(
  root: string,
  file: string,
  excerpt: string,
  start: number,
  proposal: Proposal,
  expected: string,
) {
  const { text, bom, ...identity } = snapshot(root, file);
  if (text !== expected) throw new Error('The file changed. Refresh before requesting a new fix.');
  if (
    !excerpt ||
    !excerpt.includes(proposal.before) ||
    text
      .split(/\r\n?|\n/)
      .slice(start - 1, start - 1 + excerpt.split('\n').length)
      .join('\n') !== excerpt
  )
    throw new Error('The suggestion does not exactly match the shared lines.');
  if (/\r(?!\n)/.test(text) || (/\r\n/.test(text) && /(^|[^\r])\n/.test(text)))
    throw new Error('Mixed or unsupported line endings. Apply the edit manually.');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const before = proposal.before.replace(/\r\n?|\n/g, eol),
    after = proposal.after.replace(/\r\n?|\n/g, eol);
  const at = text.indexOf(before);
  if (!before.trim() || at < 0 || at !== text.lastIndexOf(before) || before === after)
    throw new Error('The replacement needs one unique match in this file.');
  const changed = text.slice(0, at) + after + text.slice(at + before.length);
  const prefix = bom ? '\uFEFF' : '';
  if (
    !changed.trim() ||
    changed.includes('\0') ||
    Buffer.byteLength(prefix + changed) > MAX_BYTES ||
    Buffer.from(changed).toString() !== changed
  )
    throw new Error('Invalid file size or encoding.');
  const diff = compare(text, changed);
  if (diff.truncated || (!diff.additions && !diff.deletions) || diff.additions + diff.deletions > 300)
    throw new Error('Ask for a smaller edit that can be fully previewed.');
  const id = randomUUID();
  const change: Change = {
    root,
    file,
    before: prefix + text,
    after: prefix + changed,
    id,
    ...identity,
  };
  const suggestion: Suggestion = { id, path: file, reason: proposal.reason, diff };
  return { change, suggestion };
}

function verify(change: Change) {
  const current = snapshot(change.root, change.file);
  if (
    (current.bom ? '\uFEFF' : '') + current.text !== change.before ||
    current.absolute !== change.absolute ||
    current.stamp !== change.stamp ||
    current.mode !== change.mode ||
    current.inode !== change.inode ||
    current.device !== change.device ||
    current.uid !== change.uid ||
    current.gid !== change.gid
  )
    throw new Error('The file changed on disk. Refresh before applying edits.');
}

// Only main-process-owned proposals can reach this module. Paths may be
// relative to different roots, including nested checkouts of the same files.
export function verifyChanges(changes: Change[]) {
  if (changes.length < 1 || changes.length > 5) throw new Error('Choose between one and five files.');
  const files = new Set<string>();
  for (const change of changes) {
    verify(change);
    const identity = change.device + ':' + change.inode;
    if (files.has(identity)) throw new Error('The same file appears more than once.');
    files.add(identity);
  }
}

type Copy = { name: string; stat: fs.Stats; consumed: boolean };
type Target = { change: Change; proposed: Copy; recovery: Copy; reverse?: Change };

function checkCopy(copy: Copy) {
  const current = fs.lstatSync(copy.name);
  if (
    !current.isFile() ||
    current.nlink !== 1 ||
    current.dev !== copy.stat.dev ||
    signature(current) !== signature(copy.stat) ||
    current.mode !== copy.stat.mode ||
    current.uid !== copy.stat.uid ||
    current.gid !== copy.stat.gid ||
    fs.realpathSync.native(copy.name) !== copy.name
  )
    throw new Error('A staged file changed.');
}

// Never follow a renamed parent or delete an unrelated replacement on cleanup.
function discard(copy: Copy) {
  if (copy.consumed) return;
  try {
    const current = fs.lstatSync(copy.name);
    if (
      current.dev === copy.stat.dev &&
      current.ino === copy.stat.ino &&
      fs.realpathSync.native(copy.name) === copy.name
    )
      fs.unlinkSync(copy.name);
  } catch {
    // Cleanup cannot invalidate an already committed edit and its undo record.
  }
}

function stage(change: Change, recovery: boolean): Copy {
  const name = path.join(path.dirname(change.absolute), '.auri-' + randomUUID() + '.tmp');
  const fd = fs.openSync(name, 'wx', 0o600);
  let copy: Copy | undefined;
  try {
    try {
      copy = { name, stat: fs.fstatSync(fd), consumed: false };
      if (
        fs.realpathSync.native(name) !== name ||
        (process.platform === 'linux' && fs.readlinkSync('/proc/self/fd/' + fd) !== name)
      )
        throw new Error('Directory moved.');
      if (copy.stat.dev !== change.device || copy.stat.gid !== change.gid || copy.stat.uid !== change.uid)
        throw new Error('Cannot preserve file ownership.');
      const contents = recovery ? change.before : change.after;
      fs.writeFileSync(fd, contents, 'utf8');
      const mode = recovery && process.platform !== 'win32' ? 0o600 : change.mode;
      fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
      copy.stat = fs.fstatSync(fd);
      if ((copy.stat.mode & 0o7777) !== mode || copy.stat.size !== Buffer.byteLength(contents))
        throw new Error('Could not stage the full file with the required permissions.');
    } finally {
      fs.closeSync(fd);
    }
    checkCopy(copy);
    return copy;
  } catch (e) {
    if (copy) discard(copy);
    throw e;
  }
}

function stageTarget(change: Change): Target {
  const proposed = stage(change, false);
  try {
    return { change, proposed, recovery: stage(change, true) };
  } catch (e) {
    discard(proposed);
    throw e;
  }
}

function restore({ recovery, reverse }: Target) {
  if (!reverse) throw new Error('Cannot verify replacement.');
  verify(reverse);
  checkCopy(recovery);
  const fd = fs.openSync(recovery.name, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let changedMode = false;
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== recovery.stat.dev || signature(opened) !== signature(recovery.stat))
      throw new Error('Recovery copy changed.');
    if ((opened.mode & 0o777) !== reverse.mode) {
      fs.fchmodSync(fd, reverse.mode);
      changedMode = true;
      fs.fsyncSync(fd);
      recovery.stat = fs.fstatSync(fd);
      if ((recovery.stat.mode & 0o7777) !== reverse.mode)
        throw new Error('Cannot restore original permissions.');
    }
    verify(reverse);
    checkCopy(recovery);
    fs.renameSync(recovery.name, reverse.absolute);
    recovery.consumed = true;
    // Rename can change ctime. Keep the identity of our open recovery copy,
    // never a replacement another writer might put at the destination.
    recovery.stat = fs.fstatSync(fd);
  } finally {
    try {
      if (!recovery.consumed && changedMode) fs.fchmodSync(fd, 0o600);
    } finally {
      fs.closeSync(fd);
    }
  }
}

// Every file is staged beside its destination. Each rename is atomic within
// one filesystem. A batch spanning directories or devices cannot be crash-atomic.
export function commitBatch(changes: Change[], journal?: EditJournal): Change[] {
  verifyChanges(changes);
  // Single-file Apply and Undo skip journal.begin, but replacing even one
  // pending destination can invalidate the identity required for recovery.
  if (
    changes.length === 1 &&
    journal
      ?.read()
      ?.some(({ root, file }) => path.relative(path.join(root, file), changes[0].absolute) === '')
  )
    throw new Error('This file awaits recovery. Restart the app and review the pending changes.');
  const targets: Target[] = [];
  let pending = false;
  try {
    for (const change of changes) targets.push(stageTarget(change));
    // A late failure during staging must never modify even the first file.
    verifyChanges(changes);
    for (const { proposed, recovery } of targets) {
      checkCopy(proposed);
      checkCopy(recovery);
    }
    if (journal && changes.length > 1) {
      journal.begin(targets);
      pending = true;
    }
    const undo: Change[] = [];
    for (const target of targets) {
      const { change, proposed } = target;
      verify(change);
      checkCopy(proposed);
      fs.renameSync(proposed.name, change.absolute);
      proposed.consumed = true;
      // Rename can update ctime. Match the installed object to the staged
      // inode and original permissions before issuing an undo snapshot.
      target.reverse = {
        ...change,
        before: change.after,
        after: change.before,
        inode: proposed.stat.ino,
        device: proposed.stat.dev,
        stamp: signature(fs.lstatSync(change.absolute)),
      };
      undo.push(target.reverse);
    }
    verifyChanges(undo);
    if (pending) {
      journal!.finish();
      pending = false;
    }
    return undo;
  } catch (error) {
    const failed: string[] = [];
    for (const target of targets.slice().reverse()) {
      if (!target.proposed.consumed) continue;
      try {
        restore(target);
      } catch {
        const copy = target.recovery;
        copy.consumed = true; // Keep for manual recovery.
        failed.push(target.change.absolute + ' (recovery path ' + copy.name + ')');
      }
    }
    if (failed.length)
      throw new Error(
        'Rollback incomplete. Review the affected files before continuing. ' + failed.join(', '),
      );
    if (pending && fs.existsSync(journal!.file)) journal!.finish();
    // The controller retains this batch for a retry, including failed Undo.
    // Refresh only restored files after the entire rollback has succeeded.
    for (const { change, recovery } of targets) {
      if (!recovery.consumed) continue;
      change.inode = recovery.stat.ino;
      change.stamp = signature(recovery.stat);
    }
    if (targets.some((t) => t.proposed.consumed))
      throw new Error('Batch failed. Prior replacements were restored. Refresh the workspace.');
    throw error;
  } finally {
    for (const { proposed, recovery } of targets) {
      discard(proposed);
      discard(recovery);
    }
  }
}

export function commitEdit(change: Change): Change {
  return commitBatch([change])[0];
}
