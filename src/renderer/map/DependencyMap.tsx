import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Box,
  Braces,
  CircleDot,
  Download,
  FileText,
  Folder,
  Focus,
  GitFork,
  Layers,
  Minus,
  Move3D,
  Orbit,
  Plus,
  RotateCcw,
  Scan,
  Search,
  Waypoints,
} from 'lucide-react';
import type { Graph } from '../../shared/platform';
import { cubeFaces } from './cube';
import { languageColor, themes } from '../theme';
import { useScheme } from '../Appearance';
import {
  dragDelta,
  fit,
  layout,
  project,
  topology,
  zoomAt,
  viewDistance,
  type Camera,
  type Layout,
  type Point,
  type Vec3,
} from './layout';
import { drawEdges, neighbors, radius, labelOffsets } from './edges';
import { graphSvg, downloadGraph } from './export';
import { isFolder } from './folders';
import { FindNode } from './FindNode';
import { measureMap, type Lens } from './lenses';
import { LensControl } from './LensControl';
import './map.css';

type Mode = '2d' | '3d';
type Props = {
  graph: Graph;
  selected: string | null;
  onSelect: (path: string) => void;
  onOpen: (path: string) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
};

const abbreviations: Record<string, string> = {
  JavaScript: 'JS',
  TypeScript: 'TS',
  JSX: 'JSX',
  TSX: 'TSX',
  CSS: '#',
  SCSS: 'S',
  Python: 'Py',
  Rust: 'Rs',
  Go: 'Go',
  Java: 'J',
  Kotlin: 'Kt',
  Ruby: 'Rb',
  Markdown: 'M↓',
  HTML: '<>',
  YAML: 'Y',
  Swift: 'Sw',
  'C#': 'C#',
  'C++': 'C+',
  C: 'C',
  Vue: 'V',
  Shell: '$',
  PHP: 'php',
  SQL: 'SQL',
};
function FileIcon({ language, count }: { language: string; count?: number }) {
  if (language === 'Folder')
    return (
      <span className="ym-icon ym-folder">
        <Folder size={count ? 18 : 24} />
        {count}
      </span>
    );
  return (
    <span className="ym-icon ym-document">
      {abbreviations[language] ?? (language === 'JSON' ? <Braces size={16} /> : <FileText size={15} />)}
    </span>
  );
}

type Drag = {
  start: Point;
  camera: Camera;
  node?: { index: number; position: Vec3; scale: number };
  pan: boolean;
  pointer: number;
  moved: boolean;
};
type SceneProps = Props & { lens: Lens; setLens: (lens: Lens) => void; style: Layout; onLayout: () => void };

