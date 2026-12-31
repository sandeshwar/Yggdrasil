import { words } from './words.js';

export type Definition = { name: string; line: number };
/** A piece of a file small enough for one vector, and the definitions it holds. */
export type Passage = { line: number; names: Definition[]; text: string };

/** Change with any edit to the text below, so stored vectors are rebuilt. */
export const PASSAGE_VERSION = 'potion-base-8M/2';
const perFile = 300;
const namesPerFile = 60;
const maxLines = 40;
const maxNames = 12;
const headerLines = 25;
const maxChars = 600;
const comment = /^\s*(?:\/\/|\/?\*|#(?!\w)|@|--|"""|''')/;

const plain = (text: string) => words(text).join(' ');
const context = (path: string) => plain(path.split('/').slice(-3).join(' '));

/** Names alone, for readers who may not see source text. */
function named(path: string, symbols: Definition[], limit: number): Passage[] {
  const result: Passage[] = [];
  for (let i = 0; i < Math.max(1, symbols.length) && result.length < limit; i += maxNames) {
    const names = symbols.slice(i, i + maxNames);
    const text = context(path) + ' ' + names.map((item) => plain(item.name)).join(' ');
    result.push({ line: names[0]?.line ?? 1, names, text });
  }
  return result;
}

/**
 * Split a file at its definitions. Each passage starts with the path and the
 * names, then the prose of its comments, then code. A vector averages its
 * words, so what matters most is repeated and long bodies are cut short.
 */
export function passages(path: string, symbols: Definition[], source?: string): Passage[] {
  if (source === undefined) return named(path, symbols, perFile);
  const lines = source.split(/\r\n|[\r\n]/);
  const prefix = context(path);
  // Names say most in well-named code, text in code that explains itself.
  const result = named(path, symbols, namesPerFile);
  const add = (line: number, names: Definition[], from: number, to: number) => {
    const body = lines.slice(from, to);
    const prose = body.filter((text) => comment.test(text)).join(' ');
    const text = [prefix, ...names.map((item) => plain(item.name)), plain(prose.slice(0, maxChars))]
      .concat(plain(body.join(' ').slice(0, maxChars * 2)).slice(0, maxChars))
      .join(' ');
    result.push({ line, names, text });
  };
  const starts = [...symbols].sort((a, b) => a.line - b.line).filter((item) => item.line <= lines.length);
  if (!starts.length)
    for (let at = 0; at < lines.length && at < maxLines * 20; at += maxLines)
      add(at + 1, [], at, at + maxLines);
  // Imports and the opening comment say what the whole file is for.
  else {
    add(1, [], 0, headerLines);
    // A match here should still open at one of the definitions it covers.
    result[result.length - 1].names = starts.filter((item) => item.line <= headerLines).slice(0, maxNames);
  }
  for (let i = 0; i < starts.length && result.length < perFile;) {
    const names = [starts[i]];
    const { line } = starts[i++];
    let end = starts[i]?.line ?? lines.length + 1;
    // One vector for a run of constants or fields.
    while (i < starts.length && names.length < maxNames && end - line < 3 * names.length) {
      names.push(starts[i++]);
      end = starts[i]?.line ?? lines.length + 1;
    }
    let from = line - 1;
    while (from > 0 && line - 1 - from < maxNames && comment.test(lines[from - 1])) from--;
    add(line, names, from, Math.min(end - 1, line - 1 + maxLines));
  }
  return result;
}
