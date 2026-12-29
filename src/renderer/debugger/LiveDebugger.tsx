import { useContext, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Circle,
  CornerDownRight,
  Pause,
  Play,
  Unplug,
  MessageSquareText,
  X,
} from 'lucide-react';
import {
  adapterFile,
  type DebugBridge,
  type DebugAction,
  type DebugState,
  type DebugPause,
  type DebugFrame,
  type SourcePoint,
} from '../../shared/debugger';
import { api, base, IndexRevision, message, Pending, type Go, useQuery } from '../ui';
import { Attach, runtimeNames } from './Attach';
import { SourceMapPanel } from './SourceMapPanel';
import './debugger.css';

type Props = {
  workspace: string;
  bridge: DebugBridge;
  initial: SourcePoint;
  go: Go;
  ask?: (path: string, line: number, incident: { stackText: string }) => void;
};
type Run = (action: DebugAction) => void;
const actions = [
  ['resume', Play, 'Resume'],
  ['stepOver', CornerDownRight, 'Step over'],
  ['stepInto', ArrowDown, 'Step into'],
  ['stepOut', ArrowUp, 'Step out'],
] as const;

type Focus = SourcePoint & { hash?: string };

// An index revision can replace text under a stationary instruction pointer.
// Recheck each distinct script once, including frames in the stop history.
// Only expose results for the current revision, even while the reads are pending.
function useFrameCheck(state: DebugState | undefined, focus: Focus) {
  const revision = useContext(IndexRevision);
  const paths = new Set<string>();
  if (focus.hash) paths.add(focus.path);
  for (const frame of state?.pause?.frames ?? []) if (frame.hash) paths.add(frame.path);
  for (const { top } of state?.stops ?? []) if (top?.hash) paths.add(top.path);
  const key = JSON.stringify([state?.connection, revision, [...paths].sort()]);
  const [checked, setChecked] = useState<{ key: string; versions: Map<string, string> }>();
  useEffect(() => {
    if (!paths.size) return;
    let live = true;
    async function check() {
      const versions = new Map<string, string>();
      for (const path of paths) {
        try {
          versions.set(path, await api().query({ type: 'fileVersion', path }));
        } catch {
          // Missing or unreadable source cannot verify a frame.
        }
        if (!live) return;
      }
      setChecked({ key, versions });
    }
    void check();
    return () => {
      live = false;
    };
  }, [key]);
  const versions = checked?.key === key ? checked.versions : undefined;
  return {
    pending: paths.size > 0 && !versions,
    matches: (point: Focus) => !point.hash || versions?.get(point.path) === point.hash,
  };
}

