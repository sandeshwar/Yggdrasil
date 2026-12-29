import { useLiveStatus } from '../useLiveStatus';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
  useContext,
} from 'react';
import { LiveFeed } from './liveFeed';
import type { LiveReplay } from './replay';
import { AdvisoryPlans, IssueToken } from './Coordination';
import { Radio, ShieldOff, ArrowUpRight } from 'lucide-react';
import { api, number, IndexRevision, type Go } from '../ui';
import { summarize, type ActivityLog, type LogEvent } from '../../shared/activity';
import { actorLabel } from '../../shared/live';
import './activity.css';
import './live.css';

export function FeedIndicator({ id, open, feed }: { id: string; open: () => void; feed?: LiveFeed }) {
  const { status } = useLiveStatus(id, api().feed);
  useEffect(() => {
    if (status?.data && !status.data.endpoint) feed?.stopped();
  }, [status, feed]);
  if (status?.failed || !status?.data?.endpoint) return null;
  return (
    <button onClick={open} title="Manage live agent feed">
      <Radio size={14} /> Live · {number(status.data.total)}
    </button>
  );
}

export function Live({
  id,
  feed,
  focusStop,
  recorded,
  replay,
  go,
}: {
  id: string;
  feed?: LiveFeed;
  focusStop?: () => void;
  recorded?: ActivityLog;
  replay: (log: LiveReplay) => void;
  go: Go;
}) {
  const session = useMemo(() => feed ?? new LiveFeed(id), [id, feed]);
  const {
    snapshot: state,
    credential,
    pending,
    error,
    readError,
    cleared,
  } = useSyncExternalStore(session.subscribe, session.read);
  const { run } = session;
  const busy = !!pending;
  const [locationError, fail] = useState('');
  const [who, filter] = useState('');
  const [failed, errorsOnly] = useState(false);
  const [frozen, pause] = useState<LiveReplay>();
  const [include, merge] = useState(true);
  const [confirm, ask] = useState(false);
  const [show, reveal] = useState(false);
  const [selected, choose] = useState('');
  const stop = useRef<HTMLButtonElement>(null);
  const jump = useRef(0);
  const revision = useContext(IndexRevision);
  useLayoutEffect(
    () => () => {
      jump.current++;
    },
    [id, revision],
  );
  useLayoutEffect(() => {
    if (cleared) {
      jump.current++;
      pause(undefined);
      filter('');
      choose('');
      ask(false);
      fail('');
    }
  }, [cleared]);
  useLayoutEffect(() => {
    if (!credential) reveal(false);
  }, [credential]);
  useLayoutEffect(() => {
    if (focusStop && state && !busy) {
      stop.current?.focus();
      focusStop();
    }
  }, [focusStop, state, busy]);
  const live = !!state?.endpoint;
  const local = include ? (recorded?.events ?? []) : [];
  const external = state?.events ?? [];
  const recording: LiveReplay = frozen ?? {
    title: 'Agent snapshot',
    source: local.length ? (external.length ? 'mixed' : 'recording') : 'feed',
    events: [...external, ...local].sort((a, b) => a.time - b.time),
  };
  const { events } = recording;
  const stats = summarize(events);
  // Keep the selected agent visible even after its last event leaves the ring.
  const actors = new Set(events.map((e) => e.actor));
  if (who) actors.add(who);
  const shown = events
    .filter(
      (e) =>
        (!who || e.actor === who) &&
        (!failed || e.outcome === 'failed') &&
        (!selected || e.path === selected),
    )
    .reverse();
  async function open(e: LogEvent, assist = false) {
    if (!e.path) return;
    const request = ++jump.current;
    fail('');
    try {
      const detail = await api().query({ type: 'detail', path: e.path });
      if (request !== jump.current) return;
      if (detail.path !== e.path || detail.lines < (e.line ?? 1)) throw new Error();
      go(e.path, assist ? 'Assist' : 'Source', e.line ?? 1);
    } catch {
      if (request === jump.current)
        fail('This location is unavailable in the current index. Check the checkout and refresh.');
    }
  }
  return (
    <div className="activity live scroll">
      <div className="activity-head">
        <h2>
          <Radio size={18} /> Live agents
        </h2>
        <button className="small" disabled={!events.length} onClick={() => replay(recording)}>
          Replay snapshot
        </button>
        {state &&
          (live ? (
            <button ref={stop} className="small" disabled={busy} onClick={() => run({ kind: 'stop' })}>
              Stop feed
            </button>
          ) : (
            <button className="primary" disabled={busy} onClick={() => run({ kind: 'start' })}>
              Start local feed
            </button>
          ))}
      </div>
      <p className="activity-note">
        Receive reported actions on this computer. A token identifies its holder. Verify edits in source
        control. The listener stops after four hours, on refresh or when you close this workspace.
      </p>
      {pending === 'clear' && <p role="status">Stopping and erasing feed…</p>}
      {cleared && <p role="status">Feed stopped and erased.</p>}
      {live && (
        <section className="live-connect">
          <div className="activity-head">
            <b>Listening</b>
            <code>{state?.endpoint}</code>
            <span>Until {new Date(state!.expires!).toLocaleTimeString()}</span>
          </div>
          {!credential && (
            <IssueToken
              key={id + state?.endpoint}
              workspace={id}
              enabled={!!state?.coordination}
              busy={busy}
              run={run}
            />
          )}
          {credential && (
            <div className="live-key">
              <p>
                Token for <b>{actorLabel(credential.actor)}</b> · Copy now. It cannot be displayed again after
                dismissal. Keep it out of logs and shell history.
              </p>
              <div className="activity-head">
                <input
                  aria-label="Agent token"
                  readOnly
                  type={show ? 'text' : 'password'}
                  autoComplete="off"
                  value={credential.token}
                  onFocus={(e) => e.target.select()}
                />
                <button className="small" onClick={() => reveal(!show)}>
                  {show ? 'Hide' : 'Reveal'}
                </button>
                <button className="small" onClick={session.dismiss}>
                  Dismiss token
                </button>
              </div>
            </div>
          )}
          <details>
            <summary>Connect an agent</summary>
            <p>
              POST one JSON object to the listening URL with Content-Type application/json and Authorization
              Bearer followed by the token. Use a separate token per agent. Exclude secrets and source text.
            </p>
            <code>
              {JSON.stringify({
                action: 'edit',
                outcome: 'ok',
                path: 'src/App.tsx',
                line: 1,
                summary: 'Updated checkout controls',
              })}
            </code>
            <p>
              For line-delimited JSON, set YGGDRASIL_FEED and YGGDRASIL_TOKEN for the process running node
              scripts/agent-event.mjs.
            </p>
            {state?.coordination && (
              <p>
                For plans or approved decisions, use the same environment with node
                scripts/agent-coordinate.mjs. Send a JSON request with action plans or decisions.
              </p>
            )}
          </details>
        </section>
      )}
      {(error || readError || locationError) && (
        <p className="warning" role="alert">
          {error || readError || locationError}
        </p>
      )}
      {state?.agents.length ? (
        <div className="live-agents">
          {state.agents.map((a) => (
            <div key={a.actor}>
              <div className="activity-head">
                <b>{actorLabel(a.actor)}</b>
                <span>
                  {a.enabled
                    ? a.last
                      ? 'Last event ' + new Date(a.last).toLocaleTimeString()
                      : 'Waiting for events'
                    : 'Revoked'}{' '}
                  · {number(a.count)}
                  {a.plans && (a.plans === 'submit' ? ' · View and submit plans' : ' · View plans')}
                </span>
                {a.enabled && (
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() => run({ kind: 'revoke', actor: a.actor })}
                    aria-label={'Revoke ' + actorLabel(a.actor)}
                  >
                    <ShieldOff size={13} /> Revoke
                  </button>
                )}
              </div>
              {a.decisions?.map((d) => {
                const duplicate = a.decisions?.some(
                  (other) => other.id !== d.id && other.summary === d.summary,
                );
                const location = d.citation.path + ' · L' + d.citation.line;
                const distinction = duplicate ? ' · ' + location + ' · ' + d.id.slice(0, 8) : '';
                return (
                  <div className="live-grant" key={d.id}>
                    <span>
                      Approved · {d.summary}{' '}
                      <code>
                        {location} · {d.id.slice(0, 8)}
                      </code>
                    </span>
                    <button
                      className="small"
                      disabled={busy}
                      onClick={() => run({ kind: 'unshare', actor: a.actor, id: d.id })}
                      aria-label={'Stop sharing ' + d.summary + ' with ' + actorLabel(a.actor) + distinction}
                    >
                      Stop sharing
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
      {state?.coordination && <AdvisoryPlans state={state.coordination} />}
      <div className="activity-stats">
        <span>
          <b>{number(events.length)}</b> {events.length === 1 ? 'event' : 'events'}
        </span>
        <span>
          <b>{stats.files}</b> {stats.files === 1 ? 'file' : 'files'} changed
        </span>
        <span className={stats.failures ? 'warning' : ''}>
          <b>{stats.failures}</b> {stats.failures === 1 ? 'failure' : 'failures'}
        </span>
        <span>
          <b>{stats.overlaps.length}</b> shared {stats.overlaps.length === 1 ? 'path' : 'paths'}
        </span>
        <button
          className="small"
          onClick={() => pause(frozen ? undefined : recording)}
          disabled={!events.length}
        >
          {frozen ? 'Resume display' : 'Pause display'}
        </button>
        {recorded && (
          <label>
            <input
              type="checkbox"
              disabled={!!frozen}
              checked={include}
              onChange={(e) => {
                merge(e.target.checked);
                filter('');
                choose('');
              }}
            />{' '}
            Include Auri
          </label>
        )}
      </div>
      {!!state?.dropped && (
        <p className="warning">{number(state.dropped)} older events dropped from memory.</p>
      )}
      {!!stats.overlaps.length && (
        <div className="live-shared">
          <strong>Multiple writers</strong>
          {stats.overlaps.slice(0, 20).map(([path, names]) => (
            <button
              key={path}
              onClick={() => {
                choose(path);
                filter('');
                errorsOnly(false);
              }}
            >
              {path} · {[...names].map(actorLabel).join(', ')}
            </button>
          ))}
          <small>Check for conflicts. These edits may have occurred at different times.</small>
        </div>
      )}
      <div className="activity-filters">
        <label>
          Show agent
          <select value={who} onChange={(e) => filter(e.target.value)}>
            <option value="">All agents</option>
            {[...actors].map((a) => (
              <option key={a} value={a}>
                {actorLabel(a)}
              </option>
            ))}
          </select>
        </label>
        <button className="small" aria-pressed={failed} onClick={() => errorsOnly(!failed)}>
          Failures only
        </button>
        {selected && (
          <button className="small" onClick={() => choose('')}>
            Clear path filter
          </button>
        )}
        {!!state?.agents.length &&
          (confirm ? (
            <>
              <button className="small" disabled={pending === 'clear'} onClick={() => run({ kind: 'clear' })}>
                Stop and erase feed
              </button>
              <small>Clear replay snapshots separately in Activity.</small>
              <button className="small" disabled={pending === 'clear'} onClick={() => ask(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button className="small" onClick={() => ask(true)}>
              Clear feed
            </button>
          ))}
      </div>
      <p className="activity-note">
        {frozen ? 'Display paused · collection continues while listening. ' : ''}
        {shown.length
          ? 'Newest ' + Math.min(shown.length, 100) + ' of ' + shown.length + ' matching events.'
          : 'No matching events yet.'}
      </p>
      {shown.slice(0, 100).map((e, i) => (
        <div key={i} className="live-row">
          <time>{new Date(e.time).toLocaleTimeString()}</time>
          <b>{actorLabel(e.actor)}</b>
          <span className={e.outcome === 'failed' ? 'warning' : ''}>
            {e.action} · {e.outcome}
          </span>
          <div>
            {e.summary}
            {e.path && (
              <div>
                <button onClick={() => open(e)}>
                  {e.path}
                  {e.line ? ' · L' + e.line : ''}
                  <ArrowUpRight size={12} />
                </button>
                <button onClick={() => open(e, true)}>Ask Auri</button>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
