import { systemLimits } from '../systems.js';

export type Token = { word: string; line: number; text?: string };
export type Fact = Omit<import('../systems.js').SystemNode, 'id' | 'path' | 'repo'>;
export type Emit = (fact: Fact) => boolean;
export type Context = { limited: boolean; emit: Emit };

// Minimal literal scanner, shared by the source and SQL passes. Never retain
// string contents in the output. A token's word only represents code.
export function tokenize(body: string, path: string, state: Context, line = 1): Token[] {
  const tokens: Token[] = [];
  const hash = /\.(py|rb|php)$/i.test(path);
  const sql = /\.sql$/i.test(path);
  const triple = /\.(py|java|kt|cs)$/i.test(path);
  const slash = !sql && !/\.(py|rb)$/i.test(path);
  let i = 0;
  const nl = (n: number) => body[n] === '\n' || (body[n] === '\r' && body[n + 1] !== '\n');
  function advance() {
    if (nl(i)) line++;
    i++;
  }
  while (i < body.length) {
    if (tokens.length >= systemLimits.tokens) {
      state.limited = true;
      break;
    }
    const ch = body[i];
    const next = body[i + 1];
    if (/\s/.test(ch)) {
      advance();
      continue;
    }
    if (
      (hash && ch === '#') ||
      (slash && ch === '/' && next === '/') ||
      (sql && ch === '-' && next === '-')
    ) {
      while (i < body.length && !nl(i)) i++;
      continue;
    }
    if ((slash || sql) && ch === '/' && next === '*') {
      i += 2;
      while (i < body.length && !body.startsWith('*/', i)) advance();
      if (i === body.length) state.limited = true;
      i += 2;
      continue;
    }
    const startLine = line;
    if (ch === '"' || ch === "'" || ch === '`' || (sql && ch === '[')) {
      const end = ch === '[' ? ']' : triple && body.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      i += end.length;
      const start = i;
      while (i < body.length) {
        if (body.startsWith(end, i)) {
          if (sql && body[i + 1] === end) {
            i += 2;
            continue;
          }
          break;
        }
        if (body[i] === '\\' && !sql && i + 1 < body.length) advance();
        advance();
      }
      if (i === body.length) {
        state.limited = true;
        break;
      }
      const text = body.slice(start, i);
      i += end.length;
      if (sql && ch !== "'" && /^[a-z_][\w$]{0,95}$/i.test(text))
        tokens.push({ word: text, line: startLine });
      else tokens.push({ word: '', text, line: startLine });
      continue;
    }
    const start = i++;
    if (/[\w$]/.test(ch)) {
      while (i < body.length && /[\w$]/.test(body[i])) i++;
    }
    tokens.push({ word: body.slice(start, i), line: startLine });
  }
  return tokens;
}
export function name(text?: string): text is string {
  return !!text && /^[a-z_][\w$]{0,95}$/i.test(text);
}
