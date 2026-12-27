import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Graph } from '../../shared/platform';
import { useScheme } from '../Appearance';
import { base, number } from '../ui';
import { languageColor } from '../theme';
import { isFolder } from './folders';
import { city, partition, type Block } from './semantic';

type Props = {
  items: Block[];
  active: string;
  select: (path: string) => void;
  open: (path: string) => void;
  graph: Graph;
};
type Size = { x: number; y: number };
export type Display = 'Treemap' | 'City' | 'Matrix';
export function description(item: Block) {
  const count = item.count ?? 1;
  return isFolder(item) ? number(count) + (count === 1 ? ' file' : ' files') : item.language;
}

function target(props: Props, item: Block, i: number) {
  return {
    'data-tile': i,
    'aria-label': item.path,
    'aria-pressed': item.path === props.active,
    tabIndex: item.path === props.active ? 0 : -1,
    onFocus: () => props.select(item.path),
    onMouseEnter: () => props.select(item.path),
  };
}

function Treemap(props: Props & { size: Size }) {
  const scheme = useScheme();
  const tiles = useMemo(() => partition(props.items, props.size.x, props.size.y), [props.items, props.size]);
  return tiles.map(({ block: b, x, y, width, height, index }) => {
    const broad = width > 132 && height > 78;
    const language = isFolder(b) ? 'var(--ink)' : languageColor(b.language, scheme);
    return (
      <button
        type="button"
        key={b.path}
        className="sz-tile"
        {...target(props, b, index)}
        onClick={() => props.open(b.path)}
        title={b.path + ' · ' + description(b)}
        style={
          {
            left: x,
            top: y,
            width,
            height,
            '--swatch': language,
            '--label': Math.max(12, Math.min(broad ? 30 : 17, width / 7, height / 4)) + 'px',
          } as CSSProperties
        }
      >
        {width > 30 && height > 18 && (
          <>
            <strong className="clip">{base(b.path)}</strong>
            {height > 48 && width > 66 && <span className="clip">{description(b)}</span>}
            {broad && (
              <small>
                {b.outgoing} out · {b.incoming} in
              </small>
            )}
          </>
        )}
      </button>
    );
  });
}

const defaultView = { yaw: 0.56, pitch: 0.72 };
function City(props: Props & { size: Size }) {
  const scheme = useScheme();
  const [view, turn] = useState(defaultView);
  const drag = useRef<{ x: number; y: number; id: number; view: typeof defaultView }>();
  const moved = useRef(false);
  const plots = useMemo(
    () => city(props.items, props.size, view.yaw, view.pitch),
    [props.items, props.size, view],
  );
  // Place labels front to back and always reserve room for the current selection.
  const labels: { x: number; y: number; w: number; path: string; text: string }[] = [];
  const selected = plots.find((p) => p.block.path === props.active);
  for (const plot of [selected, ...plots.slice().reverse()]) {
    if (!plot || (plot !== selected && plot.span < 45)) continue;
    const name = base(plot.block.path);
    const limit = Math.max(3, Math.min(plot === selected ? 32 : 18, Math.floor((props.size.x - 26) / 7.5)));
    const text = name.length <= limit ? name : name.slice(0, limit - 1) + '…';
    const w = 14 + text.length * 7.5;
    const x = Math.max(w / 2, Math.min(props.size.x - w / 2, plot.center.x));
    const y = plot.center.y;
    if (labels.some((label) => Math.abs(x - label.x) < (w + label.w) / 2 + 8 && Math.abs(y - label.y) < 28))
      continue;
    labels.push({ x, y, w, text, path: plot.block.path });
  }
  const rotate = (yaw: number, pitch: number) => turn({ yaw, pitch: Math.max(0.2, Math.min(1.36, pitch)) });
  return (
    <>
      <svg
        className="sz-city"
        width="100%"
        height="100%"
        role="group"
        aria-label="Code city. Drag to orbit or use Shift and arrows."
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          moved.current = false;
          drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId, view };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId || !event.buttons) return;
          const dx = event.clientX - start.x,
            dy = event.clientY - start.y;
          if (!moved.current && Math.hypot(dx, dy) < 4) return;
          if (!moved.current) event.currentTarget.setPointerCapture(event.pointerId);
          moved.current = true;
          rotate(start.view.yaw + dx * 0.008, start.view.pitch - dy * 0.006);
        }}
        onPointerUp={() => {
          drag.current = undefined;
        }}
        onPointerCancel={() => {
          drag.current = undefined;
        }}
        onKeyDown={(e) => {
          if (!e.shiftKey || !e.key.startsWith('Arrow')) return;
          e.preventDefault();
          rotate(
            view.yaw + 0.14 * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
            view.pitch + 0.12 * (Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown')),
          );
        }}
      >
        {plots.map(({ block: b, index, side, front, roof }) => (
          <g
            role="button"
            key={b.path}
            {...target(props, b, index)}
            style={
              { '--swatch': isFolder(b) ? 'var(--ink)' : languageColor(b.language, scheme) } as CSSProperties
            }
            onClick={() => {
              if (!moved.current) props.open(b.path);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                props.open(b.path);
              }
            }}
          >
            <title>{b.path + ' · ' + description(b)}</title>
            <polygon points={side} className="sz-side" />
            <polygon points={front} className="sz-front" />
            <polygon points={roof} className="sz-roof" />
          </g>
        ))}
        {labels.map(({ x, y, w, path, text }) => (
          <g
            key={path}
            className="sz-city-label"
            data-active={path === props.active}
            aria-hidden="true"
            pointerEvents="none"
          >
            <rect x={x - w / 2} y={y - 11} width={w} height={22} rx="2" />
            <text x={x} y={y} textAnchor="middle" dominantBaseline="central">
              {text}
            </text>
          </g>
        ))}
      </svg>
      <button
        type="button"
        className="sz-reset icon"
        title="Reset city camera"
        onClick={() => turn(defaultView)}
      >
        <RotateCcw size={15} />
      </button>
    </>
  );
}

