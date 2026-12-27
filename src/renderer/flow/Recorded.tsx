import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Radio, ArrowUp, ChevronLeft, ChevronRight, FileUp, MessageSquareText, X } from 'lucide-react';
import type { IncidentInput, RuntimeSummary } from '../assistant/failure';
import { traceFile } from '../../shared/requests';
import type { ReactNode } from 'react';
import { captures, duration, TRACE_PAGE_SIZE as page, type Capture } from './captures';
import type { RecordedSpan, RecordedTrace } from '../../shared/otlp';
import { compareTraces } from '../../shared/traceComparison';
import { TraceComparison, comparedSpan } from './TraceComparison';
import { useDeployment } from './Deployment';
import { traceTiming } from '../../shared/traceTiming';
import { resolveLocation } from '../Search';
import { api, IndexRevision, number, type Go } from '../ui';
import './recorded.css';
import { LiveTraces } from './LiveTraces';

type Ask = (path: string, line: number, incident: IncidentInput) => void;
type Job = { worker: Worker; timer: number };
type Result = { traces: RecordedTrace[] } | { error: string };

export function recordedActive(key: object) {
  return !!captures.get(key)?.active;
}
export function suspendTrace(key: object) {
  const current = captures.get(key);
  if (current) captures.set(key, { ...current, active: false });
}

export function Recorded({
  session,
  ask,
  go,
  view,
}: {
  session: object;
  ask?: Ask;
  go: Go;
  view?: (capture: Capture, save: (next: Capture) => void) => ReactNode;
}) {
  const id = 'id' in session && typeof session.id === 'string' ? session.id : '';
  const receiver = id && id !== 'demo' ? api()?.telemetry : undefined;
  const [live, listen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<Job>();
  // Automatic refresh replaces the workspace object while a local import
  // can be pending. Manual workspace changes remount the viewer.
  const currentSession = useRef(session);
  currentSession.current = session;
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [capture, setCapture] = useState(() => captures.get(session));
  const stop = useCallback(() => {
    if (!job.current) return;
    clearTimeout(job.current.timer);
    job.current.worker.terminate();
    job.current = undefined;
  }, []);
  useEffect(() => {
    const saved = captures.get(session);
    if (saved && !view) captures.set(session, { ...saved, active: true });
  }, [session, !!view]);
  useEffect(() => stop, [stop]);

  function save(next?: Capture) {
    if (next) captures.set(currentSession.current, next);
    else captures.delete(currentSession.current);
    setCapture(next);
  }
  function load(file: File) {
    stop();
    fail('');
    setBusy(true);
    try {
      const worker = new Worker(new URL('./trace.worker.ts', import.meta.url), { type: 'module' });
      function finish(result: Result) {
        if (worker !== job.current?.worker) return;
        stop();
        setBusy(false);
        if ('error' in result) {
          fail(result.error);
          return;
        }
        save({
          filename: file.name,
          traces: result.traces,
          index: 0,
          service: '',
          offset: 0,
          selected: result.traces[0].spans[0].id,
          active: !view,
        });
      }
      job.current = {
        worker,
        timer: window.setTimeout(
          () => finish({ error: 'Trace import timed out. Try a smaller file.' }),
          15000,
        ),
      };
      worker.onmessage = ({ data }: MessageEvent<Result>) => finish(data);
      worker.onerror = worker.onmessageerror = () =>
        finish({ error: 'Trace processing failed. Try a smaller file.' });
      worker.postMessage(file);
    } catch {
      stop();
      setBusy(false);
      fail('Trace import is unavailable in this session.');
    }
  }

  return (
    <div className="recorded">
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Open OTLP trace"
        accept=".json,.jsonl,.ndjson,application/json"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) load(file);
        }}
      />
      <div className="recorded-head">
        <h3 className="clip" title={capture?.filename}>
          {capture?.filename ?? 'OpenTelemetry'}
        </h3>
        {receiver && (
          <button className="small" aria-expanded={live} onClick={() => listen(!live)}>
            <Radio size={14} />
            Live traces
          </button>
        )}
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
            <FileUp size={14} />
            Import trace
          </button>
        )}
        {capture && (
          <button
            className="small"
            onClick={() => {
              stop();
              setBusy(false);
              save();
              fail('');
            }}
          >
            <X size={14} />
            Clear trace
          </button>
        )}
      </div>
      {receiver && live && (
        <LiveTraces
          key={id}
          id={id}
          bridge={receiver}
          importing={busy}
          capture={(traces) => {
            if (job.current) return;
            fail('');
            save({
              filename: 'Live snapshot',
              traces,
              live: true,
              index: 0,
              selected: traces[0].spans[0].id,
              service: '',
              offset: 0,
              active: !view,
            });
            listen(false);
          }}
          clear={() => {
            if (captures.get(currentSession.current)?.live) save();
          }}
        />
      )}
      {busy && (
        <p className="flow-note" role="status">
          Reading spans…
        </p>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {capture?.live && (
        <p className="flow-note" role="status">
          Snapshot of {number(capture.traces.length)} {capture.traces.length === 1 ? 'trace' : 'traces'}. Open
          Live traces to inspect newer spans or clear the receiver buffer.
        </p>
      )}
      {capture ? (
        view ? (
          view(capture, save)
        ) : (
          <Waterfall workspace={id} capture={capture} go={go} save={save} ask={ask} />
        )
      ) : (
        <p className="flow-note">
          Choose an OTLP JSON file up to 8 MiB{receiver ? ' or receive local live traces' : ''} to inspect
          recorded spans, timing and service boundaries. Processing stays on this device. Clearing the trace
          or reloading the workspace discards it.
        </p>
      )}
    </div>
  );
}

