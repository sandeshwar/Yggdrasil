import { TeamSearch } from './TeamSearch';
import { useDeferredValue, useMemo, useState } from 'react';
import { Archive, FolderOpen, Search, ArrowRight, FileCode2 } from 'lucide-react';
import { dependencyMap, findCatalogSymbols, type CatalogShard, type Module } from '../../shared/catalog';
import { api, useQuery, Pending, number, message } from '../ui';
import type { SystemsProps } from './Evidence';
import './catalog.css';

const key = (m: Module) => m.repo + ' / ' + m.path;
const groups = ['Packages', 'Symbols', 'Repositories', 'Team search'] as const;
const pageSize = 40;
export function Catalog({ workspace, go }: SystemsProps) {
  const query = useQuery({ type: 'catalog' });
  const [team, set] = useState<CatalogShard[]>([]);
  const [term, search] = useState('');
  const [selected, pick] = useState('');
  const [view, choose] = useState<(typeof groups)[number]>('Packages');
  const [limit, show] = useState(pageSize);
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const [instructions, help] = useState(false);
  const match = useDeferredValue(term.trim().toLowerCase());
  const shards = useMemo(() => (query.data ? [query.data, ...team] : []), [query.data, team]);
  const graph = useMemo(() => dependencyMap(shards), [shards]);
  const modules = useMemo(
    () => graph.modules.filter((m) => [m.repo, m.name, m.path].some((s) => s.toLowerCase().includes(match))),
    [graph, match],
  );
  const mod = modules.find((m) => key(m) === selected) ?? modules[0];
  const report = useMemo(
    () => (mod ? { ...graph.impact(mod), direct: graph.dependents(mod) } : undefined),
    [graph, mod],
  );
  const results = useMemo(
    () => (view === 'Symbols' ? findCatalogSymbols(shards, match, limit + 1) : []),
    [match, shards, view, limit],
  );
  const repos = shards.filter((r) => r.id.toLowerCase().includes(match));
  async function connect() {
    wait(true);
    warn('');
    try {
      const next = await api().catalog!.open(workspace.id);
      if (!next) return;
      if (next.some((r) => r.id === 'local'))
        throw new Error('The identifier “local” is reserved for this checkout. Rename it on export.');
      set(next);
      if (view === 'Team search') choose('Packages');
      pick('');
      search('');
      show(pageSize);
    } catch (e) {
      warn(message(e));
    } finally {
      wait(false);
    }
  }
  function focus(m: Module) {
    search('');
    pick(key(m));
    show(pageSize);
  }
  if (!query.data && view !== 'Team search') return <Pending error={query.error} />;
  const more =
    view !== 'Team search' &&
    limit < (view === 'Packages' ? modules : view === 'Repositories' ? repos : results).length;
  return (
    <section className="catalog" aria-label="Repository catalog">
      <header className="cat-head">
        <div>
          <h3>Package catalog</h3>
          {query.data ? (
            <p>
              {number(shards.length)} {shards.length === 1 ? 'repository' : 'repositories'} ·{' '}
              {number(graph.modules.length)} {graph.modules.length === 1 ? 'package' : 'packages'} ·{' '}
              {number(shards.reduce((n, r) => n + r.files, 0))} indexed files
            </p>
          ) : (
            <p role="status">{query.error ?? 'Refreshing local catalog…'}</p>
          )}
        </div>
        <button className="small" aria-expanded={instructions} onClick={() => help(!instructions)}>
          Export guide
        </button>
        {team.length > 0 && (
          <button
            className="small"
            disabled={busy}
            onClick={() => {
              set([]);
              pick('');
              search('');
              warn('');
            }}
          >
            Clear imports
          </button>
        )}
        <button className="primary" disabled={busy} onClick={connect}>
          <FolderOpen size={15} />
          {busy ? 'Reading…' : team.length ? 'Replace imports' : 'Import folder'}
        </button>
      </header>
      {instructions && (
        <section className="cat-guide">
          <p>
            Run the CLI in a built copy of Yggdrasil. Use a unique project ID for each checkout. Collect the
            files in a dedicated folder on a trusted share.
          </p>
          <code>node scripts/yggdrasil.mjs /path/to/project catalog billing &gt; billing.ygg.json</code>
          <p>
            Each snapshot includes relative paths, package metadata and a sample of symbol names. Review it
            before sharing. Imports stay in this view until cleared or closed.
          </p>
        </section>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {shards.some((r) => r.partial) && (
        <p className="warning">
          Some manifests were unreadable or exceeded the export budget. Impact may be incomplete.
        </p>
      )}
      <div className="cat-controls">
        {view !== 'Team search' && (
          <label>
            <Search size={15} />
            <input
              type="search"
              placeholder="Search catalog"
              aria-label="Search catalog"
              maxLength={160}
              value={term}
              onChange={(e) => {
                search(e.target.value);
                show(pageSize);
              }}
            />
          </label>
        )}
        {groups
          .filter((v) => v !== 'Team search' || api().hub)
          .map((v) => (
            <button
              key={v}
              aria-pressed={v === view}
              onClick={() => {
                choose(v);
                search('');
                show(pageSize);
              }}
            >
              {v}
            </button>
          ))}
      </div>
      {view === 'Team search' ? (
        <TeamSearch bridge={api().hub!} workspace={workspace.id} />
      ) : view === 'Packages' ? (
        <div className="cat-grid">
          <aside className="scroll" aria-label="Packages">
            {(mod && modules.indexOf(mod) >= limit
              ? [mod, ...modules.slice(0, limit)]
              : modules.slice(0, limit)
            ).map((m) => (
              <button key={key(m)} aria-pressed={mod === m} onClick={() => pick(key(m))}>
                <b>{m.name}</b>
                <small>
                  {m.repo} · {m.version || 'Unversioned'}
                </small>
              </button>
            ))}
            {!mod && <p>No named npm packages match. Try Symbols or import a catalog.</p>}
          </aside>
          {mod && report && (
            <article>
              <div className="cat-head">
                <h3>
                  {mod.name} {mod.version}
                </h3>
                {mod.repo === 'local' && (
                  <button className="small" onClick={() => go(mod.path, 'Source')}>
                    <FileCode2 size={14} />
                    Manifest
                  </button>
                )}
              </div>
              <code>{key(mod)}</code>
              <h4>Direct consumers · {report.direct.length}</h4>
              {report.direct.slice(0, 80).map((r) => (
                <button className="cat-row" key={key(r.consumer)} onClick={() => focus(r.consumer)}>
                  <span>
                    {r.consumer.name} · {r.consumer.repo}
                  </span>
                  <code>{r.requested || 'No range'}</code>
                  <strong data-state={r.status}>{r.status}</strong>
                </button>
              ))}
              {!report.direct.length && <p>No package here declares a dependency on {mod.name}.</p>}
              <h4>
                Potential impact · {report.paths.length}
                {report.partial ? ' or more' : ''}
              </h4>
              {report.paths.slice(0, 80).map((r) => (
                <button className="cat-row" onClick={() => focus(r.consumer)} key={key(r.consumer)}>
                  <span>
                    {r.consumer.name} · {r.consumer.repo}
                  </span>
                  <small>{r.depth === 1 ? 'Direct' : 'via ' + r.via}</small>
                  <ArrowRight size={13} />
                </button>
              ))}
              {(report.paths.length > 80 || report.direct.length > 80) && (
                <p>Showing the first 80 results in each list.</p>
              )}
              <p>
                Impact follows unique packages with compatible declared versions, including development
                dependencies. Check the lockfile to confirm installed versions.
              </p>
            </article>
          )}
        </div>
      ) : view === 'Symbols' ? (
        <>
          <p>
            Showing matches from {number(shards.reduce((n, r) => n + r.definitions.length, 0))} of{' '}
            {number(shards.reduce((n, r) => n + r.symbols, 0))} definitions. Imported paths are read-only
            references.
          </p>
          {results.slice(0, limit).map((d, i) => (
            <button
              key={i}
              className="cat-row"
              disabled={d.repo !== 'local'}
              onClick={() => go(d.path, 'Source', d.line)}
            >
              <b>{d.name}</b>
              <code>
                {d.path} · {d.line}
              </code>
              <small>{d.repo}</small>
            </button>
          ))}
          {!results.length && <p>No symbol matches in this sample.</p>}
        </>
      ) : (
        <>
          {repos.slice(0, limit).map((r) => (
            <div className="cat-row" key={r.id}>
              <span>
                <Archive size={14} /> {r.id}
              </span>
              <span>
                {number(r.files)} files · {number(r.symbols)} symbols
              </span>
              <small>{r.id === 'local' ? workspace.name : new Date(r.created).toLocaleString()}</small>
            </div>
          ))}
          {!repos.length && <p>No repositories match.</p>}
        </>
      )}
      {more && (
        <button className="small" onClick={() => show((n) => n + pageSize)}>
          Show more
        </button>
      )}
    </section>
  );
}
