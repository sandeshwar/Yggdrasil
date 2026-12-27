import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Circle,
  CornerDownRight,
  Pause,
  Play,
  Unplug,
  X,
} from 'lucide-react';
import {
  localInspector,
  type DebugBridge,
  type DebugAction,
  type DebugState,
  type DebugPause,
  type SourcePoint,
} from '../../shared/debugger';
import { base, message, Pending, type Go, useQuery } from '../ui';
import { SourceMapPanel } from './SourceMapPanel';
import './debugger.css';

type Props = { workspace: string; bridge: DebugBridge; initial: SourcePoint; go: Go };
type Run = (action: DebugAction) => void;
const actions = [
  ['resume', Play, 'Resume'],
  ['stepOver', CornerDownRight, 'Step over'],
  ['stepInto', ArrowDown, 'Step into'],
  ['stepOut', ArrowUp, 'Step out'],
] as const;
const validFile = (path: string) => /\.[cm]?[jt]s$/i.test(path);

export function LiveDebugger({ workspace, bridge, initial, go }: Props) {
  const [state, setState] = useState<DebugState>();
  const [url, edit] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState(0);
  const [focus, show] = useState<SourcePoint>(initial);
  const connection = useRef('');
  const stop = useRef<number>();
  const sequence = useRef(0);
  useEffect(() => {
    const dispose = bridge.onChange((next) => {
      if (next.workspace !== workspace || next.connection !== connection.current) return;
      if (next.pause && next.pause.id !== stop.current) {
        select(0);
        if (next.pause.frames.length) show(next.pause.frames[0]);
      }
      stop.current = next.pause?.id;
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
  const run: Run = async (action) => {
    if (busy && action.kind !== 'detach') return;
    const seq = ++sequence.current;
    fail('');
    setBusy(true);
    if (action.kind === 'attach') {
      connection.current = crypto.randomUUID();
      edit('');
    }
    try {
      await bridge.request({ ...action, workspace, connection: connection.current });
    } catch (e) {
      if (seq === sequence.current) {
        if (action.kind === 'attach') {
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
  return (
    <section className="live-debug" aria-label="Node debugger">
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
          <h3>Attach to Node.js</h3>
          <p className="flow-note">
            Start a trusted local process with the inspector enabled. For example, replace <code>app.js</code>{' '}
            with your entry file.
          </p>
          <pre className="debug-command">node --inspect-brk=127.0.0.1:0 app.js</pre>
          <p className="flow-note">
            Paste the WebSocket URL printed after “Debugger listening on”. Keep it private. The inspector can
            control execution and reveal local values.
          </p>
          <form
            className="flow-controls"
            onSubmit={(event) => {
              event.preventDefault();
              if (localInspector(url)) run({ kind: 'attach', url });
            }}
          >
            <label className="flow-entry">
              Node inspector URL
              <input
                value={url}
                onChange={(event) => edit(event.target.value.trim())}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
                placeholder="ws://127.0.0.1:9229/…"
                type="password"
                maxLength={256}
              />
            </label>
            <button disabled={busy || !localInspector(url)} className="primary">
              Attach debugger
            </button>
          </form>
          {url && !localInspector(url) && (
            <p role="alert" className="flow-note warning">
              Use the full ws://127.0.0.1 URL including a port above 1023 and the inspector UUID.
            </p>
          )}
          <p className="flow-note">
            For an existing process, use its loopback inspector URL. Yggdrasil never launches it. Breakpoints
            share the selected file’s absolute path with that process. Leaving this view disconnects and can
            resume execution.
          </p>
        </>
      ) : (
        <>
          <div className="debug-row debug-tools">
            <strong role="status" className={pause ? 'debug-paused' : 'debug-connected'}>
              {pause ? 'Paused' : state.status === 'connecting' ? 'Connecting…' : 'Attached'}
            </strong>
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
                          disabled={!top}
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
              <SourceMapPanel key={state.connection} frame={pause?.frames[selected]} go={go} />
              <div className="debug-panes">
                <div>
                  <DebugSource state={state} focus={focus} show={show} busy={busy} run={run} go={go} />
                </div>
                <div>
                  {pause && (
                    <Stack
                      pause={pause}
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
                          <small>{bp.bound ? 'Bound at line ' + bp.bound : 'Pending script load'}</small>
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
  selected,
  choose,
  busy,
  run,
}: {
  pause: DebugPause;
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
      {pause.frames[selected] && (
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
  focus,
  show,
  busy,
  run,
  go,
}: {
  state: DebugState;
  focus: SourcePoint;
  show: (point: SourcePoint) => void;
  busy: boolean;
  run: Run;
  go: Go;
}) {
  const [query, search] = useState('');
  const files = useQuery(query.trim() ? { type: 'search', mode: 'files', query: query.trim() } : null, 160);
  const matches = files.data?.filter((f) => validFile(f.path)).slice(0, 6);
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
              const active = top?.depth === 0 && top.path === path && top.line === number;
              const point = state.breakpoints.find((bp) => bp.path === path && bp.line === number);
              return (
                <div key={number} className={active ? 'executing' : number === line ? 'selected' : ''}>
                  <button
                    disabled={busy || !validFile(path)}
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
          {!validFile(path) && (
            <p className="flow-note">Find a JavaScript or TypeScript file to set breakpoints.</p>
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
          disabled={!data || line >= start + data.length}
          onClick={() => go(path, 'Source', line)}
        >
          Disconnect and open source
        </button>
      </div>
    </section>
  );
}
