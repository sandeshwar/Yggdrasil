import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/php';
import { posix as path } from 'node:path';
import { ancestors } from './lookup.js';
import type { LanguagePlugin, Workspace } from './registry.js';
import { named, syntax, type Facts } from './syntax.js';

function include(node: SyntaxNode, facts: Facts) {
  let expression: SyntaxNode | null = node;
  while (expression) {
    const literal = expression.getChild('String');
    if (literal && !literal.firstChild) {
      const quoted = facts.text(literal);
      if (!/^("[^"\\\n]+"|'[^'\\\n]+')$/.test(quoted)) return;
      let name = quoted.slice(1, -1);
      if (expression.name === 'BinaryExpression') {
        // Concatenation is only static when this exact form is used.
        const base = expression.getChild('Name');
        if (
          !base ||
          base.from >= literal.from ||
          facts.text(base) !== '__DIR__' ||
          !expression.getChild('ConcatOp') ||
          !name.startsWith('/')
        )
          return;
        name = '.' + name;
      }
      if (!name.startsWith('/')) facts.dependency(literal, name);
      return;
    }
    if (expression.name === 'BinaryExpression') return;
    expression = expression.getChild('ParenthesizedExpression') ?? expression.getChild('BinaryExpression');
  }
}

function namespaceUse(node: SyntaxNode, facts: Facts) {
  // Only classes have a file convention in PSR-4. Ignore function and constant imports.
  if (node.getChild('function') || node.getChild('const')) return;
  const group = node.getChild('UseGroup');
  const prefix = node.getChildren('NamespaceName').map(facts.text).join('\\');
  if (prefix.length > 2048) return;
  function emit(name: SyntaxNode) {
    const parts =
      name.name === 'Name'
        ? [facts.text(name)]
        : [...name.getChildren('NamespaceName').map(facts.text), ...name.getChildren('Name').map(facts.text)];
    if (parts.length) {
      const suffix = parts.join('\\');
      facts.dependency(name, prefix ? prefix + '\\' + suffix : suffix, 'class');
    }
  }
  if (group) {
    for (const entry of group.getChildren('UseClause')) {
      const name = entry.firstChild;
      if (name?.name === 'QualifiedName' || name?.name === 'Name') emit(name);
    }
  } else {
    for (const name of node.getChildren('QualifiedName')) emit(name);
  }
}

const rules = {
  ClassDeclaration: named('class', 'Name'),
  TraitDeclaration: named('trait', 'Name'),
  InterfaceDeclaration: named('interface', 'Name'),
  EnumDeclaration: named('enum', 'Name'),
  EnumCase: named('constant', 'Name'),
  MethodDeclaration: named('method', 'Name'),
  FunctionDefinition: named('function', 'Name'),
  NamespaceUseDeclaration: namespaceUse,
  RequireExpression: include,
  IncludeExpression: include,
};
const template = syntax(parser, rules);
const program = syntax(parser.configure({ top: 'Program' }), rules);

function mappings(file: string, source?: string) {
  const result = new Map<string, string[]>();
  if (!source) return result;
  let config;
  try {
    config = JSON.parse(source);
  } catch {
    return result;
  }
  for (const key of ['autoload', 'autoload-dev']) {
    const table = config?.[key]?.['psr-4'];
    if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
    for (const [prefix, value] of Object.entries(table)) {
      if (prefix && !prefix.endsWith('\\')) continue;
      const dirs = result.get(prefix) ?? [];
      for (const folder of Array.isArray(value) ? value : [value]) {
        if (typeof folder !== 'string' || folder.length > 2048 || /^(?:[\\/]|[A-Za-z]:)/.test(folder))
          continue;
        const dir = path.join(path.dirname(file), folder.replaceAll('\\', '/'));
        if (dir !== '..' && !dir.startsWith('../')) dirs.push(dir);
      }
      result.set(prefix, dirs);
    }
  }
  return result;
}

function resolvePhp({ files, readConfig }: Workspace) {
  const projects = new Map<string, ReturnType<typeof mappings>>();
  return (from: string, specifier: string, member?: string) => {
    if (member !== 'class') {
      const file = path.join(path.dirname(from), specifier);
      if (files.has(file)) return file;
      if (files.has(file + '.php')) return file + '.php';
      return;
    }
    for (const dir of ancestors(from)) {
      const manifest = path.join(dir, 'composer.json');
      if (!files.has(manifest)) continue;
      let table = projects.get(manifest);
      if (!table) {
        table = mappings(manifest, readConfig(manifest));
        projects.set(manifest, table);
      }
      // Walk only namespace ancestors, most specific first.
      let end = specifier.lastIndexOf('\\') + 1;
      for (;;) {
        const dirs = table.get(specifier.slice(0, end));
        if (dirs) {
          if (dirs.length > 64) return;
          const tail = specifier.slice(end).replaceAll('\\', '/') + '.php';
          let found;
          for (const base of dirs) {
            const file = path.join(base, tail);
            if (!files.has(file)) continue;
            if (found && found !== file) return;
            found = file;
          }
          if (found) return found;
        }
        if (end <= 1) return;
        end = specifier.lastIndexOf('\\', end - 2) + 1;
      }
    }
  };
}

export const php: LanguagePlugin = {
  name: 'PHP',
  extensions: ['.php'],
  analyze(file, source) {
    // Lezer can interpret an unfinished block comment as arithmetic and
    // index examples inside it. Supply only the missing terminator at EOF.
    // If the opener was inside a string the trailing tokens have no names.
    if (source.lastIndexOf('/*') > source.lastIndexOf('*/')) source += '\n*/';
    return (source.includes('<?') || source.trimStart().startsWith('<') ? template : program)(file, source);
  },
  createResolver: resolvePhp,
};
