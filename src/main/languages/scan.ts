import type { Analysis } from './registry.js';

export type Line = (text: string, line: number) => void;
type Style = 'slash' | 'hash' | 'rust';

export interface Collector {
  symbol(name: string, kind: string, line: number): void;
  dependency(specifier: string, line: number, member?: string): void;
}

/**
 * Skip comments and multiline strings. Preserve inline quoted literals for import rules.
 * A cursor consumes every character at most once, including on unterminated input.
 */
function* statements(source: string, style: Style) {
  const hash = style === 'hash';
  let end = '';
  let literal = false;
  let commentDepth = 0;
  let number = 0;
  for (const raw of source.split(/\r\n?|\n/)) {
    number++;
    // Advance lexer state through generated lines, but never run declaration
    // regexes on them or allocate a separate copy of their contents.
    const skip = raw.length > 4096;
    let text = '';
    for (let i = 0; i < raw.length;) {
      if (commentDepth) {
        if (raw.startsWith('*/', i)) {
          commentDepth--;
          i += 2;
          text += ' ';
        } else if (style === 'rust' && raw.startsWith('/*', i)) {
          commentDepth++;
          i += 2;
        } else i++;
      } else if (end) {
        if (raw.startsWith(end, i)) {
          i += end.length;
          end = '';
          text += ' ';
        } else i += !literal && raw[i] === '\\' ? 2 : 1;
      } else if (hash ? raw[i] === '#' : raw.startsWith('//', i)) {
        break;
      } else if (!hash && raw.startsWith('/*', i)) {
        commentDepth++;
        i += 2;
      } else if (raw.startsWith('"""', i) || (hash && raw.startsWith("'''", i))) {
        end = raw.slice(i, i + 3);
        literal = false;
        i += 3;
      } else if (style === 'rust' && raw[i] === 'r' && (raw[i + 1] === '#' || raw[i + 1] === '"')) {
        // A Rust raw string starts with r, up to 255 hashes and a quote.
        let cursor = i + 1;
        while (cursor - i <= 255 && raw[cursor] === '#') cursor++;
        if (raw[cursor] === '"') {
          end = '"' + raw.slice(i + 1, cursor);
          literal = true;
          i = cursor + 1;
        } else {
          if (!skip) text += raw[i];
          i++;
        }
      } else if (raw[i] === '"' || raw[i] === "'" || raw[i] === '\x60') {
        const start = i;
        const quote = raw[i++];
        while (i < raw.length && raw[i] !== quote) {
          i += raw[i] === '\\' ? 2 : 1;
        }
        if (
          (i === raw.length && quote === '\x60') ||
          i > raw.length ||
          (i === raw.length && style === 'rust' && quote === '"')
        ) {
          end = quote;
          literal = quote === '\x60';
        }
        if (!skip) text += raw.slice(start, i + 1);
        i++;
      } else {
        if (!skip) text += raw[i];
        i++;
      }
    }
    const statement = text.trim();
    if (statement && !skip) yield { text: statement, line: number };
  }
}

export function scan(style: Style, create: (collector: Collector) => Line) {
  return (_file: string, source: string): Analysis => {
    const symbols: Analysis['symbols'] = [];
    const imports: Analysis['imports'] = [];
    const visit = create({
      symbol(name, kind, line) {
        symbols.push({ name, kind, line });
      },
      dependency(specifier, line, member) {
        imports.push(member ? { specifier, line, member } : { specifier, line });
      },
    });
    for (const { text, line } of statements(source, style)) visit(text, line);
    return { symbols, imports };
  };
}
