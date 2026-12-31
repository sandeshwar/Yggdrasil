import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/python';
import { importsOf, pythonUsage } from './pythonUsage.js';
import { named, syntax, type Parsed } from './syntax.js';
import type { LanguagePlugin, Resolver } from './registry.js';

const rules: Parameters<typeof syntax>[1] = {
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
    const found = importsOf(node, facts.text);
    if (!found) return false;
    const { prefix, items } = found;
    const relative = /^\.+$/.test(prefix);
    for (const { node, name } of items) {
      if (!prefix) facts.dependency(node, name);
      else if (name === '*') facts.dependency(node, prefix);
      // The dotted hint distinguishes "from . import views" from
      // "from .views import views" when resolving a package initializer.
      else if (relative) facts.dependency(node, prefix + name, '.' + name);
      else facts.dependency(node, prefix, name);
    }
    return false;
  },
};

/** The grammar reports a bare "yield" and numbers such as "2." but reads the rest correctly. */
function harmless({ from, to, parent }: SyntaxNode) {
  if (from !== to || !parent) return false;
  return (
    /^Yield/.test(parent.name) || (parent.name === 'MemberExpression' && parent.firstChild?.name === 'Number')
  );
}

/** Undefined for a file the parser had to guess at, which is followed as a whole. */
function relate(file: string, { tree, source, line, slots }: Parsed, printed?: (print: string) => void) {
  let broken = false;
  tree.iterate({
    enter(ref) {
      if (ref.type.isError && !harmless(ref.node)) broken = true;
      return !broken;
    },
  });
  if (broken) return;
  try {
    return pythonUsage(file, tree.topNode, source, line, slots, printed);
  } catch (error) {
    // Generated expressions can nest deeper than the call stack allows.
    if (error instanceof RangeError) return;
    throw error;
  }
}
const analyze = syntax(parser, rules, relate);

/** The facts behind each declaration with a fingerprint per unit, to compare two versions. */
export function analyzePython(file: string, source: string) {
  const prints: string[] = [];
  const compare = syntax(parser, rules, (file, parsed) =>
    relate(file, parsed, (print) => prints.push(print)),
  );
  const { imports, usage, bindings } = compare(file, source);
  return {
    imports,
    prints,
    usage: usage ?? { units: [], exports: [] },
    bindings: bindings ?? [],
    broken: !usage,
  };
}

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
