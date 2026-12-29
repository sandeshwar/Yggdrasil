'use strict';

const { relativePath } = require('./files.cjs');

const MAX_LOCATIONS = 40;
const MAX_BYTES = 16 * 1024;
const MAX_LOOKUPS = 6;
const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

function symbolAt(document, position) {
  const range = document.getWordRangeAtPosition(position);
  if (!range || range.start.line !== range.end.line || range.end.character - range.start.character > 80)
    return;
  const name = document.getText(range);
  if (identifier.test(name)) return { name, range };
}

function sameRange(a, b) {
  return (
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

// VS Code already translates server positions to UTF-16. Check both ends
// before getText(), which would otherwise silently clamp an invalid range.
function matches(doc, range, name) {
  const { start, end } = range;
  if (
    !Number.isSafeInteger(start.line) ||
    start.line < 0 ||
    start.line >= doc.lineCount ||
    start.line !== end.line ||
    !Number.isSafeInteger(start.character) ||
    start.character < 0 ||
    end.character !== start.character + name.length ||
    end.character > doc.lineAt(start.line).text.length
  )
    return false;
  const word = symbolAt(doc, start);
  return word?.name === name && sameRange(word.range, range);
}

// VS Code does not expose cancellation for executeReferenceProvider. Do not
// accumulate requests if a provider ignores the deadline.
function referenceProvider(vscode, timeout = 1500) {
  let pending = false;
  async function request(uri, position) {
    if (pending) return;
    pending = true;
    let timer;
    try {
      const result = Promise.resolve(
        vscode.commands.executeCommand('vscode.executeReferenceProvider', uri, position),
      );
      return await Promise.race([
        result.finally(() => {
          pending = false;
        }),
        new Promise((resolve) => {
          timer = setTimeout(resolve, timeout);
        }),
      ]);
    } catch {
      pending = false;
    } finally {
      clearTimeout(timer);
    }
  }

  return async function references({ root, origin, symbol, proofs, baseline, lookup, ensureCurrent }) {
    const rows = [];
    if (!symbol) return { rows, notice: 'Select an identifier to check references' };
    const deadline = performance.now() + 2000;
    ensureCurrent();
    const locations = await request(origin.uri, symbol.range.start);
    ensureCurrent();
    if (!Array.isArray(locations)) return { rows, notice: 'Provider unavailable or timed out' };
    const membership = new Map();
    const seen = new Set();
    let bytes = 0;
    let conflicts = 0;
    let limited = locations.length > MAX_LOCATIONS;
    let ignored = 0;
    for (const location of locations.slice(0, MAX_LOCATIONS)) {
      if (performance.now() > deadline) {
        limited = true;
        break;
      }
      try {
        const { uri, range } = location;
        if (typeof uri?.fsPath !== 'string' || uri.fsPath.length > 4096) continue;
        bytes += Buffer.byteLength(uri.fsPath) + 48;
        if (bytes > MAX_BYTES) {
          limited = true;
          break;
        }
        const path = relativePath(vscode, root, uri);
        const pin = proofs.initial.get(path);
        if (!pin) continue;
        if (origin.path === path && sameRange(range, symbol.range)) {
          ignored++;
          continue;
        }
        if (
          pin.doc.version !== pin.version ||
          pin.doc.isDirty ||
          pin.doc.isClosed ||
          pin.dirty ||
          !matches(pin.doc, range, symbol.name)
        ) {
          conflicts++;
          continue;
        }
        const line = range.start.line + 1;
        const column = range.start.character;
        const key = [path, line, column].join(':');
        if (seen.has(key)) {
          ignored++;
          continue;
        }
        seen.add(key);
        // A provider location alone never authorizes a disk read.
        if (!baseline.has(path)) {
          if (!membership.has(path)) {
            if (membership.size >= MAX_LOOKUPS || path.length > 256) {
              limited = true;
              continue;
            }
            membership.set(path, false);
            membership.set(path, await lookup(path));
            ensureCurrent();
            if (performance.now() > deadline) {
              limited = true;
              break;
            }
          }
          if (!membership.get(path)) continue;
        }
        const citation = proofs.cite({ path, line });
        proofs.verify(citation.file);
        const overlap = baseline.get(path)?.has(line);
        rows.push({
          ...citation,
          additional: !overlap,
          column,
          detail:
            'VS Code reference · v' +
            pin.version +
            (overlap ? ' · same line as static evidence' : ' · additional location'),
        });
      } catch {
        conflicts++;
      }
    }
    ensureCurrent();
    const total = locations.length - ignored;
    const notice = (current) =>
      [
        current.length + ' verified',
        current.filter((row) => row.additional).length + ' additional',
        total - current.length + ' omitted',
        conflicts + rows.length - current.length > 0 &&
          conflicts + rows.length - current.length + ' conflicts',
        limited && 'limited',
      ]
        .filter(Boolean)
        .join(' · ');
    return { rows, notice };
  };
}

module.exports = { referenceProvider, symbolAt };
