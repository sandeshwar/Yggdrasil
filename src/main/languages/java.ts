import { parser } from '@lezer/java';
import { named, syntax } from './syntax.js';

export const java = syntax(parser, {
  ClassDeclaration: named('class', 'Definition'),
  InterfaceDeclaration: named('interface', 'Definition'),
  EnumDeclaration: named('enum', 'Definition'),
  EnumConstant: named('constant', 'Definition'),
  RecordDeclaration: named('record', 'Definition'),
  RecordComponent: named('field', 'Definition'),
  AnnotationTypeDeclaration: named('annotation', 'Identifier'),
  AnnotationTypeElementDeclaration: named('method', 'Identifier'),
  MethodDeclaration: named('method', 'Definition'),
  ConstructorDeclaration: named('constructor', 'Definition'),
  CompactConstructorDeclaration: named('constructor', 'Definition'),
  VariableDeclarator(node, facts) {
    switch (node.parent?.name) {
      case 'FieldDeclaration':
        facts.symbol(node.getChild('Definition'), 'field');
        break;
      case 'ConstantDeclaration':
        facts.symbol(node.getChild('Definition'), 'constant');
    }
  },
  ImportDeclaration(node, facts) {
    const name = node.getChild('ScopedIdentifier') ?? node.getChild('Identifier');
    if (!name) return false;
    // Traverse the nested qualified name once. Comments and line wraps
    // between path segments must not change the lookup.
    const segments: string[] = [];
    let valid = true;
    name.cursor().iterate((part) => {
      if (part.type.isError) valid = false;
      if (part.name === 'Identifier') segments.push(facts.text(part));
    });
    if (!valid || !segments.length) return false;
    const wildcard = node.getChild('Asterisk');
    if (wildcard) segments.push('*');
    const hint = wildcard && node.getChild('static') ? 'static' : undefined;
    facts.dependency(name, segments.join('.'), hint);
    return false;
  },
});
