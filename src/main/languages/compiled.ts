import { posix as path } from 'node:path';
import { cpp } from './cpp.js';
import { java } from './java.js';
import { UniquePaths } from './lookup.js';
import { scan } from './scan.js';
import type { LanguagePlugin, Workspace } from './registry.js';

const modifiers = new Set([
  'public',
  'private',
  'protected',
  'internal',
  'sealed',
  'partial',
  'override',
  'virtual',
  'abstract',
  'async',
  'static',
  'final',
  'native',
  'synchronized',
  'inline',
  'constexpr',
  'extern',
  'unsafe',
  'export',
  'open',
  'suspend',
  'data',
  'lateinit',
  'friend',
]);

function removeModifiers(text: string) {
  let start = 0;
  for (const word of text.matchAll(/\S+\s+/gy)) {
    if (!modifiers.has(word[0].trim())) break;
    start = word.index! + word[0].length;
  }
  return text.slice(start);
}

function declaration(text: string) {
  const statement = removeModifiers(text);
  const type =
    /^(class|enum|interface|struct|union|record|namespace|object|trait|protocol|typealias)\s+([\w.]+)/.exec(
      statement,
    );
  if (type) return { name: type[2], kind: type[1] };

  const kotlin = /^(?:fun|func)\s+(\w+)\s*\(/.exec(statement);
  if (kotlin) return { name: kotlin[1], kind: 'function' };

  const method = /^(?:[\w.:\[\]?]+(?:<[^>]*>)?)\s+[*&]*([\w:]+)(?:<[^>]*>)?\s*\(/.exec(statement);
  if (method && !/^(return|throw|new|else|if|while|case|switch|await)\b/.test(statement)) {
    return { name: method[1], kind: 'method' };
  }
}

const managed = scan('slash', ({ symbol, dependency }) => (text, line) => {
  const match = /^(?:import|(?:global\s+)?using)\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)/.exec(text);
  if (match) {
    dependency(match[1].replace(/\.$/, ''), line);
    return;
  }
  const result = declaration(text);
  if (result) symbol(result.name, result.kind, line);
});

function resolveQualified({ paths }: Workspace, family: 'jvm' | 'csharp' = 'jvm') {
  const packages = new UniquePaths();
  const pattern = family === 'csharp' ? /^(.*)\.cs$/i : /^(.*)\.(?:java|kt|scala)$/i;
  for (const file of paths) {
    const match = pattern.exec(file);
    if (!match) continue;
    const name = match[1]
      .replace(/^.*\/(?:java|kotlin|scala|src)\//, '')
      .replace(/^src\/(?:main\/(?:java|kotlin|scala)\/)?/, '');
    packages.add(name.replaceAll('/', '.'), file);
    // C# projects often put the root namespace in the project directory.
    if (family === 'csharp' && name.includes('/')) {
      packages.add(path.dirname(name).replaceAll('/', '.'), file);
    }
  }
  return (_from: string, specifier: string, member?: string) => {
    // A package wildcard does not name a particular source file. A static
    // wildcard imports the members of a type whose path we can resolve.
    if (specifier.endsWith('.*') && member !== 'static') return;
    let id = specifier;
    while (id) {
      // Only shorten a missing name. Ambiguity cannot be resolved by a prefix.
      if (packages.has(id)) return packages.get(id);
      const end = id.lastIndexOf('.');
      if (end === -1) return;
      id = id.slice(0, end);
    }
  };
}

const native = scan('slash', ({ symbol, dependency }) => (text, line) => {
  const include = /^#\s*(?:include|import)\s*[<"]([^>"]+)/.exec(text);
  if (include) {
    dependency(include[1], line);
    return;
  }
  const macro = /^#\s*define\s+(\w+)/.exec(text);
  if (macro) symbol(macro[1], 'macro', line);
  const result = declaration(text);
  if (result) symbol(result.name, result.kind === 'method' ? 'function' : result.kind, line);
});

function resolveHeader({ paths, files }: Workspace) {
  const headers = new UniquePaths();
  for (const file of paths) {
    if (/\.(h|hpp|hh|hxx|inc|ipp)$/.test(file)) {
      headers.add(path.basename(file), file);
      const stem = file.split('/include/').pop()!;
      headers.add(stem.replace(/^include\//, ''), file);
    }
  }
  return (from: string, specifier: string) => {
    const local = path.join(path.dirname(from), specifier);
    if (files.has(local)) return local;
    if (files.has(specifier)) return specifier;
    return headers.get(specifier);
  };
}

export const compiledPlugins: LanguagePlugin[] = [
  { name: 'Java', extensions: ['.java'], analyze: java, createResolver: resolveQualified },
  { name: 'Kotlin', extensions: ['.kt', '.kts'], analyze: managed, createResolver: resolveQualified },
  { name: 'Scala', extensions: ['.scala'], analyze: managed, createResolver: resolveQualified },
  {
    name: 'C#',
    extensions: ['.cs', '.csx'],
    analyze: managed,
    createResolver: (workspace) => resolveQualified(workspace, 'csharp'),
  },
  { name: 'Swift', extensions: ['.swift'], analyze: managed },
  { name: 'C', extensions: ['.c', '.h'], analyze: cpp, createResolver: resolveHeader },
  {
    name: 'C++',
    extensions: ['.cpp', '.hpp', '.cxx', '.cc', '.hh', '.hxx', '.ipp'],
    analyze: cpp,
    createResolver: resolveHeader,
  },
  { name: 'Objective-C', extensions: ['.m', '.mm'], analyze: native, createResolver: resolveHeader },
];
