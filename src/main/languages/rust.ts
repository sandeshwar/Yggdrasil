import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { scan } from './scan.js';
import type { LanguagePlugin } from './registry.js';

const analyze = scan('rust', ({ symbol, dependency }) => (text, line) => {
  const statement = text.replace(/^pub(?:\([^)]+\))?\s+/, '');
  const decl = /^(?:(?:async|unsafe|const)\s+)?(fn|struct|enum|mod|trait|type|const|static)\s+(\w+)/.exec(
    statement,
  );
  if (decl) {
    symbol(decl[2], decl[1] === 'fn' ? 'function' : decl[1], line);
    if (decl[1] === 'mod' && statement.endsWith(';')) dependency('self::' + decl[2], line);
  }
  const use = /^use\s+([\w:]+)/.exec(statement);
  if (use) dependency(use[1].replace(/::$/, ''), line);
});

export const rust: LanguagePlugin = {
  name: 'Rust',
  extensions: ['.rs'],
  analyze,
  createResolver({ files }) {
    return (from, specifier) => {
      const parts = specifier.split('::');
      let base = path.dirname(from);
      if (parts[0] === 'crate') {
        parts.shift();
        for (const dir of ancestors(from)) {
          if (files.has(path.join(dir, 'lib.rs')) || files.has(path.join(dir, 'main.rs'))) {
            base = dir;
            break;
          }
        }
      } else if (parts[0] === 'super' || parts[0] === 'self') {
        if (!['lib.rs', 'main.rs', 'mod.rs'].includes(path.basename(from))) base = from.slice(0, -3);
        if (parts[0] === 'self') parts.shift();
        while (parts[0] === 'super') {
          base = path.dirname(base);
          parts.shift();
        }
      } else {
        // Bare paths in 2018+ mode may refer to external crates.
        return;
      }
      while (parts.length) {
        const file = path.join(base, ...parts);
        if (files.has(file + '.rs')) return file + '.rs';
        if (files.has(file + '/mod.rs')) return file + '/mod.rs';
        parts.pop();
      }
    };
  },
};
