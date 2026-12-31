import type { SyntaxNode } from '@lezer/common';
import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { parser } from '@lezer/python';
import { named, syntax } from './syntax.js';
import type { LanguagePlugin, Resolver } from './registry.js';

const analyze = syntax(parser, {
  ClassDefinition: named('class', 'VariableName'),
  FunctionDefinition: named('function', 'VariableName'),
  TypeDefinition: named('type', 'VariableName'),
  AssignStatement(node, facts) {
    // Chained assignments have more than one direct target.
    for (const op of node.getChildren('AssignOp')) {
      const left = op.prevSibling;
      const key = left?.name === 'TypeDef' ? left.prevSibling : left;
      if (key?.name === 'VariableName' && /^[A-Z_][A-Z_0-9]*$/.test(facts.text(key)))
        facts.symbol(key, 'constant');
    }
  },
  ImportStatement(node, facts) {
    const token = node.getChild('import');
    if (!token) return false;
    let prefix = '';
    for (let part = node.firstChild; part && part.from < token.from; part = part.nextSibling) {
      if (part.type.isError) return false;
      if (part.name === 'VariableName' || part.name === '.' || part.name === 'Ellipsis')
        prefix += facts.text(part);
    }
    if (prefix.length > 2048) return false;
    const relative = /^\.+$/.test(prefix);
    let first: SyntaxNode | undefined;
    let name = '';
    let alias = false;
    function emit() {
      if (!first || !name || name.length > 2048) return;
      if (!prefix) facts.dependency(first, name);
      else if (name === '*') facts.dependency(first, prefix);
      // The dotted hint distinguishes "from . import views" from
      // "from .views import views" when resolving a package initializer.
      else if (relative) facts.dependency(first, prefix + name, '.' + name);
      else facts.dependency(first, prefix, name);
    }
    for (let part = token.nextSibling; part; part = part.nextSibling) {
      if (part.name === ',') {
        emit();
        first = undefined;
        name = '';
        alias = false;
      } else if (part.name === 'as') alias = true;
      else if (!alias && (part.name === 'VariableName' || part.name === '.' || part.name === '*')) {
        first ??= part;
        name += facts.text(part);
      }
    }
    emit();
    return false;
  },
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
    const resolve: Resolver = (from, specifier, member) => {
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
    // A leading dot never names an installed package.
    return Object.assign(resolve, { local: (_from: string, id: string) => id.startsWith('.') });
  },
};
