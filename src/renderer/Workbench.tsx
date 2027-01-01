import { followsWorkspace, workspaceSession } from './session';
import { selectCallTree } from './flow/captures';
import { TraceIndicator } from './flow/TraceIndicator';
import { WatchControl } from './WatchControl';
import { useRecording, clearRecording } from './assistant/recording';
import { AuriDock, useAuri, type AuriFocus } from './assistant/Dock';
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useReducer, Suspense, lazy } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CircleHelp,
  FolderOpen,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Database,
  HardDrive,
  Terminal,
  Bookmark,
  AudioLines,
} from 'lucide-react';
import type { BoundaryPolicy } from '../shared/boundaries';
import type { PlanQuery } from '../shared/simulation';
import type { Workspace } from '../shared/platform';
import { api, Logo, number, Pending, useQuery, type Go } from './ui';
import { ThemePicker } from './Appearance';
import { Explorer } from './Explorer';
import { FolderInfo, InfoDialog } from './Panels';
import { Toolbar } from './Toolbar';
import { Finder, type SearchState } from './Search';
import { Live, FeedIndicator } from './activity/Live';
import { LiveFeed } from './activity/liveFeed';
import { stageReplay } from './activity/replay';
import { History, Impact, Inspector } from './Insights';
import DependencyMap from './map/DependencyMap';
import { folderOf, folderGraph } from './map/folders';
import { initial, navigate, type Location } from './navigation';
import { MapFilter } from './MapFilter';
import { filterMap, unfiltered } from './map/filters';
const Overview = lazy(() => import('./overview/Overview'));
const Systems = lazy(() => import('./systems/Systems').then((m) => ({ default: m.Systems })));
const Simulator = lazy(() => import('./simulation/Simulator').then((m) => ({ default: m.Simulator })));
const Boundaries = lazy(() => import('./simulation/Boundaries'));
const CssParity = lazy(() => import('./cssParity/CssParity'));
const Flow = lazy(() => import('./flow/Flow').then((m) => ({ default: m.Flow })));
const Activity = lazy(() => import('./activity/Activity').then((m) => ({ default: m.Activity })));
const Evolution = lazy(() => import('./evolution/Evolution').then((m) => ({ default: m.Evolution })));
const GitHubReview = lazy(() => import('./github/GitHubReview').then((m) => ({ default: m.GitHubReview })));
const Timeline = lazy(() => import('./review/Timeline').then((m) => ({ default: m.Timeline })));
const Notebook = lazy(() => import('./investigations/Notebook').then((m) => ({ default: m.Notebook })));
const Review = lazy(() => import('./review/Review').then((m) => ({ default: m.Review })));
const SemanticMap = lazy(() => import('./map/SemanticMap').then((m) => ({ default: m.SemanticMap })));
const Atlas = lazy(() => import('./atlas/Atlas'));

const Profile = lazy(() => import('./profile/Profile'));
const Source = lazy(() => import('./Source'));

