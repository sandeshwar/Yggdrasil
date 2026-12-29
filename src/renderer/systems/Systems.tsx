import { Catalog } from './Catalog';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Archive,
  Download,
  Boxes,
  FolderPlus,
  Route,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Evidence, type SystemsProps as Props } from './Evidence';
import { Repositories, SavedLinks } from './Repositories';
import { Requests } from './Requests';
import './fleet.css';
import type { RepoInfo } from '../../shared/repositories';
import type { SystemLink, SystemNode, SystemsResult } from '../../shared/systems';
import { api, download, IndexRevision, message, number, Pending, useQuery } from '../ui';
import { Diagram, SymbolIcon, caption, roles, group, location } from './Diagram';
import { Connections } from './Connections';
import './systems.css';

type Section = 'catalog' | 'contracts' | 'repositories' | 'requests';
const pages = new WeakMap<object, Section>();
type Site = { id: number; line: number };
const perPage = 32;
function quantity(count: number, label: string) {
  return number(count) + ' ' + label + (count === 1 ? '' : 's');
}

export function Systems(props: Props) {
  const id = props.workspace.id;
  const lab = id === 'demo' ? undefined : api().lab;
  const fleet = lab ? api().fleet : undefined;
  const [page, open] = useState<Section>(() => pages.get(props.workspace) ?? 'contracts');
  function choose(next: Section) {
    pages.set(props.workspace, next);
    open(next);
  }
  useEffect(() => {
    pages.set(props.workspace, page);
  }, [props.workspace, page]);
  const [input, edit] = useState('');
  const [dir, setDir] = useState('');
  const [epoch, refresh] = useState(0);
  const revision = useContext(IndexRevision);
  const [linkedRevision, updateLinks] = useState(0);
  useEffect(() => {
    if (!lab) return;
    return api().monitor?.subscribe((status) => {
      if (status.id === id && status.linked) updateLinks((revision) => revision + 1);
    });
  }, [lab, id]);
  const [repos, list] = useState<RepoInfo[]>([]);
  const [linked, include] = useState(false);
  const [notice, warn] = useState('');
  const [loading, busy] = useState(false);
  const [confirm, request] = useState('');
  // A membership action returns the new list itself. Retire older reads
  // without requesting a second list after a local link or unlink.
  const membership = useRef(0);
  useEffect(() => {
    const read = ++membership.current;
    lab?.list(id).then(
      (items) => {
        if (read !== membership.current) return;
        list(items);
        if (items.length < 2) include(false);
        request((alias) => (items.some((item) => item.alias === alias) ? alias : ''));
      },
      (error) => {
        if (read === membership.current) warn(message(error));
      },
    );
    return () => {
      membership.current++;
    };
  }, [id, lab, props.workspace, linkedRevision]);
  function update(updated: RepoInfo[]) {
    membership.current++;
    list(updated);
    include(updated.length > 1);
    refresh((n) => n + 1);
    request('');
  }
  async function manage(alias?: string) {
    if (!lab || loading) return;
    busy(true);
    warn('');
    try {
      const updated = await (alias ? lab.unlink(id, alias) : lab.link(id));
      update(updated);
    } catch (error) {
      warn(message(error));
    } finally {
      busy(false);
    }
  }
  return (
    <section className="systems scroll" aria-label="Systems">
      <div className="sys-inner">
        <div className="sys-bar fleet-nav">
          <div role="group" aria-label="Systems views">
            <button aria-pressed={page === 'contracts'} onClick={() => choose('contracts')}>
              <Boxes size={15} /> Contracts
            </button>
            {fleet && (
              <button aria-pressed={page === 'repositories'} onClick={() => choose('repositories')}>
                <Search size={15} /> Repositories
              </button>
            )}
            {fleet && api().catalog && (
              <button aria-pressed={page === 'catalog'} onClick={() => choose('catalog')}>
                <Archive size={15} /> Catalog
              </button>
            )}
            <button aria-pressed={page === 'requests'} onClick={() => choose('requests')}>
              <Route size={15} /> Requests
            </button>
          </div>
          {lab && (
            <button
              className="small"
              aria-label="Link repository to systems"
              disabled={loading || repos.length >= 4}
              onClick={() => manage()}
            >
              <FolderPlus size={15} /> {loading ? 'Updating…' : 'Link repository'}
            </button>
          )}
        </div>
        {page === 'repositories' && fleet && (
          <SavedLinks bridge={fleet} busy={loading} setBusy={busy} repos={repos} id={id} update={update} />
        )}
        {page === 'contracts' && (
          <form
            className="sys-bar"
            onSubmit={(e) => {
              e.preventDefault();
              setDir(input.trim().replace(/\/+$/, ''));
              refresh((n) => n + 1);
            }}
          >
            <label className="sys-folder">
              Folder
              <input
                aria-label="Systems folder"
                value={input}
                onChange={(e) => edit(e.target.value)}
                maxLength={4096}
                placeholder="Entire workspace"
              />
            </label>
            <button className="small" disabled={loading}>
              Scan folder
            </button>
            {repos.length > 1 && (
              <label>
                <input
                  type="checkbox"
                  disabled={loading}
                  checked={linked}
                  onChange={(e) => include(e.target.checked)}
                />{' '}
                Include linked repositories
              </label>
            )}
          </form>
        )}
        {notice && (
          <p role="alert" className="wrap warning">
            {notice}
          </p>
        )}
        {repos.length > 1 && (
          <details className="sys-repos">
            <summary>
              {repos.length} repositories ·{' '}
              {page !== 'contracts'
                ? 'Manage links'
                : linked
                  ? 'Same folder in every checkout'
                  : 'Scanning this checkout only'}
            </summary>
            {repos.map((r) => (
              <div key={r.alias} className="wrap">
                <b>{r.alias}</b> {r.name} · {number(r.files)} {r.files === 1 ? 'file' : 'files'}
                {r.alias !== 'r0' &&
                  (confirm === r.alias ? (
                    <>
                      <span>Unlink from Systems and Auri?</span>
                      <button className="small" disabled={loading} onClick={() => manage(r.alias)}>
                        Confirm unlink
                      </button>
                      <button className="small" disabled={loading} onClick={() => request('')}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button className="small" disabled={loading} onClick={() => request(r.alias)}>
                      Unlink
                    </button>
                  ))}
              </div>
            ))}
          </details>
        )}
        <IndexRevision.Provider
          value={page === 'contracts' && !linked ? revision : revision + '/' + linkedRevision}
        >
          {page === 'catalog' ? (
            <Catalog {...props} />
          ) : page === 'repositories' && fleet ? (
            <Repositories {...props} key={id + '/' + epoch} bridge={fleet} repos={repos} />
          ) : page === 'requests' ? (
            <Requests {...props} key={id + '/' + epoch} repos={repos} />
          ) : (
            <Scan {...props} key={id + '/' + epoch + '/' + linked} linked={linked} dir={dir} />
          )}
        </IndexRevision.Provider>
      </div>
    </section>
  );
}

