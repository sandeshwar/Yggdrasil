import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  Focus,
  MessageSquareText,
  RotateCcw,
} from 'lucide-react';
import type { DataflowResult, Position, ValueEdge, ValueNode } from '../../shared/dataflow';
import { traceValues, type ValueTrace } from '../../shared/dataflow/trace';
import { base, download, type Go, number, Pending, useQuery } from '../ui';
import './dataflow.css';

const edgeNames: Record<ValueEdge['kind'], string> = {
  argument: 'passes into',
  result: 'returns to',
  initialize: 'initializes',
  display: 'renders in',
  compute: 'feeds',
  test: 'tested by',
  external: 'used by',
  default: 'defaults',
  read: 'read by',
  return: 'feeds',
  write: 'writes to',
  throw: 'thrown by',
};
const kinds: Record<ValueNode['kind'], string> = {
  binding: 'Variable',
  parameter: 'Parameter',
  external: 'Unknown call',
  literal: 'Literal',
  input: 'Input',
  operation: 'Transform',
  call: 'Call result',
  return: 'Return',
  write: 'Assignment',
  output: 'Output',
  render: 'Element',
  branch: 'Condition',
};
const location = (n: Position) => n.path + ' · L' + n.line + ':' + n.column;
const sort = (a: ValueNode, b: ValueNode) => a.line - b.line || a.column - b.column || a.id - b.id;
type Props = { path: string; line: number; go: Go };

