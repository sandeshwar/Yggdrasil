import ts from 'typescript';
import { sourceLines } from '../../shared/sourceLines.js';
import { resolveJavaScript } from './modules.js';
import type { Analysis, LanguagePlugin } from './registry.js';
import { fingerprint, usageOf } from './usage.js';

/** Avoid attributing ordinary function arguments and local mocks to Node's module system. */
function bindsRequire(node: ts.Node) {
  function namedRequire(name?: ts.Node): boolean {
    if (!name) return false;
    if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
      return name.elements.some((item) => ts.isBindingElement(item) && namedRequire(item.name));
    return ts.isIdentifier(name) && name.text === 'require';
  }

  if (ts.isFunctionLike(node)) {
    return (
      node.parameters.some((p) => namedRequire(p.name)) ||
      (ts.isFunctionExpression(node) && namedRequire(node.name))
    );
  }
  if (ts.isCatchClause(node)) return namedRequire(node.variableDeclaration?.name);
  if (!ts.isBlock(node) && !ts.isSourceFile(node) && !ts.isModuleBlock(node)) return false;
  return node.statements.some((statement) => {
    // Ambient declarations only describe a loader supplied by the runtime.
    if (ts.isFunctionDeclaration(statement)) return !!statement.body && namedRequire(statement.name);
    if (ts.isImportEqualsDeclaration(statement)) return !statement.isTypeOnly && namedRequire(statement.name);
    if (ts.isVariableStatement(statement)) {
      if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword))
        return false;
      return statement.declarationList.declarations.some((decl) => {
        if (!namedRequire(decl.name)) return false;
        const value = decl.initializer;
        // ESM applications commonly create their own CommonJS loader.
        return !(
          value &&
          ts.isCallExpression(value) &&
          ts.isIdentifier(value.expression) &&
          value.expression.text === 'createRequire'
        );
      });
    }
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return false;
    if (statement.importClause.isTypeOnly) return false;
    const { name, namedBindings } = statement.importClause;
    return (
      namedRequire(name) ||
      (!!namedBindings &&
        (ts.isNamedImports(namedBindings)
          ? namedBindings.elements.some((element) => !element.isTypeOnly && namedRequire(element.name))
          : namedRequire(namedBindings.name)))
    );
  });
}

// Only explicit type syntax is classified. Ordinary imports can be elided
// by a compiler, but inferring that would require project-level type checking.
function typeOnly(node: ts.Node): boolean {
  if (ts.isImportTypeNode(node)) return true;
  if (ts.isImportEqualsDeclaration(node)) return node.isTypeOnly;
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    const bindings = clause.namedBindings;
    return (
      !clause.name &&
      !!bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((item) => item.isTypeOnly)
    );
  }
  if (ts.isExportDeclaration(node)) {
    const bindings = node.exportClause;
    return (
      node.isTypeOnly ||
      (!!bindings &&
        ts.isNamedExports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((item) => item.isTypeOnly))
    );
  }
  return false;
}

// Bundlers and Node both treat new Worker(new URL('./file', import.meta.url))
// as a static module reference. Plain strings resolve against the process or page.
export function workerModule(node: ts.NewExpression): ts.Expression | undefined {
  const constructs = (value: ts.Node | undefined, names: string[]): value is ts.NewExpression =>
    !!value &&
    ts.isNewExpression(value) &&
    ts.isIdentifier(value.expression) &&
    names.includes(value.expression.text);
  if (!constructs(node, ['Worker', 'SharedWorker'])) return;
  const url = node.arguments?.[0];
  if (!constructs(url, ['URL'])) return;
  const [file, base] = url.arguments ?? [];
  if (
    file &&
    ts.isStringLiteralLike(file) &&
    !/^[a-z][a-z\d+.-]*:|^\//i.test(file.text) &&
    base &&
    ts.isPropertyAccessExpression(base) &&
    base.name.text === 'url' &&
    ts.isMetaProperty(base.expression)
  )
    return file;
}

function analyze(file: string, source: string): Analysis {
  const { symbols, imports, usage, bindings } = analyzeScript(file, source);
  return { symbols, imports, usage, bindings };
}

