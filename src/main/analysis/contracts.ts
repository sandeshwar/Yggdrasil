import ts from 'typescript';
import type { ContractChange, ReviewFile } from '../../shared/review.js';
import { sourceLines } from '../../shared/sourceLines.js';
import { extract } from '../../shared/systems/extract.js';

type Surface = Pick<ContractChange, 'name' | 'kind' | 'line'> & {
  shape?: string;
  required?: number;
  typeOnly?: boolean;
};
const maxEntries = 512;
const maxChanges = 60;

// Only static contracts. Do not execute or resolve project code, infer
// unannotated types or assume that a changed declaration breaks consumers.
function snapshot(path: string, text: string) {
  const values = new Map<string, Surface>();
  let limited = false;
  function add(item: Surface) {
    const key = item.kind + ' ' + item.name;
    if (values.size >= maxEntries || item.name.length > 512) {
      limited = true;
      return false;
    }
    const prior = values.get(key);
    if (prior) {
      // Several overloads or declarations with the same visible name are
      // ambiguous. Keep the presence signal and suppress shape comparisons.
      values.set(key, {
        kind: item.kind,
        name: item.name,
        line: item.line,
        typeOnly: prior.typeOnly && item.typeOnly,
      });
    } else values.set(key, item);
    return true;
  }
  if (/\.(?:[cm]?[jt]sx?|vue|svelte|py|go|java|kt|cs|rb|php|rs|sql|prisma)$/i.test(path)) {
    const incomplete = extract(path, text, (node) => {
      const { kind, line, label } = node;
      if (node.dynamic) return true;
      if (kind === 'route') return add({ kind: 'Route', line, name: (node.method ?? '*') + ' ' + label });
      if (kind === 'table') {
        if (!add({ kind: 'Table', line, name: label })) return false;
        for (const field of node.columns ?? []) {
          if (
            !add({
              kind: 'Column',
              line: field.line,
              name: label + '.' + field.name,
              shape: field.type + ' ' + !!field.primary,
            })
          )
            return false;
        }
      } else if (kind === 'publisher' || kind === 'subscriber') {
        return add({ kind: kind === 'publisher' ? 'Publisher' : 'Subscriber', line, name: label });
      }
      return true;
    });
    limited ||= incomplete;
  }
  if (/\.[cm]?[jt]sx?$/i.test(path) && text.includes('export')) {
    const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    const lineAt = sourceLines(text);
    function exported(
      name: string,
      node: ts.Node,
      typeOnly = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node),
    ) {
      const line = lineAt(node.getStart(tree));
      const fact: Surface = { kind: 'Export', name, line, typeOnly };
      if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        const param = node.parameters.filter((p) => !ts.isIdentifier(p.name) || p.name.text !== 'this');
        const required = (p: ts.ParameterDeclaration) =>
          !p.dotDotDotToken && !p.questionToken && !p.initializer;
        fact.required = param.filter(required).length;
        fact.shape = JSON.stringify([
          param.map((p) => [required(p), !!p.dotDotDotToken, p.type?.getText(tree)]),
          node.type?.getText(tree),
        ]);
      }
      add(fact);
    }
    // A local export list can precede its declaration. Account for merged
    // declarations where the same name also has a value binding.
    const localTypes = new Map<string, boolean>();
    function local(name: ts.Identifier, typeOnly: boolean) {
      localTypes.set(name.text, typeOnly && localTypes.get(name.text) !== false);
    }
    function binding(name: ts.BindingName, visit: (name: ts.Identifier) => void) {
      if (ts.isIdentifier(name)) return visit(name);
      for (const element of name.elements) {
        if (limited) break;
        if (ts.isBindingElement(element)) binding(element.name, visit);
      }
    }
    for (const node of tree.statements) {
      if (ts.isImportDeclaration(node) && node.importClause) {
        const { name, namedBindings, isTypeOnly } = node.importClause;
        if (name) local(name, isTypeOnly);
        if (namedBindings && ts.isNamedImports(namedBindings)) {
          for (const item of namedBindings.elements) local(item.name, isTypeOnly || item.isTypeOnly);
        } else if (namedBindings) local(namedBindings.name, isTypeOnly);
      } else if (ts.isVariableStatement(node)) {
        for (const item of node.declarationList.declarations)
          binding(item.name, (name) => local(name, false));
      } else if (ts.isDeclarationStatement(node) && node.name && ts.isIdentifier(node.name)) {
        local(
          node.name,
          ts.isInterfaceDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            (ts.isImportEqualsDeclaration(node) && node.isTypeOnly),
        );
      }
    }
    for (const statement of tree.statements) {
      if (values.size >= maxEntries) {
        limited = true;
        break;
      }
      if (ts.isExportAssignment(statement)) {
        exported('default', statement.expression);
      } else if (ts.isExportDeclaration(statement)) {
        const exports = statement.exportClause;
        if (exports && ts.isNamedExports(exports)) {
          for (const element of exports.elements) {
            const name = (element.propertyName ?? element.name).text;
            const localType = !statement.moduleSpecifier && localTypes.get(name) === true;
            exported(element.name.text, element, statement.isTypeOnly || element.isTypeOnly || localType);
          }
        } else if (exports) exported(exports.name.text, exports, statement.isTypeOnly);
      } else {
        const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
        if (!modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if (modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) exported('default', statement);
        else if (ts.isVariableStatement(statement)) {
          for (const variable of statement.declarationList.declarations) {
            if (ts.isIdentifier(variable.name))
              exported(variable.name.text, variable.initializer ?? variable);
            else binding(variable.name, (name) => exported(name.text, name));
          }
        } else if (
          ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement)
        ) {
          if (statement.name) exported(statement.name.text, statement);
        }
      }
    }
  }
  return { values, limited };
}

export function contractChanges(file: ReviewFile, previous: string, current: string) {
  const contracts: ContractChange[] = [];
  const incomplete = { contracts: [], contractsLimited: true };
  if (Math.max(previous.length, current.length) > 524288) return incomplete;
  try {
    const old = snapshot(file.oldPath ?? file.path, previous);
    const next = snapshot(file.path, current);
    // Partial extraction would make missing contracts look like removals.
    if (old.limited || next.limited) return incomplete;
    for (const [key, prior] of old.values) {
      const value = next.values.get(key);
      if (!value) contracts.push({ kind: prior.kind, name: prior.name, line: prior.line, change: 'removed' });
      else if (value.kind === 'Export' && prior.typeOnly !== value.typeOnly) {
        contracts.push({
          kind: 'Export',
          name: value.name,
          line: value.line,
          change: 'changed',
          detail: value.typeOnly ? 'Export is now type-only' : 'Export is no longer type-only',
        });
      } else if (prior.shape !== undefined && value.shape !== undefined && prior.shape !== value.shape) {
        const detail =
          prior.required !== value.required
            ? 'Required parameters ' + prior.required + ' → ' + value.required
            : value.kind === 'Column'
              ? 'Type or primary key changed'
              : 'Declared signature changed';
        contracts.push({ kind: value.kind, name: value.name, line: value.line, change: 'changed', detail });
      }
    }
    for (const [key, { kind, line, name }] of next.values) {
      if (!old.values.has(key)) contracts.push({ kind, name, line, change: 'added' });
    }
    return { contracts: contracts.slice(0, maxChanges), contractsLimited: contracts.length > maxChanges };
  } catch {
    return incomplete;
  }
}
