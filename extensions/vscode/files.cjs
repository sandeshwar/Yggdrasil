'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { UserError, stale } = require('./client.cjs');

const MAX_FILE = 1024 * 1024;

function canonical(absolute, folder = false) {
  if (
    typeof absolute !== 'string' ||
    !path.isAbsolute(absolute) ||
    fs.realpathSync.native(absolute) !== absolute
  )
    throw stale();
  const info = fs.lstatSync(absolute);
  if (folder ? !info.isDirectory() : !info.isFile()) throw stale();
  return info;
}

function outside(root, file) {
  const relative = path.relative(root, file);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}

function local(vscode, uri) {
  return (
    uri?.scheme === 'file' &&
    !uri.authority &&
    !uri.query &&
    !uri.fragment &&
    typeof uri.fsPath === 'string' &&
    path.isAbsolute(uri.fsPath) &&
    vscode.Uri.file(uri.fsPath).toString() === uri.toString()
  );
}

function settings(vscode) {
  const { workspace } = vscode;
  const folders = workspace.workspaceFolders;
  if (
    !workspace.isTrusted ||
    vscode.env.remoteName ||
    folders?.length !== 1 ||
    !local(vscode, folders[0].uri)
  )
    throw new UserError('Open one trusted local folder to use Yggdrasil.');
  const root = folders[0].uri.fsPath;
  const config = workspace.getConfiguration('yggdrasil');
  // Never use get(), which merges repository-controlled values.
  const user = (key) => config.inspect(key)?.globalValue;
  const node = user('nodePath');
  const installation = user('installationPath');
  try {
    const dir = canonical(root, true);
    const script = path.join(installation, 'scripts', 'mcp.mjs');
    canonical(node);
    canonical(installation, true);
    canonical(script);
    if (![node, installation, script].every((file) => outside(root, file))) throw stale();
    return {
      root,
      identity: [dir.dev, dir.ino].join('/'),
      node,
      installation,
      script,
      source: user('allowSource') === true,
      language: user('languageEvidence') === true,
      git: user('allowGit') === true,
    };
  } catch {
    throw new UserError(
      'Check the canonical workspace and set trusted absolute Node and installation paths outside it in User Settings.',
    );
  }
}

function validPath(relative) {
  return (
    typeof relative === 'string' &&
    relative.length <= 4096 &&
    !/[\x00-\x1f\x7f\\:\uFFFD\u202a-\u202e\u2066-\u2069]/.test(relative) &&
    relative.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function relativePath(vscode, root, uri) {
  if (!local(vscode, uri)) return;
  const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
  if (validPath(relative) && path.join(root, relative) === uri.fsPath) return relative;
}

function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join('/');
}

// Mirror the host's checked descriptor reads. The snapshot covers a committed
// index, so a newer local write must invalidate navigation even before a watch event.
function read(absolute, cutoff, remaining) {
  const info = canonical(absolute);
  if (info.size > Math.min(MAX_FILE, remaining) || info.ctimeMs > cutoff || info.mtimeMs > cutoff)
    throw stale();
  const id = stamp(info);
  const fd = fs.openSync(
    absolute,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
  );
  try {
    if (
      stamp(fs.fstatSync(fd)) !== id ||
      (process.platform === 'linux' && fs.readlinkSync('/proc/self/fd/' + fd) !== absolute)
    )
      throw stale();
    const bytes = Buffer.alloc(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw stale();
      offset += n;
    }
    if (stamp(fs.fstatSync(fd)) !== id || stamp(canonical(absolute)) !== id || bytes.includes(0))
      throw stale();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { id, digest: createHash('sha256').update(bytes).digest('hex'), text, size: info.size };
  } finally {
    fs.closeSync(fd);
  }
}

function documents(vscode, root) {
  const versions = new Map();
  for (const doc of vscode.workspace.textDocuments) {
    const file = relativePath(vscode, root, doc.uri);
    if (file) versions.set(file, { doc, version: doc.version, dirty: doc.isDirty });
  }
  return versions;
}

// Keep versions and fingerprints for one picker only. A reopened document may
// reuse both a URI and a version, so compare the document object too.
function citations(vscode, policy, cutoff) {
  const root = policy.root;
  const initial = documents(vscode, root);
  const files = new Map();
  let remaining = 4 * MAX_FILE;

  function verifyDocument(file, pin, text) {
    const open = vscode.workspace.textDocuments.filter(
      (doc) => doc.uri.fsPath === file.uri.fsPath && doc.uri.scheme === 'file',
    );
    if (!pin && !open.length) return;
    if (
      !pin ||
      open.length !== 1 ||
      open[0] !== pin.doc ||
      pin.doc.isClosed ||
      pin.dirty ||
      pin.doc.isDirty ||
      pin.doc.version !== pin.version ||
      relativePath(vscode, root, pin.doc.uri) !== file.path ||
      pin.doc.getText() !== text
    )
      throw stale();
  }

  function capture(relative) {
    if (!validPath(relative)) throw stale();
    const cached = files.get(relative);
    if (cached) return cached;
    // Remember failures too. A file that fails editor verification has
    // already spent its share of this picker's read budget.
    if (files.has(relative)) throw stale();
    files.set(relative, null);
    const uri = vscode.Uri.file(path.join(root, relative));
    if (relativePath(vscode, root, uri) !== relative) throw stale();
    const { id, digest, text, size } = read(uri.fsPath, cutoff, remaining);
    remaining -= size;
    const pin = initial.get(relative);
    const lines = 1 + (text.match(/\r\n|[\r\n]/g)?.length ?? 0);
    const file = { path: relative, uri, pin, id, digest, lines };
    verifyDocument(file, pin, text);
    files.set(relative, file);
    return file;
  }

  function verify(file, pin = file.pin) {
    const { id, digest, text } = read(file.uri.fsPath, cutoff, MAX_FILE);
    if (file.id !== id || file.digest !== digest) throw stale();
    verifyDocument(file, pin, text);
  }

  function cite(item) {
    const file = capture(item.path);
    const line = item.line === undefined ? 1 : item.line;
    if (!Number.isSafeInteger(line) || line < 1 || line > file.lines || line > 2_000_000) throw stale();
    return { file, line, column: 0 };
  }

  return { initial, capture, verify, cite };
}

module.exports = { settings, relativePath, citations };
