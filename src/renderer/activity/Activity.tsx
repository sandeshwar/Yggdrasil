import { actorLabel } from '../../shared/live';
import { replays, type ReplaySession } from './replay';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileUp, MessageSquareText, Pause, Play } from 'lucide-react';
import {
  allEvents,
  encodeActivity,
  parseActivity,
  LogError,
  changed,
  actions,
  outcomes,
  filteredEvents,
  summarize,
  type ActivityLog,
  type LogEvent,
} from '../../shared/activity';
import type { Workspace } from '../../shared/platform';
import { api, download, number, type Go } from '../ui';
import './activity.css';

const sources = {
  recording: 'Recording snapshot',
  mixed: 'Live feed and local recording',
  feed: 'Live feed snapshot',
  import: 'Imported events',
};
type Result = { log: ActivityLog } | { error: string };

export function Activity({
  workspace,
  go,
  recorded,
  onClearRecording,
}: {
  workspace: Workspace;
  go: Go;
  recorded?: ActivityLog;
  onClearRecording?: () => void;
}) {
  const [session, setSession] = useState(() => replays.get(workspace));
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, play] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<{ worker: Worker; timer: number }>();
  function save(next?: ReplaySession) {
    if (next) replays.set(workspace, next);
    else replays.delete(workspace);
    setSession(next);
  }
  function stop() {
    job.current?.worker.terminate();
    clearTimeout(job.current?.timer);
    job.current = undefined;
  }
  useEffect(() => stop, []);
  function load(file: File) {
    stop();
    play(false);
    fail('');
    setBusy(true);
    try {
      const worker = new Worker(new URL('./log.worker.ts', import.meta.url), { type: 'module' });
      function finish(result: Result) {
        if (job.current?.worker !== worker) return;
        stop();
        setBusy(false);
        if ('error' in result) fail(result.error);
        else {
          play(false);
          save({ source: 'import', log: result.log, index: 0, filters: allEvents });
        }
      }
      job.current = {
        worker,
        timer: window.setTimeout(() => finish({ error: 'Import timed out. Try a smaller file.' }), 15000),
      };
      worker.onmessage = ({ data }: MessageEvent<Result>) => finish(data);
      worker.onerror = worker.onmessageerror = () => finish({ error: 'Activity log processing failed.' });
      worker.postMessage(file);
    } catch {
      stop();
      setBusy(false);
      fail('Activity log import is unavailable.');
    }
  }
  function openRecording() {
    if (!recorded) return;
    try {
      const log = parseActivity(encodeActivity(recorded));
      play(false);
      fail('');
      save({ source: 'recording', log, index: 0, filters: allEvents });
    } catch (e) {
      fail(e instanceof LogError ? e.message : 'Unable to read recording.');
    }
  }
  function exportLog() {
    if (!session) return;
    try {
      const { log, filters } = session;
      const events = filteredEvents(log, filters);
      if (!events.length) return fail('No matching events to export.');
      download('activity.json', encodeActivity({ title: log.title, events }));
      fail('');
    } catch (e) {
      fail(e instanceof LogError ? e.message : 'Unable to export activity.');
    }
  }
  function clear() {
    stop();
    setBusy(false);
    play(false);
    fail('');
    save();
  }
  return (
    <div className="activity scroll">
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Open activity log"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) load(file);
        }}
      />
      <div className="activity-head">
        <h2 className="wrap">{session?.log.title ?? 'Agent activity'}</h2>
        {busy ? (
          <button
            className="small"
            onClick={() => {
              stop();
              setBusy(false);
            }}
          >
            Cancel import
          </button>
        ) : (
          <button className="small" onClick={() => input.current?.click()}>
            <FileUp size={15} /> Import log
          </button>
        )}
        {session && (
          <button
            className="small"
            title="Download matching events with paths, names and summaries"
            onClick={exportLog}
          >
            Export log
          </button>
        )}
        {session && (
          <button className="small" onClick={clear}>
            Clear log
          </button>
        )}
      </div>
      {!!recorded?.events.length && (
        <div className="activity-head activity-note">
          <span>
            Local recording · {number(recorded.events.length)}{' '}
            {recorded.events.length === 1 ? 'event' : 'events'}
          </span>
          <button className="small" disabled={busy} onClick={openRecording}>
            {session?.source === 'recording' ? 'Reload recording' : 'Open recording'}
          </button>
          {onClearRecording && (
            <button
              className="small"
              disabled={busy}
              onClick={() => {
                if (session?.source === 'recording' || session?.source === 'mixed') clear();
                onClearRecording();
              }}
            >
              Erase recording
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {session ? (
        <Replay {...session} go={go} save={save} playing={playing} play={play} />
      ) : (
        <div className="activity-guide">
          <h3>Replay a coding session</h3>
          <p>
            Follow edits and test results across agents. Inspect failures, see where several people or agents
            changed the same file, and open the relevant lines in this checkout.
          </p>
          <p>
            Choose a version 1 JSON log up to 2 MiB. The log stays in this workspace until you clear it,
            refresh or switch projects. No recorded action runs.
          </p>
          <details>
            <summary>Example log</summary>
            <pre>
              {JSON.stringify(
                {
                  version: 1,
                  title: 'Counter change review',
                  events: [
                    {
                      at: '2026-01-05T09:00:00Z',
                      actor: 'Builder',
                      action: 'read',
                      path: 'src/App.tsx',
                      line: 10,
                      outcome: 'ok',
                      summary: 'Located the counter.',
                    },
                  ],
                },
                null,
                2,
              )}
            </pre>
            <p>
              Actions include {actions.join(', ')}. Outcomes include {outcomes.join(', ')}. Supply UTC
              timestamps and workspace-relative paths.
            </p>
          </details>
        </div>
      )}
    </div>
  );
}

const elapsed = (event: LogEvent, origin: number) => '+' + (event.time - origin) / 1000 + 's';
function Replay({
  source,
  log,
  index,
  filters,
  play,
  playing,
  go,
  save,
}: ReplaySession & {
  play: (value: boolean) => void;
  playing: boolean;
  go: Go;
  save: (next: ReplaySession) => void;
}) {
  const actors = useMemo(() => Array.from(new Set(log.events.map((e) => e.actor))).sort(), [log]);
  const events = useMemo(() => filteredEvents(log, filters), [log, filters]);
  const stats = useMemo(() => summarize(events), [events]);
  const origin = log.events[0].time;
  const current = events[index];
  const last = events.length - 1;
  const nextFailure = events.findIndex((event, i) => i > index && event.outcome === 'failed');
  function move(next: number) {
    play(false);
    save({ source, log, index: next, filters });
  }
  function filter(changes: Partial<typeof filters>) {
    play(false);
    save({ source, log, index: 0, filters: { ...filters, ...changes } });
  }
  useEffect(() => {
    if (!playing) return;
    if (index >= last) {
      play(false);
      return;
    }
    const timer = window.setTimeout(() => save({ source, log, index: index + 1, filters }), 1500);
    return () => clearTimeout(timer);
  }, [playing, index, last, filters, log, source]);
  const offset = Math.max(0, Math.min(index - 4, events.length - 12));
  return (
    <>
      <p className="activity-note">
        {sources[source]} · {new Date(origin).toISOString().replace('T', ' ').replace('Z', ' UTC')} · Times
        relative to first event
      </p>
      <div className="activity-filters">
        <label>
          Actor
          <select value={filters.actor} onChange={(e) => filter({ actor: e.target.value })}>
            <option value="">All actors</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {actorLabel(a)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Action
          <select value={filters.action} onChange={(e) => filter({ action: e.target.value })}>
            <option value="">All actions</option>
            {actions.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <label>
          Outcome
          <select value={filters.outcome} onChange={(e) => filter({ outcome: e.target.value })}>
            <option value="">All outcomes</option>
            {outcomes.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <label>
          Path
          <input
            aria-label="Filter activity by path"
            type="search"
            value={filters.path}
            maxLength={4096}
            onChange={(e) => filter({ path: e.target.value })}
          />
        </label>
        <label>
          From (s)
          <input
            type="number"
            min={0}
            step="any"
            value={filters.from}
            placeholder="0"
            onChange={(e) => filter({ from: e.target.value })}
          />
        </label>
        <label>
          To (s)
          <input
            type="number"
            min={0}
            step="any"
            value={filters.to}
            placeholder="End"
            onChange={(e) => filter({ to: e.target.value })}
          />
        </label>
        <button className="small" onClick={() => filter(allEvents)}>
          Reset filters
        </button>
      </div>
      {!current ? (
        <p role="status">No events match. Check the time range or reset the filters.</p>
      ) : (
        <>
          <div className="activity-stats">
            <span>
              <b>{number(events.length)}</b> of {number(log.events.length)}{' '}
              {log.events.length === 1 ? 'event' : 'events'}
            </span>
            <span>
              <b>{stats.actors}</b> {stats.actors === 1 ? 'actor' : 'actors'}
            </span>
            <span>
              <b>{number(stats.files)}</b> {stats.files === 1 ? 'file' : 'files'} changed
            </span>
            <span>
              {stats.tests ? (
                <>
                  <b>
                    {stats.passed}/{stats.tests}
                  </b>{' '}
                  {stats.tests === 1 ? 'test' : 'tests'} passed
                </>
              ) : (
                'No tests reported'
              )}
            </span>
            <span className={stats.failures ? 'warning' : ''}>
              <b>{number(stats.failures)}</b> failed {stats.failures === 1 ? 'event' : 'events'}
            </span>
          </div>
          {stats.overlaps.length > 0 && (
            <details className="activity-overlaps">
              <summary>Files changed by multiple actors · {number(stats.overlaps.length)}</summary>
              <p>Choose a file to narrow the results. Multiple edits do not necessarily conflict.</p>
              {stats.overlaps.slice(0, 50).map(([file, names]) => (
                <button key={file} className="wrap" onClick={() => filter({ path: file })}>
                  {file} · {[...names].map(actorLabel).join(', ')}
                </button>
              ))}
              {stats.overlaps.length > 50 && <p>Showing the first 50. Narrow by path to inspect more.</p>}
            </details>
          )}
          <Lanes events={events} index={index} choose={(actor) => filter({ actor })} />
          <div className="activity-play">
            <button
              className="primary"
              disabled={!last}
              onClick={() => {
                if (index === last) move(0);
                play(!playing);
              }}
            >
              {playing ? (
                <>
                  <Pause size={13} />
                  Pause
                </>
              ) : (
                <>
                  <Play size={13} />
                  Play
                </>
              )}
            </button>
            <button
              className="icon"
              aria-label="Previous event"
              disabled={!index}
              onClick={() => move(index - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <input
              type="range"
              min="0"
              max={last}
              value={index}
              aria-label="Select event"
              aria-valuetext={index + 1 + ' of ' + events.length}
              onChange={(e) => move(Number(e.target.value))}
            />
            <button
              className="icon"
              aria-label="Next event"
              disabled={index === last}
              onClick={() => move(index + 1)}
            >
              <ChevronRight size={16} />
            </button>
            <button className="small" disabled={nextFailure < 0} onClick={() => move(nextFailure)}>
              Next failure
            </button>
          </div>
          <div className="activity-layout">
            <section>
              <div className="activity-meta">
                {index + 1} / {events.length} · {elapsed(current, origin)} ·{' '}
                <span data-result={current.outcome}>{current.outcome}</span>
              </div>
              <h3 className="wrap">
                {actorLabel(current.actor)} · {current.action}
              </h3>
              <p className="wrap">{current.summary}</p>
              {current.path && (
                <>
                  <code className="wrap">
                    {current.path}
                    {current.line && ' · L' + current.line}
                  </code>
                  <OpenEvent event={current} go={go} pause={() => play(false)} />
                  <p className="activity-note">
                    Links use the current index. Source may have changed since recording. Auri receives only
                    the path and line.
                  </p>
                </>
              )}
            </section>
            <div className="activity-list">
              {events.slice(offset, offset + 12).map((event, i) => (
                <button
                  key={offset + i}
                  aria-pressed={offset + i === index}
                  data-result={event.outcome}
                  onClick={() => move(offset + i)}
                >
                  <span className="clip" title={elapsed(event, origin)}>
                    {elapsed(event, origin)}
                  </span>
                  <span className="clip">
                    {actorLabel(event.actor)} · {event.action}
                    <small className="clip">{event.path ?? event.summary}</small>
                  </span>
                  <span>{event.outcome}</span>
                </button>
              ))}
            </div>
          </div>
          <p className="activity-note">
            Export includes all matching events, including names, paths and summaries. Review sensitive data
            before sharing.
          </p>
        </>
      )}
    </>
  );
}

// Segment by event order to match keyboard stepping even when timestamps tie.
function Lanes({
  events,
  index,
  choose,
}: {
  events: LogEvent[];
  index: number;
  choose: (actor: string) => void;
}) {
  const width = Math.min(48, events.length);
  const { rows, count } = useMemo(() => {
    const names = new Map<string, number[]>();
    events.forEach((event, i) => {
      if (!names.has(event.actor)) names.set(event.actor, Array(width).fill(0));
      const cells = names.get(event.actor)!;
      const cell = Math.floor((i * width) / events.length);
      const level = event.outcome === 'failed' ? 3 : changed(event) ? 2 : 1;
      cells[cell] = Math.max(cells[cell], level);
    });
    return { rows: Array.from(names).slice(0, 6), count: names.size };
  }, [events, width]);
  const column = Math.floor((index * width) / events.length);
  return (
    <div className="activity-lanes">
      <div className="activity-key">
        <span>Event order{count > rows.length ? ' · First 6 actors' : ''}</span>
        <span data-level="3">Failure</span>
        <span data-level="2">Change</span>
        <span data-level="1">Other</span>
      </div>
      {rows.map(([name, cells]) => (
        <button
          key={name}
          aria-label={'Filter by actor ' + actorLabel(name)}
          title={'Filter by actor ' + actorLabel(name)}
          onClick={() => choose(name)}
        >
          <span className="clip">{actorLabel(name)}</span>
          <span className="activity-lane" aria-hidden="true">
            {cells.map((value, i) => (
              <i key={i} data-level={value} data-active={i === column} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}

function OpenEvent({ event, go, pause }: { event: LogEvent; go: Go; pause: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const active = useRef(0);
  useEffect(() => {
    fail('');
    setBusy(false);
    return () => {
      active.current++;
    };
  }, [event]);
  async function jump(view: 'Source' | 'Assist' | 'Impact') {
    const { path, line = 1 } = event;
    if (!path || busy) return;
    const request = ++active.current;
    pause();
    fail('');
    setBusy(true);
    try {
      const detail = await api().query({ type: 'detail', path });
      if (active.current !== request) return;
      if (detail.path !== path || line > detail.lines)
        fail('This location is unavailable in the current index.');
      else go(path, view, line);
    } catch {
      if (active.current === request) fail('This file is unavailable in the current index.');
    } finally {
      if (active.current === request) setBusy(false);
    }
  }
  return (
    <>
      <div className="activity-jumps">
        <button className="small" disabled={busy} onClick={() => jump('Source')}>
          Open source
        </button>
        <button className="small" disabled={busy} onClick={() => jump('Impact')}>
          Check impact
        </button>
        <button className="small" disabled={busy} onClick={() => jump('Assist')}>
          <MessageSquareText size={14} /> Ask Auri
        </button>
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
    </>
  );
}
