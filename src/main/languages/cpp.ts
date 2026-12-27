import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/cpp';
import { named, syntax, type Facts } from './syntax.js';

function type(kind: string) {
  return (node: SyntaxNode, facts: Facts) => {
    // A tag used as a type ("struct Item *item") is not another definition.
    const body = node.getChild('FieldDeclarationList') ?? node.getChild('EnumeratorList');
    if (!body && node.parent?.name !== 'Program' && node.parent?.name !== 'CompoundStatement') return;
    const name = node.getChild('TypeIdentifier') ?? node.getChild('TemplateType')?.getChild('TypeIdentifier');
    if (name) facts.symbol(name, kind);
  };
}

export const cpp = syntax(parser, {
  ClassSpecifier: type('class'),
  UnionSpecifier: type('union'),
  EnumSpecifier: type('enum'),
  StructSpecifier: type('struct'),
  AliasDeclaration: named('type', 'TypeIdentifier'),
  TypeDefinition(node, facts) {
    // Typedefs put both the underlying type and the alias in TypeIdentifier
    // nodes. Only a declarator at the end or before a comma names the alias.
    for (let part = node.firstChild; part; part = part.nextSibling) {
      if (part.nextSibling && part.nextSibling.name !== ',') continue;
      if (part.name === 'TypeIdentifier') facts.symbol(part, 'type');
      else if (part.name.endsWith('Declarator')) {
        let id: SyntaxNode | null = part;
        while (id?.name.endsWith('Declarator')) {
          id =
            id.getChild('TypeIdentifier') ??
            id.getChild('PointerDeclarator') ??
            id.getChild('ParenthesizedDeclarator') ??
            id.getChild('ReferenceDeclarator');
        }
        if (id?.name === 'TypeIdentifier') facts.symbol(id, 'type');
      }
    }
  },
  NamespaceDefinition(node, facts) {
    for (const id of node.getChildren('Identifier')) facts.symbol(id, 'namespace');
  },
  FunctionDeclarator(node, facts) {
    // An indirect declarator here denotes a pointer variable or callback
    // parameter, whereas a declarator inside a pointer returns a pointer.
    let name = node.firstChild;
    if (name?.name === 'TemplateFunction') name = name.firstChild;
    if (name?.name === 'ScopedIdentifier') name = name.lastChild;
    if (name && ['Identifier', 'FieldIdentifier', 'DestructorName', 'OperatorName'].includes(name.name))
      facts.symbol(name, 'function');
  },
  ParameterList: () => false,
  PreprocDirective(node, facts) {
    const directive = node.firstChild?.name;
    if (directive === '#define') facts.symbol(node.getChild('Identifier'), 'macro');
    if (directive === '#include') {
      const header = node.getChild('String') ?? node.getChild('SystemLibString');
      if (header) {
        const literal = facts.text(header);
        if (/^(?:"[^"\n]+"|<[^>\n]+>)$/.test(literal)) facts.dependency(header, literal.slice(1, -1));
      }
    }
    return false;
  },
});