export { duration };
function Jump({
  span,
  go,
  ask,
  runtime,
  workspace,
}: {
  workspace: string;
  span: RecordedSpan;
  go: Go;
  ask?: Ask;
  runtime: RuntimeSummary;
}) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const { verify, blocked, note } = useDeployment(workspace, span.revision);
  if (!span.source)
    return (
      <>
        {span.revision !== undefined && (
          <small>
            {span.revision
              ? 'Reported commit ' + span.revision.slice(0, 10)
              : 'Invalid or conflicting revision'}
          </small>
        )}
        <small>No recorded source location</small>
      </>
    );
  const { file, line } = span.source;
  async function jump(button: HTMLButtonElement, view: 'Source' | 'Assist' | 'Verify') {
    setBusy(true);
    fail('');
    try {
      if ((view === 'Assist' && ask) || span.revision !== undefined) {
        const decoded = decodeURIComponent(file.replace(/[?#].*$/, ''));
        if (!traceFile(decoded)) throw new Error('Unsupported source location.');
      }
      const hit = await resolveLocation(file, line);
      if (!button.isConnected || !button.getClientRects().length) return;
      if (!hit) {
        fail('No unique source match in this workspace.');
        return;
      }
      if (!(await verify({ repo: 'r0', path: hit.path, line })) || !button.isConnected) return;
      if (view === 'Verify') return;
      if (view === 'Assist' && ask) {
        const detail = await api().query({ type: 'detail', path: hit.path });
        if (detail.lines < line) {
          fail('The recorded line is outside the current file.');
          return;
        }
        const rows = await api().query({ type: 'source', path: hit.path, start: line, count: 1 });
        if (!button.isConnected || !button.getClientRects().length) return;
        if (!rows.length) {
          fail('Refresh the index and check the recorded source line.');
          return;
        }
        // Never carry span names, service labels, IDs, raw paths or attributes.
        ask(hit.path, line, {
          stackText: '',
          runtime: span.revision ? { ...runtime, sourceChecked: true } : runtime,
        });
      } else go(hit.path, view, hit.line);
    } catch {
      fail('Could not look up this location.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {note}
      {span.revision && !blocked && (
        <button className="small" disabled={busy} onClick={(e) => jump(e.currentTarget, 'Verify')}>
          Check revision
        </button>
      )}
      <button
        className="small"
        title={file + ' · L' + line}
        disabled={busy || blocked}
        onClick={(e) => jump(e.currentTarget, 'Source')}
      >
        Open source
      </button>
      <button
        className="small"
        title={
          ask
            ? 'Investigate this indexed location with local timing and status'
            : 'Ask Auri about this source location without sharing trace data'
        }
        disabled={busy || blocked}
        onClick={(e) => jump(e.currentTarget, 'Assist')}
      >
        <MessageSquareText size={15} /> {ask ? 'Investigate span' : 'Ask Auri'}
      </button>
      {error && (
        <small role="alert" className="warning">
          {error}
        </small>
      )}
    </>
  );
}

function Waterfall({
  workspace,
  capture,
  save,
  go,
  ask,
}: {
  workspace: string;
  capture: Capture;
  save: (next: Capture) => void;
  go: Go;
  ask?: Ask;
}) {
  const { traces, index, baseline, service, selected, offset } = capture;
  const generation = useContext(IndexRevision);
  const trace = traces[index];
  const comparison = useMemo(
    () =>
      baseline !== undefined && traces[baseline] && baseline !== index
        ? compareTraces(trace, traces[baseline])
        : undefined,
    [index, baseline, trace, traces],
  );
  const rows = useMemo(
    () => (service ? trace.spans.filter((s) => s.service === service) : trace.spans),
    [trace, service],
  );
  const services = useMemo(() => [...new Set(trace.spans.map((s) => s.service))].sort(), [trace]);
  const current = rows.find((s) => s.id === selected) ?? rows[0];
  const parent = trace.spans.find((s) => s.id === current.parent);
  const timings = useMemo(() => traceTiming(trace), [trace]);
  const timing = timings.get(current.id)!;
  const compared = comparison?.selected(current.id);
  const context = comparedSpan(compared);
  const longest = useMemo(
    () => rows.reduce((best, row) => (timings.get(row.id)!.self > timings.get(best.id)!.self ? row : best)),
    [timings, rows],
  );
  const currentIndex = rows.indexOf(current);
  const nextError =
    rows.find((s, i) => i > currentIndex && s.status === 'Error') ?? rows.find((s) => s.status === 'Error');
  const update = (changes: Partial<Capture>) => save({ ...capture, ...changes, active: true });
  const percent = (ns: bigint) => (trace.duration ? (100 * Number(ns)) / Number(trace.duration) : 0);
  function changeService(service: string) {
    const first = trace.spans.find((s) => !service || s.service === service)!;
    update({ service, offset: 0, selected: first.id });
  }
  function changeTrace(index: number) {
    update({ index, baseline: undefined, offset: 0, service: '', selected: traces[index].spans[0].id });
  }
  function jump(span: RecordedSpan) {
    const visible = rows.indexOf(span);
    const index = visible === -1 ? trace.spans.indexOf(span) : visible;
    update({
      offset: page * Math.floor(index / page),
      selected: span.id,
      service: visible === -1 ? '' : service,
    });
  }
  return (
    <>
      <div className="flow-controls">
        <label className="flow-entry">
          Trace
          <select value={index} onChange={(event) => changeTrace(+event.target.value)}>
            {traces.map((item, i) => (
              <option key={item.id} value={i}>
                {item.spans[0].name} · {item.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          Service
          <select
            aria-label="Service"
            value={service}
            onChange={(event) => changeService(event.target.value)}
          >
            <option value="">All services</option>
            {services.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="flow-note">
        {number(rows.length)} of {number(trace.spans.length)} spans · {duration(trace.duration)} elapsed ·{' '}
        {number(trace.errors)} errors in trace
      </p>
      {trace.missing > 0 && (
        <p className="flow-note warning">
          Partial trace. {number(trace.missing)} parent links point outside this recording.
        </p>
      )}
      <TraceComparison
        capture={capture}
        selected={current}
        jump={jump}
        change={(baseline) => update({ baseline })}
        comparison={comparison}
      />
      <div className="recorded-selection">
        <strong className="wrap">{current.name}</strong>
        <p className="wrap">
          {current.service} · {current.status} · starts at +{duration(current.start - trace.start)} · lasts{' '}
          {duration(current.duration)}
        </p>
        <p className="flow-note">
          {duration(timing.self)} estimated self time · wall time outside {timing.children} recorded child{' '}
          {timing.children === 1 ? 'span' : 'spans'}
        </p>
        {context && (
          <p className="flow-note">
            Baseline {context.status} · {context.baseline} elapsed · {context.delta} elapsed change ·{' '}
            {context.selfDelta} self time change
          </p>
        )}
        {compared && !context && (
          <p className="flow-note">
            {!compared.baseline
              ? 'This operation path is absent from the baseline.'
              : 'Repeated calls in this path are compared as a group.'}
          </p>
        )}
        {timing.clipped && (
          <p className="flow-note warning">Child timing extends outside this span. Check service clocks.</p>
        )}
        {current.source && (
          <code className="wrap">
            {current.source.file} · L{current.source.line}
          </code>
        )}
        <div className="recorded-actions">
          <Jump
            key={JSON.stringify([
              trace.id,
              current.id,
              current.source,
              current.revision,
              baseline,
              generation,
            ])}
            workspace={workspace}
            span={current}
            go={go}
            ask={ask}
            runtime={{
              elapsed: duration(current.duration),
              self: duration(timing.self),
              status: current.status,
              longest: current === longest,
              uncertain:
                timing.clipped ||
                trace.missing > 0 ||
                !!(context && (compared?.baseline?.clipped || traces[baseline!].missing)),
              ...(context && { compared: context }),
            }}
          />
          <button
            className="small"
            title="Select the longest estimated self time in the current service filter"
            disabled={current === longest}
            onClick={() => jump(longest)}
          >
            Longest self time
          </button>
          {nextError && (
            <button className="small" disabled={nextError === current} onClick={() => jump(nextError)}>
              Next error
            </button>
          )}
          {parent ? (
            <button title={parent.name} className="small" onClick={() => jump(parent)}>
              <ArrowUp size={14} />
              Parent span
            </button>
          ) : (
            <small>{current.parent ? 'Parent unavailable' : 'Root span'}</small>
          )}
        </div>
      </div>
      <div className="recorded-axis">
        <span>Service / span</span>
        <span>
          <span>0</span>
          <span>{duration(trace.duration)}</span>
        </span>
        <span>Duration</span>
      </div>
      {rows.slice(offset, offset + page).map((span) => (
        <button
          key={span.id}
          className="flow-span recorded-row"
          title={
            span.service +
            ' · ' +
            span.name +
            ' · +' +
            duration(span.start - trace.start) +
            ' · depth ' +
            span.depth
          }
          aria-pressed={span.id === current.id}
          data-status={span.status}
          onClick={() => update({ selected: span.id })}
        >
          <span className="clip" style={{ paddingLeft: Math.min(6, span.depth) * 8 }}>
            <small className="clip">{span.service}</small>
            <span>
              {span.depth > 0 ? '↳ ' : ''}
              {span.name}
            </span>
          </span>
          <span className="recorded-track">
            <i
              style={{ left: percent(span.start - trace.start) + '%', width: percent(span.duration) + '%' }}
            />
          </span>
          <span>
            {duration(span.duration)}
            <small>{span.status}</small>
          </span>
        </button>
      ))}
      {rows.length > page && (
        <div className="recorded-pages">
          <button
            className="icon"
            title="Previous spans"
            disabled={!offset}
            onClick={() => update({ offset: offset - page, selected: rows[offset - page].id })}
          >
            <ChevronLeft size={15} />
          </button>
          {offset + 1}–{Math.min(offset + page, rows.length)} of {number(rows.length)}
          <button
            className="icon"
            title="Next spans"
            disabled={offset + page >= rows.length}
            onClick={() => update({ offset: offset + page, selected: rows[offset + page].id })}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
    </>
  );
}
