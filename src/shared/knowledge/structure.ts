import ts from 'typescript';
import type { Entity, Relation } from '../knowledge.js';
import { scriptLocations } from '../scriptCompiler.js';
import type { ScriptBindings } from './bind.js';

type Reference = { from: string; token: ts.Identifier | ts.PrivateIdentifier };
type Heritage = {
  owner: ts.ClassLikeDeclaration | ts.InterfaceDeclaration;
  type: ts.ExpressionWithTypeArguments;
  kind: 'extends' | 'implements';
};

function definition(node: ts.Node) {
  if (ts.isClassLike(node)) return 'class';
  if (ts.isInterfaceDeclaration(node)) return 'interface';
  if (ts.isEnumDeclaration(node)) return 'enum';
  if (ts.isEnumMember(node)) return 'member';
  if (ts.isTypeAliasDeclaration(node)) return 'type';
  if (ts.isFunctionDeclaration(node) && !node.body && node.getSourceFile().isDeclarationFile)
    return 'signature';
  if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)) return 'property';
  if (
    ts.isMethodSignature(node) ||
    (ts.isMethodDeclaration(node) &&
      !node.body &&
      ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Abstract)
  )
    return 'signature';
  if (
    ts.isVariableDeclaration(node) &&
    ts.isVariableStatement(node.parent.parent) &&
    ts.isSourceFile(node.parent.parent.parent)
  )
    return node.parent.parent.declarationList.flags & ts.NodeFlags.Const ? 'constant' : 'variable';
}

function written(node: ts.Node) {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent) && parent.left === node)
    return (
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  return (
    ts.isPostfixUnaryExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken))
  );
}

function privateOrStatic(member: ts.Declaration) {
  return !!(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Static));
}

function nameOf(node: ts.Node) {
  const name = (node as ts.NamedDeclaration).name;
  return name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name))
    ? name
    : undefined;
}

/**
 * Extend the already bound call graph using the same virtual TypeScript program.
 * Keep declaration identity until every file has been visited. Matching names
 * alone cannot establish a relationship, even across an explicit heritage clause.
 */
