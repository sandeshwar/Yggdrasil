import { Reach } from './Impact';
import { useContext, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  File,
  Folder,
  Search,
  FolderOpen,
  Trash2,
  Bookmark,
  HardDrive,
} from 'lucide-react';
import type { FleetAction, FleetBridge, FleetHit, FleetResponse } from '../../shared/fleet';
import type { RepoInfo } from '../../shared/repositories';
import { PAGE_SIZE, type SearchMode } from '../../shared/platform';
import { IndexRevision, message, number, Pending } from '../ui';
import { Evidence, type SystemsProps } from './Evidence';

type Props = SystemsProps & { bridge: FleetBridge; repos: RepoInfo[] };
type Request = Extract<FleetAction, { kind: 'browse' | 'find' }>;
type Saved = Pick<Props, 'bridge' | 'repos'> & {
  id: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  update: (items: RepoInfo[]) => void;
};

export function SavedLinks({ bridge, repos, id, busy, setBusy, update }: Saved) {
  const [bytes, setBytes] = useState(0);
  const [count, setCount] = useState(0);
  const [loading, load] = useState(true);
  const [error, warn] = useState('');
  const [notice, tell] = useState('');
  useEffect(() => {
    let active = true;
    bridge
      .request({ kind: 'saved', workspace: id })
      .then(
        (out) => {
          if (active && out.kind === 'links') {
            setCount(out.saved);
            warn(out.warning ?? '');
            setBytes(out.cachedBytes ?? 0);
          }
        },
        (e) => {
          if (active) warn(message(e));
        },
      )
      .finally(() => {
        if (active) load(false);
      });
    return () => {
      active = false;
    };
  }, [bridge, id]);
  async function change(kind: 'save' | 'restore' | 'restoreCached' | 'forget' | 'clearCache') {
    setBusy(true);
    tell('');
    try {
      const out = await bridge.request({ kind, workspace: id });
      if (out.kind === 'links' && !out.cancelled) {
        setCount(out.saved);
        warn(out.warning ?? '');
        setBytes(out.cachedBytes ?? 0);
        if (kind === 'restore' || kind === 'restoreCached') update(out.repos);
        tell(
          kind === 'clearCache'
            ? 'Linked indexes cleared.'
            : kind === 'restoreCached'
              ? 'Reopened with disk caching.'
              : kind === 'save'
                ? 'Saved folder paths locally.'
                : kind === 'restore'
                  ? 'Reopened saved repositories.'
                  : 'Saved paths removed.',
        );
      }
    } catch (e) {
      warn(message(e));
    } finally {
      setBusy(false);
    }
  }
  if (loading) return null;
  return (
    <>
      <div className="sys-bar fleet-saved">
        {repos.length === 1 && <span>Link up to three more local folders.</span>}
        {repos.length > 1 && (
          <button className="small" disabled={busy} onClick={() => change('save')}>
            <Bookmark size={14} />
            {count ? 'Replace saved links' : 'Save linked folders'}
          </button>
        )}
        {count > 0 && repos.length === 1 && (
          <button className="small" disabled={busy} onClick={() => change('restore')}>
            <FolderOpen size={14} /> Reopen {count} saved {count === 1 ? 'link' : 'links'}
          </button>
        )}
        {count > 0 && repos.length === 1 && (
          <button className="small" disabled={busy} onClick={() => change('restoreCached')}>
            <HardDrive size={14} /> Reopen with disk cache
          </button>
        )}
        {bytes > 0 && (
          <button
            className="small"
            disabled={busy || repos.some((r) => r.reused !== undefined)}
            onClick={() => change('clearCache')}
            title="Unlink cached repositories before clearing their indexes."
          >
            <Trash2 size={14} /> Clear linked indexes ({(bytes / 1048576).toFixed(1)} MiB)
          </button>
        )}
        {(count > 0 || error) && (
          <button className="small" disabled={busy} onClick={() => change('forget')}>
            <Trash2 size={14} />
            Forget saved links
          </button>
        )}
        {notice && <span role="status">{notice}</span>}
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
    </>
  );
}

