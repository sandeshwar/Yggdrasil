import ts from 'typescript';
import type { Detail } from './platform.js';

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

function typeOnly(symbol: ts.Symbol | undefined, checker: ts.TypeChecker) {
  // Explicitly erased aliases may bind for signatures but cannot explain a
  // runtime call. A malformed alias cycle must not extend this walk.
  for (let hop = 0; symbol && symbol.flags & ts.SymbolFlags.Alias; hop++) {
    if (hop >= 24 || symbol.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return true;
    symbol = checker.getImmediateAliasedSymbol(symbol);
  }
  return false;
}

// Runtime edges must not follow erased imports, including intermediate
// re-exports or an erased namespace used as a property receiver.
export function runtimeSymbol(ref: ts.Identifier | ts.PropertyAccessExpression, checker: ts.TypeChecker) {
  let receiver: ts.Expression = ref;
  for (let hop = 0; ts.isPropertyAccessExpression(receiver); hop++) {
    receiver = receiver.expression;
    if (hop >= 24 || typeOnly(checker.getSymbolAtLocation(receiver), checker)) return;
  }
  const symbol =
    ts.isShorthandPropertyAssignment(ref.parent) && ref.parent.name === ref
      ? checker.getShorthandAssignmentValueSymbol(ref.parent)
      : checker.getSymbolAtLocation(ts.isPropertyAccessExpression(ref) ? ref.name : ref);
  if (!symbol || typeOnly(symbol, checker)) return;
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}
