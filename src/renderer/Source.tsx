import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
} from '@codemirror/view';
import {
  LanguageDescription,
  bracketMatching,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { tags } from '@lezer/highlight';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  Workflow,
  MessageSquareText,
  WholeWord,
  WrapText,
} from 'lucide-react';
import type { Detail } from '../shared/platform';
import { useScheme } from './Appearance';
import { number, Pending, useQuery, type Go } from './ui';

const sourceColors = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--code-keyword)' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.tagName],
    color: 'var(--code-function)',
  },
  { tag: [tags.typeName, tags.className, tags.number, tags.bool, tags.atom], color: 'var(--code-type)' },
  { tag: [tags.string, tags.regexp, tags.attributeValue], color: 'var(--code-string)' },
  { tag: [tags.comment, tags.meta], color: 'var(--code-comment)' },
  { tag: tags.invalid, textDecoration: 'underline wavy var(--negative)' },
]);

// The index provides line numbers only. On a shared line, follow a
// literal only when it identifies one target. A dual package can have two.
function importTarget(
  imports: Detail['imports'],
  line: number,
  text: string,
  column: number,
): string | undefined {
  const candidates = imports.filter((entry) => entry.line === line);
  if (!candidates.length) return;
  // A line may also contain ordinary string literals (including examples
  // of the same module path). Do not assign a module to an unrelated string.
  const counts = new Map(candidates.map((entry) => [entry.specifier, 0]));
  let clicked: string | undefined;
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g)) {
    const value = token[0].slice(1, -1);
    if (counts.has(value)) counts.set(value, counts.get(value)! + 1);
    if (column >= token.index! && column < token.index! + token[0].length) clicked = value;
  }
  if (clicked === undefined) return candidates.length === 1 ? candidates[0].target : undefined;
  const matches = candidates.filter((entry) => entry.specifier === clicked);
  if (!matches.length || counts.get(clicked) !== matches.length) return;
  const target = matches[0].target;
  return matches.every((entry) => entry.target === target) ? target : undefined;
}

