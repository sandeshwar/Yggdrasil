import { useState, useEffect, useMemo, useReducer, Suspense, lazy } from 'react';
import {
  ArrowLeft,
  ArrowRight,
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
} from 'lucide-react';
import type { Workspace } from '../shared/platform';
import { Logo, number, Pending, useQuery, type Go } from './ui';
import { ThemePicker } from './Appearance';
import { Explorer } from './Explorer';
import { FolderInfo, InfoDialog } from './Panels';
import { Toolbar } from './Toolbar';
import { Finder, type SearchState } from './Search';
import { History, Impact, Inspector } from './Insights';
import DependencyMap from './map/DependencyMap';
import { folderOf, folderGraph } from './map/folders';
import { initial, navigate, type Location } from './navigation';
import { MapFilter } from './MapFilter';
import { filterMap, unfiltered } from './map/filters';
const Profile = lazy(() => import('./profile/Profile'));
const Source = lazy(() => import('./Source'));
export type Snapshot = { current: Location; mode: '2d' | '3d' };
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
  const [history, dispatch] = useReducer(navigate, start, (s) =>
    s ? { entries: [s.current], cursor: 0 } : initial(workspace.entry || ''),
  );
  const current = history.entries[history.cursor];
  const { path, view, line, root, depth, dir, grouped = false, folder, route } = current;
  const [mode, setMode] = useState<'2d' | '3d'>(start?.mode ?? '2d');
  const [profileLoaded, loadProfile] = useState(view === 'Profile');
  useEffect(() => {
    if (view === 'Profile') loadProfile(true);
  }, [view]);
  const [left, showLeft] = useState(window.innerWidth >= 930);
  const [right, showRight] = useState(window.innerWidth >= 760);
  const [modal, setModal] = useState<'help' | 'stats' | 'export' | 'filters'>();
  const [search, find] = useState<SearchState>();
  const [stackText, saveStack] = useState('');
  const [target, setTarget] = useState<{ from: string; to: string }>();
  const [toast, say] = useState('');
  function inspect(folder?: string) {
    dispatch({ to: { folder }, replace: true });
  }
  const architecture = dir !== undefined;
  const detail = useQuery(path ? { type: 'detail', path } : null);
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
  const overlay = blocked || modal !== undefined || !!search;
  selected.current = { current, mode };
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
    if (window.innerWidth < 760) showRight(false);
    showLeft((v) => !v);
  }
  function toggleRight() {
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
      if (overlay) return;
      const k = e.key.toLowerCase();
      if (k === 'escape' && window.innerWidth < 930) {
        showLeft(false);
        if (window.innerWidth < 760) showRight(false);
      }
      if (e.altKey && (k === 'arrowleft' || k === 'arrowright')) {
        e.preventDefault();
        move(k === 'arrowleft' ? -1 : 1);
      } else if (e.ctrlKey || e.metaKey) {
        if (['k', 'p', 'o', 'b'].includes(k) || (e.shiftKey && k === 'f')) {
          e.preventDefault();
          if (k === 'o') choose();
          else if (k === 'b') toggleLeft();
          else find({ mode: k === 'f' ? 'text' : 'files' });
        }
      } else if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        if (k === '?') setModal('help');
        if (k === '/') {
          e.preventDefault();
          find({ mode: 'files' });
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [overlay]);
  const go: Go = (file, next = view, at = 1) => {
    dispatch({
      to: {
        path: file,
        root: file,
        view: next === 'Profile' || (next === 'History' && !desktop) ? 'Source' : next,
        line: at,
        dir: undefined,
        grouped: false,
        route: undefined,
        filter: undefined,
        folder: undefined,
      },
    });
    if (window.innerWidth < 930) showLeft(false);
    if (window.innerWidth < 760) showRight(false);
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
      dispatch({ to: { path: node, line: 1 } });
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
      <header className="top">
        <div className="brand">
          <Logo />
          <span>Yggdrasil</span>
        </div>
        <button className="workspace" onClick={choose} title="Open workspace (Ctrl+O)">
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
          <button className="quick" onClick={() => find({ mode: 'files' })} title="Search workspace">
            <Search size={16} />
            <span className="clip">Search files, symbols, text</span>
            <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
        </div>
        <div className="tools">
          <button className="icon" title="Refresh index" onClick={refresh}>
            <RefreshCw size={16} />
          </button>
          <button className="icon" title="Stack trace" onClick={() => find({ mode: 'stack' })}>
            <Terminal size={17} />
          </button>
          <i />
          <button className="icon" title="Toggle explorer" aria-pressed={left} onClick={toggleLeft}>
            <PanelLeft size={17} />
          </button>
          <button className="icon" title="Toggle inspector" aria-pressed={right} onClick={toggleRight}>
            <PanelRight size={17} />
          </button>
          <button className="icon" title="Help and shortcuts" onClick={() => setModal('help')}>
            <CircleHelp size={17} />
          </button>
          <i />
          <ThemePicker />
        </div>
      </header>
      <div className="work">
        {left && (
          <Explorer
            workspace={workspace}
            selected={path}
            go={go}
            stats={() => setModal('stats')}
            search={() => find({ mode: 'files' })}
          />
        )}
        {!path ? (
          <div className="empty">
            <FolderOpen size={32} />
            No indexable files found.
            <button className="primary" onClick={choose}>
              Open workspace
            </button>
          </div>
        ) : (
          <>
            <main>
              <Toolbar
                current={current}
                map={map}
                workspaceName={workspace.name}
                filtered={filtered}
                changeView={(view) => dispatch({ to: { view, folder: undefined } })}
                setModal={setModal}
                scope={scope}
                drill={drill}
              />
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
                  ) : view === 'Source' ? (
                    detail.data ? (
                      <Suspense fallback={<Pending />}>
                        <Source
                          detail={detail.data}
                          go={go}
                          line={line}
                          lookup={(word) => find({ mode: 'symbols', query: word })}
                        />
                      </Suspense>
                    ) : (
                      <Pending error={detail.error} />
                    )
                  ) : view === 'Impact' ? (
                    detail.data ? (
                      <Impact
                        key={path}
                        workspace={workspace}
                        excludeTypes={!!current.excludeTypes}
                        setExcludeTypes={(excludeTypes) => dispatch({ to: { excludeTypes }, replace: true })}
                        detail={detail.data}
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
                        choose={() => find({ mode: 'files', target: true })}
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
            {right &&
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
                  close={() => showRight(false)}
                  focus={architecture || grouped || route ? null : root}
                />
              ) : (
                <aside className="inspector">
                  <Pending error={detail.error} />
                </aside>
              ))}
          </>
        )}
      </div>
      <footer className="status">
        <button onClick={() => setModal('stats')} title="Workspace details">
          <i /> Indexed
        </button>
        <span>{number(summary.files)} files</span>
        <span>{number(summary.symbols)} symbols</span>
        <span>{number(summary.edges)} links</span>
        {!!summary.warnings?.length && (
          <button className="warning" onClick={() => setModal('stats')}>
            Scan warnings
          </button>
        )}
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
          close={() => find(undefined)}
          choose={(hit) => {
            if (search.target) setTarget({ from: path, to: hit.path });
            else go(hit.path, 'Source', hit.line);
            find(undefined);
          }}
        />
      )}
      {modal === 'filters' && fullMap && (
        <MapFilter
          graph={fullMap}
          root={anchor}
          value={filter}
          close={() => setModal(undefined)}
          save={(next) => {
            setModal(undefined);
            const first = filterMap(fullMap, anchor, next).nodes[0];
            dispatch({
              to: {
                filter: next,
                folder: undefined,
                ...(first && first.language !== 'Folder' ? { path: first.path, line: 1 } : {}),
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
