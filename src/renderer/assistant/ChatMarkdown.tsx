import { Fragment, memo, useEffect, useState, type ReactNode } from 'react';
import type { SyntaxNode } from '@lezer/common';
import { parser, Strikethrough, Table } from '@lezer/markdown';
import { Check, Copy } from 'lucide-react';
import './chat-markdown.css';

const markdown = parser.configure([Strikethrough, Table]);

function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 2400);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied');
    } catch {
      setStatus('Copy failed');
    }
  }
  return (
    <button type="button" className="auri-copy" onClick={copy} aria-label={label}>
      {status === 'Copied' ? <Check size={14} /> : <Copy size={14} />}
      <span aria-live="polite">{status || label}</span>
    </button>
  );
}

// Only build known React elements. Keep URLs, embedded media and HTML inert, even for local providers.
function renderMarkdown(text: string) {
  const raw = (node: SyntaxNode) => text.slice(node.from, node.to);
  function render(node: SyntaxNode, depth: number): ReactNode {
    if (depth > 32) return raw(node);
    // Lezer leaves ordinary text in the gaps between syntax nodes.
    function children() {
      const parts: ReactNode[] = [];
      let offset = node.from;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.from > offset) parts.push(text.slice(offset, child.from));
        parts.push(<Fragment key={child.from}>{render(child, depth + 1)}</Fragment>);
        offset = child.to;
      }
      if (offset < node.to) parts.push(text.slice(offset, node.to));
      return parts;
    }
    switch (node.name) {
      case 'Document':
        return children();
      case 'Paragraph':
        return <p>{children()}</p>;
      case 'Emphasis':
        return <em>{children()}</em>;
      case 'StrongEmphasis':
        return <strong>{children()}</strong>;
      case 'Strikethrough':
        return <del>{children()}</del>;
      case 'InlineCode':
        return <code>{children()}</code>;
      case 'BulletList':
        return <ul>{children()}</ul>;
      case 'OrderedList':
        return <ol start={parseInt(raw(node), 10)}>{children()}</ol>;
      case 'ListItem':
        return <li>{children()}</li>;
      case 'Blockquote':
        return <blockquote>{children()}</blockquote>;
      case 'HardBreak':
        return <br />;
      case 'HorizontalRule':
        return <hr />;
      case 'Escape':
        return raw(node).slice(1);
      case 'Table': {
        function row(line: SyntaxNode, Cell: 'th' | 'td') {
          const cells: ReactNode[] = [];
          // Lezer omits empty cells, but preserves their delimiters and treats escaped pipes as text.
          for (let child = line.firstChild; child; child = child.nextSibling) {
            if (child.name === 'TableCell') {
              cells.push(<Cell key={child.from}>{render(child, depth + 1)}</Cell>);
            } else if (child.name === 'TableDelimiter' && child.prevSibling?.name === 'TableDelimiter') {
              cells.push(<Cell key={child.from} />);
            }
          }
          return <tr key={line.from}>{cells}</tr>;
        }
        const header = node.getChild('TableHeader');
        return (
          <div className="auri-table scroll">
            <table>
              {header && <thead>{row(header, 'th')}</thead>}
              <tbody>{node.getChildren('TableRow').map((line) => row(line, 'td'))}</tbody>
            </table>
          </div>
        );
      }
      case 'TableCell':
        return children();
      case 'FencedCode':
      case 'CodeBlock': {
        const info = node.getChild('CodeInfo');
        const code = node.getChildren('CodeText').map(raw).join('');
        return (
          <div className="auri-snippet">
            <div>
              <span className="clip">{info ? raw(info).split(/\s+/)[0] : 'Code'}</span>
              <CopyButton text={code} label="Copy code" />
            </div>
            <pre className="scroll">
              <code>{code}</code>
            </pre>
          </div>
        );
      }
      case 'CodeMark':
      case 'HeaderMark':
      case 'ListMark':
      case 'QuoteMark':
      case 'EmphasisMark':
      case 'StrikethroughMark':
        return null;
      default:
        if (/^(ATX|Setext)Heading/.test(node.name)) return <h4>{children()}</h4>;
        return raw(node);
    }
  }
  return render(markdown.parse(text).topNode, 0);
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="auri-markdown" key={text}>
      {renderMarkdown(text.replace(/\r\n?/g, '\n'))}
      <CopyButton text={text} label="Copy response" />
    </div>
  );
});