function useFilters() {
  const [kind, changeKind] = useState('all');
  const [status, changeStatus] = useState('all');
  const [filter, find] = useState('');
  return { kind, changeKind, status, changeStatus, filter, find };
}

function Scan(props: Props & { dir: string; linked: boolean }) {
  // Filter choices outlive a background refresh. Node IDs and traversal
  // history belong to one scan and must not be reused in a new graph.
  const filters = useFilters();
  const { data, error } = useQuery(
    {
      type: 'systems',
      dir: props.dir,
      ...(props.linked ? { linked: props.workspace.id } : {}),
    },
    props.linked ? 100 : 0,
  );
  if (!data) return <Pending error={error} />;
  return <Explorer {...props} filters={filters} data={data} />;
}

function analyze(data: SystemsResult) {
  const incoming: SystemLink[][] = data.nodes.map(() => []);
  const outgoing: SystemLink[][] = data.nodes.map(() => []);
  const ambiguous = new Set<number>();
  const cross = new Set<number>();
  for (const edge of data.links) {
    incoming[edge.to].push(edge);
    outgoing[edge.from].push(edge);
    for (const i of [edge.from, edge.to]) {
      if (edge.ambiguous) ambiguous.add(i);
      if (data.nodes[edge.from].repo !== data.nodes[edge.to].repo) cross.add(i);
    }
  }
  const rank = (n: SystemNode) =>
    (incoming[n.id].length || outgoing[n.id].length ? 0 : 100) +
    { route: 1, table: 2, publisher: 3, request: 4, read: 5, write: 6, subscriber: 7 }[n.kind];
  const sorted = data.nodes.slice().sort((a, b) => rank(a) - rank(b) || a.id - b.id);
  const labels = data.nodes.map((n) =>
    [caption(n), roles[n.kind], n.repo, n.path, n.model, ...(n.columns?.map((c) => c.name) ?? [])]
      .join(' ')
      .toLowerCase(),
  );
  return { sorted, labels, incoming, outgoing, ambiguous, cross };
}

