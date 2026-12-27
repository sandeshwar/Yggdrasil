import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Box,
  ChevronRight,
  CodeXml,
  FileCode2,
  FolderUp,
  Grid3x3,
  MessageSquareText,
  PanelsTopLeft,
  Scan,
  Workflow,
} from 'lucide-react';
import type { Detail, Workspace } from '../../shared/platform';
import { base, number, Pending, useQuery, type Go } from '../ui';
import { isFolder } from './folders';
import { blocks, ZoomGesture } from './semantic';
import { description, Structure, type Display } from './Structure';
import './semantic.css';

const Source = lazy(() => import('../Source'));
export type ZoomLevel = { dir: string; file?: string; line?: number; selected?: string };
type Props = {
  workspace: Workspace;
  detail: Detail;
  go: Go;
  line?: number;
  mode: '2d' | '3d';
  onMode: (mode: '2d' | '3d') => void;
  lookup: (word: string) => void;
  scope?: ZoomLevel;
  onScope?: (level: ZoomLevel) => void;
};
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const views = { Treemap: PanelsTopLeft, City: Box, Matrix: Grid3x3 };

function AskAuri({ path, line, go }: { path: string; line: number; go: Go }) {
  return (
    <button
      type="button"
      className="small sz-ask"
      aria-label="Ask Auri"
      title={'Ask Auri about ' + path + ' · L' + line}
      onClick={() => go(path, 'Assist', line)}
    >
      <MessageSquareText size={15} aria-hidden="true" />
      <span>Ask Auri</span>
    </button>
  );
}

