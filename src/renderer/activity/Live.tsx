import { useLiveStatus } from '../useLiveStatus';
import { useEffect, useState, useRef } from 'react';
import { AdvisoryPlans, IssueToken } from './Coordination';
import { Radio, ShieldOff, ArrowUpRight } from 'lucide-react';
import { api, number, message, type Go } from '../ui';
import { summarize, type ActivityLog, type LogEvent } from '../../shared/activity';
import type { FeedAction, FeedSnapshot } from '../../shared/live';
import './activity.css';
import './live.css';

export function FeedIndicator({ id, open }: { id: string; open: () => void }) {
  const { status } = useLiveStatus(id, api().feed);
  if (status?.failed || !status?.data?.endpoint) return null;
  return (
    <button onClick={open} title="Manage live agent feed">
      <Radio size={14} /> Live · {number(status.data.total)}
    </button>
  );
}

export function Live({
  id,
  recorded,
  replay,
  go,
}: {
  id: string;
  recorded?: ActivityLog;
  replay: (log: ActivityLog) => void;
  go: Go;
}) {
  const bridge = api().feed!;
  const [state, set] = useState<FeedSnapshot>();
  const [credential, issue] = useState<FeedSnapshot['credential']>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [readError, failRead] = useState('');
  const [who, filter] = useState('');
  const [failed, errorsOnly] = useState(false);
  const [frozen, pause] = useState<LogEvent[]>();
  const [include, merge] = useState(true);
  const [confirm, ask] = useState(false);
  const [show, reveal] = useState(false);
  const seq = useRef(0);
  const working = useRef(false);
  const refreshPending = useRef(false);
  const [selected, choose] = useState('');
  async function run(action: FeedAction) {
    if (working.current) {
      // Expiry and revocation can arrive while the desktop checks a grant.
      if (action.kind === 'snapshot') refreshPending.current = true;
      return;
    }
    const modifying = action.kind !== 'snapshot';
    if (modifying) {
      wait(true);
      working.current = true;
      fail('');
      failRead('');
    }
    const token = ++seq.current;
    try {
      const { credential: access, ...data } = await bridge.request({ ...action, workspace: id });
      if (seq.current !== token) return;
      failRead('');
      set(data);
      if (access) {
        issue(access);
        reveal(false);
      } else if (!data.endpoint || action.kind === 'revoke') issue(undefined);
      if (action.kind === 'clear') {
        pause(undefined);
        filter('');
        choose('');
        ask(false);
      }
    } catch (e) {
      if (seq.current === token) (modifying ? fail : failRead)(message(e));
    } finally {
      if (modifying) {
        working.current = false;
        wait(false);
        if (refreshPending.current && seq.current === token) {
          refreshPending.current = false;
          void run({ kind: 'snapshot' });
        }
      }
    }
  }
  useEffect(() => {
    run({ kind: 'snapshot' });
    const off = bridge.onChange((key) => {
      if (key === id) run({ kind: 'snapshot' });
    });
    return () => {
      seq.current++;
      off();
    };
  }, [id]);
  const live = !!state?.endpoint;
  const events =
    frozen ??
    [...(state?.events ?? []), ...(include ? (recorded?.events ?? []) : [])].sort((a, b) => a.time - b.time);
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
    try {
      const detail = await api().query({ type: 'detail', path: e.path });
      if (detail.lines < (e.line ?? 1)) throw new Error();
      go(e.path, assist ? 'Assist' : 'Source', e.line ?? 1);
    } catch {
      fail('This location is unavailable in the current index. Check the checkout and refresh.');
    }
  }
  return (
    <div className="activity live scroll">
      <div className="activity-head">
        <h2>
          <Radio size={18} /> Live agents
        </h2>
        <button
          className="small"
          disabled={!events.length}
          onClick={() => replay({ title: 'Agent snapshot', events })}
        >
          Replay snapshot
        </button>
        {state &&
          (live ? (
            <button className="small" disabled={busy} onClick={() => run({ kind: 'stop' })}>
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
                Token for <b>{credential.actor}</b> · Copy now. It cannot be displayed again after dismissal.
                Keep it out of logs and shell history.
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
                <button className="small" onClick={() => issue(undefined)}>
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
      {(error || readError) && (
        <p className="warning" role="alert">
          {error || readError}
        </p>
      )}
      {state?.agents.length ? (
        <div className="live-agents">
          {state.agents.map((a) => (
            <div key={a.actor}>
              <div className="activity-head">
                <b>{a.actor}</b>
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
                    aria-label={'Revoke ' + a.actor}
                  >
                    <ShieldOff size={13} /> Revoke
                  </button>
                )}
              </div>
              {a.decisions?.map((d) => (
                <div className="live-grant" key={d.id}>
                  <span>Approved · {d.summary}</span>
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() => run({ kind: 'unshare', actor: a.actor, id: d.id })}
                    aria-label={'Stop sharing ' + d.summary + ' with ' + a.actor}
                  >
                    Stop sharing
                  </button>
                </div>
              ))}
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
          onClick={() => pause(frozen ? undefined : events)}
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
              {path} · {[...names].join(', ')}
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
              <option key={a}>{a}</option>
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
              <button className="small" onClick={() => run({ kind: 'clear' })}>
                Stop and erase feed
              </button>
              <small>Clear replay snapshots separately in Activity.</small>
              <button className="small" onClick={() => ask(false)}>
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
          <b>{e.actor}</b>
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
