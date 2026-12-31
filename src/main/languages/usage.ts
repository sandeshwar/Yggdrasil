import ts from 'typescript';
import type { Binding, Unit, Usage } from '../../shared/symbolImpact.js';

const mutators = /^(?:set|add|push|unshift|splice|register|define)$/;
const modifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((item) => item.kind === kind);

function bound(name: ts.BindingName, add: (name: string) => void) {
  if (ts.isIdentifier(name)) add(name.text);
  else for (const item of name.elements) if (ts.isBindingElement(item)) bound(item.name, add);
}

/** Names a nested scope declares, which hide top-level names of the same spelling. */
function declared(node: ts.Node): Set<string> | undefined {
  const names = new Set<string>();
  const add = (name: string) => names.add(name);
  const list = (declarations: ts.VariableDeclarationList) =>
    declarations.declarations.forEach((item) => bound(item.name, add));
  if (ts.isFunctionLike(node)) {
    node.parameters.forEach((item) => bound(item.name, add));
    if (ts.isFunctionExpression(node) && node.name) add(node.name.text);
  } else if (ts.isBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    for (const item of node.statements) {
      if (ts.isVariableStatement(item)) list(item.declarationList);
      else if ((ts.isFunctionDeclaration(item) || ts.isClassDeclaration(item)) && item.name)
        add(item.name.text);
    }
  } else if (ts.isCatchClause(node) && node.variableDeclaration) bound(node.variableDeclaration.name, add);
  else if (
    (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer)
  )
    list(node.initializer);
  return names.size ? names : undefined;
}

/** An identifier that names a member, label or new binding instead of using a value or type. */
function isName(node: ts.Identifier, parent: ts.Node) {
  if (ts.isPropertyAccessExpression(parent) || ts.isMetaProperty(parent)) return parent.name === node;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  if (ts.isBindingElement(parent)) return parent.name === node || parent.propertyName === node;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return parent.label === node;
  if (ts.isTypePredicateNode(parent)) return parent.parameterName === node;
  if (ts.isNamedTupleMember(parent) || ts.isTypeParameterDeclaration(parent)) return parent.name === node;
  if (ts.isJsxAttribute(parent)) return true;
  if (ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) return /^[a-z]/.test(node.text);
  return (parent as ts.NamedDeclaration).name === node && ts.isDeclarationStatement(parent)
    ? true
    : (ts.isVariableDeclaration(parent) ||
        ts.isParameter(parent) ||
        ts.isClassElement(parent) ||
        ts.isTypeElement(parent) ||
        ts.isObjectLiteralElement(parent) ||
        ts.isEnumMember(parent) ||
        ts.isClassExpression(parent) ||
        ts.isFunctionExpression(parent)) &&
        parent.name === node;
}

/** The left-most identifier of a.b(c).d */
function receiver(node: ts.Node): ts.Identifier | undefined {
  while (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAwaitExpression(node)
  )
    node = node.expression;
  return ts.isIdentifier(node) ? node : undefined;
}

/** Names taken directly from an import() or require() result, if all are visible. */
function taken(ancestors: ts.Node[]): string[] | undefined {
  let i = ancestors.length - 1;
  while (i >= 0 && (ts.isAwaitExpression(ancestors[i]) || ts.isParenthesizedExpression(ancestors[i]))) i--;
  const parent = ancestors[i];
  if (!parent) return;
  if (ts.isPropertyAccessExpression(parent) && !/^(?:then|catch|finally)$/.test(parent.name.text))
    return [parent.name.text];
  if (!ts.isVariableDeclaration(parent) || !ts.isObjectBindingPattern(parent.name)) return;
  const names: string[] = [];
  for (const item of parent.name.elements) {
    const key = item.propertyName ?? item.name;
    if (item.dotDotDotToken || !ts.isIdentifier(key)) return;
    names.push(key.text);
  }
  return names;
}