/** With prints, also return the comment-free text of every top-level unit. */
export function analyzeScript(file: string, source: string, print = false) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const result: Required<Pick<Analysis, 'symbols' | 'imports'>> = { symbols: [], imports: [] };
  const topLevel = new Set<ts.Node>(tree.statements);
  const modules = new Map<ts.Node, number>();
  const lineAt = sourceLines(source);
  const lineOf = (node: ts.Node) => lineAt(node.getStart(tree));

  function symbol(name: ts.Node | undefined, kind: string) {
    // Computed keys can contain comments and arbitrary expressions. Their
    // source spelling must never become a searchable declaration name.
    if (name && !ts.isComputedPropertyName(name) && name.getWidth(tree) <= 512) {
      result.symbols.push({
        name: ts.isIdentifier(name) ? name.text : name.getText(tree),
        kind,
        line: lineOf(name),
      });
    }
  }

  function binding(name: ts.BindingName, kind: string) {
    if (ts.isIdentifier(name)) return symbol(name, kind);
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) binding(element.name, kind);
    }
  }

  let shadowed = false;
  const commonjs = source.includes('require');
  function visit(node: ts.Node) {
    const parentShadowed = shadowed;
    if (commonjs && !shadowed) shadowed = bindsRequire(node);
    let module: ts.Expression | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) module = node.moduleSpecifier;
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      module = node.moduleReference.expression;
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (!shadowed && ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      module = node.arguments[0];
    else if (ts.isNewExpression(node)) module = workerModule(node);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) module = node.argument.literal;
    if (module && ts.isStringLiteralLike(module)) {
      // Preserve the loader as a resolver hint through cached relinks.
      const requireCall =
        ts.isImportEqualsDeclaration(node) || (ts.isCallExpression(node) && ts.isIdentifier(node.expression));
      const worker = ts.isNewExpression(node);
      modules.set(node, result.imports.length);
      // A URL resolves "worker.js" like "./worker.js". A module specifier doesn't.
      const specifier = worker && /^[\w@]/.test(module.text) ? './' + module.text : module.text;
      result.imports.push({
        specifier,
        line: lineOf(module),
        ...(requireCall ? { member: 'require' } : worker ? { member: 'worker' } : {}),
        ...(typeOnly(node) ? { typeOnly: true } : {}),
      });
    }

    if (ts.isClassDeclaration(node)) symbol(node.name, 'class');
    else if (ts.isInterfaceDeclaration(node)) symbol(node.name, 'interface');
    else if (ts.isEnumDeclaration(node)) symbol(node.name, 'enum');
    else if (ts.isModuleDeclaration(node)) symbol(node.name, 'namespace');
    else if (ts.isTypeAliasDeclaration(node)) symbol(node.name, 'type');
    else if (ts.isFunctionDeclaration(node)) symbol(node.name, 'function');
    else if (
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    )
      symbol(node.name, 'method');
    else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isFunctionExpression(decl.initializer) || ts.isArrowFunction(decl.initializer))
        ) {
          symbol(decl.name, 'function');
        } else if (topLevel.has(node)) {
          binding(decl.name, node.declarationList.flags & ts.NodeFlags.Const ? 'constant' : 'variable');
        }
      }
    }
    ts.forEachChild(node, visit);
    shadowed = parentShadowed;
  }
  visit(tree);
  const prints: string[] = [];
  const { usage, bindings } = usageOf(
    tree,
    lineAt,
    modules,
    print ? (node) => prints.push(fingerprint(node, tree)) : undefined,
  );
  const { parseDiagnostics } = tree as ts.SourceFile & { parseDiagnostics?: readonly unknown[] };
  return { ...result, usage, bindings, prints, broken: !!parseDiagnostics?.length };
}

// Read complete attributes, including quoted values that contain ">" or
// text resembling another attribute. Only literal script attributes matter.
function scriptTag(source: string, offset: number) {
  const attributes = new Map<string, string>();
  const token = /\s*(?:(\/?>)|([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?)/y;
  token.lastIndex = offset;
  let match: RegExpExecArray | null;
  while ((match = token.exec(source))) {
    if (match[1]) return { attributes, start: token.lastIndex, closed: match[1] === '/>' };
    const name = match[2].toLowerCase();
    if (!attributes.has(name)) attributes.set(name, match[3] ?? match[4] ?? match[5] ?? '');
  }
}

// Advance past each token once. Repeated unclosed script elements must not
// repeatedly rescan the remaining source. Skip HTML comments and data scripts.
function scripts(file: string, source: string): Analysis {
  const output: Analysis = { symbols: [], imports: [] };
  const tags = /<!--|<script(?=[\s/>])/gi;
  const close = /<\/script\s*>/gi;
  let last = 0;
  let offset = 0;
  let token: RegExpExecArray | null;
  while ((token = tags.exec(source))) {
    if (token[0] === '<!--') {
      const end = source.indexOf('-->', tags.lastIndex);
      if (end === -1) break;
      tags.lastIndex = end + 3;
      continue;
    }
    const tag = scriptTag(source, tags.lastIndex);
    if (!tag) continue;
    const { attributes, start, closed } = tag;
    tags.lastIndex = start;
    const src = attributes.get('src');
    if (src) {
      const line = offset + source.slice(last, token.index).split(/\r\n?|\n/).length;
      output.imports.push({ specifier: src, line });
      last = token.index;
      offset = line - 1;
    }
    if (closed) continue;
    close.lastIndex = start;
    const end = close.exec(source);
    if (!end) break;
    tags.lastIndex = close.lastIndex;
    if (src || /json/i.test(attributes.get('type') ?? '')) continue;
    offset += source.slice(last, start).split(/\r\n?|\n/).length - 1;
    last = start;
    const code = source.slice(start, end.index);
    if (!code.trim()) continue;
    const ext = attributes.get('lang')?.toLowerCase() === 'ts' ? '.ts' : '.tsx';
    const result = analyze(file + ext, code);
    for (const symbol of result.symbols) output.symbols.push({ ...symbol, line: offset + symbol.line });
    // A template can use any script binding, so follow the whole component.
    // Its imports still name what they take from other files.
    result.imports.forEach((item, i) => {
      (output.bindings ??= [])[output.imports.length] = result.bindings?.[i];
      output.imports.push({ ...item, line: offset + item.line });
    });
  }
  return output;
}

export const javascriptPlugins: LanguagePlugin[] = [
  {
    name: 'TypeScript',
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    analyze,
    createResolver: resolveJavaScript,
  },
  {
    name: 'JavaScript',
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
    analyze,
    createResolver: resolveJavaScript,
  },
  { name: 'Vue', extensions: ['.vue'], analyze: scripts, createResolver: resolveJavaScript },
  { name: 'Svelte', extensions: ['.svelte'], analyze: scripts, createResolver: resolveJavaScript },
];