export function SemanticMap({
  workspace,
  detail,
  go,
  line = 1,
  mode,
  onMode,
  lookup,
  scope,
  onScope,
}: Props) {
  const [local, changeLocal] = useState<ZoomLevel>({ dir: '' });
  const { dir, file, line: source, selected } = scope ?? local;
  const [matrix, showMatrix] = useState(false);
  const display: Display = matrix ? 'Matrix' : mode === '3d' ? 'City' : 'Treemap';
  const [hover, select] = useState('');
  const board = useRef<HTMLDivElement>(null);
  const gesture = useRef(new ZoomGesture());
  const level = file ? (source ? 'Source' : 'Symbols') : dir ? 'Directory' : 'Workspace';
  const structure = useQuery(file ? null : { type: 'architecture', dir });
  const read = useQuery(file && file !== detail.path ? { type: 'detail', path: file } : null);
  const current = file === detail.path ? detail : read.data;
  const items = useMemo(() => (structure.data ? blocks(structure.data) : []), [structure.data]);
  const active =
    items.find((b) => b.path === hover) ??
    items.find((b) => b.path === selected) ??
    items.find((b) => b.path === detail.path || detail.path.startsWith(b.path + '/')) ??
    items[0];
  const highlight = Number(hover) || Number(selected);
  const symbol = current?.symbols.find((s) => s.line === highlight) ?? current?.symbols[0];
  const focus = source ?? symbol?.line ?? 1;
  const parts = dir ? dir.split('/') : [];
  const graph = structure.data;
  const crumbList = useRef<HTMLElement>(null);
  function change(next: ZoomLevel) {
    select('');
    if (onScope) onScope(next);
    else changeLocal(next);
  }
  function up() {
    if (file && source) change({ dir, file, selected: String(source) });
    else if (file) change({ dir, selected: file });
    else if (dir) change({ dir: parent(dir), selected: dir });
  }
  function open(path: string) {
    const block = items.find((b) => b.path === path);
    if (!block) return;
    change(isFolder(block) ? { dir: path } : { dir, file: path });
  }
  function deeper(target: Element) {
    if (file) {
      if (!current) return;
      if (source) go(file, 'Source', source);
      else
        change({
          dir,
          file,
          line: Number(target.closest('[data-line]')?.getAttribute('data-line')) || focus,
        });
      return;
    }
    const tile = target.closest('[data-tile]');
    const path = tile ? items[Number(tile.getAttribute('data-tile'))]?.path : active?.path;
    if (path) open(path);
  }

  useLayoutEffect(() => {
    const bar = crumbList.current;
    if (bar) bar.scrollLeft = bar.scrollWidth;
    // Drilling removes the previously focused button. Keep keyboard navigation
    // within the scene, including when going back to an earlier level.
    board.current?.focus({ preventScroll: true });
    select('');
  }, [dir, file, source]);

  useEffect(() => {
    const el = board.current!;
    function wheel(event: WheelEvent) {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      )
        return;
      const target = event.target as Element;
      // Native document, matrix and long outline scrolling takes precedence.
      if (target.closest('.source-pane, .sz-matrix, input,select,nav')) return;
      const list = target.closest('.sz-symbols');
      if (list && list.scrollHeight > list.clientHeight) return;
      event.preventDefault();
      const amount = event.deltaY * (event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? 400 : 1);
      const step = gesture.current.step(amount, event.timeStamp);
      if (step < 0) up();
      if (step > 0 && !source) deeper(target);
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  return (
    <div
      className="sz"
      ref={board}
      tabIndex={-1}
      role="region"
      aria-label="Semantic zoom"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target as Element;
        if (target.closest('input,select,textarea,.cm-editor')) return;
        const key = event.key;
        if (key === '-' || key === 'Backspace') {
          event.preventDefault();
          up();
        } else if (key === '+' || key === '=' || (key === 'Enter' && target === board.current)) {
          event.preventDefault();
          deeper(target);
        } else if (target === board.current && key.startsWith('Arrow')) {
          event.preventDefault();
          board.current
            ?.querySelector<HTMLElement>('[data-tile][tabindex="0"],[data-line][tabindex="0"]')
            ?.focus();
        }
      }}
    >
      <div className="sz-bar">
        <button
          className="icon"
          disabled={!dir && !file}
          onClick={up}
          title="Zoom out one level"
          aria-label="Zoom out one level"
        >
          <FolderUp size={16} />
        </button>
        <nav ref={crumbList} aria-label="Zoom path">
          <button disabled={!dir && !file} title={workspace.name} onClick={() => change({ dir: '' })}>
            {workspace.name}
          </button>
          {parts.map((part, i) => {
            const path = parts.slice(0, i + 1).join('/');
            return (
              <span key={path}>
                <ChevronRight size={13} />
                <button title={path} disabled={!file && dir === path} onClick={() => change({ dir: path })}>
                  {part}
                </button>
              </span>
            );
          })}
          {file && (
            <span>
              <ChevronRight size={13} />
              <button title={file} disabled={!source} onClick={up}>
                {base(file)}
              </button>
            </span>
          )}
          {source && (
            <span>
              <ChevronRight size={13} />L{source}
            </span>
          )}
        </nav>
        {!file && (
          <button
            className="sz-focus"
            title={'Explore ' + detail.path}
            onClick={() => change({ dir: parent(detail.path), file: detail.path, selected: String(line) })}
          >
            <Scan size={15} />
            <span className="clip">{base(detail.path)}</span>
          </button>
        )}
      </div>
      <div className="sz-heading">
        <div>
          <small className="sz-level" aria-live="polite">
            {level}
          </small>
          <h2 className="clip" title={file ?? (dir || workspace.name)}>
            {file ? base(file) : dir ? base(dir) : workspace.name}
          </h2>
        </div>
        {!file ? (
          <div className="sz-views" role="group" aria-label="Structure view">
            {(Object.keys(views) as Display[]).map((name) => {
              const Icon = views[name];
              return (
                <button
                  key={name}
                  aria-label={name}
                  title={name}
                  aria-pressed={display === name}
                  onClick={() => {
                    showMatrix(name === 'Matrix');
                    if (name !== 'Matrix') onMode(name === 'City' ? '3d' : '2d');
                  }}
                >
                  <Icon size={15} />
                  <span>{name}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="sz-actions">
            {current && <AskAuri path={file} line={focus} go={go} />}
            <button
              className="small"
              aria-label="Follow calls"
              title="Follow calls"
              onClick={() => go(file, 'Flow', focus)}
            >
              <Workflow size={15} />
              <span>Follow calls</span>
            </button>
            <button
              className="small"
              aria-label="Open source"
              title="Open source"
              onClick={() => go(file, 'Source', focus)}
            >
              <ArrowUpRight size={15} />
              <span>Open source</span>
            </button>
          </div>
        )}
      </div>
      {!file ? (
        graph && active ? (
          <div className="sz-content" key={dir}>
            <div className="sz-info">
              <span className={graph.truncated ? 'warning' : ''}>
                {graph.truncated ? 'Partial · ' : ''}
                {items.length} {items.length === 1 ? 'item' : 'items'} · {graph.edges.length} links
              </span>
              <span>
                {display === 'Matrix'
                  ? 'Import counts between visible groups'
                  : display === 'City'
                    ? 'Area by file count · Height by imports · Both log scale · Drag to orbit'
                    : 'Area by file count · Log scale · Scroll over an item to zoom'}
              </span>
            </div>
            <Structure
              display={display}
              graph={graph}
              items={items}
              active={active.path}
              select={select}
              open={open}
            />
            <div className="sz-readout">
              <select
                aria-label="Item to explore"
                title={active.path}
                value={active.path}
                onChange={(e) => select(e.target.value)}
              >
                {items.map((b) => (
                  <option key={b.path} value={b.path}>
                    {base(b.path)}
                  </option>
                ))}
              </select>
              <span className="clip">{description(active)}</span>
              <span className="sz-links">
                {number(active.outgoing)} outgoing · {number(active.incoming)} incoming
              </span>
              {!isFolder(active) && <AskAuri path={active.path} line={1} go={go} />}
              <button className="small" onClick={() => open(active.path)}>
                Explore <ChevronRight size={14} />
              </button>
            </div>
          </div>
        ) : graph ? (
          <div className="empty">No indexed items here. Choose a parent folder or refresh.</div>
        ) : (
          <Pending error={structure.error} />
        )
      ) : current ? (
        <div className="sz-content" key={file}>
          <div className="sz-info">
            <span>
              {current.language} · {number(current.lines)} lines · {current.symbols.length} symbols
              {current.truncated ? ' · Partial details' : ''}
            </span>
            {!source && (
              <span>
                {current.symbols.length
                  ? 'Choose a symbol to focus its definition.'
                  : 'No indexed definitions. Explore the source directly.'}
              </span>
            )}
          </div>
          <div className="sz-file" data-outline={!source && current.symbols.length > 0}>
            {!source && current.symbols.length > 0 && (
              <div
                className="sz-symbols scroll"
                role="group"
                aria-label="File symbols"
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                  event.preventDefault();
                  const entries = event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-line]');
                  const next =
                    (Array.from(entries).indexOf(event.target as HTMLButtonElement) +
                      (event.key === 'ArrowDown' ? 1 : -1) +
                      entries.length) %
                    entries.length;
                  entries[next]?.focus();
                }}
              >
                {current.symbols.map((s, index) => (
                  <button
                    key={index}
                    data-line={s.line}
                    aria-pressed={s === symbol}
                    tabIndex={s === symbol ? 0 : -1}
                    onFocus={() => select(String(s.line))}
                    onMouseEnter={() => select(String(s.line))}
                    onClick={() => change({ dir, file, line: s.line })}
                    title={s.kind + ' ' + s.name + ' · L' + s.line}
                  >
                    <small>{s.kind}</small>
                    <b className="clip">{s.name}</b>
                    <span>L{s.line}</span>
                  </button>
                ))}
              </div>
            )}
            <Suspense fallback={<Pending />}>
              <Source
                detail={current}
                go={(path, view, at) => {
                  if (path === file && view === 'Source') change({ dir, file, line: at ?? 1 });
                  else go(path, view, at);
                }}
                line={focus}
                lookup={lookup}
              />
            </Suspense>
          </div>
          <div className="sz-readout">
            <FileCode2 size={15} />
            <span className="clip">{source ? 'L' + source : (symbol?.name ?? base(file))}</span>
            <button className="small" onClick={() => (source ? up() : change({ dir, file, line: focus }))}>
              <CodeXml size={15} />
              {source ? 'File overview' : 'Focus code'}
            </button>
          </div>
        </div>
      ) : (
        <Pending error={read.error} />
      )}
    </div>
  );
}
