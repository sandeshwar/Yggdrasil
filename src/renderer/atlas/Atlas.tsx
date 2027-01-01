import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Activity,
  Box,
  Check,
  CodeXml,
  Compass,
  Copy,
  Focus,
  Layers,
  Lasso,
  MessageSquareText,
  Minus,
  Mountain,
  Plus,
  RotateCcw,
  Scan,
  Search,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type { BoundaryPolicy } from '../../shared/boundaries';
import type { Workspace } from '../../shared/platform';
import type { LiveFeed } from '../activity/liveFeed';
import { useScheme } from '../Appearance';
import { captures } from '../flow/captures';
import { languageColor } from '../theme';
import { api, base, number, Pending, useQuery, type Go } from '../ui';
import {
  AtlasEngine,
  type AtlasAgentBeacon,
  type AtlasCameraMode,
  type AtlasFence,
  type AtlasLayers,
  type AtlasLayoutMode,
  type AtlasLens,
  type AtlasSentinelArc,
  type AtlasSentinelWarning,
  type AtlasTracePulse,
} from './engine';
import { buildAtlasLayout } from './layout';
import './atlas.css';

const AGENT_COLORS = ['#f04416', '#3557ac', '#17754f', '#9333ea', '#c97706', '#0e7490'];
const NOOP_SUBSCRIBE = () => () => {};
const NOOP_READ = () => undefined;

const DEFAULT_LAYERS: AtlasLayers = {
  arcs: true,
  shockwave: true,
  agents: true,
  traces: true,
  boundaries: true,
  sentinel: true,
  labels: true,
};

type Props = {
  workspace: Workspace;
  path: string;
  focusKey?: number;
  mode: AtlasCameraMode;
  onMode: (mode: AtlasCameraMode) => void;
  feed?: LiveFeed;
  policy?: BoundaryPolicy;
  go: Go;
  onSelectFile?: (path: string) => void;
  onFallback?: () => void;
};