function Matrix(props: Props) {
  const { graph, items, open } = props;
  const [detail, setDetail] = useState('');
  const cells = useMemo(() => {
    const weights = new Map<string, number>();
    let max = 1;
    for (const edge of graph.edges) {
      const count = edge.weight ?? 1;
      max = Math.max(count, max);
      weights.set(edge.from + '\0' + edge.to, count);
    }
    // Cell contents are independent of pointer and keyboard selection.
    // Reusing them avoids reconciling up to 6,400 cells per mouse move.
    return items.map((from, i) =>
      items.map((to, j) => {
        const n = weights.get(from.path + '\0' + to.path);
        if (!n) return <td key={to.path} className={i === j ? 'sz-diagonal' : ''} />;
        const label =
          base(from.path) + ' → ' + base(to.path) + ' · ' + number(n) + (n === 1 ? ' import' : ' imports');
        return (
          <td
            key={to.path}
            title={label}
            onMouseEnter={() => setDetail(label)}
            onMouseLeave={() => setDetail('')}
            style={
              {
                '--density': Math.round(10 + (35 * Math.log1p(n)) / Math.log1p(max)) + '%',
              } as CSSProperties
            }
          >
            {number(n)}
          </td>
        );
      }),
    );
  }, [graph, items]);
  const name = (i: number) => String(i + 1).padStart(2, '0');
  const table = (
    <table aria-label="Import counts from each row into each column">
      <thead>
        <tr>
          <th scope="col">From ↓ / To →</th>
          {items.map((b, i) => (
            <th key={b.path} title={b.path} scope="col" aria-label={b.path}>
              {name(i)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((from, i) => (
          <tr key={from.path}>
            <th scope="row">
              <button
                type="button"
                {...target(props, from, i)}
                onClick={() => open(from.path)}
                title={from.path}
              >
                <small>{name(i)}</small>
                <span className="clip">{base(from.path)}</span>
              </button>
            </th>
            {cells[i]}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="sz-matrix">
      <div className="scroll" tabIndex={0}>
        {table}
      </div>
      <div className="clip">{detail || 'Rows import columns. Choose a row to explore it.'}</div>
    </div>
  );
}

export function Structure({ display, ...props }: Props & { display: Display }) {
  const chart = useRef<HTMLDivElement>(null);
  const [size, measure] = useState({ x: 1, y: 1 });
  useLayoutEffect(() => {
    const el = chart.current!;
    const read = () => measure({ x: el.clientWidth, y: el.clientHeight });
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="sz-chart"
      ref={chart}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !e.key.startsWith('Arrow')) return;
        const origin = (e.target as HTMLElement).closest('[data-tile]');
        if (!origin) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
        const next =
          (Number(origin.getAttribute('data-tile')) + delta + props.items.length) % props.items.length;
        chart.current?.querySelector<HTMLElement>('[data-tile="' + next + '"]')?.focus();
      }}
    >
      {display === 'Matrix' ? (
        <Matrix {...props} />
      ) : display === 'City' ? (
        <City {...props} size={size} />
      ) : (
        <Treemap {...props} size={size} />
      )}
    </div>
  );
}
