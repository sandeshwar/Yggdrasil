import { useRef, useEffect } from 'react';
import {
  PanelsTopLeft,
  ListFilter,
  Mountain,
  Scan,
  Workflow,
  GitPullRequest,
  Activity,
  CodeXml,
  Download,
  FolderUp,
  FolderTree,
  History as Time,
  Network,
  GitFork,
  Route,
  FileCode2,
  Ellipsis,
} from 'lucide-react';
import type { Graph } from '../shared/platform';
import type { Location } from './navigation';
import { type View } from './ui';
const tabs = { Map: Network, Source: CodeXml, Impact: Route, Review: GitPullRequest };
// Useful now and then. The one in use sits next to the main tabs.
const others = {
  Overview: PanelsTopLeft,
  Zoom: Scan,
  Atlas: Mountain,
  Flow: Workflow,
  Architecture: FolderTree,
  History: Time,
  Profile: Activity,
};
const icons = { ...tabs, ...others };
type Tab = keyof typeof icons;
const desktopOnly = new Set<Tab>(['Overview', 'Review', 'History']);

export function Toolbar({
  desktop,
  current,
  map,
  workspaceName,
  filtered,
  changeView,
  setModal,
  scope,
  drill,
}: {
  desktop: boolean;
  current: Location;
  map?: Graph;
  workspaceName: string;
  filtered: boolean;
  changeView: (view: View) => void;
  setModal: (kind: 'filters' | 'export') => void;
  scope: (value: string) => void;
  drill: (dir: string) => void;
}) {
  const { view, path, root, depth, dir, route, grouped } = current;
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current
      ?.querySelector('button[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view]);
  const architecture = dir !== undefined;
  const more = useRef<HTMLDetailsElement>(null);
  const shown = (names: object) =>
    (Object.keys(names) as Tab[]).filter((v) => desktop || !desktopOnly.has(v));
  function tab(v: Tab) {
    const Icon = icons[v];
    return (
      <button
        key={v}
        aria-pressed={v === view}
        onClick={() => {
          if (more.current) more.current.open = false;
          changeView(v);
        }}
      >
        <Icon size={16} />
        {v}
      </button>
    );
  }
  return (
    <>
      <nav ref={nav} aria-label="Workspace views" className="tabs">
        {shown(tabs).map(tab)}
        {shown(others)
          .filter((v) => v === view)
          .map(tab)}
        <details
          ref={more}
          className="more-views"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }}
        >
          <summary>
            <Ellipsis size={16} />
            More
          </summary>
          <div>
            {shown(others)
              .filter((v) => v !== view)
              .map(tab)}
          </div>
        </details>
        {view === 'Map' && (
          <button className="export" title="Export graph" disabled={!map} onClick={() => setModal('export')}>
            <Download size={15} />
            <span>Export</span>
          </button>
        )}
      </nav>
      {view !== 'Overview' &&
        view !== 'Zoom' &&
        view !== 'Atlas' &&
        view !== 'Review' &&
        view !== 'Architecture' && (
          <div className="crumbs">
            {view === 'Profile' ? (
              <>
                <Activity size={16} />
                <b>CPU profile</b>
              </>
            ) : view === 'Map' && route ? (
              <>
                <Route size={16} />
                <b className="clip" title={route.nodes.map((n) => n.path).join(' → ')}>
                  {route.nodes[0].path} → {route.nodes[route.nodes.length - 1].path}
                  {current.excludeTypes && ' · type-only links excluded'}
                </b>
              </>
            ) : view === 'Map' && architecture ? (
              <>
                <FolderTree size={16} />
                <button
                  className="icon"
                  title="Parent folder"
                  disabled={!dir}
                  onClick={() => drill(dir.split('/').slice(0, -1).join('/'))}
                >
                  <FolderUp size={16} />
                </button>
                <b className="clip">{dir || workspaceName}</b>
              </>
            ) : view === 'Map' && !root ? (
              <>
                <GitFork size={16} />
                <b>Workspace</b>
              </>
            ) : (
              <>
                <FileCode2 size={15} />
                <div className="clip" title={view === 'Map' ? root! : path}>
                  {(view === 'Map' ? root! : path).split('/').map((part, i, a) => (
                    <span key={i}>
                      {i !== 0 && <span className="slash">/</span>}
                      {i === a.length - 1 ? <b>{part}</b> : part}
                    </span>
                  ))}
                </div>
              </>
            )}
            {view === 'Map' && (
              <>
                <small title={map?.truncated ? 'Showing a limited subset of the graph' : undefined}>
                  {map &&
                    (map.truncated ? 'Partial · ' : '') +
                      map.nodes.length +
                      ' nodes · ' +
                      map.edges.length +
                      ' links'}
                </small>
                {!route && (
                  <button
                    className="icon filter-button"
                    title="Filter map"
                    aria-pressed={filtered}
                    disabled={!map}
                    onClick={() => setModal('filters')}
                  >
                    <ListFilter size={16} />
                  </button>
                )}
                <select
                  aria-label="Map scope"
                  value={
                    route
                      ? 'path'
                      : architecture
                        ? 'architecture'
                        : grouped
                          ? 'group'
                          : root === null
                            ? 'all'
                            : String(depth)
                  }
                  onChange={(e) => scope(e.target.value)}
                >
                  <option value="1">1 hop</option>
                  <option value="2">2 hops</option>
                  <option value="3">3 hops</option>
                  <option value="4">4 hops</option>
                  <option value="all">Workspace</option>
                  {route && <option value="path">Import path</option>}
                  {!route && !architecture && <option value="group">Group by folder</option>}
                  <option value="architecture">Architecture</option>
                </select>
              </>
            )}
          </div>
        )}
    </>
  );
}