export function bindStructure(
  program: ts.Program,
  sources: Map<string, string>,
  declarations: Map<ts.Node, string>,
  result: ScriptBindings,
  maxNodes: number,
  maxEdges: number,
) {
  const checker = program.getTypeChecker();
  const byId = new Map(result.nodes.map((n) => [n.id, n]));
  const references: Reference[] = [];
  const bases: Heritage[] = [];
  const members: { from: string; to: string; token: ts.Node }[] = [];
  let visits = 120_000;
  let lookups = 16_000;
  const locate = (node: ts.Node) => {
    const tree = node.getSourceFile();
    return {
      path: tree.fileName.slice(1),
      line: scriptLocations(tree).lineAt(node.getStart(tree)),
    };
  };
  function add(from: string, to: string, kind: Relation['kind'], token: ts.Node, typeOnly = false) {
    if (result.edges.length >= maxEdges) {
      result.truncated = true;
      return;
    }
    const label =
      ts.isIdentifier(token) || ts.isPrivateIdentifier(token)
        ? token.text.slice(0, 256)
        : byId.get(to)!.label;
    result.edges.push({ from, to, kind, label, ...locate(token), ...(typeOnly ? { typeOnly: true } : {}) });
  }
  function canonical(symbol: ts.Symbol | undefined) {
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }
  function target(symbol: ts.Symbol | undefined) {
    let found: string | undefined;
    for (const declaration of symbol?.declarations ?? []) {
      if (--lookups < 0) {
        result.truncated = true;
        return;
      }
      const id = declarations.get(declaration);
      if (id && found && id !== found) return;
      if (id) found = id;
    }
    return found;
  }
  function collect(node: ts.Node, owner: string) {
    if (--visits < 0) {
      result.truncated = true;
      return;
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node))
      return;
    // A class and its explicit constructor occupy separate graph nodes.
    // The call pass binds "new" to the body. Heritage refers to the class.
    if (ts.isClassLike(node)) declarations.delete(node);
    let id = declarations.get(node);
    if (!id) {
      const category = definition(node);
      const name = category && nameOf(node);
      if (category && name) {
        if (result.nodes.length >= maxNodes) {
          result.truncated = true;
          return;
        }
        const { path, line } = locate(name);
        id = 'd:' + node.getStart() + ':' + path;
        const entry: Entity = {
          id,
          kind: 'symbol',
          category,
          label: name.text.slice(0, 256),
          path,
          line,
          endLine: scriptLocations(node.getSourceFile()).lineAt(node.end),
        };
        declarations.set(node, id);
        result.nodes.push(entry);
        byId.set(id, entry);
      }
    }
    if (id) {
      const parent = node.parent;
      if (
        ts.isClassLike(parent) ||
        ts.isInterfaceDeclaration(parent) ||
        ts.isEnumDeclaration(parent) ||
        ts.isTypeLiteralNode(parent)
      ) {
        const container = byId.get(owner);
        if (container && (!ts.isTypeLiteralNode(parent) || container.category === 'type')) {
          byId.get(id)!.container = container.label;
          members.push({ from: owner, to: id, token: nameOf(node) ?? node });
        }
      }
      owner = id;
    }
    if ((ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) && id) {
      for (const clause of node.heritageClauses ?? []) {
        const kind = clause.token === ts.SyntaxKind.ImplementsKeyword ? 'implements' : 'extends';
        for (const type of clause.types) bases.push({ owner: node, type, kind });
      }
    }
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const p = node.parent;
      if (nameOf(p) !== node || ts.isPropertyAccessExpression(p) || ts.isShorthandPropertyAssignment(p)) {
        if (references.length < 12_000) references.push({ from: owner, token: node });
        else result.truncated = true;
      }
    }
    ts.forEachChild(node, (child) => collect(child, owner));
  }
  // Prioritize the selected file before distant dependencies on a high fan-out graph.
  for (const path of sources.keys()) {
    const tree = program.getSourceFile('/' + path);
    if (!tree) continue;
    collect(tree, 'f:' + tree.fileName.slice(1));
    if (visits < 0) break;
  }

  // Resolve explicit bases first. Do not attribute duck typing, mixins, static
  // members or computed keys to an implementation by matching their text.
  for (const { owner, type, kind } of bases) {
    if (--lookups < 0) {
      result.truncated = true;
      break;
    }
    const expr = type.expression;
    if (!ts.isIdentifier(expr) && !ts.isPropertyAccessExpression(expr)) continue;
    const name = ts.isIdentifier(expr) ? expr : expr.name;
    const base = canonical(checker.getSymbolAtLocation(name));
    const to = target(base);
    if (!base || !to) continue;
    add(declarations.get(owner)!, to, kind, name, kind === 'implements' || ts.isInterfaceDeclaration(owner));
    const declared = checker.getDeclaredTypeOfSymbol(base);
    for (const member of owner.members) {
      if (--lookups < 0) {
        result.truncated = true;
        break;
      }
      const memberId = declarations.get(member);
      if (!memberId || !member.name || !ts.isIdentifier(member.name) || privateOrStatic(member)) continue;
      const property = checker.getPropertyOfType(declared, member.name.text);
      const inherited = target(property);
      if (inherited && inherited !== memberId && !property?.declarations?.some(privateOrStatic))
        add(
          memberId,
          inherited,
          kind === 'implements' ? 'implements' : 'overrides',
          member.name,
          kind === 'implements',
        );
    }
  }

  for (const { from, to, token } of members) add(from, to, 'contains', token);
  for (const { from, token } of references) {
    if (--lookups < 0 || result.edges.length >= maxEdges) {
      result.truncated = true;
      break;
    }
    const p = token.parent;
    const expr = ts.isPropertyAccessExpression(p) && p.name === token ? p : token;
    const usage = expr.parent;
    if (
      ts.isExpressionWithTypeArguments(usage) &&
      usage.expression === expr &&
      ts.isHeritageClause(usage.parent)
    )
      continue;
    const symbol = ts.isShorthandPropertyAssignment(p)
      ? checker.getShorthandAssignmentValueSymbol(p)
      : checker.getSymbolAtLocation(token);
    const to = target(canonical(symbol));
    if (!to) continue;
    if (
      ((ts.isCallExpression(usage) || ts.isNewExpression(usage)) && usage.expression === expr) ||
      ((ts.isJsxOpeningElement(usage) ||
        ts.isJsxClosingElement(usage) ||
        ts.isJsxSelfClosingElement(usage)) &&
        usage.tagName === expr)
    ) {
      // Reusing the concrete call edge would double-count the same use. An
      // interface method, in contrast, is a reference without a known body.
      if (byId.get(to)?.callable || (ts.isNewExpression(usage) && byId.get(to)?.category === 'class'))
        continue;
    }
    const type = ts.isPartOfTypeNode(token) || ts.isTypeQueryNode(p);
    add(from, to, type ? 'types' : written(expr) ? 'writes' : 'references', token, type);
  }
}