const architectureTabs = ['Systems', 'Refactoring simulator', 'Boundaries', 'CSS parity'] as const;
export type Snapshot = { current: Location; mode: '2d' | '3d'; auri?: AuriFocus };
export function Workbench({
  workspace,
  desktop,
  choose,
  pick,
  refresh,
  start,
  selected,
  blocked,
}: {
  workspace: Workspace;
  desktop: boolean;
  choose: () => void;
  pick: () => void;
  refresh: () => void;
  start?: Snapshot;
  selected: { current?: Snapshot };
  blocked: boolean;
}) {
  const content = useRef<HTMLElement>(null);
  const inspectorToggle = useRef<HTMLButtonElement>(null);
  const explorerToggle = useRef<HTMLButtonElement>(null);
  const [history, dispatch] = useReducer(navigate, start, (s) =>
    s ? { entries: [s.current], cursor: 0 } : initial(workspace.entry || ''),
  );
  const current = history.entries[history.cursor];
  const { path, view, line, root, depth, dir, grouped = false, folder, route } = current;
  const [mode, setMode] = useState<'2d' | '3d'>(start?.mode ?? '2d');
  const wide =
    view === 'Overview' ||
    view === 'Architecture' ||
    view === 'Zoom' ||
    view === 'Atlas' ||
    view === 'Review';
  const architectureTab = current.cssParity
    ? 'CSS parity'
    : current.boundaries
      ? 'Boundaries'
      : current.simulation
        ? 'Refactoring simulator'
        : 'Systems';
  const architectureSwitch = useRef<HTMLDivElement>(null);
  useEffect(() => {
    architectureSwitch.current
      ?.querySelector('button[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view, architectureTab]);
  function openArchitecture(tab: (typeof architectureTabs)[number]) {
    if (view === 'Architecture' && tab === architectureTab) return;
    dispatch({
      to: {
        view: 'Architecture',
        simulation: tab === 'Refactoring simulator',
        boundaries: tab === 'Boundaries',
        cssParity: tab === 'CSS parity',
      },
    });
  }
  const reviewTabs = {
    changes: 'Changes',
    timeline: 'Timeline',
    evolution: 'Time machine',
    github: 'GitHub',
    activity: 'Activity',
    live: 'Live agents',
  };
  const section = current.live
    ? 'live'
    : current.activity
      ? 'activity'
      : current.timeline
        ? 'timeline'
        : current.evolution
          ? 'evolution'
          : current.github
            ? 'github'
            : 'changes';
  function openReview(tab: string, reviewRange = current.reviewRange) {
    dispatch({
      to: {
        timeline: tab === 'timeline',
        view: 'Review',
        live: tab === 'live',
        activity: tab === 'activity',
        evolution: tab === 'evolution',
        github: tab === 'github',
        reviewRange,
      },
    });
  }
  const compareReview = (base: string, head: string) => openReview('changes', { base, head });
  const indexed = useRef(workspace);
  useLayoutEffect(() => {
    if (indexed.current === workspace) return;
    const adjacent = followsWorkspace(indexed.current, workspace);
    indexed.current = workspace;
    dispatch({ reindex: adjacent ? workspace : { ...workspace, changes: undefined } });
  }, [workspace]);
  const recorded = useRecording(workspace);
  const detail = useQuery(path ? { type: 'detail', path } : null);
  // Source retains the requested line to warn about an out-of-range jump.
  const selectedLine = Math.max(1, Math.min(line, detail.data?.lines ?? 1));
  const auri = useAuri(
    detail.data || line === 1 ? { path, line: selectedLine } : undefined,
    start?.auri,
    workspace,
  );
  const feed = useMemo(() => new LiveFeed(workspace.id), [workspace.id]);
  const [focusFeed, requestFeedFocus] = useState(false);
  const activityView = view === 'Review' && (section === 'live' || section === 'activity');
  function manageFeed() {
    auri.browse();
    if (window.innerWidth < 930) showLeft(false);
    requestFeedFocus(true);
    openReview('live');
  }
  useEffect(() => {
    if (view !== 'Review' || section !== 'live') requestFeedFocus(false);
  }, [view, section]);
  // App remounts Workbench on open and manual refresh, but keeps it across index updates.
  const [policy, setPolicy] = useState<BoundaryPolicy>();
  const [plan, setPlan] = useState<PlanQuery>({ type: 'simulation', edits: [], excludeTypes: false });
  const [profileLoaded, loadProfile] = useState(view === 'Profile');
  useEffect(() => {
    if (view === 'Profile') loadProfile(true);
  }, [view]);
  const [left, showLeft] = useState(window.innerWidth >= 930);
  const [right, showRight] = useState(window.innerWidth >= 760);
  const [notebook, setNotebook] = useState(false);
  const [modal, setModal] = useState<'help' | 'stats' | 'export' | 'filters'>();
  const [search, find] = useState<SearchState>();
  const [stackText, saveStack] = useState('');
  const [target, setTarget] = useState<{ from: string; to: string }>();
  const [toast, say] = useState('');
  function inspect(folder?: string) {
    dispatch({ to: { folder }, replace: true });
  }
  const architecture = dir !== undefined;
  const checkRoot = current.validate && root !== path ? root : null;
  const rootDetail = useQuery(checkRoot ? { type: 'detail', path: checkRoot } : null);
  useLayoutEffect(() => {
    if (!current.validate || !workspace.entry) return;
    const missing = (error?: string) => error?.includes('not in the active workspace index');
    if (missing(detail.error)) {
      dispatch({
        replace: true,
        to: {
          validate: undefined,
          path: workspace.entry,
          root: workspace.entry,
          line: 1,
          route: undefined,
          zoom: undefined,
          comparison: undefined,
        },
      });
    } else if (detail.data && (!checkRoot || rootDetail.data || missing(rootDetail.error))) {
      dispatch({ replace: true, to: { validate: undefined, root: missing(rootDetail.error) ? path : root } });
    }
  }, [
    current,
    workspace.entry,
    detail.data,
    detail.error,
    checkRoot,
    rootDetail.data,
    rootDetail.error,
    path,
    root,
  ]);
  const graph = useQuery(
    view !== 'Map' || !path || route
      ? null
      : architecture
        ? { type: 'architecture', dir }
        : { type: 'graph', path: root, depth },
  );
  const fullMap = useMemo(
    () => route ?? (graph.data && grouped && !architecture ? folderGraph(graph.data).graph : graph.data),
    [graph.data, architecture, grouped, route],
  );
  const anchor = grouped || architecture || route ? null : root;
  const filter = current.filter ?? unfiltered;
  const filtered = !!filter.path || !!filter.language || filter.direction !== 'both';
  const map = useMemo(() => fullMap && filterMap(fullMap, anchor, filter), [fullMap, anchor, filter]);
  const activeFolder =
    view === 'Map' && folder && map?.nodes.some((n) => n.path === folder && n.language === 'Folder')
      ? folder
      : undefined;
  const overlay = notebook || blocked || modal !== undefined || !!search;
  selected.current = { current, mode, auri: auri.visible ? auri.target : undefined };
  useEffect(() => {
    const sidebar = matchMedia('(min-width:930px)');
    const inspectPanel = matchMedia('(min-width:760px)');
    function resize() {
      showLeft(sidebar.matches);
      showRight(inspectPanel.matches);
    }
    sidebar.addEventListener('change', resize);
    inspectPanel.addEventListener('change', resize);
    return () => {
      sidebar.removeEventListener('change', resize);
      inspectPanel.removeEventListener('change', resize);
    };
  }, []);
  function toggleLeft() {
    if (window.innerWidth < 930 && document.activeElement?.closest('.explorer'))
      explorerToggle.current?.focus();
    if (window.innerWidth < 760) auri.hide();
    if (window.innerWidth < 760) showRight(false);
    showLeft((v) => !v);
  }
  const inspectorVisible = right && !auri.visible && !wide;
  const inspectorWasVisible = useRef(false);
  useLayoutEffect(() => {
    const opening = inspectorVisible && !inspectorWasVisible.current;
    inspectorWasVisible.current = inspectorVisible;
    if (!inspectorVisible || window.innerWidth >= 760) return;
    // Replacing the drawer during a reload can drop focus to the body.
    // Leave an explicit move to a header or footer control alone.
    if (!opening && document.activeElement !== document.body) return;
    const panel = content.current?.parentElement?.querySelector<HTMLElement>('.inspector');
    (panel?.querySelector('button') ?? panel)?.focus();
  }, [inspectorVisible, activeFolder, detail.data?.path]);
  function hideInspector() {
    if (window.innerWidth < 760 && document.activeElement?.closest('.inspector'))
      inspectorToggle.current?.focus();
    showRight(false);
  }
  function toggleRight() {
    if (auri.visible) {
      auri.hide();
      if (window.innerWidth < 760) showLeft(false);
      showRight(true);
      return;
    }
    if (window.innerWidth < 760) showLeft(false);
    showRight((v) => !v);
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => say(''), 2300);
    return () => clearTimeout(timer);
  }, [toast]);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      say('Copied to clipboard');
    } catch {
      say('Clipboard unavailable');
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (overlay || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      if (
        k === 'escape' &&
        auri.visible &&
        (auri.expanded ||
          window.innerWidth < 760 ||
          (e.target instanceof Element && e.target.closest('.auri-dock')))
      ) {
        auri.hide();
        return;
      }
      if (k === 'escape' && window.innerWidth < 930) {
        if (e.target instanceof Element && e.target.closest('.explorer')) explorerToggle.current?.focus();
        showLeft(false);
        if (window.innerWidth < 760) hideInspector();
      }
      if (e.altKey && (k === 'arrowleft' || k === 'arrowright')) {
        e.preventDefault();
        move(k === 'arrowleft' ? -1 : 1);
      } else if (e.ctrlKey || e.metaKey) {
        if (k === 'j' && path) {
          e.preventDefault();
          if (!e.repeat) auri.toggle();
        } else if (['k', 'p', 'o', 'b'].includes(k) || (e.shiftKey && k === 'f')) {
          e.preventDefault();
          if (k === 'o') choose();
          else if (k === 'b' && e.shiftKey && path) setNotebook(true);
          else if (k === 'b') toggleLeft();
          else find(k === 'f' ? { first: 'text' } : {});
        }
      } else if (
        !e.altKey &&
        !(
          e.target instanceof HTMLElement &&
          (e.target.isContentEditable ||
            e.target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'))
        )
      ) {
        if (k === '?') setModal('help');
        if (k === '/') {
          e.preventDefault();
          find({});
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [overlay, path, line, !!detail.data, selectedLine, auri.visible, auri.expanded, auri.target]);
  const [sourceJump, jumpToSource] = useReducer((n: number) => n + 1, 0);
  const go: Go = (file, next = view, at = 1, flowSymbol) => {
    if (next === 'Assist') {
      auri.open({ path: file, line: at, task: view === 'Impact' ? 'Improve' : undefined });
      return;
    }
    auri.browse();
    if (window.innerWidth < 930) showLeft(false);
    if (window.innerWidth < 760) showRight(false);
    if (next === 'Atlas') refocus();
    if (next === 'Source') {
      jumpToSource();
      // A repeated jump moves the editor without resetting the map scope
      // or adding an identical destination to Back history.
      if (view === next && path === file && line === at) return;
    }
    dispatch({
      to: {
        path: file,
        flowSymbol,
        comparison: undefined,
        zoom: next === 'Zoom' ? { file, dir: file.split('/').slice(0, -1).join('/'), line: at } : undefined,
        root: file,
        view: next === 'Review' || next === 'Profile' || (next === 'History' && !desktop) ? 'Source' : next,
        line: at,
        dir: undefined,
        grouped: false,
        route: undefined,
        filter: undefined,
        folder: undefined,
      },
    });
  };
  // An explicit cursor action or citation can target the already mounted file and line after
  // the user has changed the Flow tab or picked another symbol in Impact.
  const [citation, refocus] = useReducer((n: number) => n + 1, 0);
  const followLocation: Go = (file, next, at, flowSymbol) => {
    if (next === 'Flow') selectCallTree(workspaceSession(workspace));
    if (next === 'Flow' || (next === 'Impact' && at !== undefined)) refocus();
    go(file, next, at, flowSymbol);
  };
  function move(step: number) {
    dispatch({ move: step });
  }
  function drill(path: string) {
    if (window.innerWidth < 760) showRight(false);
    dispatch({
      to: {
        dir: path === '.' ? '' : path,
        view: 'Map',
        grouped: false,
        route: undefined,
        filter: undefined,
        folder: undefined,
      },
    });
  }
  function select(node: string) {
    if (map?.nodes.some((n) => n.path === node && n.language === 'Folder')) inspect(node);
    else {
      inspect(undefined);
      dispatch({ to: { path: node, line: 1, zoom: undefined, comparison: undefined } });
    }
    if (window.innerWidth < 930) showLeft(false);
    showRight(true);
  }
  function scope(value: string) {
    if (value === 'group') {
      dispatch({ to: { filter: undefined, grouped: true, folder: undefined } });
      return;
    }
    if (value === 'architecture') drill('');
    else
      dispatch({
        to: {
          folder: undefined,
          route: undefined,
          filter: undefined,
          grouped: false,
          root: value === 'all' ? null : path,
          depth: value === 'all' ? depth : Number(value),
          dir: undefined,
        },
      });
  }
  const summary = workspace.summary;
  return (
    <>
      {path && (
        <button className="skip-workspace" onClick={() => content.current?.focus()}>
          Skip to workspace
        </button>
      )}
      <header className="top">
        <div className="brand">
          <Logo />
          <span>Yggdrasil</span>
        </div>
        <button
          className="workspace"
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+O Meta+O"
          onClick={choose}
          title="Open workspace (Ctrl+O)"
        >
          <FolderOpen size={17} />
          <strong className="clip">{workspace.name}</strong>
          <ChevronDown size={15} />
        </button>
        <div className="commands">
          <button
            className="icon"
            title="Back (Alt+Left)"
            onClick={() => move(-1)}
            disabled={history.cursor === 0}
          >
            <ArrowLeft size={17} />
          </button>
          <button
            className="icon"
            title="Forward (Alt+Right)"
            onClick={() => move(1)}
            disabled={history.cursor === history.entries.length - 1}
          >
            <ArrowRight size={17} />
          </button>
          <button
            className="quick"
            aria-haspopup="dialog"
            aria-label="Search workspace"
            aria-keyshortcuts="Control+K Meta+K Control+P Meta+P"
            onClick={() => find({})}
            title="Search workspace"
          >
            <Search size={16} />
            <span className="clip">Search or describe code</span>
            <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
        </div>
        <div className="tools">
          <button className="icon" title="Refresh index" onClick={refresh}>
            <RefreshCw size={16} />
          </button>
          <button className="icon" title="Stack trace" onClick={() => find({ stack: true })}>
            <Terminal size={17} />
          </button>
          <i />
          <button
            ref={explorerToggle}
            className="icon"
            title="Toggle explorer"
            aria-pressed={left}
            onClick={toggleLeft}
          >
            <PanelLeft size={17} />
          </button>
          <button
            hidden={wide}
            className="icon"
            ref={inspectorToggle}
            title="Toggle inspector"
            aria-pressed={right && !auri.visible}
            onClick={toggleRight}
          >
            <PanelRight size={17} />
          </button>
          <button className="icon" title="Investigations" disabled={!path} onClick={() => setNotebook(true)}>
            <Bookmark size={16} />
          </button>
          <button className="icon" title="Help and shortcuts" onClick={() => setModal('help')}>
            <CircleHelp size={17} />
          </button>
          <i />
          <ThemePicker />
          <button
            className="auri-toggle"
            aria-label="Auri"
            title={auri.notice ? 'Auri · ' + auri.notice + ' changes to review' : 'Auri (Ctrl / ⌘ J)'}
            aria-keyshortcuts="Control+J Meta+J"
            aria-pressed={auri.visible}
            disabled={!path || (!auri.target && !auri.selection)}
            onClick={auri.toggle}
          >
            <AudioLines size={17} strokeWidth={2.3} />
            <span>Auri{auri.notice ? ' · ' + auri.notice : ''}</span>
          </button>
        </div>
      </header>
      <div className="work">
        {left && (
          <Explorer
            workspace={workspace}
            selected={path}
            go={go}
            stats={() => setModal('stats')}
            search={() => find({})}
          />
        )}
        {!path && !activityView ? (
          <div className="empty">
            <FolderOpen size={32} />
            No indexable files found.
            <button className="primary" onClick={choose}>
              Open workspace
            </button>
            {desktop && api().feed && (
              <button className="small" onClick={manageFeed}>
                Live agents
              </button>
            )}
          </div>
        ) : (
          <>
            <main
              ref={content}
              tabIndex={-1}
              aria-label={view + ' view'}
              onFocusCapture={() => {
                if (left && window.innerWidth < 930) showLeft(false);
                if (inspectorVisible && window.innerWidth < 760) showRight(false);
              }}
            >
              <span className="sr-only" role="status" aria-atomic="true">
                {view +
                  ' · ' +
                  (wide || view === 'Profile'
                    ? workspace.name
                    : path + (view === 'Source' && detail.data ? ' · line ' + selectedLine : ''))}
              </span>
              {path && (
                <Toolbar
                  desktop={desktop}
                  current={current}
                  map={map}
                  workspaceName={workspace.name}
                  filtered={filtered}
                  changeView={(view) => dispatch({ to: { view, folder: undefined } })}
                  setModal={setModal}
                  scope={scope}
                  drill={drill}
                />
              )}
              {(profileLoaded || view === 'Profile') && (
                <div hidden={view !== 'Profile'} className="profile-container">
                  <Suspense fallback={<Pending />}>
                    <Profile go={go} />
                  </Suspense>
                </div>
              )}
              {view !== 'Profile' && (
                <div className="stage">
                  {view === 'Map' ? (
                    map ? (
                      <DependencyMap
                        graph={map}
                        mode={mode}
                        onMode={setMode}
                        selected={activeFolder ?? (grouped ? folderOf(path) : path)}
                        onSelect={select}
                        onOpen={(p) =>
                          map.nodes.some((n) => n.path === p && n.language === 'Folder')
                            ? drill(p)
                            : go(p, 'Map')
                        }
                      />
                    ) : (
                      <Pending error={graph.error} />
                    )
                  ) : view === 'Atlas' ? (
                    <Suspense fallback={<Pending />}>
                      <Atlas
                        workspace={workspace}
                        path={path}
                        focusKey={citation}
                        mode={mode}
                        onMode={setMode}
                        feed={desktop && api().feed ? feed : undefined}
                        policy={policy}
                        go={followLocation}
                        onSelectFile={(file) => dispatch({ replace: true, to: { path: file, line: 1 } })}
                        onFallback={() => dispatch({ to: { view: 'Map' } })}
                      />
                    </Suspense>
                  ) : view === 'Overview' ? (
                    <Suspense fallback={<Pending />}>
                      <Overview
                        workspace={workspace}
                        go={go}
                        recorded={recorded}
                        ask={(file) => auri.open({ path: file, line: 1, task: 'Review' })}
                        openReview={openReview}
                        compare={compareReview}
                      />
                    </Suspense>
                  ) : view === 'Architecture' ? (
                    <Suspense fallback={<Pending />}>
                      <div className="review-hub">
                        <div ref={architectureSwitch} className="review-switch">
                          {architectureTabs.map((tab) => (
                            <button
                              key={tab}
                              aria-pressed={architectureTab === tab}
                              onClick={() => openArchitecture(tab)}
                            >
                              {tab}
                            </button>
                          ))}
                        </div>
                        {architectureTab === 'CSS parity' ? (
                          <CssParity
                            go={go}
                            filters={current.parityFilters}
                            change={(parityFilters) => dispatch({ replace: true, to: { parityFilters } })}
                          />
                        ) : architectureTab === 'Boundaries' ? (
                          <Boundaries policy={policy} setPolicy={setPolicy} go={go} />
                        ) : architectureTab === 'Refactoring simulator' ? (
                          <Simulator plan={plan} setPlan={setPlan} path={path} go={go} />
                        ) : (
                          <Systems
                            workspace={workspace}
                            go={go}
                            ask={(path, line, linked) => auri.open({ path, line, task: 'Debug', linked })}
                          />
                        )}
                      </div>
                    </Suspense>
                  ) : view === 'Review' ? (
                    <Suspense fallback={<Pending />}>
                      <div className="review-hub">
                        <div className="review-switch">
                          {Object.entries(reviewTabs)
                            .filter(([id]) => path || id === 'activity' || id === 'live')
                            .map(([id, name]) => (
                              <button key={id} aria-pressed={section === id} onClick={() => openReview(id)}>
                                {name}
                              </button>
                            ))}
                          {desktop && path && (
                            <button
                              title="Open CSS parity in Architecture"
                              onClick={() => openArchitecture('CSS parity')}
                            >
                              CSS parity <ArrowUpRight size={14} />
                            </button>
                          )}
                        </div>
                        {section === 'evolution' ? (
                          <Evolution workspace={workspace} go={go} compare={compareReview} />
                        ) : section === 'github' ? (
                          <GitHubReview
                            onAnalyze={(file, base, head) =>
                              auri.open({ path: file, line: 1, comparison: { base, head }, task: 'Review' })
                            }
                            workspace={workspace}
                            go={go}
                            compare={compareReview}
                            ask={(path, line, incident) => auri.open({ path, line, task: 'Debug', incident })}
                          />
                        ) : section === 'live' && api().feed ? (
                          <Live
                            id={workspace.id}
                            feed={feed}
                            focusStop={focusFeed ? () => requestFeedFocus(false) : undefined}
                            recorded={recorded}
                            go={go}
                            replay={(log) => {
                              stageReplay(workspace, log);
                              openReview('activity');
                            }}
                          />
                        ) : section === 'activity' ? (
                          <Activity
                            workspace={workspace}
                            go={go}
                            recorded={recorded}
                            onClearRecording={() => clearRecording(workspace)}
                          />
                        ) : section === 'timeline' ? (
                          <Timeline workspace={workspace} go={go} compare={compareReview} />
                        ) : (
                          <Review
                            desktop={desktop}
                            onInspect={(path, line) => auri.open({ path, line, task: 'Review' })}
                            initialRange={current.reviewRange}
                            onRangeChange={(reviewRange) => dispatch({ replace: true, to: { reviewRange } })}
                            go={go}
                            workspace={workspace}
                            onAnalyze={(file, base, head) =>
                              auri.open({ path: file, line: 1, comparison: { base, head }, task: 'Review' })
                            }
                          />
                        )}
                      </div>
                    </Suspense>
                  ) : view === 'Zoom' || view === 'Flow' ? (
                    detail.data || (view === 'Flow' && !detail.error) ? (
                      <Suspense fallback={<Pending />}>
                        {view === 'Zoom' && detail.data ? (
                          <SemanticMap
                            scope={current.zoom}
                            onScope={(zoom) =>
                              dispatch({
                                to: {
                                  zoom,
                                  ...(zoom.file
                                    ? {
                                        path: zoom.file,
                                        line: zoom.line ?? 1,
                                        root: zoom.file,
                                        dir: undefined,
                                        route: undefined,
                                        grouped: false,
                                        folder: undefined,
                                        filter: undefined,
                                      }
                                    : {}),
                                },
                              })
                            }
                            workspace={workspace}
                            detail={detail.data}
                            line={line}
                            mode={mode}
                            onMode={setMode}
                            go={followLocation}
                            lookup={(word: string) => find({ query: word })}
                          />
                        ) : (
                          <Flow
                            ask={(path, line, incident) => auri.open({ path, line, task: 'Debug', incident })}
                            workspace={workspace}
                            key={path + '\0' + citation}
                            detail={detail.data ?? { path }}
                            symbol={current.flowSymbol}
                            line={line}
                            go={go}
                          />
                        )}
                      </Suspense>
                    ) : (
                      <Pending error={detail.error} />
                    )
                  ) : view === 'Source' ? (
                    !detail.error ? (
                      <Suspense fallback={<Pending />}>
                        <Source
                          key={path}
                          jump={sourceJump}
                          detail={detail.data}
                          go={followLocation}
                          line={line}
                          lookup={(word) => find({ query: word })}
                        />
                      </Suspense>
                    ) : (
                      <Pending error={detail.error} />
                    )
                  ) : view === 'Impact' ? (
                    !detail.error ? (
                      <Impact
                        citation={citation}
                        line={selectedLine}
                        filters={current.impactFilters}
                        setFilters={(impactFilters) => dispatch({ to: { impactFilters }, replace: true })}
                        key={path}
                        workspace={workspace}
                        excludeTypes={!!current.excludeTypes}
                        setExcludeTypes={(excludeTypes) => dispatch({ to: { excludeTypes }, replace: true })}
                        detail={detail.data ?? { path }}
                        onMap={(g) =>
                          dispatch({
                            to: {
                              filter: undefined,
                              route: g,
                              path: g.nodes[0].path,
                              root: g.nodes[0].path,
                              view: 'Map',
                              dir: undefined,
                              folder: undefined,
                              grouped: false,
                              line: 1,
                            },
                          })
                        }
                        target={target?.from === path ? target.to : undefined}
                        choose={() => find({ target: true })}
                        go={go}
                      />
                    ) : (
                      <Pending error={detail.error} />
                    )
                  ) : (
                    <History key={path} path={path} go={go} copy={copy} />
                  )}
                </div>
              )}
            </main>
            {inspectorVisible &&
              (activeFolder && map ? (
                <FolderInfo
                  graph={map}
                  path={activeFolder}
                  drill={drill}
                  select={select}
                  close={() => inspect(undefined)}
                />
              ) : detail.data ? (
                <Inspector
                  key={path}
                  detail={detail.data}
                  view={view}
                  go={go}
                  copy={copy}
                  close={hideInspector}
                  focus={architecture || grouped || route ? null : root}
                />
              ) : (
                <aside className="inspector" tabIndex={-1}>
                  <Pending error={detail.error} />
                </aside>
              ))}
            {path && auri.target && (
              <AuriDock
                state={auri}
                workspace={workspace}
                go={followLocation}
                refresh={refresh}
                stackText={stackText}
              />
            )}
          </>
        )}
      </div>
      <footer className="status">
        <button onClick={() => setModal('stats')} title="Workspace details">
          <i /> Indexed
        </button>
        <span>
          {number(summary.files)} {summary.files === 1 ? 'file' : 'files'}
        </span>
        <span>
          {number(summary.symbols)} {summary.symbols === 1 ? 'symbol' : 'symbols'}
        </span>
        <span>
          {number(summary.edges)} {summary.edges === 1 ? 'link' : 'links'}
        </span>
        {!!summary.warnings?.length && (
          <button className="warning" onClick={() => setModal('stats')}>
            Scan warnings
          </button>
        )}
        {desktop && workspace.id !== 'demo' && api().monitor && <WatchControl id={workspace.id} />}
        {desktop && workspace.id !== 'demo' && api().telemetry && <TraceIndicator id={workspace.id} />}
        {desktop && api().feed && <FeedIndicator id={workspace.id} feed={feed} open={manageFeed} />}
        <span className="storage">
          {desktop ? <HardDrive size={13} /> : <Database size={13} />}
          {desktop ? 'Local index' : 'In memory'}
        </span>
        <button onClick={pick}>
          <FolderOpen size={13} />
          Open folder
        </button>
      </footer>
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
      {search && (
        <Finder
          initial={search}
          stackText={stackText}
          saveStack={saveStack}
          ask={(hit) => {
            find(undefined);
            auri.open({ path: hit.path, line: hit.line ?? 1, task: 'Debug' });
          }}
          close={() => find(undefined)}
          choose={(hit) => {
            if (search.target) setTarget({ from: path, to: hit.path });
            else go(hit.path, 'Source', hit.line);
            find(undefined);
          }}
        />
      )}
      {notebook && (
        <Suspense fallback={<Pending />}>
          <Notebook
            workspace={workspace}
            current={current}
            mode={mode}
            go={go}
            restore={(location, nextMode) => {
              setMode(nextMode);
              dispatch({
                to: {
                  comparison: undefined,
                  reviewRange: undefined,
                  timeline: undefined,
                  github: undefined,
                  evolution: undefined,
                  activity: undefined,
                  live: undefined,
                  simulation: undefined,
                  boundaries: undefined,
                  cssParity: undefined,
                  parityFilters: undefined,
                  zoom: undefined,
                  route: undefined,
                  filter: undefined,
                  folder: undefined,
                  dir: undefined,
                  grouped: false,
                  excludeTypes: false,
                  ...location,
                },
              });
            }}
            close={() => setNotebook(false)}
            desktop={desktop}
          />
        </Suspense>
      )}
      {modal === 'filters' && fullMap && (
        <MapFilter
          graph={fullMap}
          root={anchor}
          value={filter}
          close={() => setModal(undefined)}
          save={(next) => {
            setModal(undefined);
            const { nodes } = filterMap(fullMap, anchor, next);
            const keepFolder =
              folder && nodes.some((node) => node.path === folder && node.language === 'Folder');
            const keepFile = nodes.some((node) => node.path === path && node.language !== 'Folder');
            const replacement = keepFolder || keepFile ? undefined : nodes[0];
            dispatch({
              to: {
                filter: next,
                folder: keepFolder
                  ? folder
                  : replacement?.language === 'Folder'
                    ? replacement.path
                    : undefined,
                ...(replacement && replacement.language !== 'Folder'
                  ? { path: replacement.path, line: 1, zoom: undefined, comparison: undefined }
                  : {}),
              },
            });
          }}
        />
      )}
      {modal && modal !== 'filters' && (
        <InfoDialog modal={modal} map={map} workspace={workspace} go={go} close={() => setModal(undefined)} />
      )}
    </>
  );
}
