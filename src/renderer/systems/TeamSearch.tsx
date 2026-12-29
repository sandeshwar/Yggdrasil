import { useEffect, useRef, useState } from 'react';
import { Cloud, Search, Unplug } from 'lucide-react';
import type { HubBridge, HubResult } from '../../shared/hub';
import { message, number } from '../ui';

export function TeamSearch({ bridge, workspace }: { bridge: HubBridge; workspace: string }) {
  const [result, show] = useState<HubResult>();
  const [term, edit] = useState('');
  const [project, scope] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const epoch = useRef(0);
  const active = useRef(false);
  useEffect(
    () => () => {
      ++epoch.current;
      if (active.current) void bridge.request({ workspace, kind: 'disconnect' }).catch(() => {});
    },
    [bridge, workspace],
  );
  async function run(kind: 'connect' | 'disconnect' | 'search') {
    const id = ++epoch.current;
    wait(true);
    fail('');
    if (kind === 'connect') active.current = true;
    if (kind === 'disconnect') {
      active.current = false;
      show(undefined);
      edit('');
      scope('');
      setSubmitted('');
    }
    try {
      const data = await bridge.request(
        kind === 'search' ? { workspace, kind, term: term.trim(), project } : { workspace, kind },
      );
      if (id !== epoch.current) return;
      if (!data) {
        if (kind === 'connect') active.current = false;
        return;
      }
      show(data);
      const removed = project && !data.projects.some((p) => p.id === project);
      if (removed) scope('');
      setSubmitted(kind === 'search' && !removed ? term.trim() : '');
    } catch (e) {
      if (id !== epoch.current) return;
      show(undefined);
      scope('');
      edit('');
      setSubmitted('');
      fail(message(e));
      if (active.current) void bridge.request({ workspace, kind: 'disconnect' }).catch(() => {});
      active.current = false;
    } finally {
      if (id === epoch.current) wait(false);
    }
  }
  const byRepo = new Map(result?.projects.map((p) => [p.id, p]));
  return (
    <section className="hub-search" aria-label="Team search">
      <h4>
        <Cloud size={15} /> Published indexes{' '}
        {result && (
          <small>
            {' '}
            · {result.account} · {number(result.projects.length)}{' '}
            {result.projects.length === 1 ? 'repository' : 'repositories'}
          </small>
        )}
      </h4>
      {!result ? (
        <div>
          <p>
            Find definitions across CI indexes without opening each checkout. Choose a private connection file
            outside your workspace. Only submitted queries go to the service.
          </p>
          <button type="button" className="small" disabled={busy} onClick={() => run('connect')}>
            Connect team search
          </button>
        </div>
      ) : (
        <>
          <form
            className="cat-controls"
            onSubmit={(e) => {
              e.preventDefault();
              void run('search');
            }}
          >
            <label>
              <Search size={14} />
              <input
                aria-label="Team symbol prefix"
                placeholder="Symbol prefix"
                maxLength={120}
                value={term}
                disabled={busy}
                onChange={(e) => edit(e.target.value)}
              />
            </label>
            <select
              aria-label="Team repository"
              value={project}
              disabled={busy}
              onChange={(e) => scope(e.target.value)}
            >
              <option value="">All repositories</option>
              {result.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
            </select>
            <button className="primary" type="submit" disabled={busy}>
              {term.trim() ? 'Search team' : 'Refresh indexes'}
            </button>
            <button type="button" className="small" onClick={() => run('disconnect')}>
              <Unplug size={14} /> Disconnect
            </button>
          </form>
          <p role="status">
            {submitted ? (
              <>
                {result.more
                  ? 'First 80 matches'
                  : number(result.hits.length) + (result.hits.length === 1 ? ' match' : ' matches')}{' '}
                for <strong>{submitted}</strong>. Revision IDs are supplied by each index worker.
              </>
            ) : (
              'Search by name or refresh the list of published indexes.'
            )}
          </p>
          <div className="hub-results scroll">
            {submitted
              ? result.hits.map((hit, i) => (
                  <div className="cat-row" key={i}>
                    <b>{hit.name}</b>
                    <code>
                      {hit.path} · {hit.line}
                    </code>
                    <small>
                      {hit.project} · {byRepo.get(hit.project)?.revision.slice(0, 9)}
                    </small>
                  </div>
                ))
              : result.projects.map((p) => (
                  <div className="cat-row" key={p.id}>
                    <b>{p.id}</b>
                    <span>
                      {number(p.symbols)} symbols · {new Date(p.published).toLocaleString()}
                      {p.partial ? ' · Partial index' : ''}
                    </span>
                    <code title={p.revision}>{p.revision.slice(0, 9)}</code>
                  </div>
                ))}
          </div>
          {!result.projects.length && <p>No published indexes are available for this account.</p>}
        </>
      )}
      {busy && <p role="status">Contacting team service…</p>}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
    </section>
  );
}