function Explorer({
  workspace,
  go,
  ask,
  data,
  linked,
  dir,
  filters,
}: Props & { data: SystemsResult; linked: boolean; dir: string; filters: ReturnType<typeof useFilters> }) {
  const { sorted, labels, incoming, outgoing, ambiguous, cross } = useMemo(() => analyze(data), [data]);
  const { kind, changeKind, status, changeStatus, filter, find } = filters;
  const [start, skip] = useState(0);
  const [trail, travel] = useState<Site[]>([]);
  const query = filter.trim().toLowerCase();
  const matches = sorted.filter((n) => {
    if (kind !== 'all' && group(n.kind) !== kind) return false;
    if (status === 'unmatched' && (incoming[n.id].length || outgoing[n.id].length)) return false;
    if (status === 'ambiguous' && !ambiguous.has(n.id)) return false;
    if (status === 'cross' && !cross.has(n.id)) return false;
    return !query || labels[n.id].includes(query);
  });
  const site = trail[trail.length - 1] ?? matches[start];
  const focus = site && data.nodes[site.id];
  function reset() {
    skip(0);
    travel([]);
  }
  function visit(n: SystemNode, line = n.line) {
    if (n.id === site?.id && line === site?.line) return;
    const previous = trail.length ? trail : site ? [{ id: site.id, line: site.line }] : [];
    travel([...previous.slice(-31), { id: n.id, line }]);
  }
  const adjacent =
    focus && new Set([...incoming[focus.id].map((e) => e.from), ...outgoing[focus.id].map((e) => e.to)]);
  const nearby = focus
    ? data.nodes
        .filter(
          (n) => n.id !== focus.id && !adjacent.has(n.id) && n.path === focus.path && n.repo === focus.repo,
        )
        .sort((a, b) => Math.abs(focus.line - a.line) - Math.abs(focus.line - b.line))
    : [];
  function save() {
    download('systems.json', JSON.stringify({ ...data, mode: 'static', folder: dir }, null, 2));
  }
  return (
    <>
      <div className="sys-summary">
        <p role="status" className="wrap">
          <b>{quantity(data.links.length, 'candidate link')}</b> · {quantity(data.nodes.length, 'location')}{' '}
          in {quantity(data.files, 'scanned file')}
          {dir && ' · ' + dir}
        </p>
        <button
          className="small"
          aria-label="Export systems JSON"
          title="Export the full scan, including paths and identifiers"
          onClick={save}
          disabled={!data.nodes.length}
        >
          <Download size={14} />
          JSON
        </button>
      </div>
      {(data.limited || data.skipped > 0) && (
        <p className="warning wrap">
          Partial scan. {data.skipped > 0 && number(data.skipped) + ' unreadable or oversized files. '}
          {data.limited && 'A scan limit or incomplete syntax reduced coverage. '}Try refreshing the index or
          scanning a smaller folder.
        </p>
      )}
      {!data.nodes.length ? (
        <div className="empty">
          <h2>No system contracts found</h2>
          <p>
            Look for HTTP paths, SQL statements, Prisma models or literal message topics in another folder.
          </p>
        </div>
      ) : (
        <>
          {data.links.length > 0 && (
            <Connections
              data={data}
              linked={linked}
              open={({ from, to, line }) => {
                changeStatus('all');
                changeKind('all');
                find('');
                skip(0);
                travel([
                  { id: from, line },
                  { id: to, line: data.nodes[to].line },
                ]);
              }}
            />
          )}
          <div className="sys-bar sys-filter">
            <label className="sys-search">
              <Search aria-hidden size={15} />
              <input
                type="search"
                aria-label="Filter systems"
                placeholder="Path, endpoint, table, column or topic"
                maxLength={256}
                value={filter}
                onChange={(e) => {
                  find(e.target.value);
                  reset();
                }}
              />
            </label>
            <select
              value={kind}
              aria-label="System category"
              onChange={(e) => {
                changeKind(e.target.value);
                reset();
              }}
            >
              <option value="all">All categories</option>
              <option value="http">HTTP</option>
              <option value="database">Database</option>
              <option value="messages">Messages</option>
            </select>
            <select
              value={status}
              aria-label="Connection status"
              onChange={(e) => {
                changeStatus(e.target.value);
                reset();
              }}
            >
              <option value="all">All connections</option>
              <option value="unmatched">No match</option>
              <option value="ambiguous">Ambiguous</option>
              {linked && <option value="cross">Cross-repository</option>}
            </select>
          </div>
          {!focus ? (
            <div className="empty">
              <p>No matching locations.</p>
              <button
                className="small"
                onClick={() => {
                  changeStatus('all');
                  changeKind('all');
                  find('');
                  reset();
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="sys-grid">
              <nav aria-label="System locations" className="sys-locations">
                <header className="spread">
                  <span>
                    {start + 1}–{Math.min(start + perPage, matches.length)} of {number(matches.length)}
                  </span>
                  <span>
                    <button
                      className="icon"
                      aria-label="Previous locations"
                      disabled={!start}
                      onClick={() => {
                        skip(start - perPage);
                        travel([]);
                      }}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      className="icon"
                      aria-label="Next locations"
                      disabled={start + perPage >= matches.length}
                      onClick={() => {
                        skip(start + perPage);
                        travel([]);
                      }}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </span>
                </header>
                <div className="scroll">
                  {matches.slice(start, start + perPage).map((n) => (
                    <button
                      className="sys-choice"
                      aria-label={roles[n.kind] + ' · ' + caption(n) + ' · ' + location(n, linked)}
                      key={n.id}
                      data-category={group(n.kind)}
                      aria-pressed={n.id === focus.id}
                      title={roles[n.kind] + ' · ' + location(n, linked)}
                      onClick={() => visit(n)}
                    >
                      <SymbolIcon kind={n.kind} />
                      <strong className="clip">{caption(n)}</strong>
                      <small className="clip">
                        {roles[n.kind]} · {location(n, linked)}
                      </small>
                    </button>
                  ))}
                </div>
              </nav>
              <div className="sys-panel">
                <header className="spread">
                  <button
                    className="icon"
                    aria-label="Back to previous system location"
                    disabled={trail.length < 2}
                    onClick={() => travel(trail.slice(0, -1))}
                  >
                    <ArrowLeft size={16} />
                  </button>
                  <h2 className="clip" title={caption(focus)}>
                    {caption(focus)}
                  </h2>
                  {ambiguous.has(focus.id) && <span className="warning">Multiple candidates</span>}
                </header>
                <Diagram
                  key={focus.id}
                  nodes={data.nodes}
                  center={focus}
                  incoming={incoming[focus.id]}
                  outgoing={outgoing[focus.id]}
                  nearby={nearby}
                  linked={linked}
                  visit={visit}
                />
                <p className="sys-legend">
                  Arrows indicate possible matches by HTTP method and path, table name or topic. Dashed lines
                  connect locations in the same file. Confirm behavior in source.
                </p>
                {focus.dynamic && (
                  <p className="warning">The request URL or method is dynamic. No route was inferred.</p>
                )}
                {focus.kind === 'table' && (
                  <Schema item={focus} line={site.line} choose={(line) => visit(focus, line)} />
                )}
                <Evidence
                  workspace={workspace}
                  go={go}
                  ask={ask}
                  point={{ repo: focus.repo, path: focus.path, line: site.line }}
                  linked={linked}
                  compact
                />
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}

function Schema({ item, line, choose }: { item: SystemNode; line: number; choose: (line: number) => void }) {
  const columns = item.columns ?? [];
  const refs = item.references ?? [];
  if (!columns.length && !refs.length) return null;
  return (
    <div className="sys-schema">
      <h3>
        Schema · {quantity(columns.length, 'field')} · {quantity(refs.length, 'reference')}
      </h3>
      <div className="scroll">
        {columns.map((c, i) => (
          <button
            aria-label={c.name + ' ' + c.type + (c.primary ? ' primary key' : '') + ' L' + c.line}
            key={'c' + i}
            aria-pressed={line === c.line}
            onClick={() => choose(c.line)}
          >
            <strong className="clip">{c.name}</strong>
            <span>
              {c.type}
              {c.primary ? ' · PK' : ''}
            </span>
            <small>L{c.line}</small>
          </button>
        ))}
        {refs.map((r, i) => (
          <button
            aria-label={
              (r.column || 'Foreign key') +
              ' references ' +
              r.table +
              (r.target ? '.' + r.target : '') +
              ' L' +
              r.line
            }
            key={'r' + i}
            aria-pressed={line === r.line}
            onClick={() => choose(r.line)}
          >
            <strong className="clip">{r.column || 'Foreign key'}</strong>
            <span>
              → {r.table}
              {r.target && '.' + r.target}
            </span>
            <small>L{r.line}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
