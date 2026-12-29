import ts from 'typescript';
import type { Detail } from './platform.js';
import { sourceLocations } from './sourceLines.js';

// Share one offset table across the call and structural passes. The compiler
// tree and its locations expire together at the end of the analysis.
const locations = new WeakMap<ts.SourceFile, ReturnType<typeof sourceLocations>>();
export function scriptLocations(tree: ts.SourceFile) {
  let table = locations.get(tree);
  if (!table) {
    table = sourceLocations(tree.text);
    locations.set(tree, table);
  }
  return table;
}

// Supply the compiler a virtual, read-only filesystem consisting only of
// preselected files. It cannot discover packages, config files or type roots.
export function createProgram(files: Map<string, Detail>, sources: Map<string, string>, semantic = false) {
  const options: ts.CompilerOptions = {
    noEmit: true,
    noLib: true,
    types: [],
    allowJs: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.Latest,
    // Cache the two resolution modes separately, even for two imports
    // of the same package on the same line.
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    jsx: ts.JsxEmit.Preserve,
  };
  const readFile = (name: string) => (name.startsWith('/') ? sources.get(name.slice(1)) : undefined);
  const host: ts.CompilerHost = {
    fileExists: (name) => readFile(name) !== undefined,
    readFile,
    getSourceFile(name, version) {
      const text = readFile(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, version, true);
    },
    resolveModuleNameLiterals(literals, origin, _redirect, options, source) {
      const imports = files.get(origin.slice(1))?.imports;
      return literals.map((literal) => {
        const mode = ts.getModeForUsageLocation(source, literal, options);
        const loader = mode === ts.ModuleKind.CommonJS ? 'require' : undefined;
        const file = imports?.find(
          (dep) => dep.specifier === literal.text && dep.loader === loader && (semantic || !dep.typeOnly),
        )?.target;
        if (!file || !sources.has(file)) return { resolvedModule: undefined };
        const extension = Object.values(ts.Extension).find((ext) => file.endsWith(ext));
        return { resolvedModule: extension ? { resolvedFileName: '/' + file, extension } : undefined };
      });
    },
    writeFile() {
      throw new Error('The graph compiler is read-only.');
    },
    getDefaultLibFileName: () => '/lib.d.ts',
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    getNewLine: () => '\n',
    useCaseSensitiveFileNames: () => true,
  };
  return ts.createProgram(
    [...sources.keys()].map((path) => '/' + path),
    options,
    host,
  );
}

// These wrappers preserve the value but can hide the alias from the checker.
export function transparentExpression(node: ts.Expression) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

// Runtime edges must not follow erased imports, including intermediate
// re-exports or an erased namespace used as a property receiver.
export function runtimeSymbol(ref: ts.Identifier | ts.PropertyAccessExpression, checker: ts.TypeChecker) {
  // The checker's flattened export table keeps the first conflicting star,
  // even if it is erased. Walk only runtime stars for the requested name,
  // leaving the original program intact for type and reference queries.
  let budget = 256;
  let ambiguous = false;
  function exported(module: ts.Symbol, name: string): ts.Symbol | undefined {
    const seen = new Set([module]);
    const key = ts.escapeLeadingUnderscores(name);
    let found: ts.Symbol | undefined;
    for (const current of seen) {
      const direct = current.exports?.get(key);
      if (
        direct &&
        direct.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias) &&
        !direct.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)
      ) {
        const value = resolve(direct);
        if (value && value.flags & ts.SymbolFlags.Value) {
          if (found && value !== found) {
            // An ambiguous named re-export also invalidates an outer star.
            ambiguous = true;
            return;
          }
          found = value;
        }
        continue;
      }
      if (name === 'default') continue;
      const stars = current.exports?.get(ts.InternalSymbolName.ExportStar);
      for (const star of stars?.declarations ?? []) {
        if (--budget < 0) return;
        if (!ts.isExportDeclaration(star) || star.isTypeOnly || !star.moduleSpecifier) continue;
        const next = checker.getSymbolAtLocation(star.moduleSpecifier);
        if (next) seen.add(next);
      }
    }
    return found;
  }

  function resolve(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
    while (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      if (--budget < 0 || symbol.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return;
      const decl = symbol.declarations?.[0];
      if (decl && (ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl))) {
        const owner = ts.isImportSpecifier(decl) ? decl.parent.parent.parent : decl.parent.parent;
        const module = owner.moduleSpecifier && checker.getSymbolAtLocation(owner.moduleSpecifier);
        if (module?.exports?.has(ts.InternalSymbolName.ExportStar))
          return exported(module, (decl.propertyName ?? decl.name).text);
      }
      symbol = checker.getImmediateAliasedSymbol(symbol);
    }
    return symbol;
  }

  // A receiver without a symbol (e.g. a call result) can still have a
  // typed method. A receiver rejected by runtime resolution cannot.
  function lookup(node: ts.Expression, depth = 0): ts.Symbol | undefined | null {
    if (depth > 24) return null;
    if (transparentExpression(node)) return lookup(node.expression, depth + 1);
    if (ts.isPropertyAccessExpression(node)) {
      const receiver = lookup(node.expression, depth + 1);
      if (receiver === null) return null;
      if (receiver?.exports?.has(ts.InternalSymbolName.ExportStar))
        return exported(receiver, node.name.text) ?? null;
      const property = checker.getSymbolAtLocation(node.name);
      return property ? (resolve(property) ?? null) : undefined;
    }
    const symbol =
      ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
    return symbol ? (resolve(symbol) ?? null) : undefined;
  }
  const value = lookup(ref);
  return ambiguous || budget < 0 ? undefined : (value ?? undefined);
}
