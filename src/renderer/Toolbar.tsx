import { useRef, useEffect } from 'react';
import {
  PanelsTopLeft,
  ListFilter,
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
} from 'lucide-react';
import type { Graph } from '../shared/platform';
import type { Location } from './navigation';
import { type View } from './ui';
const tabs = {
  Map: Network,
  Overview: PanelsTopLeft,
  Zoom: Scan,
  Source: CodeXml,
  Flow: Workflow,
  Impact: Route,
  Architecture: FolderTree,
  Review: GitPullRequest,
  History: Time,
  Profile: Activity,
};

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
  return (
    <>
      {' '}
      <nav ref={nav} aria-label="Workspace views" className="tabs">
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((v) => {
          if (!desktop && (v === 'Overview' || v === 'Review' || v === 'History')) return null;
          const Icon = tabs[v];
          return (
            <button key={v} aria-pressed={v === view} onClick={() => changeView(v)}>
              <Icon size={16} />
              {v}
            </button>
          );
        })}
        {view === 'Map' && (
          <button className="export" title="Export graph" disabled={!map} onClick={() => setModal('export')}>
            <Download size={15} />
            <span>Export</span>
          </button>
        )}
      </nav>
      {view !== 'Overview' && view !== 'Zoom' && view !== 'Review' && view !== 'Architecture' && (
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