function Scene({
  graph,
  selected,
  lens,
  setLens,
  mode,
  onMode,
  style,
  onLayout,
  onSelect,
  onOpen,
}: SceneProps) {
  const scheme = useScheme();
  const colors = themes[scheme];
  const spatial = mode === '3d';
  const scene = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [finding, setFinding] = useState(false);
  const findButton = useRef<HTMLButtonElement>(null);
  const [moving, setMoving] = useState(false);
  const [keyboard, setKeyboard] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [size, setSize] = useState({ x: 1, y: 1 });
  const [custom, setCustom] = useState<Camera | null>(null);
  const net = useMemo(() => topology(graph), [graph]);
  const overlay = useMemo(() => measureMap(net, lens, scheme), [net, lens, scheme]);
  const initial = useMemo(() => layout(net, style, spatial, size), [net, spatial, style, size]);
  const [manual, setPositions] = useState<Vec3[] | null>(null);
  const positions = manual ?? initial;
  const distance = useMemo(() => viewDistance(positions), [positions]);
  const fitted = useMemo(() => fit(positions, size, spatial, distance), [positions, size, spatial, distance]);
  const camera = custom ?? fitted;
  const selection = selected !== null ? net.ids.get(selected) : undefined;
  const focus = keyboard ?? hover ?? selection ?? -1;
  const active = neighbors(net, focus);
  const projected = useMemo(
    () => positions.map((p) => project(p, camera, distance)),
    [positions, camera, distance],
  );

  useLayoutEffect(() => {
    const target = scene.current!;
    const update = () => setSize({ x: target.clientWidth, y: target.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(target);
    update();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    drawEdges(canvas.current!, size, net, projected, spatial, focus, camera, distance, colors);
  }, [size, net, projected, spatial, focus, camera, distance, colors]);

  useEffect(() => {
    const target = scene.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const bounds = target.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode ? 28 : 1);
      const factor = Math.exp(Math.max(-0.4, Math.min(0.4, -delta * 0.0018)));
      const anchor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      setCustom((current) => zoomAt(current ?? fitted, factor, anchor));
    }
    target.addEventListener('wheel', wheel, { passive: false });
    return () => target.removeEventListener('wheel', wheel);
  }, [fitted]);

  const center = { x: size.x / 2, y: size.y / 2 };
  function zoom(direction: number) {
    setCustom(zoomAt(camera, direction, center));
  }
  function centerNode(i: number | undefined) {
    if (i === undefined) return;
    const node = projected[i];
    const target = zoomAt(camera, Math.max(1 / camera.zoom, 1), node);
    setCustom({ ...target, x: target.x + center.x - node.x, y: target.y + center.y - node.y });
  }
  function chooseNode(i: number) {
    centerNode(i);
    onSelect(net.nodes[i].path);
    scene.current?.querySelector<HTMLButtonElement>(`[data-node="${i}"]`)?.focus({ preventScroll: true });
  }
  function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === '=' || event.key === '+') zoom(1.25);
    if (event.key === '-') zoom(0.8);
    if (event.key === '0') setCustom(null);
    if (!event.key.startsWith('Arrow')) return;
    event.preventDefault();
    const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
    const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
    const node = (event.target as HTMLElement).dataset.node;
    if (!node || event.shiftKey) {
      setCustom(
        spatial
          ? { ...camera, yaw: camera.yaw + dx * 0.14, pitch: camera.pitch + dy * 0.14 }
          : { ...camera, x: camera.x + dx * 52, y: camera.y + dy * 52 },
      );
      return;
    }
    // One tab stop for the graph, with wrapping path-order traversal so
    // even coincident or obscured nodes are reachable without a pointer.
    const i = (Number(node) + dx + dy + net.nodes.length) % net.nodes.length;
    const p = projected[i];
    if (p.x < 95 || p.x > size.x - 95 || p.y < 90 || p.y > size.y - 90) {
      setCustom({ ...camera, x: camera.x + center.x - p.x, y: camera.y + center.y - p.y });
    }
    scene.current?.querySelector<HTMLButtonElement>(`[data-node="${i}"]`)?.focus({ preventScroll: true });
  }

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button > 1) return;
    setKeyboard(null);
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-node]');
    const i = button ? Number(button.dataset.node) : -1;
    const target = button ?? event.currentTarget;
    target.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      moved: false,
      start: { x: event.clientX, y: event.clientY },
      camera,
      pan: !spatial || event.shiftKey || event.button === 1,
      node: button ? { index: i, position: positions[i], scale: projected[i].scale } : undefined,
    };
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return;
    const dx = event.clientX - start.start.x,
      dy = event.clientY - start.start.y;
    if (!start.moved && Math.hypot(dx, dy) < 4) return;
    start.moved = true;
    setMoving(true);
    const { node, camera: saved } = start;
    if (node) {
      const delta = dragDelta(dx, dy, saved, node.scale);
      const { x, y, z } = node.position;
      setCustom(saved);
      setPositions((current) => {
        const next = [...(current ?? initial)];
        next[node.index] = { x: x + delta.x, y: y + delta.y, z: z + delta.z };
        return next;
      });
    } else if (start.pan) {
      setCustom({ ...saved, x: saved.x + dx, y: saved.y + dy });
    } else {
      setCustom({
        ...saved,
        yaw: saved.yaw - dx * 0.009,
        pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, saved.pitch - dy * 0.009)),
      });
    }
  }
  const suppressClick = useRef(false);
  function up(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerId !== drag.current?.pointer) return;
    suppressClick.current = drag.current.moved;
    drag.current = null;
    setMoving(false);
  }

  const faces = spatial ? cubeFaces(camera) : [];
  const dot = 20 * 2 ** (Math.log2(camera.zoom) % 0.35);
  const labels = spatial ? labelOffsets(net, projected, focus, size) : undefined;
  const grid = spatial
    ? undefined
    : {
        backgroundSize: `${dot * 5}px ${dot * 5}px`,
        backgroundPosition: `${camera.x}px ${camera.y}px`,
      };
  const spatialOrder = spatial
    ? projected.map((_, i) => i).sort((a, b) => projected[a].z - projected[b].z)
    : [];
  const nextLayout = style === 'layers' ? 'Cluster' : 'Layers';
  const help = spatial ? 'Drag to rotate · Shift + drag to pan' : 'Drag to pan · Double-click to focus';

  return (
    <div
      className="ym-map"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key === 'f' && net.nodes.length) {
          event.preventDefault();
          setFinding(true);
        }
      }}
    >
      <div
        className={`ym-scene${spatial ? ' ym-spatial' : ''}${camera.zoom < 0.76 ? ' ym-compact' : ''}${moving ? ' ym-moving' : ''}`}
        ref={scene}
        data-lens={lens}
        style={grid}
        tabIndex={net.nodes.length ? -1 : 0}
        role="group"
        aria-label={`Dependency map, ${mode}. ${help}. Arrow keys cycle nodes, Shift and arrows move the camera. Space selects, Enter opens. Press + or − to zoom, 0 to fit.`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={up}
        onKeyDown={navigate}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {net.nodes.map(({ path, language }, i) => {
          const p = projected[i];
          const { name, subtitle, context } = net.descriptions[i];
          const folder = isFolder(net.nodes[i]);
          const metric = overlay?.measures[i];
          const color = metric?.color ?? (folder ? colors.folder : languageColor(language, scheme));
          const isSelected = path === selected;
          const isHovered = (keyboard ?? hover) === i;
          const muted = focus >= 0 && !active.has(i);
          const r = radius(net, i, p);
          const offset = labels?.get(i);
          const style = {
            '--tint': color,
            transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${spatial ? 1 : p.scale})`,
            zIndex: isHovered ? 201 : isSelected ? 200 : spatial ? spatialOrder.indexOf(i) + 1 : 1,
            ...(spatial ? { width: r * 2, height: r * 2 } : {}),
          } satisfies CSSProperties & { '--tint': string };
          return (
            <button
              type="button"
              key={path}
              data-node={i}
              aria-label={path}
              aria-description={metric ? metric.description + ' in this view' : undefined}
              aria-pressed={isSelected}
              tabIndex={i === (keyboard ?? selection ?? 0) ? 0 : -1}
              title={`${path} · ${folder ? subtitle : language}\n${net.outgoing[i].size} imports · ${net.incoming[i].size} dependents in view\n${metric ? metric.description + '\n' : ''}Double-click to focus`}
              className={`${spatial ? 'ym-orb' : 'ym-card'}${muted ? ' ym-muted' : ''}`}
              style={style}
              onPointerEnter={() => {
                if (!drag.current?.moved) {
                  setHover(i);
                  setKeyboard(null);
                }
              }}
              onPointerLeave={() => setHover(null)}
              onFocus={(event) => {
                if (event.currentTarget.matches(':focus-visible')) setKeyboard(i);
              }}
              onBlur={() => setKeyboard(null)}
              onClick={(event) => {
                if (!suppressClick.current || event.detail === 0) onSelect(path);
              }}
              onDoubleClick={() => {
                if (!suppressClick.current) onOpen(path);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onOpen(path);
                }
              }}
            >
              {spatial ? (
                <>
                  <svg className="ym-block" viewBox="-1 -1 2 2" aria-hidden="true">
                    {faces.map(({ points, axis }) => (
                      <polygon key={axis} className={'axis-' + axis} points={points} />
                    ))}
                  </svg>
                  {metric
                    ? r >= (metric.badge.length > 2 ? 14 : 10) && (
                        <span className="ym-score">{metric.badge}</span>
                      )
                    : folder && r >= 9 && <Folder size={r} color="var(--inverse)" />}
                  {offset && (
                    <span className="ym-tag" style={{ marginLeft: offset.x, marginTop: offset.y }}>
                      {name}
                      {context && <small>{context}</small>}
                    </span>
                  )}
                </>
              ) : (
                <>
                  {metric ? (
                    <span className="ym-icon ym-score">{metric.badge}</span>
                  ) : (
                    <FileIcon
                      language={language}
                      count={context && folder ? net.nodes[i].count : undefined}
                    />
                  )}
                  <span className={context ? 'ym-path ym-distinct' : 'ym-path'}>
                    <strong>{name}</strong>
                    {(context || subtitle !== '.') && <small>{context || subtitle}</small>}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
      <div className="ym-modes ym-panel">
        <button aria-pressed={!spatial} onClick={() => onMode('2d')} title="Explore in 2D">
          <Layers />
          2D
        </button>
        <button aria-pressed={spatial} onClick={() => onMode('3d')} title="Explore in 3D">
          <Box />
          3D
        </button>
      </div>
      <div className="ym-layout ym-panel">
        <button onClick={onLayout} title={`Switch to ${nextLayout.toLowerCase()} layout`}>
          {style === 'layers' ? <GitFork /> : <Waypoints />}
          {style === 'layers' ? 'Layers' : 'Cluster'}
        </button>
      </div>
      <div
        className="ym-finder ym-panel"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFinding(false);
        }}
      >
        <button
          ref={findButton}
          title="Find on map (⌘/Ctrl F)"
          aria-label="Find on map"
          aria-expanded={finding}
          disabled={!net.nodes.length}
          onClick={() => setFinding(!finding)}
        >
          <Search />
        </button>
        {finding && (
          <FindNode
            nodes={net.nodes}
            onDismiss={() => {
              setFinding(false);
              findButton.current?.focus();
            }}
            onChoose={(i) => {
              setFinding(false);
              chooseNode(i);
            }}
          />
        )}
      </div>
      <LensControl
        lens={lens}
        overlay={overlay}
        network={net}
        truncated={graph.truncated}
        change={setLens}
        choose={chooseNode}
      />
      <div className="ym-legend">
        <span className="ym-import">Imports</span>
        <span className="ym-caller">Imported by</span>
      </div>
      {(keyboard ?? hover) !== null && !moving ? (
        <div className="ym-hover">
          {overlay && overlay.measures[focus].description + ' · '}
          {net.nodes[focus].path} ·{' '}
          {isFolder(net.nodes[focus]) ? net.descriptions[focus].subtitle + ' · ' : ''}
          {net.outgoing[focus].size} imports · {net.incoming[focus].size} dependents in view
        </div>
      ) : overlay ? (
        <div className="ym-tip ym-lens-caption">
          {graph.truncated ? 'Partial · ' : ''}
          {overlay.summary} in view
        </div>
      ) : (
        <div className="ym-tip">
          {spatial ? <Orbit /> : <Move3D />}
          {help}
        </div>
      )}
      <div className="ym-controls ym-panel">
        <button title="Zoom out (−)" aria-label="Zoom out" onClick={() => zoom(0.8)}>
          <Minus />
        </button>
        <button title="Actual size" onClick={() => zoom(1 / camera.zoom)}>
          {Math.round(camera.zoom * 100)}%
        </button>
        <button title="Zoom in (+)" aria-label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus />
        </button>
        <i />
        <button title="Fit graph (0)" aria-label="Fit graph" onClick={() => setCustom(null)}>
          <Scan />
        </button>
        <button
          title="Center selection"
          aria-label="Center selection"
          disabled={selected === null || !net.ids.has(selected)}
          onClick={() => centerNode(selection)}
        >
          <Focus />
        </button>
        <button
          title="Export full map as SVG"
          aria-label="Export map as SVG"
          disabled={!net.nodes.length}
          onClick={() =>
            downloadGraph(graphSvg(net, projected, camera.zoom, spatial, focus, camera, scheme, lens))
          }
        >
          <Download />
        </button>
        <button
          title="Reset map"
          aria-label="Reset map"
          onClick={() => {
            setCustom(null);
            setPositions(null);
          }}
        >
          <RotateCcw />
        </button>
      </div>
      {!net.nodes.length && (
        <div className="ym-empty">
          <CircleDot />
          No files in this view
        </div>
      )}
    </div>
  );
}

export default function DependencyMap(props: Props) {
  const [lens, setLens] = useState<Lens>('language');
  const [styles, setStyles] = useState<Record<Mode, Layout>>({ '2d': 'layers', '3d': 'cluster' });
  const mode = props.mode;
  const style = styles[mode];
  const key = useMemo(() => JSON.stringify(props.graph), [props.graph]);
  return (
    <Scene
      {...props}
      key={mode + style + key}
      lens={lens}
      setLens={setLens}
      style={style}
      onLayout={() => setStyles((s) => ({ ...s, [mode]: style === 'layers' ? 'cluster' : 'layers' }))}
    />
  );
}
