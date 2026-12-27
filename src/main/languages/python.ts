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

    const statement = /^(?:from\s+([\p{L}\p{N}_.]+)\s+)?import(?:\s+|(?=\())(.+)/u.exec(text);
    if (!statement && continuation === undefined) return;
    const prefix = statement ? (statement[1] ?? '') : (continuation ?? '');
    const names = statement?.[2] ?? text;
    const implicit = /^\.+$/.test(prefix);
    for (const name of names.replace(/^\(/, '').split(',')) {
      const part = /^\s*([\p{L}\p{N}_.]+|\*)/u.exec(name)?.[1];
      if (!part) continue;
      if (!prefix) dependency(part, line);
      else if (part === '*') dependency(prefix, line);
      // Preserve the existing ".views" specifier. A dotted member hint
      // distinguishes "from . import views" from "from .views import views".
      else if (implicit) dependency(prefix + part, line, '.' + part);
      else dependency(prefix, line, part);
    }
    grouped = ((grouped && !statement) || names.startsWith('(')) && !names.includes(')');
    continuation = grouped || names.endsWith('\\') ? prefix : undefined;
  };
});

export const python: LanguagePlugin = {
  name: 'Python',
  extensions: ['.py', '.pyi', '.pyw'],
  analyze,
  createResolver({ files }) {
    function initializer(dir: string) {
      const base = path.join(dir, '__init__');
      if (files.has(base + '.py')) return base + '.py';
      if (files.has(base + '.pyi')) return base + '.pyi';
    }
    function find(base: string) {
      for (const suffix of ['/__init__.py', '.py', '/__init__.pyi', '.pyi']) {
        if (files.has(base + suffix)) return base + suffix;
      }
    }
    return (from, specifier, member) => {
      const up = specifier.match(/^\.+/)?.[0].length ?? 0;
      const module = specifier.slice(up).replaceAll('.', '/');
      // An import from a package can name a child module, a re-export,
      // or an attribute defined in the initializer. The index can only
      // establish file-level dependencies, not verify runtime attributes.
      function lookup(base: string) {
        const target = find(base);
        if (!member || (target && target !== initializer(base))) return target;
        const child = find(base + '/' + member);
        return child ?? (target === from ? undefined : target);
      }
      if (up) {
        const dir = path.join(path.dirname(from), '../'.repeat(up - 1));
        if (!module || member === '.' + module) {
          const child = module && find(path.join(dir, module));
          if (child) return child;
          const pkg = initializer(dir);
          return pkg === from ? undefined : pkg;
        }
        return lookup(path.join(dir, module));
      }
      if (!module) return;
      // Python 3 absolute imports don't implicitly resolve to package
      // siblings. Script directories and project roots remain candidates.
      for (const dir of ancestors(from)) {
        if (dir && initializer(dir)) continue;
        const match = lookup(path.join(dir, module));
        if (match) return match;
        if (files.has(path.join(dir, 'pyproject.toml'))) {
          const src = lookup(path.join(dir, 'src', module));
          if (src) return src;
        }
      }
      return lookup('src/' + module);
    };
  },
};
