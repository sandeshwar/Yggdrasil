import { createProgram, runtimeSymbol } from '../scriptCompiler.js';
import ts from 'typescript';
import type { Detail } from '../platform.js';
import type { Entity, KnowledgeResult, Relation } from '../knowledge.js';
import { bindStructure } from './structure.js';

export type ScriptBindings = Pick<
  KnowledgeResult,
  'unresolved' | 'truncated' | 'edges' | 'nodes' | 'compiler'
>;

type Callable =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;
function hasBody(node: ts.Node): node is Callable {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ((ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
      !!node.body)
  );
}

function identifier(name: ts.Node | undefined) {
  return name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
    ? name.text.slice(0, 256)
    : undefined;
}

function declaration(node: Callable) {
  const parent = node.parent;
  if (ts.isConstructorDeclaration(node))
    return {
      label: ts.isClassLike(parent) ? (identifier(parent.name) ?? 'constructor') : 'constructor',
      category: 'constructor',
      key: parent,
    };
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node))
    return { label: identifier(node.name) ?? 'computed method', category: 'method', key: node };
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)
    )
      return { label: identifier(parent.name) ?? 'function', category: 'function', key: parent };
    if (ts.isExportAssignment(parent)) return { label: 'default', category: 'function', key: parent };
  }
  const label = identifier(node.name) ?? (ts.isFunctionDeclaration(node) ? 'default' : 'callback');
  return { label, category: label === 'callback' ? 'callback' : 'function', key: node };
}

function call(node: ts.Node) {
  if (ts.isCallExpression(node)) return { kind: 'calls' as const, ref: node.expression };
  if (ts.isNewExpression(node)) return { kind: 'constructs' as const, ref: node.expression };
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
    const ref = node.tagName;
    if (ts.isIdentifier(ref) && /^[a-z]/.test(ref.text)) return;
    return { kind: 'renders' as const, ref };
  }
}

function shortName(ref: ts.Node) {
  if (ts.isPropertyAccessExpression(ref)) {
    const receiver =
      ref.expression.kind === ts.SyntaxKind.ThisKeyword
        ? 'this'
        : ts.isIdentifier(ref.expression)
          ? identifier(ref.expression)
          : '…';
    return receiver + '.' + (identifier(ref.name) ?? '…');
  }
  return ts.isIdentifier(ref) ? ref.text.slice(0, 256) : 'dynamic expression';
}

export function bindCalls(
  files: Map<string, Detail>,
  sources: Map<string, string>,
  maxNodes: number,
  maxCalls: number,
  semantic = false,
): ScriptBindings | undefined {
  // Compiler limits and malformed trees should degrade to the indexed file graph.
  // Source reads happen before this boundary so stale-file errors still propagate.
  try {
    const program = createProgram(files, sources, semantic);
    const checker = program.getTypeChecker();
    const declarations = new Map<ts.Node, string>();
    const result: ScriptBindings = { nodes: [], edges: [], unresolved: [], truncated: false };
    const sites: {
      from: string;
      path: string;
      line: number;
      kind: 'calls' | 'constructs' | 'renders';
      ref: ts.Node;
    }[] = [];
    let budget = 120_000;
    for (const path of sources.keys()) {
      const tree = program.getSourceFile('/' + path);
      if (!tree) {
        result.truncated = true;
        continue;
      }
      const lineAt = (pos: number) => tree.getLineAndCharacterOfPosition(pos).line + 1;
      const walk = (node: ts.Node, owner: string) => {
        if (--budget < 0) {
          result.truncated = true;
          return;
        }
        if (hasBody(node)) {
          if (result.nodes.length >= maxNodes) {
            result.truncated = true;
            return;
          }
          const { key, label, category } = declaration(node);
          const start = node.getStart(tree);
          const line = lineAt(
            key === node.parent && !ts.isConstructorDeclaration(node) ? key.getStart(tree) : start,
          );
          owner = 'c:' + start + ':' + path;
          declarations.set(key, owner);
          declarations.set(node, owner);
          const signatureLines =
            node.name && (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
              ? checker
                  .getSymbolAtLocation(node.name)
                  ?.declarations?.filter(
                    (decl) =>
                      decl.getSourceFile() === tree &&
                      (ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) &&
                      !decl.body,
                  )
                  .slice(0, 100)
                  .map((decl) => lineAt(decl.getStart(tree)))
              : undefined;
          result.nodes.push({
            ...(signatureLines?.length ? { signatureLines } : {}),
            kind: 'symbol',
            category,
            id: owner,
            path,
            label,
            line,
            endLine: lineAt(node.end),
            callable: true,
          });
        }
        const site = call(node);
        if (site) {
          if (sites.length < maxCalls)
            sites.push({ ...site, from: owner, path, line: lineAt(site.ref.getStart(tree)) });
          else result.truncated = true;
        }
        ts.forEachChild(node, (child) => walk(child, owner));
      };
      walk(tree, 'f:' + path);
      if (budget < 0) break;
    }

    for (const { from, path, line, kind, ref } of sites) {
      const label = shortName(ref);
      let target = declarations.get(ref);
      // Follow lexical bindings (including named/default/namespace imports and
      // re-exports). Never infer a target from matching the callee text alone.
      if (ts.isIdentifier(ref) || ts.isPropertyAccessExpression(ref)) {
        const bound = runtimeSymbol(ref, checker);
        const ids = new Set(bound?.declarations?.map((decl) => declarations.get(decl)).filter(Boolean));
        if (ids.size === 1) target = ids.values().next().value;
      }
      if (target) {
        const edge: Relation = { from, to: target, kind, path, line, label };
        result.edges.push(edge);
      } else {
        result.unresolved.push({ from, path, line, label });
      }
    }
    if (semantic) {
      bindStructure(program, sources, declarations, result, maxNodes, maxCalls);
      result.compiler = {
        engine: 'TypeScript',
        version: ts.version,
        files: sources.size,
        cache: 'transient',
      };
    }
    return result;
  } catch {
    return;
  }
}