function useRequest(bridge: FleetBridge, workspace: Props['workspace'], request: Request) {
  const revision = useContext(IndexRevision);
  const [response, set] = useState<{
    revision: typeof revision;
    key: Request;
    data?: FleetResponse;
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    bridge.request({ ...request, workspace: workspace.id }).then(
      (data) => {
        if (active) set({ revision, key: request, data });
      },
      (error) => {
        if (active) set({ revision, key: request, error: message(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, workspace, request, revision]);
  return response?.key === request && response.revision === revision ? response : undefined;
}

function parent(dir: string) {
  return dir.split('/').slice(0, -1).join('/');
}

export function Repositories(props: Props) {
  const { bridge, workspace, repos } = props;
  const [mode, setMode] = useState<SearchMode>('symbols');
  const [input, edit] = useState('');
  const [request, set] = useState<Request>({ kind: 'browse', alias: 'r0', dir: '', offset: 0 });
  const [filter, scope] = useState('');
  const [selection, select] = useState<FleetHit>();
  const response = useRequest(bridge, workspace, request);
  const data = response?.data;
  function browse(alias: string, dir = '', offset = 0) {
    set({ kind: 'browse', alias, dir, offset });
    scope('');
    select(undefined);
    edit('');
  }
  // Another panel may unlink a checkout without remounting this search.
  const available = (alias: string) => repos.some((repo) => repo.alias === alias);
  const validFilter = filter && available(filter) ? filter : '';
  const missingFolder = request.kind === 'browse' && request.alias !== 'r0' && !available(request.alias);
  const missingSelection = !!selection && !available(selection.repo);
  useEffect(() => {
    if (filter !== validFilter) scope('');
    if (missingSelection) select(undefined);
    if (missingFolder) set({ kind: 'browse', alias: 'r0', dir: '', offset: 0 });
  }, [filter, validFilter, missingSelection, missingFolder]);
  const matches =
    data?.kind === 'matches'
      ? data.hits.filter((hit) => available(hit.repo) && (!validFilter || hit.repo === validFilter))
      : [];
  const active =
    request.kind === 'browse'
      ? missingSelection
        ? undefined
        : selection
      : (matches.find(
          (hit) =>
            hit.path === selection?.path &&
            hit.line === selection?.line &&
            hit.repo === selection?.repo &&
            hit.label === selection?.label,
        ) ?? matches[0]);
  const valid = mode === 'text' ? [...input.trim()].length >= 3 : !!input.trim();
  return (
    <section aria-label="Explore repositories">
      <form
        className="sys-bar sys-filter"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          set({ kind: 'find', mode, query: input.trim() });
          scope('');
          select(undefined);
        }}
      >
        <select aria-label="Search by" value={mode} onChange={(e) => setMode(e.target.value as SearchMode)}>
          <option value="symbols">Symbols</option>
          <option value="files">Files</option>
          <option value="text">Source text</option>
        </select>
        <label className="sys-search">
          <Search size={14} aria-hidden />
          <input
            type="search"
            maxLength={256}
            aria-label="Search all repositories"
            placeholder={mode === 'text' ? 'At least three characters' : 'Search all repositories'}
            value={input}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        <button className="small" disabled={!valid || !response}>
          Search
        </button>
      </form>
      <div className="fleet-layout">
        <nav aria-label="Open repositories" className="fleet-index">
          {repos.map((r) => (
            <button
              key={r.alias}
              aria-pressed={request.kind === 'browse' && request.alias === r.alias}
              title={'Browse ' + r.name}
              onClick={() => browse(r.alias)}
            >
              <span>{r.alias}</span>
              <strong className="clip">{r.name}</strong>
              <small className="clip">
                {number(r.files)} {r.files === 1 ? 'file' : 'files'}
                {r.packageName ? ' · ' + r.packageName : ''}
              </small>
              {r.reused !== undefined && <small>Disk cache · {number(r.reused)} reused</small>}
            </button>
          ))}
        </nav>
        <section className="fleet-results">
          {!data ? (
            <Pending error={response?.error} />
          ) : request.kind === 'browse' && data.kind === 'entries' ? (
            <>
              <header className="sys-bar">
                <button
                  className="icon"
                  aria-label="Parent folder"
                  disabled={!request.dir}
                  onClick={() => browse(request.alias, parent(request.dir))}
                >
                  <ArrowLeft size={15} />
                </button>
                <code className="wrap">
                  {request.alias} / {request.dir || 'Root'}
                </code>
              </header>
              <div className="scroll">
                {data.entries.map((entry) => (
                  <button
                    key={entry.path}
                    className="fleet-item"
                    title={entry.path}
                    aria-pressed={entry.path === active?.path}
                    onClick={() =>
                      entry.directory
                        ? browse(request.alias, entry.path)
                        : select({
                            repo: request.alias,
                            path: entry.path,
                            line: 1,
                            label: entry.path,
                            kind: entry.language,
                          })
                    }
                  >
                    {entry.directory ? <Folder size={14} /> : <File size={14} />}
                    <span className="clip">{entry.path.split('/').pop()}</span>
                    <small>{entry.language}</small>
                  </button>
                ))}
                {!data.entries.length && <p className="sys-legend">No more indexed files here.</p>}
              </div>
              {(request.offset > 0 || data.entries.length === PAGE_SIZE) && (
                <footer className="sys-bar">
                  <button
                    className="icon"
                    aria-label="Previous entries"
                    disabled={!request.offset}
                    onClick={() => browse(request.alias, request.dir, request.offset - PAGE_SIZE)}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  Page {request.offset / PAGE_SIZE + 1}
                  <button
                    className="icon"
                    aria-label="Next entries"
                    disabled={data.entries.length < PAGE_SIZE}
                    onClick={() => browse(request.alias, request.dir, request.offset + PAGE_SIZE)}
                  >
                    <ChevronRight size={14} />
                  </button>
                </footer>
              )}
            </>
          ) : request.kind === 'find' && data.kind === 'matches' ? (
            <>
              <header className="sys-bar">
                <select
                  aria-label="Filter repository results"
                  value={validFilter}
                  onChange={(e) => {
                    scope(e.target.value);
                    select(undefined);
                  }}
                >
                  <option value="">All repositories</option>
                  {repos.map((r) => (
                    <option key={r.alias} value={r.alias}>
                      {r.alias} · {r.name}
                    </option>
                  ))}
                </select>
                <span role="status">
                  {number(matches.length)} {matches.length === 1 ? 'match' : 'matches'}
                </span>
              </header>
              <p className="sys-legend wrap">
                {request.mode} · {request.query}
              </p>
              {data.partial.length > 0 && (
                <p className="warning">
                  Result limit reached in {data.partial.join(', ')}. Narrow the search.
                </p>
              )}
              <div className="scroll">
                {matches.map((hit, i) => (
                  <button
                    key={i}
                    className="fleet-match"
                    aria-pressed={active === hit}
                    title={hit.label}
                    onClick={() => select(hit)}
                  >
                    <strong className="clip">{hit.label}</strong>
                    <small className="clip">
                      {hit.repo} / {hit.path} · L{hit.line}
                    </small>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </section>
        <div className="fleet-code">
          {active ? (
            repos.length > 1 ? (
              <Reach {...props} key={JSON.stringify(active)} point={active} />
            ) : (
              <Evidence {...props} linked point={active} />
            )
          ) : (
            <p className="sys-legend">
              Select a file to read its indexed source. Linked folders are read only in this view.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
