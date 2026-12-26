import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { scan } from './scan.js';
import type { LanguagePlugin } from './registry.js';

const analyze = scan('hash', ({ symbol, dependency }) => {
  let continuation: string | undefined;
  let grouped = false;
  return (text, line) => {
    const decl = /^(?:async\s+)?(class|def)\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(text);
    if (decl) symbol(decl[2], decl[1] === 'def' ? 'function' : 'class', line);
    const constant = /^([A-Z_][A-Z_0-9]*)\s*(?::[^=]+)?=(?!=)/.exec(text);
    if (constant) symbol(constant[1], 'constant', line);

    const statement = /^(?:from\s+([\p{L}\p{N}_.]+)\s+)?import\s+(.+)/u.exec(text);
    if (!statement && continuation === undefined) return;
    const prefix = statement?.[1] ?? continuation ?? '';
    if (prefix && !/^\.+$/.test(prefix)) {
      dependency(prefix, line);
      return;
    }
    const names = statement?.[2] ?? text;
    for (const name of names.replace(/^\(/, '').split(',')) {
      const part = /^\s*([\p{L}\p{N}_.]+)/u.exec(name);
      if (part) dependency(prefix + part[1], line);
    }
    grouped = (grouped || names.startsWith('(')) && !names.includes(')');
    continuation = grouped || names.endsWith('\\') ? prefix : undefined;
  };
});

export const python: LanguagePlugin = {
  name: 'Python',
  extensions: ['.py', '.pyi', '.pyw'],
  analyze,
  createResolver({ files }) {
    const initializer = (dir: string) => files.has(dir + '/__init__.py') || files.has(dir + '/__init__.pyi');
    function find(base: string) {
      for (const suffix of ['/__init__.py', '.py', '/__init__.pyi', '.pyi']) {
        if (files.has(base + suffix)) return base + suffix;
      }
    }
    return (from, specifier) => {
      const up = specifier.match(/^\.+/)?.[0].length ?? 0;
      const module = specifier.slice(up).replaceAll('.', '/');
      if (!module) return;
      if (up) {
        const base = path.join(path.dirname(from), '../'.repeat(up - 1), module);
        return find(base);
      }
      // Python 3 absolute imports don't implicitly resolve to package
      // siblings. Script directories and project roots remain candidates.
      for (const dir of ancestors(from)) {
        if (dir && initializer(dir)) continue;
        const match = find(path.join(dir, module));
        if (match) return match;
        if (files.has(path.join(dir, 'pyproject.toml'))) {
          const src = find(path.join(dir, 'src', module));
          if (src) return src;
        }
      }
      return find('src/' + module);
    };
  },
};