export function Atlas({
  workspace,
  path,
  focusKey = 0,
  mode,
  onMode,
  feed,
  policy,
  go,
  onSelectFile,
  onFallback,
}: Props) {
  const scheme = useScheme();
  const atlasQuery = useQuery({ type: 'atlas', dir: '' });
  const atlas = atlasQuery.data;

  const [layoutMode, setLayoutMode] = useState<AtlasLayoutMode>('city');
  const [lens, setLens] = useState<AtlasLens>('language');
  const [layers, setLayers] = useState<AtlasLayers>(DEFAULT_LAYERS);
  const [menuOpen, setMenuOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findCursor, setFindCursor] = useState(0);
  const [lassoMode, setLassoMode] = useState(false);
  const [lassoed, setLassoed] = useState<number[]>([]);
  const [isolated, setIsolated] = useState<Set<number> | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [selectedFloor, setSelectedFloor] = useState(-1);
  const [hovered, setHovered] = useState<{ index: number; floor: number }>({ index: -1, floor: -1 });
  const [blastActive, setBlastActive] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [stats, setStats] = useState({ fps: 0, drawCalls: 0, nodes: 0, arcs: 0 });
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const stageRef = useRef<HTMLDivElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const labelCanvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AtlasEngine | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedWorkspaceRef = useRef<string | null>(null);
  const syncedPathRef = useRef<string>('');
  const syncedFocusRef = useRef<number>(focusKey);
  const onSelectFileRef = useRef(onSelectFile);
  onSelectFileRef.current = onSelectFile;

  const feedView = useSyncExternalStore(
    feed && api()?.feed ? feed.subscribe : NOOP_SUBSCRIBE,
    feed && api()?.feed ? feed.read : NOOP_READ,
  );

  const layout = useMemo(() => (atlas ? buildAtlasLayout(atlas) : null), [atlas]);

  // Sync external path navigation and reconcile selection index if background reindex shifts node order.
  useEffect(() => {
    if (!layout) return;
    const externalJump = path !== syncedPathRef.current || focusKey !== syncedFocusRef.current;
    if (path && externalJump) {
      syncedPathRef.current = path;
      syncedFocusRef.current = focusKey;
      const idx = layout.indexByPath.get(path);
      if (idx !== undefined) {
        const hadSelection = selectedIndex >= 0 || focusKey > 0;
        setSelectedIndex(idx);
        setSelectedFloor(-1);
        setLassoed([]);
        if (hadSelection) engineRef.current?.flyTo(idx);
      } else if (selectedIndex >= 0) {
        setSelectedIndex(-1);
        setSelectedFloor(-1);
        setIsolated(null);
      }
      return;
    }
    if (selectedIndex >= 0 && syncedPathRef.current) {
      const reconciled = layout.indexByPath.get(syncedPathRef.current);
      if (reconciled === undefined) {
        setSelectedIndex(-1);
        setSelectedFloor(-1);
        setIsolated(null);
        setLassoed([]);
      } else if (reconciled !== selectedIndex) {
        setSelectedIndex(reconciled);
        setSelectedFloor(-1);
      }
    } else if (selectedIndex >= layout.placements.length) {
      setSelectedIndex(-1);
      setSelectedFloor(-1);
      setIsolated(null);
      setLassoed([]);
    }
  }, [layout, path, focusKey, selectedIndex]);

  const selectedNode = atlas && selectedIndex >= 0 ? atlas.nodes[selectedIndex] : undefined;
  const hoveredNode = atlas && hovered.index >= 0 ? atlas.nodes[hovered.index] : undefined;
  const selectedSymbol = selectedNode && selectedFloor >= 0 ? selectedNode.symbols[selectedFloor] : undefined;

  // Symbol-level blast when a floor is selected; gracefully fall back to file-level impact if unsupported.
  const symbolImpactQuery = useQuery(
    blastActive && selectedNode && selectedSymbol
      ? { type: 'symbolImpact', path: selectedNode.path, symbol: selectedSymbol.name }
      : null,
  );
  const symbolFallback = !!(selectedSymbol && symbolImpactQuery.error);
  const impactQuery = useQuery(
    blastActive && selectedNode && (!selectedSymbol || symbolFallback)
      ? { type: 'impact', path: selectedNode.path }
      : null,
  );

  const boundaryQuery = useQuery(policy ? { type: 'boundaries', policy } : null);
  const sentinelQuery = useQuery(
    !webglError && layers.sentinel && selectedNode
      ? { type: 'sentinel', paths: [selectedNode.path] }
      : !webglError && layers.sentinel && api().monitor && workspace.changes?.total
        ? { type: 'sentinel' }
        : null,
  );
  const sentinel =
    sentinelQuery.data && Array.isArray(sentinelQuery.data.reinventions) ? sentinelQuery.data : undefined;

  const { sentinelArcs, sentinelWarnings, sentinelAlertCount } = useMemo(() => {
    const sentinelArcs: AtlasSentinelArc[] = [];
    const sentinelWarnings: AtlasSentinelWarning[] = [];
    if (!sentinel) return { sentinelArcs, sentinelWarnings, sentinelAlertCount: 0 };
    const seenArc = new Set<string>();
    for (const r of sentinel.reinventions) {
      const key = 'r:' + r.path + '\0' + r.existingPath;
      if (!seenArc.has(key)) {
        seenArc.add(key);
        sentinelArcs.push({ from: r.path, to: r.existingPath, kind: 'reinvention' });
      }
      sentinelWarnings.push({ path: r.path, kind: 'reinvention' });
    }
    for (const t of sentinel.twins) {
      const key = 't:' + t.path + '\0' + t.twinPath;
      if (!seenArc.has(key)) {
        seenArc.add(key);
        sentinelArcs.push({ from: t.path, to: t.twinPath, kind: 'twin' });
      }
      sentinelWarnings.push({ path: t.twinPath, kind: 'twin' });
    }
    for (const d of sentinel.decisions) sentinelWarnings.push({ path: d.matchedPath, kind: 'decision' });
    for (const c of sentinel.contracts) sentinelWarnings.push({ path: c.path, kind: 'contract' });
    const sentinelAlertCount =
      sentinel.reinventions.length +
      sentinel.twins.length +
      sentinel.decisions.length +
      sentinel.contracts.length;
    return { sentinelArcs, sentinelWarnings, sentinelAlertCount };
  }, [sentinel]);

  const blastError = blastActive && (!selectedSymbol || symbolFallback) ? impactQuery.error : undefined;

  const blastDepth = useMemo(() => {
    const map = new Map<number, number>();
    if (!blastActive || !layout || selectedIndex < 0) return map;
    const data = selectedSymbol && !symbolFallback ? symbolImpactQuery.data : impactQuery.data;
    if (!data) return map;
    map.set(selectedIndex, 0);
    for (const hit of data.affected) {
      const idx = layout.indexByPath.get(hit.path);
      if (idx !== undefined) map.set(idx, Math.min(map.get(idx) ?? Infinity, hit.depth));
    }
    return map;
  }, [
    blastActive,
    layout,
    selectedIndex,
    selectedSymbol,
    symbolFallback,
    impactQuery.data,
    symbolImpactQuery.data,
  ]);

  const changedFiles = useMemo(() => {
    const map = new Map<string, 'added' | 'modified' | 'removed'>();
    for (const p of workspace.changes?.added ?? []) map.set(p, 'added');
    for (const p of workspace.changes?.modified ?? []) map.set(p, 'modified');
    for (const p of workspace.changes?.removed ?? []) map.set(p, 'removed');
    return map;
  }, [workspace.changes]);

  // Project live agent feed events & advisory plans onto the 3D skyline.
  const { beacons, fences, agentCollisions } = useMemo(() => {
    const beacons: AtlasAgentBeacon[] = [];
    const fences: AtlasFence[] = [];
    const agentCollisions: { from: string; to: string }[] = [];
    const snapshot = feedView?.snapshot;
    if (!snapshot) return { beacons, fences, agentCollisions };
    const colorOf = new Map<string, string>();
    snapshot.agents.forEach((a, i) => colorOf.set(a.actor, AGENT_COLORS[i % AGENT_COLORS.length]));
    const latestByActor = new Map<string, AtlasAgentBeacon>();
    const now = Date.now();
    for (const event of snapshot.events) {
      if (!event.path || latestByActor.has(event.actor)) continue;
      latestByActor.set(event.actor, {
        actor: event.actor,
        path: event.path,
        outcome: event.outcome,
        action: event.action,
        color: colorOf.get(event.actor) ?? AGENT_COLORS[0],
        ageMs: Math.max(0, now - event.time),
      });
    }
    beacons.push(...latestByActor.values());
    const coord = snapshot.coordination;
    if (coord) {
      const overlaps = new Set(coord.overlaps.map((o) => o.path));
      for (const plan of coord.plans) {
        const c = colorOf.get(plan.actor) ?? AGENT_COLORS[0];
        for (const p of plan.paths) {
          fences.push({
            path: p,
            color: overlaps.has(p) ? '#d92626' : c,
            kind: overlaps.has(p) ? 'overlap' : 'plan',
          });
        }
      }
      for (const dep of coord.dependencies) agentCollisions.push(dep);
    }
    return { beacons, fences, agentCollisions };
  }, [feedView]);

  // Project recorded / live OTLP trace spans into animated arc pulses.
  const tracePulses = useMemo<AtlasTracePulse[]>(() => {
    const capture = captures.get(workspace);
    if (!capture || !capture.traces.length || !atlas) return [];
    const trace = capture.traces[capture.index] ?? capture.traces[0];
    if (!trace) return [];
    const byId = new Map(trace.spans.map((s) => [s.id, s]));
    const pulses: AtlasTracePulse[] = [];
    for (const span of trace.spans) {
      if (!span.parent || !span.source?.file) continue;
      const parent = byId.get(span.parent);
      if (!parent?.source?.file || parent.source.file === span.source.file) continue;
      const durMs = Number(span.duration) / 1e6;
      const speed = Math.max(0.2, Math.min(1.4, 1.15 - Math.log10(Math.max(1, durMs)) * 0.28));
      pulses.push({
        from: parent.source.file,
        to: span.source.file,
        error: span.status === 'Error',
        speed,
      });
    }
    return pulses;
  }, [workspace, atlas]);

  const boundaryViolations = useMemo(() => {
    const findings = boundaryQuery.data?.findings ?? [];
    return findings.map((f) => ({ from: f.from, to: f.to }));
  }, [boundaryQuery.data]);

  const visualState = useMemo(
    () => ({
      scheme,
      lens,
      layoutMode,
      cameraMode: mode,
      layers,
      selectedIndex,
      selectedFloor,
      hoveredIndex: hovered.index,
      blastDepth,
      blastBroken: new Set<number>(),
      changedFiles,
      isolated,
      lassoed: new Set(lassoed),
      beacons,
      fences,
      tracePulses,
      boundaryViolations,
      agentCollisions,
      sentinelArcs,
      sentinelWarnings,
    }),
    [
      scheme,
      lens,
      layoutMode,
      mode,
      layers,
      selectedIndex,
      selectedFloor,
      hovered.index,
      blastDepth,
      changedFiles,
      isolated,
      lassoed,
      beacons,
      fences,
      tracePulses,
      boundaryViolations,
      agentCollisions,
      sentinelArcs,
      sentinelWarnings,
    ],
  );
  const visualStateRef = useRef(visualState);
  visualStateRef.current = visualState;
  const atlasRef = useRef(atlas);
  atlasRef.current = atlas;

  const hasFiles = !!atlas && atlas.nodes.length > 0;

  // Create the WebGL2 engine once per mount so background index updates preserve context & camera.
  useEffect(() => {
    if (!hasFiles || webglError || !glCanvasRef.current || !labelCanvasRef.current) return;
    let engine: AtlasEngine;
    try {
      engine = new AtlasEngine(glCanvasRef.current, labelCanvasRef.current, {
        onHover: (index, floor) => setHovered({ index, floor }),
        onSelect: (index, floor) => {
          setSelectedIndex(index);
          setSelectedFloor(floor);
          if (index >= 0) {
            setLassoed([]);
            const file = atlasRef.current?.nodes[index]?.path;
            if (file) {
              syncedPathRef.current = file;
              onSelectFileRef.current?.(file);
            }
          }
        },
        onLasso: (indices) => {
          setLassoed(indices);
          setLassoMode(false);
          if (indices.length) {
            setSelectedIndex(-1);
            setSelectedFloor(-1);
          }
        },
        onStats: setStats,
        onContextLost: () =>
          setWebglError('The WebGL2 graphics context was lost. Switch back to Map or reload.'),
      });
    } catch (error) {
      setWebglError(error instanceof Error ? error.message : 'WebGL2 is unavailable on this display.');
      return;
    }
    engineRef.current = engine;
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect) engine.resize(rect.width, rect.height);
    const observer = new ResizeObserver(([entry]) => {
      engine.resize(entry.contentRect.width, entry.contentRect.height);
    });
    if (stageRef.current) observer.observe(stageRef.current);
    return () => {
      observer.disconnect();
      engine.dispose();
      engineRef.current = null;
      loadedWorkspaceRef.current = null;
    };
  }, [hasFiles, webglError]);

  // Upload atlas geometry into the live engine, preserving camera on background refreshes of the same workspace.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !atlas || !layout || !atlas.nodes.length) return;
    const sameWorkspace = loadedWorkspaceRef.current === workspace.id;
    loadedWorkspaceRef.current = workspace.id;
    engine.setData(atlas, layout, visualStateRef.current, sameWorkspace);
  }, [atlas, layout, workspace.id, hasFiles, webglError]);

  useEffect(() => {
    engineRef.current?.updateState(visualState);
  }, [visualState]);

  useEffect(() => {
    engineRef.current?.setLassoMode(lassoMode);
  }, [lassoMode]);

  useEffect(() => {
    if (findOpen) findInputRef.current?.focus();
  }, [findOpen]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const matches = useMemo(() => {
    if (!atlas || !findText.trim()) return [];
    const q = findText.toLowerCase();
    const out: { index: number; path: string; symbol?: string; floor?: number }[] = [];
    for (let i = 0; i < atlas.nodes.length && out.length < 18; i++) {
      const node = atlas.nodes[i];
      if (node.path.toLowerCase().includes(q)) {
        out.push({ index: i, path: node.path });
        continue;
      }
      const floor = node.symbols.findIndex((s) => s.name.toLowerCase().includes(q));
      if (floor >= 0) out.push({ index: i, path: node.path, symbol: node.symbols[floor].name, floor });
    }
    return out;
  }, [atlas, findText]);

  useEffect(() => {
    setFindCursor(0);
  }, [findText]);

  function pickMatch(match: { index: number; path: string; floor?: number }) {
    setSelectedIndex(match.index);
    setSelectedFloor(match.floor ?? -1);
    setLassoed([]);
    syncedPathRef.current = match.path;
    onSelectFileRef.current?.(match.path);
    engineRef.current?.flyTo(match.index);
    setFindOpen(false);
  }

  function isolateNeighborhood() {
    if (!atlas || selectedIndex < 0) return;
    if (isolated) {
      setIsolated(null);
      return;
    }
    const keep = new Set<number>([selectedIndex]);
    for (const e of atlas.edges) {
      if (e.from === selectedIndex) keep.add(e.to);
      if (e.to === selectedIndex) keep.add(e.from);
    }
    setIsolated(keep);
  }

  function buildLassoSubgraph() {
    if (!atlas || !lassoed.length) return '';
    const keep = new Set(lassoed);
    const nodes = lassoed.slice(0, 80).map((i) => ({
      path: atlas.nodes[i].path,
      language: atlas.nodes[i].language,
      lines: atlas.nodes[i].lines,
      symbols: atlas.nodes[i].symbols.slice(0, 8).map((s) => s.name),
    }));
    const edges = atlas.edges
      .filter((e) => keep.has(e.from) && keep.has(e.to))
      .slice(0, 160)
      .map((e) => ({
        from: atlas.nodes[e.from].path,
        to: atlas.nodes[e.to].path,
        weight: e.weight,
        typeOnly: e.typeOnly,
      }));
    return JSON.stringify(
      { workspace: workspace.name, selection: nodes.length, total: lassoed.length, nodes, edges },
      null,
      2,
    );
  }

  async function copyLasso() {
    const payload = buildLassoSubgraph();
    if (!payload) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(payload);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    copyTimerRef.current = setTimeout(() => setCopyState('idle'), 1800);
  }

  if (!atlas) return <Pending error={atlasQuery.error} />;
  if (!atlas.nodes.length) {
    return (
      <div className="at-fallback" role="status">
        <Mountain size={24} />
        <h2>No indexed files</h2>
        <p>Open a workspace with source files to explore it in Atlas.</p>
      </div>
    );
  }
  if (webglError) {
    return (
      <div className="at-fallback" role="status">
        <Mountain size={24} />
        <h2>Atlas requires WebGL2</h2>
        <p>{webglError}</p>
        {onFallback && (
          <button type="button" className="primary" onClick={onFallback}>
            Open Map view
          </button>
        )}
      </div>
    );
  }

  const toggleLayer = (key: keyof AtlasLayers) => setLayers((cur) => ({ ...cur, [key]: !cur[key] }));
  const blastCount = Math.max(0, blastDepth.size - 1);
  const blastPending =
    blastActive &&
    !blastError &&
    (selectedSymbol && !symbolFallback
      ? symbolImpactQuery.data === undefined
      : impactQuery.data === undefined);

  return (
    <div
      className="at-root"
      ref={stageRef}
      onKeyDown={(e) => {
        const inInput = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
        if (e.key === 'Escape') {
          if (findOpen) setFindOpen(false);
          else if (menuOpen) setMenuOpen(false);
          else if (lassoMode) setLassoMode(false);
          else if (lassoed.length) setLassoed([]);
          else if (isolated) setIsolated(null);
          else if (blastActive) setBlastActive(false);
        } else if (inInput) {
          return;
        } else if (e.key === '/') {
          e.preventDefault();
          e.stopPropagation();
          setFindOpen(true);
        } else if (e.key.toLowerCase() === 'm') {
          setLayoutMode((m) => (m === 'city' ? 'terrain' : 'city'));
        } else if (e.key === '0') {
          engineRef.current?.fitCamera(false);
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          engineRef.current?.zoom(0.78);
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          engineRef.current?.zoom(1.28);
        } else if (e.target === glCanvasRef.current && e.key.startsWith('Arrow')) {
          e.preventDefault();
          const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          engineRef.current?.nudgeCamera(dx, dy, !e.shiftKey);
        }
      }}
    >
      <canvas
        ref={glCanvasRef}
        className={`at-gl ${lassoMode ? 'at-lasso-cursor' : ''}`}
        tabIndex={0}
        aria-label={`Atlas ${mode.toUpperCase()} ${layoutMode} view with ${atlas.nodes.length} files and ${atlas.edges.length} links`}
      />
      <canvas ref={labelCanvasRef} className="at-labels" aria-hidden="true" />

      {/* Top-left floating instrument controls */}
      <div className="at-bar at-top-left" role="toolbar" aria-label="Atlas controls">
        <div className="at-seg" role="group" aria-label="Projection">
          <button
            type="button"
            aria-pressed={mode === '2d'}
            onClick={() => onMode('2d')}
            title="Top-down orthographic 2D blueprint"
          >
            <Scan size={14} /> 2D
          </button>
          <button
            type="button"
            aria-pressed={mode === '3d'}
            onClick={() => onMode('3d')}
            title="Perspective 3D skyline"
          >
            <Box size={14} /> 3D
          </button>
        </div>
        <i />
        <div className="at-seg" role="group" aria-label="Layout">
          <button
            type="button"
            aria-pressed={layoutMode === 'city'}
            onClick={() => setLayoutMode('city')}
            title="Nested folder Code City (M)"
          >
            <Compass size={14} /> City
          </button>
          <button
            type="button"
            aria-pressed={layoutMode === 'terrain'}
            onClick={() => setLayoutMode('terrain')}
            title="Semantic terrain clustered by identifiers and imports (M)"
          >
            <Mountain size={14} /> Terrain
          </button>
        </div>
        <i />
        <button
          type="button"
          className="at-btn"
          aria-pressed={lassoMode}
          aria-label="Lasso select region"
          title="Lasso select region to hand subgraph to an agent"
          onClick={() => setLassoMode((v) => !v)}
        >
          <Lasso size={14} />
        </button>
        <button
          type="button"
          className="at-btn"
          aria-pressed={findOpen}
          aria-label="Find file or symbol"
          title="Find building or symbol (/)"
          onClick={() => setFindOpen((v) => !v)}
        >
          <Search size={14} />
        </button>
        <button
          type="button"
          className="at-btn"
          aria-pressed={menuOpen}
          aria-label="Lenses and live layers"
          title="Lenses and live layers"
          onClick={() => setMenuOpen((v) => !v)}
        >
          <Layers size={14} />
        </button>
      </div>

      {/* Find building / symbol popover with full keyboard navigation */}
      {findOpen && (
        <div className="at-pop at-find">
          <div className="at-find-head">
            <Search size={14} />
            <input
              ref={findInputRef}
              value={findText}
              onChange={(e) => setFindText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && matches.length) {
                  e.preventDefault();
                  setFindCursor((c) => (c + 1) % matches.length);
                } else if (e.key === 'ArrowUp' && matches.length) {
                  e.preventDefault();
                  setFindCursor((c) => (c - 1 + matches.length) % matches.length);
                } else if (e.key === 'Enter' && matches[findCursor]) {
                  e.preventDefault();
                  pickMatch(matches[findCursor]);
                }
              }}
              placeholder="Fly to file or symbol…"
              aria-label="Find file or symbol in Atlas"
              aria-activedescendant={matches[findCursor] ? `at-find-opt-${findCursor}` : undefined}
            />
            <button
              type="button"
              className="at-icon"
              onClick={() => setFindOpen(false)}
              aria-label="Close search"
            >
              <X size={14} />
            </button>
          </div>
          {findText.trim() && (
            <ul role="listbox" aria-label="Matching files and symbols">
              {matches.map((m, i) => (
                <li
                  key={m.path + (m.symbol ?? '')}
                  id={`at-find-opt-${i}`}
                  role="option"
                  aria-selected={i === findCursor}
                >
                  <button
                    type="button"
                    className={i === findCursor ? 'at-find-active' : undefined}
                    onMouseEnter={() => setFindCursor(i)}
                    onClick={() => pickMatch(m)}
                  >
                    <strong className="clip">{m.symbol ?? base(m.path)}</strong>
                    <small className="clip">{m.path}</small>
                  </button>
                </li>
              ))}
              {!matches.length && <li className="at-empty-row">No matching file or symbol</li>}
            </ul>
          )}
        </div>
      )}

      {/* Lenses & Live Layers popover */}
      {menuOpen && (
        <div className="at-pop at-layers" role="dialog" aria-label="Atlas lenses and layers">
          <header>
            <strong>Lenses &amp; layers</strong>
            <button
              type="button"
              className="at-icon"
              onClick={() => setMenuOpen(false)}
              aria-label="Close panel"
            >
              <X size={14} />
            </button>
          </header>
          <div className="at-section">
            <span className="at-label">Color lens</span>
            <div className="at-chips">
              {(
                [
                  ['language', 'Language'],
                  ['coupling', 'Coupling'],
                  ['tests', 'Tests'],
                  ['cycles', 'Cycles'],
                  ['changes', 'Changes'],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={lens === id} onClick={() => setLens(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="at-section">
            <span className="at-label">Live overlays</span>
            <div className="at-checks">
              {(
                [
                  ['arcs', 'Bundled dependency arcs'],
                  ['shockwave', 'Blast-radius shockwave'],
                  ['agents', `Live agents & plans (${beacons.length})`],
                  ['traces', `OTLP trace pulses (${tracePulses.length})`],
                  ['boundaries', `Boundary walls (${boundaryViolations.length})`],
                  ['sentinel', `Architectural Sentinel (${sentinelAlertCount})`],
                  ['labels', 'Floating typography labels'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  <input type="checkbox" checked={layers[key]} onChange={() => toggleLayer(key)} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
          {layout && (
            <div className="at-summary">
              <span>{number(layout.cycleCount)} cycle groups</span>
              <span>{number(layout.testCount)} test-like files</span>
              {atlas.truncated && <span>Sample capped at {number(atlas.nodes.length)}</span>}
            </div>
          )}
        </div>
      )}

      {/* Selected building / stacked symbol floor inspector */}
      {selectedNode && !lassoed.length && (
        <aside className="at-card" aria-label="Selected file">
          <header>
            <span
              className="at-swatch"
              style={{ background: languageColor(selectedNode.language, scheme) }}
            />
            <div className="at-card-title">
              <strong className="clip">{base(selectedNode.path)}</strong>
              <small className="clip" title={selectedNode.path}>
                {selectedNode.path}
              </small>
            </div>
            <button
              type="button"
              className="at-icon"
              aria-label="Clear selection"
              onClick={() => {
                setSelectedIndex(-1);
                setSelectedFloor(-1);
                setBlastActive(false);
                setIsolated(null);
              }}
            >
              <X size={14} />
            </button>
          </header>
          <div className="at-metrics">
            <span>
              <b>{number(selectedNode.lines)}</b> lines
            </span>
            <span>
              <b>{number(selectedNode.inDeg)}</b> in
            </span>
            <span>
              <b>{number(selectedNode.outDeg)}</b> out
            </span>
            <span>
              <b>{number(selectedNode.symbolCount)}</b> sym
            </span>
          </div>
          <div className="at-actions">
            <button
              type="button"
              className={blastActive ? 'at-action-on' : ''}
              title={
                blastError
                  ? blastError
                  : symbolFallback
                    ? 'Declaration-level impact unavailable here; showing file blast'
                    : undefined
              }
              onClick={() => setBlastActive((v) => !v)}
            >
              <Zap size={13} />
              {blastActive
                ? blastPending
                  ? 'Tracing…'
                  : blastError
                    ? 'Blast unavailable'
                    : symbolFallback
                      ? `File blast (${blastCount})`
                      : `Blast (${blastCount})`
                : selectedSymbol
                  ? 'Symbol blast'
                  : 'Blast wave'}
            </button>
            <button type="button" onClick={isolateNeighborhood} aria-pressed={!!isolated}>
              <Focus size={13} /> {isolated ? 'Show all' : 'Isolate'}
            </button>
            <button
              type="button"
              onClick={() => engineRef.current?.flyTo(selectedIndex)}
              title="Fly camera to building"
            >
              <Sparkles size={13} /> Focus
            </button>
          </div>
          {layers.sentinel && sentinel && sentinelAlertCount > 0 && (
            <div className="at-sentinel">
              <span className="at-label">Sentinel alerts ({sentinelAlertCount})</span>
              <ul>
                {sentinel.reinventions.slice(0, 4).map((r) => {
                  const targetIdx = layout?.indexByPath.get(r.existingPath);
                  return (
                    <li
                      className="at-sentinel-item is-reinv"
                      key={`r:${r.symbol}:${r.existingPath}:${r.existingSymbol}`}
                    >
                      <div className="at-sentinel-row">
                        <strong className="clip">
                          {r.symbol} ↔ {r.existingSymbol}
                        </strong>
                        <small>{r.similarity}%</small>
                      </div>
                      <span className="clip">{r.existingPath}</span>
                      <div className="at-sentinel-btns">
                        {targetIdx !== undefined && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedIndex(targetIdx);
                              setSelectedFloor(-1);
                              syncedPathRef.current = r.existingPath;
                              onSelectFileRef.current?.(r.existingPath);
                              engineRef.current?.flyTo(targetIdx);
                            }}
                          >
                            Fly to match
                          </button>
                        )}
                        <button type="button" onClick={() => go(r.existingPath, 'Source', r.existingLine)}>
                          Open L{r.existingLine}
                        </button>
                      </div>
                    </li>
                  );
                })}
                {sentinel.twins.slice(0, 3).map((t) => {
                  const targetIdx = layout?.indexByPath.get(t.twinPath);
                  return (
                    <li className="at-sentinel-item is-twin" key={`t:${t.path}:${t.twinPath}`}>
                      <div className="at-sentinel-row">
                        <strong className="clip">Forgotten twin</strong>
                        <small>{t.confidence}%</small>
                      </div>
                      <span className="clip">{t.twinPath}</span>
                      <div className="at-sentinel-btns">
                        {targetIdx !== undefined && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedIndex(targetIdx);
                              setSelectedFloor(-1);
                              syncedPathRef.current = t.twinPath;
                              onSelectFileRef.current?.(t.twinPath);
                              engineRef.current?.flyTo(targetIdx);
                            }}
                          >
                            Fly to twin
                          </button>
                        )}
                        <button type="button" onClick={() => go(t.twinPath, 'Source', 1)}>
                          Open
                        </button>
                      </div>
                    </li>
                  );
                })}
                {sentinel.decisions.slice(0, 2).map((d) => (
                  <li className="at-sentinel-item is-dec" key={`d:${d.id}:${d.citedPath}`}>
                    <div className="at-sentinel-row">
                      <strong className="clip">{d.title}</strong>
                      <small>{d.relation}</small>
                    </div>
                    <div className="at-sentinel-btns">
                      <button type="button" onClick={() => go(d.citedPath, 'Source', d.citedLine)}>
                        Open cited
                      </button>
                    </div>
                  </li>
                ))}
                {sentinel.contracts.slice(0, 2).map((c) => (
                  <li className="at-sentinel-item is-contract" key={`c:${c.kind}:${c.name}:${c.change}`}>
                    <div className="at-sentinel-row">
                      <strong className="clip">
                        {c.change} {c.kind} {c.name}
                      </strong>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {selectedNode.symbols.length > 0 && (
            <div className="at-floors">
              <span className="at-label">
                Symbol floors ({selectedNode.symbols.length}
                {selectedNode.symbolCount > selectedNode.symbols.length
                  ? ` of ${selectedNode.symbolCount}`
                  : ''}
                )
              </span>
              <ol>
                {selectedNode.symbols.map((sym, i) => (
                  <li key={sym.name + ':' + sym.line}>
                    <button
                      type="button"
                      aria-pressed={selectedFloor === i}
                      onClick={() => setSelectedFloor(selectedFloor === i ? -1 : i)}
                    >
                      <span className="at-floor-num">F{i + 1}</span>
                      <span className="clip">{sym.name}</span>
                      <small>L{sym.line}</small>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <div className="at-footer-actions">
            <button
              type="button"
              className="primary"
              onClick={() => go(selectedNode.path, 'Source', selectedSymbol?.line ?? 1)}
            >
              <CodeXml size={14} /> Open source
            </button>
            <button type="button" onClick={() => go(selectedNode.path, 'Assist', selectedSymbol?.line ?? 1)}>
              <MessageSquareText size={14} /> Ask Auri
            </button>
          </div>
        </aside>
      )}

      {/* Lassoed subgraph card — human-to-AI spatial handoff */}
      {lassoed.length > 0 && (
        <aside className="at-card" aria-label="Lassoed region">
          <header>
            <Lasso size={16} />
            <div className="at-card-title">
              <strong>{number(lassoed.length)} files selected</strong>
              <small>Bounded subgraph for agent context</small>
            </div>
            <button
              type="button"
              className="at-icon"
              onClick={() => setLassoed([])}
              aria-label="Clear region"
            >
              <X size={14} />
            </button>
          </header>
          <div className="at-actions">
            <button type="button" onClick={copyLasso}>
              {copyState === 'copied' ? <Check size={13} /> : <Copy size={13} />}
              {copyState === 'copied'
                ? 'Copied JSON'
                : copyState === 'failed'
                  ? 'Copy failed'
                  : 'Copy subgraph'}
            </button>
            <button
              type="button"
              onClick={() => setIsolated(isolated ? null : new Set(lassoed))}
              aria-pressed={!!isolated}
            >
              <Focus size={13} /> {isolated ? 'Show all' : 'Isolate'}
            </button>
          </div>
          <div className="at-floors">
            <ol>
              {lassoed.slice(0, 12).map((idx) => (
                <li key={atlas.nodes[idx].path}>
                  <button
                    type="button"
                    onClick={() => {
                      const file = atlas.nodes[idx].path;
                      setLassoed([]);
                      setSelectedIndex(idx);
                      syncedPathRef.current = file;
                      onSelectFileRef.current?.(file);
                      engineRef.current?.flyTo(idx);
                    }}
                  >
                    <span className="clip">{atlas.nodes[idx].path}</span>
                    <small>{atlas.nodes[idx].inDeg + atlas.nodes[idx].outDeg}</small>
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="at-footer-actions">
            <button
              type="button"
              className="primary"
              onClick={() => go(atlas.nodes[lassoed[0]].path, 'Assist', 1)}
            >
              <MessageSquareText size={14} /> Ask Auri
            </button>
          </div>
        </aside>
      )}

      {/* Hover readout */}
      {hoveredNode && (
        <div className="at-hover">
          <span className="at-swatch" style={{ background: languageColor(hoveredNode.language, scheme) }} />
          <strong>{hoveredNode.path}</strong>
          {hovered.floor >= 0 && hoveredNode.symbols[hovered.floor] && (
            <em>· {hoveredNode.symbols[hovered.floor].name}</em>
          )}
          <small>
            {hoveredNode.language} · {hoveredNode.lines}L · {hoveredNode.inDeg}← {hoveredNode.outDeg}→
          </small>
        </div>
      )}

      {/* Bottom-left live telemetry badge + active mode escape chips */}
      <div className="at-status-row">
        <div className="at-status">
          <span>
            <Activity size={12} /> {number(atlas.nodes.length)} files ·{' '}
            {number(stats.arcs || atlas.edges.length)} arcs
            {atlas.truncated ? ' (partial)' : ''}
          </span>
          {stats.fps > 0 && <span>{stats.fps} fps</span>}
          {beacons.length > 0 && (
            <span className="at-live-dot">
              {beacons.length} live agent{beacons.length > 1 ? 's' : ''}
            </span>
          )}
          {tracePulses.length > 0 && <span className="at-trace-dot">{tracePulses.length} trace links</span>}
          {layers.sentinel && sentinelAlertCount > 0 && (
            <span className="at-sentinel-dot">
              {sentinelAlertCount} sentinel {sentinelAlertCount === 1 ? 'alert' : 'alerts'}
            </span>
          )}
        </div>
        {isolated && (
          <button type="button" className="at-pill-clear" onClick={() => setIsolated(null)}>
            Isolated ({isolated.size}) <X size={12} />
          </button>
        )}
        {lens !== 'language' && (
          <button type="button" className="at-pill-clear" onClick={() => setLens('language')}>
            Lens: {lens} <X size={12} />
          </button>
        )}
      </div>

      {/* Bottom-right camera controls */}
      <div className="at-bar at-bottom-right" role="group" aria-label="Camera controls">
        <button
          type="button"
          className="at-btn"
          aria-label="Zoom out"
          onClick={() => engineRef.current?.zoom(1.28)}
          title="Zoom out (-)"
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          className="at-btn"
          aria-label="Zoom in"
          onClick={() => engineRef.current?.zoom(0.78)}
          title="Zoom in (+)"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="at-btn"
          aria-label="Fit scene"
          onClick={() => engineRef.current?.fitCamera(false)}
          title="Fit scene (0)"
        >
          <Scan size={14} />
        </button>
        <button
          type="button"
          className="at-btn"
          aria-label="Reset camera and view"
          onClick={() => {
            setLayoutMode('city');
            onMode('3d');
            setIsolated(null);
            setBlastActive(false);
            setLens('language');
            engineRef.current?.resetCamera();
          }}
          title="Reset camera and view"
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  );
}

export default Atlas;
