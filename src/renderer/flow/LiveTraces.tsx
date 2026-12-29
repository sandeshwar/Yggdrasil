import { useEffect, useRef, useState } from 'react';
import { ArrowDown, Radio } from 'lucide-react';
import type { TelemetryBridge, TraceSnapshot, TraceAction } from '../../shared/telemetry';
import type { RecordedTrace } from '../../shared/otlp';
import { message, number } from '../ui';
import { duration } from './captures';
import './telemetry.css';

type Props = {
  id: string;
  bridge: TelemetryBridge;
  capture: (traces: RecordedTrace[]) => void;
  clear: () => void;
  importing: boolean;
};

export function LiveTraces({ bridge, id, capture, clear, importing }: Props) {
  const [state, show] = useState<TraceSnapshot>();
  const [token, access] = useState('');
  const [visible, reveal] = useState(false);
  const [confirm, ask] = useState(false);
  const [error, fail] = useState('');
  const [readError, failRead] = useState('');
  const [busy, wait] = useState(false);
  const [errorsOnly, filter] = useState(false);
  const pending = useRef(false);
  const sequence = useRef(0);

  async function run(action: TraceAction) {
    if (pending.current) return;
    const foreground = action.kind !== 'list';
    if (foreground) {
      pending.current = true;
      wait(true);
      fail('');
      failRead('');
    }
    const current = ++sequence.current;
    try {
      const { token, capture: traces, ...snapshot } = await bridge.request({ ...action, workspace: id });
      if (current !== sequence.current) return;
      if (traces) {
        if (!traces.length) throw new Error('No traces remain in the receiver.');
        capture(traces);
        return;
      }
      failRead('');
      show(snapshot);
      if (token || !snapshot.endpoint) {
        access(token ?? '');
        reveal(false);
      }
      if (action.kind === 'clear') {
        ask(false);
        filter(false);
        clear();
      }
    } catch (error) {
      if (current === sequence.current) (foreground ? fail : failRead)(message(error));
    } finally {
      if (foreground && current === sequence.current) {
        pending.current = false;
        wait(false);
      }
    }
  }
  useEffect(() => {
    const off = bridge.onChange((workspace) => {
      if (workspace === id) void run({ kind: 'list' });
    });
    void run({ kind: 'list' });
    return () => {
      sequence.current++;
      pending.current = false;
      off();
    };
  }, [bridge, id]);

  const rows = state?.recent?.filter((t) => !errorsOnly || t.errors > 0) ?? [];
  const online = !!state?.endpoint;
  return (
    <section className="trace-intake" aria-label="Local trace receiver">
      <div className="trace-line">
        <strong>
          <Radio size={15} aria-hidden />
          {online ? 'Listening on this device' : 'Local OTLP receiver'}
        </strong>
        {state?.expires && <span>Until {new Date(state.expires).toLocaleTimeString()}</span>}
        <button className="small" disabled={busy} onClick={() => run({ kind: online ? 'stop' : 'start' })}>
          {online ? 'Stop receiver' : 'Start receiver'}
        </button>
        {!!state && (state.traces > 0 || state.rejected > 0) && !confirm && (
          <button className="small" onClick={() => ask(true)}>
            Clear buffer
          </button>
        )}
        {confirm && (
          <>
            <span>Stop and discard all live traces and their snapshot?</span>
            <button className="small" disabled={busy} onClick={() => run({ kind: 'clear' })}>
              Confirm clear
            </button>
            <button className="small" onClick={() => ask(false)}>
              Cancel
            </button>
          </>
        )}
      </div>
      {!online && (
        <p className="flow-note">
          Receive OTLP/HTTP JSON on loopback for one hour. Only share the temporary token with trusted local
          exporters. Span and service names, IDs, timing and source paths may be sensitive. Data stays in
          memory until cleared or the workspace closes.
        </p>
      )}
      {state?.endpoint && (
        <>
          <label className="trace-setting">
            POST endpoint
            <input readOnly value={state.endpoint} onFocus={(e) => e.target.select()} />
          </label>
          <div className="trace-line">
            {token && (
              <button className="small" onClick={() => reveal(!visible)}>
                {visible ? 'Hide token' : 'Reveal token'}
              </button>
            )}
            <button className="small" disabled={busy} onClick={() => run({ kind: 'rotate' })}>
              Rotate token
            </button>
            <span>
              {token
                ? 'Rotation disconnects existing exporters.'
                : 'Rotate to obtain a new token. Existing credentials will stop working.'}
            </span>
          </div>
          {token && visible && (
            <label className="trace-setting">
              Authorization
              <input readOnly value={'Bearer ' + token} onFocus={(e) => e.target.select()} />
            </label>
          )}
          <p className="flow-note">
            Send uncompressed OTLP JSON with the bearer header. Limit each request to 512 KiB. Leaving this
            view hides the token. Use the status bar to stop receiving.
          </p>
        </>
      )}
      {(error || readError) && (
        <p role="alert" className="flow-note warning">
          {error || readError}
        </p>
      )}
      {state && (online || !!state.traces || !!state.rejected) && (
        <>
          <div className="trace-line trace-counts">
            <span>
              {number(state.traces)} {state.traces === 1 ? 'trace' : 'traces'} · {number(state.spans)}{' '}
              {state.spans === 1 ? 'span' : 'spans'} · {number(state.errors)}{' '}
              {state.errors === 1 ? 'error' : 'errors'}
            </span>
            {!!state.evicted && <span className="warning">{number(state.evicted)} evicted</span>}
            {!!state.rejected && <span className="warning">{number(state.rejected)} rejected exports</span>}
            {!!state.traces && (
              <>
                <label>
                  <input type="checkbox" checked={errorsOnly} onChange={(e) => filter(e.target.checked)} />{' '}
                  Errors only
                </label>
                <button
                  className="small"
                  disabled={busy || importing}
                  onClick={() => run({ kind: 'capture' })}
                >
                  <ArrowDown size={14} />
                  Inspect all
                </button>
              </>
            )}
          </div>
          {rows.length ? (
            <div className="trace-rows scroll" role="group" aria-label="Recent live traces">
              {rows.map((trace) => (
                <button
                  key={trace.id}
                  title={'Inspect trace ' + trace.id}
                  disabled={busy || importing}
                  onClick={() => run({ kind: 'capture', trace: trace.id })}
                >
                  <span className="clip">
                    {trace.service} · {trace.name}
                  </span>
                  <code>{trace.id.slice(-8)}</code>
                  <span>
                    {number(trace.spans)} {trace.spans === 1 ? 'span' : 'spans'}
                    {trace.missing ? ' · Partial' : ''}
                  </span>
                  <span className={trace.errors ? 'warning' : ''}>
                    {trace.errors ? number(trace.errors) + ' failed' : '—'}
                  </span>
                  <span>{duration(trace.duration)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="flow-note">
              {state.traces ? 'No traces with errors.' : 'Waiting for the first export.'}
            </p>
          )}
          {!!state.traces && (
            <p className="flow-note">
              Latest arrivals first. Choose a trace or inspect all to replace the open recording with a fixed
              snapshot. New spans stay in the buffer.
            </p>
          )}
        </>
      )}
    </section>
  );
}
