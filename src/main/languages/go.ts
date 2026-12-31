import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { parser } from '@lezer/go';
import { named, syntax } from './syntax.js';
import type { LanguagePlugin, Resolver } from './registry.js';

const analyze = syntax(parser, {
  ImportSpec(node, facts) {
    const path = node.getChild('String');
    if (!path) return;
    const literal = facts.text(path);
    if (literal.length > 2 && literal[0] === literal[literal.length - 1] && !literal.includes('\\'))
      facts.dependency(path, literal.slice(1, -1));
  },
  FunctionDecl: named('function', 'DefName'),
  MethodDecl: named('method', 'FieldName'),
  MethodElem: named('method', 'FieldName'),
  TypeSpec: named('type', 'DefName'),
  VarSpec(node, facts) {
    for (const id of node.getChildren('DefName')) if (facts.text(id) !== '_') facts.symbol(id, 'var');
  },
  ConstSpec(node, facts) {
    for (const id of node.getChildren('DefName')) if (facts.text(id) !== '_') facts.symbol(id, 'const');
  },
  // Locals and nested literal functions are outside the package API.
  Block: () => false,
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
        modules.set(dir, moduleName ?? '');
      } else if (file.endsWith('.go') && !file.endsWith('_test.go') && !/^[._]/.test(path.basename(file))) {
        const prev = entries.get(dir);
        // A Go package can span many files. Choose a stable navigation entry.
        const primary = path.join(dir, path.basename(dir) + '.go');
        if (!prev || file === primary || (prev !== primary && file < prev)) entries.set(dir, file);
      }
    }
    function owner(file: string) {
      for (const dir of ancestors(file)) if (modules.has(dir)) return dir;
    }
    const resolve: Resolver = (from, specifier) => {
      const dir = owner(from);
      let target: string | undefined;
      if (dir === undefined) target = entries.get(specifier);
      else {
        const name = modules.get(dir);
        if (!name || (specifier !== name && !specifier.startsWith(name + '/'))) return;
        target = entries.get(path.join(dir, specifier.slice(name.length + 1)).replace(/^\.$/, ''));
      }
      return target && owner(target) === dir ? target : undefined;
    };
    return Object.assign(resolve, {
      local(from: string, specifier: string) {
        const name = modules.get(owner(from) ?? '');
        return !!name && specifier.startsWith(name + '/');
      },
    });
  },
};