/** Every token except comments, so formatting does not count as a change. */
export function fingerprint(node: ts.Node, tree: ts.SourceFile): string {
  const parts: string[] = [];
  function visit(node: ts.Node) {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(tree);
    // Keep the structure. A line break can end a statement without a token.
    if (children.length) {
      parts.push(node.kind + '(');
      children.forEach(visit);
      parts.push(')');
    }
    // Trailing commas and optional semicolons depend on the formatter.
    else if (node.kind !== ts.SyntaxKind.SemicolonToken && node.kind !== ts.SyntaxKind.CommaToken)
      parts.push(node.getText(tree));
  }
  visit(node);
  return parts.join('\0');
}

/**
 * Relate top-level declarations to each other and to imported names. modules
 * holds the position in the import list of each node that loads a module.
 * Extra references are harmless. A missed one would hide an affected file.
 */
export function usageOf(
  tree: ts.SourceFile,
  lineAt: (offset: number) => number,
  modules: ReadonlyMap<ts.Node, number>,
  /** Receives the node behind each unit, in the same order. */
  visited?: (node: ts.Node) => void,
) {
  const units: Unit[] = [];
  const exports: Usage['exports'] = [];
  const bindings: (Binding[] | undefined)[] = Array.from({ length: modules.size });
  const namespaces = new Set<string>();
  const top = new Set<string>();
  let open = false;

  // Bind imports and declarations first. A use can precede its declaration.
  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node)) {
      const names: Binding[] = [];
      const { name, namedBindings } = node.importClause ?? {};
      if (name) names.push({ name: 'default', local: name.text });
      if (namedBindings && ts.isNamespaceImport(namedBindings)) {
        names.push({ name: '*', local: namedBindings.name.text });
        namespaces.add(namedBindings.name.text);
      } else if (namedBindings && ts.isNamedImports(namedBindings))
        for (const item of namedBindings.elements)
          names.push({ name: (item.propertyName ?? item.name).text, local: item.name.text });
      for (const { local } of names) if (local) top.add(local);
      const slot = modules.get(node);
      if (slot !== undefined) bindings[slot] = names.length ? names : [{ name: '', local: '@' + slot }];
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      const slot = modules.get(node);
      if (slot !== undefined) {
        if (!clause) bindings[slot] = [{ name: '*', as: '*' }];
        else if (ts.isNamespaceExport(clause)) bindings[slot] = [{ name: '*', as: clause.name.text }];
        else
          bindings[slot] = clause.elements.map((item) => ({
            name: (item.propertyName ?? item.name).text,
            as: item.name.text,
          }));
      } else if (clause && ts.isNamedExports(clause))
        for (const item of clause.elements)
          exports.push([item.name.text, (item.propertyName ?? item.name).text]);
    } else if (ts.isVariableStatement(node))
      node.declarationList.declarations.forEach((item) => bound(item.name, (name) => top.add(name)));
    else if (ts.isImportEqualsDeclaration(node)) {
      top.add(node.name.text);
      const slot = modules.get(node);
      if (slot !== undefined) bindings[slot] = [{ name: '*', local: node.name.text }];
    } else if (ts.isDeclarationStatement(node) && node.name && ts.isIdentifier(node.name))
      top.add(node.name.text);
  }

  function unit(node: ts.Node, names: string[], range: ts.Node, statement = false) {
    const refs = new Set<string>();
    const writes = new Set<string>();
    const shadows: Set<string>[] = [];
    const ancestors: ts.Node[] = [];
    const hidden = (name: string) => shadows.some((scope) => scope.has(name));
    function write(target: ts.Node) {
      const root = receiver(target);
      if (root && top.has(root.text) && !hidden(root.text)) writes.add(root.text);
    }
    function visit(node: ts.Node) {
      const parent = ancestors[ancestors.length - 1];
      const slot = modules.get(node);
      if (slot !== undefined) {
        const local = '@' + slot;
        refs.add(local);
        if (ts.isNewExpression(node)) bindings[slot] = [{ name: '', local }];
        else if (ts.isImportTypeNode(node)) {
          let name = node.qualifier;
          while (name && ts.isQualifiedName(name)) name = name.left;
          bindings[slot] = [{ name: name && ts.isIdentifier(name) ? name.text : '*', local }];
        } else {
          const names = taken(ancestors);
          bindings[slot] = names?.length
            ? names.map((name) => ({ name, local }))
            : // Loading a module without using its value still evaluates it.
              [
                { name: '*', local },
                { name: '', local },
              ];
        }
      }
      if (ts.isIdentifier(node)) {
        // Types and values have separate names. A parameter cannot hide a type.
        const type = parent && (ts.isTypeReferenceNode(parent) || ts.isQualifiedName(parent));
        if (parent && isName(node, parent)) return;
        if (node.text === 'exports' && !top.has('exports') && !hidden('exports')) open = true;
        if (!top.has(node.text) || (!type && hidden(node.text))) return;
        const member =
          parent && ts.isPropertyAccessExpression(parent) && parent.expression === node
            ? parent.name.text
            : parent && ts.isQualifiedName(parent) && parent.left === node
              ? parent.right.text
              : undefined;
        refs.add(member && namespaces.has(node.text) ? node.text + '.' + member : node.text);
        return;
      }
      if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === 'exports' &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'module'
      )
        open = true;
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        write(node.left);
      else if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
        if (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
          write(node.operand);
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        (mutators.test(node.expression.name.text) || (statement && ancestors.length < 2))
      )
        write(node.expression.expression);
      const scope = declared(node);
      if (scope) shadows.push(scope);
      ancestors.push(node);
      ts.forEachChild(node, visit);
      ancestors.pop();
      if (scope) shadows.pop();
    }
    visit(node);
    for (const name of names) {
      refs.delete(name);
      writes.delete(name);
    }
    visited?.(range);
    units.push({
      names,
      refs: [...refs],
      ...(writes.size ? { writes: [...writes] } : {}),
      ...(statement ? { statement: true as const } : {}),
      start: lineAt(range.getStart(tree)),
      end: lineAt(range.getEnd()),
    });
  }

  for (const node of tree.statements) {
    const isExport = modifier(node, ts.SyntaxKind.ExportKeyword);
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const slot = modules.get(node);
      if (slot !== undefined && bindings[slot]?.[0]?.name === '') {
        visited?.(node);
        units.push({
          names: [],
          refs: ['@' + slot],
          statement: true,
          start: lineAt(node.getStart(tree)),
          end: lineAt(node.getEnd()),
        });
      }
    } else if (ts.isExportAssignment(node)) {
      if (node.isExportEquals) open = true;
      exports.push(['default', 'default']);
      unit(node, ['default'], node);
    } else if (ts.isVariableStatement(node)) {
      const { declarations } = node.declarationList;
      for (const item of declarations) {
        const names: string[] = [];
        bound(item.name, (name) => names.push(name));
        if (isExport) for (const name of names) exports.push([name, name]);
        unit(item, names, declarations.length === 1 ? node : item);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (isExport) exports.push([node.name.text, node.name.text]);
      if (!modules.has(node)) unit(node, [node.name.text], node);
    } else if (
      ts.isDeclarationStatement(node) &&
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        (node.name && ts.isIdentifier(node.name)))
    ) {
      const local = node.name && ts.isIdentifier(node.name) ? node.name.text : 'default';
      if (isExport) exports.push([modifier(node, ts.SyntaxKind.DefaultKeyword) ? 'default' : local, local]);
      unit(node, [local], node);
    } else if (node.kind !== ts.SyntaxKind.EmptyStatement) unit(node, [], node, true);
  }
  return { usage: { units, exports, ...(open ? { open: true as const } : {}) } satisfies Usage, bindings };
}