export function LiveDebugger({ workspace, bridge, initial, go, ask }: Props) {
  const [state, setState] = useState<DebugState>();
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState(0);
  const [focus, show] = useState<Focus>(initial);
  const { matches, pending } = useFrameCheck(state, focus);
  const connection = useRef('');
  const stop = useRef<string>();
  const sequence = useRef(0);
  useEffect(() => {
    const dispose = bridge.onChange((next) => {
      if (next.workspace !== workspace || next.connection !== connection.current) return;
      const id = next.pause ? [next.pause.id, next.pause.threads?.selected].join('/') : undefined;
      if (next.pause && id !== stop.current) {
        select(0);
        if (next.pause.frames.length) show(next.pause.frames[0]);
      }
      stop.current = id;
      if (next.status === 'disconnected') {
        connection.current = '';
        show(initial);
        setBusy(false);
      }
      setState(next);
    });
    return () => {
      dispose();
      sequence.current++;
      const id = connection.current;
      connection.current = '';
      if (id) void bridge.request({ workspace, connection: id, kind: 'detach' }).catch(() => {});
    };
  }, [workspace, bridge]);
  const run = async (action: DebugAction) => {
    if (busy && action.kind !== 'detach') return;
    const seq = ++sequence.current;
    fail('');
    setBusy(true);
    if (action.kind === 'attach' || action.kind === 'adapter') {
      connection.current = crypto.randomUUID();
    }
    try {
      await bridge.request({ ...action, workspace, connection: connection.current });
      return seq === sequence.current;
    } catch (e) {
      if (seq === sequence.current) {
        if (action.kind === 'attach' || action.kind === 'adapter') {
          // A failed attach can race the final disconnect notification.
          setState(undefined);
          stop.current = undefined;
          connection.current = '';
        }
        fail(message(e));
      }
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  };
  const pause = state?.pause;
  const attached = state && state.status !== 'disconnected';
  const thread = pause?.threads;
  const frame = pause?.frames[selected];
  const verified = frame && matches(frame) ? frame : undefined;
  async function investigate() {
    if (!ask || !pause || !verified) return;
    const stackText = pause.frames
      .filter(matches)
      .slice(0, 8)
      .map(({ path, line }) => 'at (' + path + ':' + line + ')')
      .join('\n');
    if (await run({ kind: 'detach' })) ask(verified.path, verified.line, { stackText });
  }
  return (
    <section className="live-debug" aria-label="Live debugger">
      {error && (
        <p role="alert" className="flow-note warning">
          {error}
        </p>
      )}
      {!attached ? (
        <>
          {state?.notice && !error && (
            <p className="flow-note warning" role="status">
              {state.notice}
            </p>
          )}
          <Attach initial={initial} busy={busy} run={run} />
        </>
      ) : (
        <>
          <div className="debug-row debug-tools">
            <strong role="status" className={pause ? 'debug-paused' : 'debug-connected'}>
              {pause ? 'Paused' : state.status === 'connecting' ? 'Connecting…' : 'Attached'}
            </strong>
            {state.adapter && <span>{runtimeNames[state.adapter]}</span>}
            {pause ? (
              <span className="clip">
                #{pause.id} · {pause.reason}
              </span>
            ) : null}
            <button className="small" onClick={() => run({ kind: 'detach' })}>
              <Unplug size={14} />
              Disconnect
            </button>
          </div>
          {state.status !== 'connecting' && (
            <>
              {state.notice && (
                <p role="status" className="flow-note warning">
                  {state.notice}
                </p>
              )}
              <div className="debug-row">
                {!state.started && (
                  <button disabled={busy} className="primary" onClick={() => run({ kind: 'start' })}>
                    <Play size={14} />
                    Start waiting target
                  </button>
                )}
                {!pause && (
                  <button disabled={busy} className="small" onClick={() => run({ kind: 'pause' })}>
                    <Pause size={14} />
                    Pause
                  </button>
                )}
                {actions.map(([kind, Icon, label]) => (
                  <button
                    className={pause && kind === 'resume' ? 'primary' : 'small'}
                    key={kind}
                    disabled={!pause || busy}
                    onClick={() => pause && run({ kind, stop: pause.id })}
                  >
                    <Icon size={14} />
                    {label}
                  </button>
                ))}
              </div>
              <p className="flow-note">
                {!state.started && 'Use Start waiting target for --inspect-brk. '}Leaving this view
                disconnects and can resume execution.
              </p>
              {state.adapter && (
                <p className="flow-note">
                  Frames match indexed paths and lines. Check the running revision before relying on them.
                </p>
              )}
              {state.limited && (
                <p className="flow-note warning">
                  The inspector script limit was reached. Some frames may be missing.
                </p>
              )}
              {state.stops.length > 0 && (
                <section className="debug-stops">
                  <h3>Recent stops</h3>
                  <ol aria-label="Execution history, newest first">
                    {[...state.stops].reverse().map(({ id, top, reason }, i) => (
                      <li key={id}>
                        {!!i && <ArrowRight size={13} aria-hidden className="debug-arrow" />}
                        <button
                          aria-current={id === pause?.id ? 'step' : undefined}
                          disabled={!top || !matches(top)}
                          onClick={() => top && show(top)}
                          title={top ? top.path + ' · ' + reason : reason}
                        >
                          <span className="clip">
                            #{id} · {top?.name ?? 'Unmapped'}
                          </span>
                          <small className="clip">{top ? base(top.path) + ' · L' + top.line : reason}</small>
                        </button>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              {pending ? (
                <p className="flow-note" role="status">
                  Checking debugger source…
                </p>
              ) : (
                (!matches(focus) || pause?.frames.some((item) => !matches(item))) && (
                  <p className="flow-note warning" role="status">
                    Indexed source changed or is unavailable. Navigation and locals are disabled for unmatched
                    frames.
                  </p>
                )
              )}
              {!state.adapter && <SourceMapPanel key={state.connection} frame={verified} go={go} />}
              {pause && (thread || (ask && verified)) && (
                <div className="flow-controls">
                  {thread && (
                    <label className="flow-entry">
                      Thread
                      <select
                        value={thread.selected}
                        disabled={busy || !thread.allStopped || thread.names.length < 2}
                        onChange={(e) =>
                          run({ kind: 'thread', stop: pause.id, index: Number(e.target.value) })
                        }
                      >
                        {thread.names.map((name, i) => (
                          <option value={i} key={i}>
                            {i + 1} · {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {ask && verified && (
                    <button className="small" disabled={busy} onClick={investigate}>
                      <MessageSquareText size={14} /> Disconnect and investigate with Auri
                    </button>
                  )}
                </div>
              )}
              {thread && !thread.allStopped && thread.names.length > 1 && (
                <p className="flow-note">Only the stopped thread can be inspected.</p>
              )}
              {ask && verified && (
                <p className="flow-note">
                  Auri receives up to eight indexed paths and line numbers locally. You choose what to send to
                  a model.
                </p>
              )}
              <div className="debug-panes">
                <div>
                  <DebugSource
                    state={state}
                    matches={matches}
                    focus={focus}
                    show={show}
                    busy={busy}
                    run={run}
                    go={go}
                  />
                </div>
                <div>
                  {pause && (
                    <Stack
                      pause={pause}
                      matches={matches}
                      selected={selected}
                      choose={(index) => {
                        select(index);
                        show(pause.frames[index]);
                      }}
                      busy={busy}
                      run={run}
                    />
                  )}
                  <div className="debug-panel">
                    <h3>Breakpoints · {state.breakpoints.length}</h3>
                    {!state.breakpoints.length && (
                      <p className="flow-note">Choose a line number in the source to stop there.</p>
                    )}
                    {state.breakpoints.map((bp) => (
                      <div className="debug-row debug-point" key={bp.path + '#' + bp.line}>
                        <button className="debug-pick" onClick={() => show(bp)}>
                          <span className="clip">
                            {bp.path} · L{bp.line}
                          </span>
                          <small>
                            {bp.bound
                              ? 'Bound at line ' + bp.bound
                              : state.adapter
                                ? 'Unverified by adapter'
                                : 'Pending script load'}
                          </small>
                        </button>
                        <button
                          disabled={busy}
                          className="icon"
                          aria-label={'Remove breakpoint at ' + bp.path + ' line ' + bp.line}
                          onClick={() => run({ kind: 'remove', path: bp.path, line: bp.line })}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function Stack({
  pause,
  matches,
  selected,
  choose,
  busy,
  run,
}: {
  pause: DebugPause;
  matches: (frame: DebugFrame) => boolean;
  selected: number;
  choose: (index: number) => void;
  busy: boolean;
  run: Run;
}) {
  const locals = pause.locals?.index === selected ? pause.locals : undefined;
  return (
    <>
      <div className="debug-panel">
        <h3>Call stack</h3>
        {pause.hidden > 0 && (
          <p className="flow-note">{pause.hidden} hidden · runtime, unverified or beyond limits</p>
        )}
        {!pause.frames.length && (
          <p className="flow-note warning">
            No matching indexed frames. Resume to a breakpoint in the current checkout.
          </p>
        )}
        <ol className="debug-stack">
          {pause.frames.map((frame, i) => (
            <li key={i}>
              <button
                className="debug-pick"
                aria-pressed={i === selected}
                disabled={!matches(frame)}
                title={frame.path}
                onClick={() => choose(i)}
              >
                <span className="clip">
                  #{frame.depth} · {frame.name}
                </span>
                <small className="clip">
                  {base(frame.path)} · L{frame.line} · C{frame.column}
                </small>
              </button>
            </li>
          ))}
        </ol>
      </div>
      {!pause.threads && pause.frames[selected] && matches(pause.frames[selected]) && (
        <div className="debug-panel">
          <h3>Local variables</h3>
          {!locals ? (
            <>
              <p className="flow-note">Values can contain secrets. Keep your screen private.</p>
              <button
                disabled={busy}
                className="small"
                onClick={() => run({ kind: 'locals', index: selected, stop: pause.id })}
              >
                Inspect locals
              </button>
            </>
          ) : (
            <>
              <button className="small" disabled={busy} onClick={() => run({ kind: 'hide', stop: pause.id })}>
                Hide locals
              </button>
              {!locals.entries.length && <p className="flow-note">No local values in this frame.</p>}
              <dl className="debug-locals">
                {locals.entries.map(({ scope, name, value }, i) => (
                  <div key={i}>
                    <dt>
                      {name} <small>{scope}</small>
                    </dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              {locals.limited && <p className="flow-note warning">Scope or variable limit reached.</p>}
            </>
          )}
        </div>
      )}
    </>
  );
}

function DebugSource({
  state,
  matches: verified,
  focus,
  show,
  busy,
  run,
  go,
}: {
  state: DebugState;
  matches: (point: Focus) => boolean;
  focus: Focus;
  show: (point: SourcePoint) => void;
  busy: boolean;
  run: Run;
  go: Go;
}) {
  const [query, search] = useState('');
  const files = useQuery(query.trim() ? { type: 'search', mode: 'files', query: query.trim() } : null, 160);
  const matches = files.data?.filter((f) => adapterFile(state.adapter, f.path)).slice(0, 6);
  const { path, line } = focus;
  const start = Math.max(1, line - 5);
  const { data, error } = useQuery({ type: 'source', path, start, count: 13 });
  const top = state.pause?.frames[0];
  return (
    <section aria-label="Debugger source" className="debug-panel">
      <h3 className="wrap">
        {path} · L{line}
      </h3>
      <div className="flow-controls">
        <input
          type="search"
          value={query}
          maxLength={256}
          aria-label="Find a script"
          placeholder="Find a script…"
          onChange={(event) => search(event.target.value)}
        />
        <label>
          Line
          <input
            key={path + '#' + line}
            aria-label="Go to debugger line"
            type="number"
            min={1}
            max={2000000}
            defaultValue={line}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.currentTarget.value && event.currentTarget.validity.valid)
                show({ path, line: +event.currentTarget.value });
            }}
          />
        </label>
      </div>
      {query.trim() && (
        <div className="debug-files">
          {!files.data ? (
            <Pending error={files.error} />
          ) : !matches?.length ? (
            <p className="flow-note">No matching scripts in the first results.</p>
          ) : (
            matches.map((hit) => (
              <button
                key={hit.path}
                className="debug-pick wrap"
                onClick={() => {
                  show({ path: hit.path, line: 1 });
                  search('');
                }}
              >
                {hit.path}
              </button>
            ))
          )}
        </div>
      )}
      {!data ? (
        <Pending error={error} />
      ) : (
        <>
          <div className="debug-source" tabIndex={0} role="region" aria-label="Source and breakpoints">
            {data.map((text, i) => {
              const number = start + i;
              const active = top?.depth === 0 && top.path === path && top.line === number && verified(top);
              const point = state.breakpoints.find((bp) => bp.path === path && bp.line === number);
              return (
                <div
                  key={number}
                  className={active ? 'executing' : number === line && verified(focus) ? 'selected' : ''}
                >
                  <button
                    disabled={busy || !adapterFile(state.adapter, path)}
                    aria-pressed={!!point}
                    aria-label={(point ? 'Clear' : 'Set') + ' breakpoint on line ' + number}
                    onClick={() => run({ kind: point ? 'remove' : 'add', path, line: number })}
                  >
                    {active ? (
                      <ArrowRight size={13} />
                    ) : (
                      <Circle size={9} fill={point ? 'currentColor' : 'none'} />
                    )}
                    {number}
                  </button>
                  <code>{text.length > 500 ? text.slice(0, 500) + '…' : text}</code>
                </div>
              );
            })}
          </div>
          {line >= start + data.length && (
            <p className="flow-note warning">That line is beyond the end of this file.</p>
          )}
          {!adapterFile(state.adapter, path) && (
            <p className="flow-note">
              Find a {state.adapter ? runtimeNames[state.adapter] : 'JavaScript or TypeScript'} file to set
              breakpoints.
            </p>
          )}
        </>
      )}
      <div className="debug-row">
        <button
          className="small"
          disabled={start <= 1}
          onClick={() => show({ path, line: Math.max(1, line - 12) })}
        >
          Earlier
        </button>
        <button
          className="small"
          disabled={data?.length !== 13 || line > 1999988}
          onClick={() => show({ path, line: line + 12 })}
        >
          Later
        </button>
        <button
          className="small"
          disabled={!data || line >= start + data.length || !verified(focus)}
          onClick={() => go(path, 'Source', line)}
        >
          Disconnect and open source
        </button>
      </div>
    </section>
  );
}
