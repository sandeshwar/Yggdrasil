import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/rust';
import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import { named, syntax, type Facts } from './syntax.js';
import type { LanguagePlugin } from './registry.js';

// The same "self::client" has different targets in two inline modules.
// Preserve the written path and keep this context as a resolver hint.
function context(node: SyntaxNode, facts: Facts) {
  const parents: string[] = [];
  let depth = 0;
  for (let p = node.parent; p; p = p.parent) {
    if (++depth > 128) throw new RangeError('Rust module nesting exceeds indexing budget');
    if (p.name !== 'ModItem') continue;
    const name = p.getChild('BoundIdentifier');
    if (name) parents.push(facts.text(name));
  }
  return parents.reverse().join('::');
}

const identifiers = new Set(['Identifier', 'BoundIdentifier', 'ScopeIdentifier', 'self', 'super', 'crate']);
function imports(node: SyntaxNode, facts: Facts) {
  const hint = context(node, facts);
  const stack = [{ entry: node, prefix: '' }];
  while (stack.length) {
    const { entry, prefix } = stack.pop()!;
    if (entry.name === 'UseDeclaration' || entry.name === 'UseList') {
      // Reverse push gives source order without recursive group expansion.
      for (let part = entry.lastChild; part; part = part.prevSibling)
        if (part.name !== 'Vis') stack.push({ entry: part, prefix });
    } else if (entry.name === 'UseAsClause') {
      // The alias is a local binding, never a component of the module path.
      const target = entry.firstChild;
      if (target) stack.push({ entry: target, prefix });
    } else if (identifiers.has(entry.name)) {
      const next = prefix && entry.name === 'self' ? prefix.slice(0, -2) : prefix + facts.text(entry);
      facts.dependency(entry, next, hint);
    } else if (['ScopedUseList', 'ScopedIdentifier', 'UseWildcard'].includes(entry.name)) {
      let value = prefix;
      for (let part = entry.firstChild; part; part = part.nextSibling) {
        if (part.name === 'UseList') {
          if (value.length <= 2048) stack.push({ entry: part, prefix: value });
          break;
        }
        if (part.name === '::' || identifiers.has(part.name)) value += facts.text(part);
      }
      if (entry.name !== 'ScopedUseList') facts.dependency(entry, value.replace(/::$/, ''), hint);
    }
  }
  return false;
}

const analyze = syntax(parser, {
  FunctionItem: named('function', 'BoundIdentifier'),
  ConstItem: named('const', 'BoundIdentifier'),
  StaticItem: named('static', 'BoundIdentifier'),
  StructItem: named('struct', 'TypeIdentifier'),
  TypeItem: named('type', 'TypeIdentifier'),
  UnionItem: named('union', 'TypeIdentifier'),
  EnumItem: named('enum', 'TypeIdentifier'),
  TraitItem: named('trait', 'TypeIdentifier'),
  MacroDefinition: named('macro', 'Identifier'),
  UseDeclaration: imports,
  ModItem(node, facts) {
    const name = node.getChild('BoundIdentifier');
    if (!name) return;
    facts.symbol(name, 'mod');
    if (!node.getChild(';')) return;
    // A path override makes the default same-name lookup misleading.
    for (let p = node.parent; p?.name === 'AttributeItem'; p = p.parent) {
      const key = p.getChild('Attribute')?.getChild('MetaItem')?.getChild('Identifier');
      if (key && facts.text(key) === 'path') return;
    }
    facts.dependency(name, 'self::' + facts.text(name), context(node, facts));
  },
});

export const rust: LanguagePlugin = {
  name: 'Rust',
  extensions: ['.rs'],
  analyze,
  createResolver({ files }) {
    return (from, specifier, context) => {
      const parts = specifier.replaceAll('r#', '').split('::');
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
        if (context) base = path.join(base, ...context.replaceAll('r#', '').split('::'));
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
        if (files.has(file + '.rs') && files.has(file + '/mod.rs')) return;
        if (files.has(file + '.rs')) return file + '.rs';
        if (files.has(file + '/mod.rs')) return file + '/mod.rs';
        parts.pop();
      }
    };
  },
};