const block = 500;
type Position = {
  path: string;
  start: number;
  focus: number;
  jump: number;
  doc: EditorState['doc'];
  selection: EditorState['selection'];
  scroll: ReturnType<EditorView['scrollSnapshot']>;
};
function Code({
  position,
  lines,
  start,
  focus,
  jump,
  detail,
  lookup,
  go,
}: {
  position: MutableRefObject<Position | undefined>;
  lines: string[];
  start: number;
  focus: number;
  jump: number;
  detail: Detail;
  lookup: (word: string) => void;
  go: Go;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>();
  const [wrap, toggle] = useState(false);
  const focusedLine = useRef({ focus, jump });
  const [word, pick] = useState('');
  const dark = useScheme() === 'dark';
  const themeConfig = useRef(new Compartment()).current;
  const wrapConfig = useRef(new Compartment()).current;
  const actions = useRef({ lookup, go });
  actions.current = { lookup, go };
  useLayoutEffect(() => {
    const language = new Compartment();
    const state = EditorState.create({
      doc: lines.join('\n'),
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': 'Source code', tabindex: '0' }),
        themeConfig.of(EditorView.darkTheme.of(dark)),
        syntaxHighlighting(sourceColors),
        lineNumbers({ formatNumber: (n) => String(n + start - 1) }),
        language.of([]),
        wrapConfig.of(wrap ? EditorView.lineWrapping : []),
        keymap.of(searchKeymap),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        bracketMatching(),
        drawSelection(),
        highlightSelectionMatches(),
        EditorView.updateListener.of((update) => {
          if (!update.selectionSet) return;
          const selected = update.state.selection.main;
          const text = update.state.sliceDoc(selected.from, selected.to).trim();
          pick(text.length < 128 && !text.includes('\n') ? text : '');
        }),
        EditorView.domEventHandlers({
          mousedown(event, view) {
            if (!event.ctrlKey && !event.metaKey) return;
            const pos = view.posAtCoords(event);
            if (pos === null) return;
            const line = view.state.doc.lineAt(pos);
            const target = importTarget(detail.imports, line.number + start - 1, line.text, pos - line.from);
            if (target) {
              actions.current.go(target, 'Source');
              return true;
            }
            const range = view.state.wordAt(pos);
            if (range) {
              actions.current.lookup(view.state.sliceDoc(range.from, range.to));
              return true;
            }
          },
        }),
      ],
    });
    const view = new EditorView({ parent: host.current!, state });
    editor.current = view;
    const desc = LanguageDescription.matchFilename(languages, detail.path);
    desc
      ?.load()
      .then((support) => {
        if (editor.current === view) view.dispatch({ effects: language.reconfigure(support) });
      })
      .catch(() => {
        /* Plain text remains usable. */
      });
    function find(e: KeyboardEvent) {
      if (
        !e.defaultPrevented &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'f' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        openSearchPanel(view);
      }
    }
    window.addEventListener('keydown', find);
    return () => {
      position.current = {
        path: detail.path,
        start,
        ...focusedLine.current,
        doc: view.state.doc,
        selection: view.state.selection,
        scroll: view.scrollSnapshot(),
      };
      window.removeEventListener('keydown', find);
      editor.current = undefined;
      view.destroy();
    };
  }, [lines, detail, start, position]);
  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: themeConfig.reconfigure(EditorView.darkTheme.of(dark)) });
  }, [dark, themeConfig]);
  useEffect(() => {
    editor.current?.dispatch({ effects: wrapConfig.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);
  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    focusedLine.current = { focus, jump };
    const saved = position.current;
    position.current = undefined;
    if (
      saved &&
      saved.path === detail.path &&
      saved.start === start &&
      saved.focus === focus &&
      saved.jump === jump &&
      saved.doc.eq(view.state.doc)
    ) {
      view.dispatch({ selection: saved.selection, effects: saved.scroll });
      return;
    }
    const anchor = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, focus - start + 1))).from;
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  }, [focus, jump, lines, detail, start, position]);
  function atCursor(next: 'Flow' | 'Assist') {
    const state = editor.current?.state;
    go(detail.path, next, state ? start + state.doc.lineAt(state.selection.main.head).number - 1 : focus);
  }
  return (
    <>
      <div className="source-actions">
        {word ? (
          <button className="small" onClick={() => lookup(word)}>
            <WholeWord size={14} />
            Find definition
          </button>
        ) : (
          <span>Ctrl / ⌘ + click an import or symbol</span>
        )}
        <button title="Trace flow at cursor" className="icon" onClick={() => atCursor('Flow')}>
          <Workflow size={16} />
        </button>
        <button title="Ask Auri at cursor" className="icon" onClick={() => atCursor('Assist')}>
          <MessageSquareText size={16} />
        </button>
        <button title="Wrap lines" aria-pressed={wrap} className="icon" onClick={() => toggle(!wrap)}>
          <WrapText size={16} />
        </button>
        <button
          title="Find in page"
          className="icon"
          onClick={() => editor.current && openSearchPanel(editor.current)}
        >
          <Search size={15} />
        </button>
      </div>
      <div className="source" ref={host} />
    </>
  );
}

export default function Source({
  jump = 0,
  detail,
  line,
  go,
  lookup,
}: {
  jump?: number;
  detail?: Detail;
  line: number;
  go: Go;
  lookup: (word: string) => void;
}) {
  // Keep only this page's reading position through a same-file monitor
  // reload. Never expose old code or import targets while a read is pending.
  const position = useRef<Position>();
  const max = Math.max(detail?.lines ?? 1, 1);
  const focus = Math.max(1, Math.min(max, line));
  const start = Math.floor((focus - 1) / block) * block + 1;
  const { data, error } = useQuery(
    detail ? { type: 'source', path: detail.path, start, count: block } : null,
  );
  if (!detail) return <Pending />;
  return (
    <div className="source-pane">
      {data ? (
        <Code
          position={position}
          detail={detail}
          start={start}
          focus={focus}
          jump={jump}
          lines={data}
          lookup={lookup}
          go={go}
        />
      ) : (
        <Pending error={error} />
      )}
      <div className="pager">
        <form
          key={focus + ':' + jump}
          onSubmit={(e) => {
            e.preventDefault();
            const value = Number(new FormData(e.currentTarget).get('line'));
            if (value >= 1 && value <= max) go(detail.path, 'Source', value);
          }}
        >
          Go to line{' '}
          <input
            name="line"
            aria-label="Go to line"
            type="number"
            min="1"
            max={max}
            required
            defaultValue={focus}
          />
        </form>
        {line > max && <span className="warning">Line outside file</span>}
        <button
          title="Previous lines"
          disabled={start === 1}
          onClick={() => go(detail.path, 'Source', start - block)}
          className="icon"
        >
          <ChevronLeft size={16} />
        </button>
        {number(start)}–{number(Math.min(start + block - 1, max))} of {number(max)}
        <button
          title="Next lines"
          disabled={start + block > max}
          onClick={() => go(detail.path, 'Source', start + block)}
          className="icon"
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
