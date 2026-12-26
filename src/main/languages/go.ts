import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { scan } from './scan.js';
import type { LanguagePlugin } from './registry.js';

const analyze = scan('slash', ({ symbol, dependency }) => {
  let group = false;
  return (text, line) => {
    const declaration = /^(func|type|const|var)\s+(\([^)]*\)\s*)?(\w+)/.exec(text);
    if (declaration) {
      const kind = declaration[1] === 'func' ? (declaration[2] ? 'method' : 'function') : declaration[1];
      symbol(declaration[3], kind, line);
    }
    const start = /^import\b\s*(.*)/.exec(text);
    if (!start && !group) return;
    const value = start?.[1] ?? text;
    if (value.startsWith('(')) group = true;
    for (const match of value.matchAll(/["\x60]([^"\x60]+)["\x60]/g)) dependency(match[1], line);
    if (value.endsWith(')')) group = false;
  };
});

export const go: LanguagePlugin = {
  name: 'Go',
  extensions: ['.go'],
  analyze,
  createResolver({ paths, readConfig }) {
    const modules = new Map<string, string>();
    const entries = new Map<string, string>();
    for (const file of paths) {
      const dir = path.dirname(file) === '.' ? '' : path.dirname(file);
      if (path.basename(file) === 'go.mod') {
        const moduleName = /^\s*module\s+"?([^\s"]+)/m.exec(readConfig(file) ?? '')?.[1];
        if (moduleName) modules.set(dir, moduleName);
      } else if (file.endsWith('.go') && !file.endsWith('_test.go')) {
        const prev = entries.get(dir);
        // A Go package can span many files. Choose a stable navigation entry.
        const primary = path.join(dir, path.basename(dir) + '.go');
        if (!prev || file === primary || (prev !== primary && file < prev)) entries.set(dir, file);
      }
    }
    return (from, specifier) => {
      for (const dir of ancestors(from)) {
        const name = modules.get(dir);
        if (!name) continue;
        if (name === specifier || specifier.startsWith(name + '/')) {
          return entries.get(path.join(dir, specifier.slice(name.length + 1)).replace(/^\.$/, ''));
        }
        break;
      }
      return entries.get(specifier);
    };
  },
};
