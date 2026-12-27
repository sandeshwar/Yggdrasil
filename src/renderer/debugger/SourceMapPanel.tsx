import { useEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import type { DebugFrame } from '../../shared/debugger';
import { base, useQuery, type Go } from '../ui';
import { maxMapBytes, uniqueOriginal, type MapRequest, type MapResponse, type MappedPoint } from './mapTypes';

type Job = { worker: Worker; timer?: number; key: number; location?: string };
type Lookup = { location: string; point?: MappedPoint };

export function SourceMapPanel({ frame, go }: { frame?: DebugFrame; go: Go }) {
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<Job>();
  const [script, bind] = useState('');
  const [loading, busy] = useState(false);
  const [error, fail] = useState('');
  const [mapping, show] = useState<Lookup>();
  const location = frame && JSON.stringify([frame.path, frame.line, frame.column]);
  function dispose() {
    const active = job.current;
    job.current = undefined;
    clearTimeout(active?.timer);
    active?.worker.terminate();
  }
  useEffect(() => dispose, []);
  function remove(reason = '') {
    dispose();
    show(undefined);
    bind('');
    busy(false);
    fail(reason);
  }
  function load(file: File) {
    if (!frame) return;
    remove();
    if (!file.size || file.size > maxMapBytes) {
      fail('Choose a source map up to 4 MiB.');
      return;
    }
    busy(true);
    const path = frame.path;
    try {
      const worker = new Worker(new URL('./sourceMap.worker.ts', import.meta.url), { type: 'module' });
      const active: Job = { worker, key: 0 };
      job.current = active;
      const stop = (message: string) => {
        if (job.current === active) remove(message);
      };
      active.timer = window.setTimeout(() => stop('Reading the source map timed out.'), 10000);
      worker.onmessage = ({ data }: MessageEvent<MapResponse>) => {
        if (job.current !== active) return;
        if (data.kind === 'error') stop(data.message);
        else if (data.kind === 'ready') {
          clearTimeout(active.timer);
          busy(false);
          bind(path);
        } else if (active.location && active.key === data.key)
          show({ location: active.location, point: data.point });
      };
      worker.onerror = worker.onmessageerror = () => stop('Could not process the source map.');
      worker.postMessage({ kind: 'load', file, script: path } satisfies MapRequest);
    } catch {
      remove('Source map import is unavailable.');
    }
  }
  useEffect(() => {
    const active = job.current;
    if (!active || !frame || script !== frame.path || !location) return;
    active.location = location;
    show(undefined);
    active.worker.postMessage({
      kind: 'lookup',
      key: ++active.key,
      line: frame.line,
      column: frame.column,
    } satisfies MapRequest);
    return () => {
      active.location = undefined;
    };
  }, [script, location]);
  if (!frame && !script && !loading && !error) return null;
  const matched = frame && frame.path === script && mapping && mapping.location === location;
  return (
    <section className="debug-map" aria-label="Original source">
      <input
        hidden
        type="file"
        accept=".map,.json,application/json"
        aria-label="Choose source map"
        ref={input}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) load(file);
        }}
      />
      <div className="debug-row">
        <button className="small" disabled={!frame || loading} onClick={() => input.current?.click()}>
          <FileUp size={14} />
          {script ? 'Replace source map' : 'Import source map'}
        </button>
        {(script || loading) && (
          <button className="small" onClick={() => remove()}>
            {loading ? 'Cancel import' : 'Remove map'}
          </button>
        )}
        <span className="flow-note wrap">
          {loading
            ? 'Reading map…'
            : script
              ? 'Mapped script · ' + script
              : 'Choose a version 3 map for the selected frame, up to 4 MiB.'}
        </span>
      </div>
      {error && (
        <p className="flow-note warning" role="alert">
          {error}
        </p>
      )}
      {script && frame && frame.path !== script && (
        <p className="flow-note">Select a frame in {script} or replace the map.</p>
      )}
      {matched &&
        (mapping.point ? (
          <Original point={mapping.point} go={go} />
        ) : (
          <p className="flow-note warning">No supported mapping for this frame.</p>
        ))}
    </section>
  );
}

function Original({ point, go }: { point: MappedPoint; go: Go }) {
  const files = useQuery({ type: 'search', mode: 'files', query: base(point.path) });
  const path = files.data && uniqueOriginal(point.path, files.data);
  const { line, column } = point;
  const source = useQuery(path ? { type: 'source', path, start: line, count: 1 } : null);
  if (files.error || source.error)
    return <p className="flow-note warning">Check the workspace index and the mapped line.</p>;
  if (!files.data || (path && !source.data))
    return (
      <p className="flow-note" role="status">
        Matching original source…
      </p>
    );
  if (!path || !source.data?.length)
    return (
      <p className="flow-note warning wrap">
        No unique indexed match for {point.path} · L{line}.
      </p>
    );
  return (
    <>
      <div className="debug-row">
        <strong className="wrap">
          {path} · L{line} · C{column}
        </strong>
        <button className="small" onClick={() => go(path, 'Source', line)}>
          Disconnect and open original
        </button>
      </div>
      <pre className="debug-command">
        {source.data[0].length > 500 ? source.data[0].slice(0, 500) + '…' : source.data[0]}
      </pre>
      <p className="flow-note">
        From the current index. Verify the build revision. Breakpoints still use the running script.
      </p>
    </>
  );
}