export function DataFlow({ path, line, go }: Props) {
  const { data, error } = useQuery({ type: 'dataflow', path, line });
  if (!data) return <Pending error={error} />;
  if (data.root === undefined)
    return (
      <p className="flow-note value-empty" role="status">
        {data.notice}
      </p>
    );
  return <Explorer snapshot={data} go={go} initial={data.root} path={path} />;
}
function Explorer({
  snapshot,
  initial,
  path,
  go,
}: {
  snapshot: DataflowResult;
  initial: number;
  path: string;
  go: Go;
}) {
  const [root, pivot] = useState(initial);
  const [selected, inspect] = useState(initial);
  const [depth, setDepth] = useState(5);
  const [cross, follow] = useState(false);
  const trace = useMemo(() => traceValues(snapshot, root, depth, cross), [snapshot, root, depth, cross]);
  const active = snapshot.nodes[selected];
  const choices = useMemo(() => snapshot.nodes.filter((n) => n.path === path).sort(sort), [snapshot, path]);
  const plural = (n: number, word: string) => number(n) + ' ' + word + (n === 1 ? '' : 's');
  const adjacent = trace.edges.filter((e) => e.from === selected || e.to === selected);
  function focus(id: number) {
    pivot(id);
    inspect(id);
  }
  function exportTrace() {
    const sites = new Set(
      trace.edges.map((edge) => edge.site).filter((site): site is number => site !== undefined),
    );
    download(
      'data-flow.json',
      JSON.stringify(
        {
          version: snapshot.version,
          mode: 'static',
          root,
          depth,
          crossExternal: cross,
          sourceFiles: snapshot.files,
          analysisLimited: snapshot.truncated,
          ...trace,
          callSites: [...sites].map((id) => snapshot.nodes[id]),
        },
        null,
        2,
      ),
    );
  }
  return (
    <>
      <div className="flow-controls value-controls">
        <label className="flow-entry">
          Trace value
          <select value={root} onChange={(e) => focus(Number(e.target.value))}>
            {snapshot.nodes[root].path !== path && (
              <option value={root}>
                {snapshot.nodes[root].label} · {location(snapshot.nodes[root])}
              </option>
            )}
            {choices.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
                {n.kind === 'return' ? '' : ' · ' + n.owner} · L{n.line}:{n.column}
              </option>
            ))}
          </select>
        </label>
        <label>
          Range
          <select
            value={depth}
            onChange={(e) => {
              setDepth(Number(e.target.value));
              inspect(root);
            }}
          >
            {[1, 3, 5, 8, 12].map((i) => (
              <option key={i} value={i}>
                {i} {i === 1 ? 'step' : 'steps'}
              </option>
            ))}
          </select>
        </label>
        <button
          className="small"
          onClick={() => focus(initial)}
          disabled={root === initial && selected === initial}
          title="Reset value"
          aria-label="Reset value"
        >
          <RotateCcw size={14} />
        </button>
        <button className="small" onClick={exportTrace} title="Export the displayed paths, labels and links">
          <Download size={14} /> JSON
        </button>
      </div>
      <div className="spread value-status">
        <span role="status">
          {plural(trace.values.length, 'value')} · {plural(trace.edges.length, 'link')} ·{' '}
          {plural(snapshot.files.length, 'file')} analyzed
        </span>
        <label>
          <input
            type="checkbox"
            checked={cross}
            onChange={(e) => {
              follow(e.target.checked);
              inspect(root);
            }}
          />
          Follow unknown calls
        </label>
      </div>
      <Diagram trace={trace} selected={selected} inspect={inspect} />
      <p className="flow-note">
        Static dependencies run left to right. Branches and writes are combined.
        {cross
          ? ' Dashed links assume unknown calls can pass inputs through to their results.'
          : ' Dashed links mark inputs to unknown calls. Tracing stops at those calls.'}
      </p>
      {(snapshot.truncated || trace.truncated) && (
        <p className="flow-note warning">
          {snapshot.truncated
            ? (snapshot.notice ?? 'Partial analysis. The index or a source limit was reached. ')
            : ''}
          {trace.truncated && ' More links exist outside this view. Focus a value or change the range.'}
        </p>
      )}
      <div className="value-inspector">
        <div className="spread">
          <div className="value-heading">
            <h3 className="clip" title={active.label}>
              {active.label}
            </h3>
            <small className="clip" title={location(active)}>
              {active.owner} · {location(active)}
            </small>
          </div>
          <div className="value-actions">
            <button className="small" disabled={root === selected} onClick={() => focus(selected)}>
              <Focus size={14} />
              Focus value
            </button>
            <button className="small" onClick={() => go(active.path, 'Source', active.line)}>
              <FileCode2 size={14} />
              Open source
            </button>
            <button className="small" onClick={() => go(active.path, 'Assist', active.line)}>
              <MessageSquareText size={14} />
              Ask Auri
            </button>
          </div>
        </div>
        <Snippet node={active} />
        {adjacent.length ? (
          <ul aria-label="Value links" className="value-links">
            {adjacent.map((edge, i) => {
              const from = snapshot.nodes[edge.from],
                to = snapshot.nodes[edge.to];
              return (
                <li key={i}>
                  <button className="clip" onClick={() => inspect(from.id)} title={location(from)}>
                    {from.label}
                  </button>
                  <span>
                    {edgeNames[edge.kind]} <ArrowRight size={12} />
                  </span>
                  <button className="clip" onClick={() => inspect(to.id)} title={location(to)}>
                    {to.label}
                  </button>
                  <button
                    className="clip"
                    onClick={() => go(edge.path, 'Source', edge.line)}
                    title={'Inspect link in ' + location(edge)}
                  >
                    {base(edge.path)} · L{edge.line}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flow-note">
            No direct links were resolved here. Try another value or check the source.
          </p>
        )}
      </div>
    </>
  );
}
function Snippet({ node }: { node: ValueNode }) {
  const start = Math.max(1, node.line - 1);
  const { data, error } = useQuery({ type: 'source', path: node.path, start, count: 3 });
  if (!data)
    return (
      <p className="flow-note" role="status">
        {error ?? 'Reading source…'}
      </p>
    );
  return (
    <pre className="value-code" aria-label="Source preview">
      {data.map((text, i) => {
        const offset = node.line === start + i ? Math.max(0, node.column - 100) : 0;
        const end = offset + 240;
        return (
          <span key={i} className={start + i === node.line ? 'here' : ''}>
            <em>{start + i}</em>
            {offset ? '…' : ''}
            {text.slice(offset, end)}
            {text.length > end ? '…' : ''}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

type Tile = { node: ValueNode; level: number; x: number; y: number };
const W = 168,
  H = 74,
  DX = 218,
  DY = 92;
function layout(trace: ValueTrace) {
  const columns = new Map<number, ValueTrace['values']>();
  for (const item of trace.values) {
    const items = columns.get(item.level) ?? [];
    items.push(item);
    columns.set(item.level, items);
  }
  const height = Math.max(...[...columns.values()].map((items) => items.length)) * DY + 16;
  const min = Math.min(...columns.keys());
  const tiles: Tile[] = [];
  for (const [level, items] of [...columns].sort(([a], [b]) => a - b)) {
    const inset = (height - DY * items.length) / 2;
    items.forEach(({ node }, i) =>
      tiles.push({ node, level, x: DX * (level - min) + 18, y: inset + i * DY + (DY - H) / 2 }),
    );
  }
  const index = new Map(tiles.map((t) => [t.node.id, t]));
  return { tiles, index, height, width: (Math.max(...columns.keys()) - min) * DX + W + 36 };
}
function connection(a: Tile, b: Tile) {
  const y = a.y + H / 2,
    y2 = b.y + H / 2;
  if (a.level + 1 === b.level) {
    const x = a.x + W;
    return (
      'M' + x + ' ' + y + ' C' + (x + 24) + ' ' + y + ' ' + (b.x - 24) + ' ' + y2 + ' ' + (b.x - 3) + ' ' + y2
    );
  }
  // Route skipped columns and feedback through the gutter between rows.
  const corner = a.x + W + 9;
  const lane = a.y - 7;
  return (
    'M' + (a.x + W) + ' ' + y + ' H' + corner + ' V' + lane + ' H' + (b.x - 10) + ' V' + y2 + ' H' + (b.x - 3)
  );
}
function Diagram({
  trace,
  selected,
  inspect,
}: {
  trace: ValueTrace;
  selected: number;
  inspect: (id: number) => void;
}) {
  const { tiles, index, width, height } = useMemo(() => layout(trace), [trace]);
  const container = useRef<HTMLDivElement>(null);
  const uid = useId().replace(/:/g, '');
  const active = index.get(selected)!;
  useLayoutEffect(() => {
    const wrap = container.current;
    if (!wrap) return;
    const center = () => {
      wrap.scrollLeft = active.x + W / 2 - wrap.clientWidth / 2;
      wrap.scrollTop = active.y + H / 2 - wrap.clientHeight / 2;
    };
    center();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(center);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [active]);
  function move(e: KeyboardEvent, here: Tile) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const mode = e.key;
    let target: Tile | undefined;
    if (mode === 'ArrowUp' || mode === 'ArrowDown') {
      const siblings = tiles.filter((t) => t.level === here.level);
      target = siblings[siblings.indexOf(here) + (mode === 'ArrowUp' ? -1 : 1)];
    } else if (mode === 'ArrowLeft' || mode === 'ArrowRight') {
      const back = mode === 'ArrowLeft';
      const edge = trace.edges.find((link) => (back ? link.to : link.from) === here.node.id);
      if (edge) target = index.get(back ? edge.from : edge.to);
    } else return;
    if (!target) return;
    e.preventDefault();
    inspect(target.node.id);
    container.current
      ?.querySelector<HTMLButtonElement>('[data-value="' + target.node.id + '"]')
      ?.focus({ preventScroll: true });
  }
  return (
    <div className="value-chart">
      <button
        className="icon"
        title="Pan toward inputs"
        onClick={() => {
          if (container.current) container.current.scrollLeft -= DX;
        }}
      >
        <ChevronLeft size={15} />
      </button>
      <span>Inputs</span>
      <span className="clip">Select a value to inspect its source</span>
      <span>Uses</span>
      <button
        className="icon"
        title="Pan toward uses"
        onClick={() => {
          if (container.current) container.current.scrollLeft += DX;
        }}
      >
        <ChevronRight size={15} />
      </button>
      <div className="value-diagram" ref={container} role="region" aria-label="Data flow graph" tabIndex={0}>
        <div className="value-surface" style={{ width, height }}>
          <svg aria-hidden="true" width={width} height={height}>
            <defs>
              {['link', 'lit'].map((t) => (
                <marker
                  key={t}
                  id={uid + t}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M0,0 L8,4 L0,8 Z" fill={t === 'lit' ? 'var(--accent)' : 'var(--dim)'} />
                </marker>
              ))}
            </defs>
            {trace.edges.map((edge, i) => {
              const selectedLink = edge.from === selected || edge.to === selected;
              return (
                <path
                  key={i}
                  d={connection(index.get(edge.from)!, index.get(edge.to)!)}
                  stroke={selectedLink ? 'var(--accent)' : 'var(--dim)'}
                  strokeWidth={selectedLink ? 1.6 : 1.1}
                  opacity={selectedLink ? 1 : 0.7}
                  strokeDasharray={edge.kind === 'external' ? '4 3' : undefined}
                  fill="none"
                  markerEnd={'url(#' + uid + (selectedLink ? 'lit' : 'link') + ')'}
                />
              );
            })}
          </svg>
          {tiles.map((t) => (
            <button
              key={t.node.id}
              className="value-node"
              style={{ left: t.x, top: t.y, width: W, height: H }}
              aria-pressed={t.node.id === selected}
              data-kind={t.node.kind}
              data-value={t.node.id}
              data-root={t.level === 0}
              title={t.node.label + ' · ' + t.node.owner + ' · ' + location(t.node)}
              onKeyDown={(e) => move(e, t)}
              onClick={() => inspect(t.node.id)}
            >
              <small className="clip">
                {kinds[t.node.kind]}
                {t.level === 0 ? ' · Focus' : ''}
              </small>
              <b className="clip">{t.node.label}</b>
              <span className="clip">
                {base(t.node.path)} · L{t.node.line}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
