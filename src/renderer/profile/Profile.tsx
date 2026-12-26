import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  CornerDownRight,
  FileUp,
  Flame,
  LoaderCircle,
  Search,
  X,
} from 'lucide-react';
import type { ProfileFrame } from '../../shared/profiles';
import { resolveLocation } from '../Search';
import { number, type Go } from '../ui';
import FlameGraph from './FlameGraph';
import { amount, lineage, location, percent, type Recording, type Result } from './frames';
import './profile.css';

type Id = { row: number; node: number };
const pageSize = 40;

function Hotspots({ data, selected, pick }: { data: Recording; selected: number; pick: (row: number) => void }) {
  const [sort, order] = useState<'self' | 'total'>('self');
  const [query, filter] = useState('');
  const [page, set] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () => data.rows.map(({ name, file }, i) => ({ i, haystack: (name + ' ' + file).toLowerCase() })),
    [data],
  );
  const ranked = useMemo(() => {
    const key = query.trim().toLowerCase();
    return all
      .filter((r) => r.haystack.includes(key))
      .map((r) => r.i)
      .sort((a, b) => data.rows[b][sort] - data.rows[a][sort]);
  }, [all, data, query, sort]);
  const offset = page * pageSize;
  useEffect(() => {
    ref.current!.scrollTop = 0;
  }, [page, query, sort]);
  return (
    <section className="prof-hot">
      <div className="prof-bar">
        <strong>Hotspots</strong>
        <small>{number(ranked.length)}</small>
        <label className="prof-filter">
          <Search size={13} />
          <input
            value={query}
            type="search"
            placeholder="Filter"
            aria-label="Filter hotspots"
            maxLength={150}
            onChange={(e) => {
              filter(e.target.value);
              set(0);
            }}
          />
        </label>
      </div>
      <div className="prof-rank prof-head">
        <span>Function</span>
        {(['self', 'total'] as const).map((s) => (
          <button
            type="button"
            aria-pressed={sort === s}
            key={s}
            title={s === 'self' ? 'Cost in this function' : 'Cost including its calls'}
            onClick={() => {
              order(s);
              set(0);
            }}
          >
            {s === 'self' ? 'Self' : 'Total'}
            {s === sort ? ' ↓' : ''}
          </button>
        ))}
      </div>
      <div ref={ref} className="scroll prof-list">
        {ranked.slice(offset, offset + pageSize).map((i) => {
          const row = data.rows[i];
          const detail = location(row);
          return (
            <button
              type="button"
              key={i}
              className="prof-rank"
              onClick={() => pick(i)}
              aria-pressed={selected === i}
              title={row.name + '\n' + detail}
            >
              <span className="clip">
                {row.name}
                <small className="clip">{detail || 'No file recorded'}</small>
              </span>
              <span title={amount(row.self, data.unit)}>{percent(row.self, data.total)}</span>
              <span title={amount(row.total, data.unit)}>{percent(row.total, data.total)}</span>
              <i style={{ width: Math.min(100, (100 * row[sort]) / data.total) + '%' }} />
            </button>
          );
        })}
        {!ranked.length && <p className="prof-note">No matching functions</p>}
      </div>
      {ranked.length > pageSize && (
        <div className="prof-pages">
          <button
            type="button"
            title="Previous hotspots"
            disabled={!page}
            className="icon"
            onClick={() => set(page - 1)}
          >
            <ChevronLeft size={14} />
          </button>
          {offset + 1}–{Math.min(ranked.length, offset + pageSize)} of {ranked.length}
          <button
            type="button"
            title="Next hotspots"
            disabled={offset + pageSize >= ranked.length}
            className="icon"
            onClick={() => set(page + 1)}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

function Jump({ frame, go }: { frame: ProfileFrame; go: Go }) {
  const [busy, loading] = useState(false);
  const [error, fail] = useState('');
  async function show(button: HTMLButtonElement) {
    loading(true);
    fail('');
    try {
      const hit = await resolveLocation(frame.file, frame.line || 1);
      if (!button.isConnected || !button.getClientRects().length) return;
      if (!hit) fail('No unique match in the current workspace.');
      else go(hit.path, 'Source', hit.line);
    } catch {
      fail('Could not look up this file in the workspace.');
    } finally {
      loading(false);
    }
  }
  if (!frame.file) return <small>No source file recorded</small>;
  return (
    <>
      <button type="button" className="small" onClick={(e) => show(e.currentTarget)} disabled={busy}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <CodeXml size={14} />}Open source
      </button>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
    </>
  );
}

function ProfileView({ data, go }: { data: Recording; go: Go }) {
  const [id, pick] = useState<Id>({ row: 0, node: -1 });
  const [root, zoom] = useState(-1);
  const hotspot = data.rows[id.row];
  const selection = id.node >= 0 ? id.node : (data.hottest[id.row] ?? -1);
  const current = id.node >= 0 ? data.nodes[id.node] : hotspot;
  const frame = id.node >= 0 ? data.nodes[id.node].frame : hotspot;
  const stack = selection >= 0 ? lineage(data, selection) : [];
  const inspect = useCallback(
    (index: number) => {
      if (root >= 0 && !lineage(data, index).includes(root)) zoom(-1);
      pick({ node: index, row: data.nodes[index].row });
    },
    [data, root],
  );
  return (
    <>
      <div className="prof-totals">
        <span>{data.format}</span>
        <span>
          <b>{number(data.samples)}</b> samples
        </span>
        <span>
          <b>{amount(data.total, data.unit)}</b> {data.unit === 'samples' ? 'weighted samples' : 'total'}
        </span>
      </div>
      {data.warnings.map((warning, i) => (
        <p className="prof-warning warning" key={i}>
          {warning}
        </p>
      ))}
      <FlameGraph data={data} selected={selection} root={root} zoom={zoom} inspect={inspect} />
      <div className="prof-base">
        <Hotspots
          data={data}
          selected={id.row}
          pick={(row) => {
            if (root >= 0 && !lineage(data, data.hottest[row]).includes(root)) zoom(-1);
            pick({ row, node: -1 });
          }}
        />
        {current && frame && (
          <section className="prof-detail scroll" key={id.row + ':' + id.node}>
            <div className="prof-bar">
              <strong>Call path</strong>
              <small>{id.node < 0 ? 'Hottest stack' : 'Selected stack'}</small>
            </div>
            <h3>{frame.name}</h3>
            {frame.file && <p className="muted">{location(frame)}</p>}
            <div className="prof-numbers">
              <span>
                Self <b>{amount(current.self, data.unit)}</b>
              </span>
              <span>
                Total <b>{amount(current.total, data.unit)}</b>
              </span>
            </div>
            <Jump frame={frame} go={go} />
            <div className="prof-trail">
              {stack.map((node, i) => {
                const caller = data.nodes[node].frame;
                return (
                  <button
                    key={node}
                    type="button"
                    title={location(caller) || caller.name}
                    disabled={node === selection}
                    onClick={() => inspect(node)}
                  >
                    {i ? <CornerDownRight size={14} /> : <ArrowRight size={14} />}
                    <span className="clip">{caller.name}</span>
                  </button>
                );
              })}
              {!stack.length &&
                hotspot &&
                [...hotspot.stack, hotspot].map((f, i) => (
                  <div className="clip" key={i}>
                    {f.name}
                  </div>
                ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}

type Job = { worker: Worker; timer: number };
export default function Profile({ go }: { go: Go }) {
  const input = useRef<HTMLInputElement>(null);
  const job = useRef<Job>();
  const [active, set] = useState<{ data: Recording; name: string; revision: number }>();
  const [busy, loading] = useState(false);
  const [error, fail] = useState('');
  const [drag, highlight] = useState(false);
  const stop = useCallback(() => {
    if (job.current) {
      clearTimeout(job.current.timer);
      job.current.worker.terminate();
      job.current = undefined;
    }
  }, []);
  useEffect(() => stop, [stop]);

  function load(file: File) {
    stop();
    fail('');
    loading(true);
    try {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      function finish(result: Result) {
        if (job.current?.worker !== worker) return;
        stop();
        loading(false);
        if ('error' in result) fail(result.error);
        else set((old) => ({ data: result.data, name: file.name, revision: (old?.revision ?? 0) + 1 }));
      }
      job.current = {
        worker,
        timer: window.setTimeout(
          () => finish({ error: 'Profile analysis timed out. Try a smaller capture.' }),
          30000,
        ),
      };
      worker.onmessage = ({ data }: MessageEvent<Result>) => finish(data);
      worker.onerror = () =>
        finish({ error: 'Could not analyze this profile. Try a smaller V8 or Speedscope capture.' });
      worker.onmessageerror = () => finish({ error: 'Could not read profile results.' });
      worker.postMessage(file);
    } catch {
      stop();
      loading(false);
      fail('Profile analysis is unavailable in this session.');
    }
  }

  return (
    <div
      className={'prof-view scroll' + (drag ? ' prof-drag' : '')}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files')) highlight(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) highlight(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        highlight(false);
        const file = e.dataTransfer.files[0];
        if (file) load(file);
      }}
    >
      <input
        ref={input}
        type="file"
        hidden
        accept=".cpuprofile,.json,.speedscope,application/json"
        aria-label="Select CPU profile"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) load(file);
        }}
      />
      {busy && (
        <div className="prof-progress" role="status">
          <LoaderCircle size={18} className="spin" />
          Analyzing profile…
          <button
            className="small"
            onClick={() => {
              stop();
              loading(false);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div className="prof-warning warning" role="alert">
          {error}
        </div>
      )}
      {active ? (
        <>
          <div className="prof-bar prof-header">
            <Flame size={18} />
            <strong className="clip" title={active.name}>
              {active.name}
            </strong>
            <div className="prof-spacer" />
            <button type="button" className="small" onClick={() => input.current?.click()} disabled={busy}>
              <FileUp size={15} />
              Import profile
            </button>
            <button
              type="button"
              className="icon"
              title="Clear profile"
              disabled={busy}
              onClick={() => {
                fail('');
                set(undefined);
              }}
            >
              <X size={16} />
            </button>
          </div>
          <ProfileView key={active.revision} data={active.data} go={go} />
        </>
      ) : (
        <div className="prof-welcome">
          <div className="prof-drop">
            <Activity size={32} />
            <h2>Explore a CPU profile</h2>
            <p>Find expensive calls, follow their call paths and open matching files in this workspace.</p>
            <button type="button" className="primary" onClick={() => input.current?.click()} disabled={busy}>
              <FileUp size={15} />
              Import profile
            </button>
            <small>Or drop a V8 .cpuprofile or sampled Speedscope JSON here. Up to 16 MiB.</small>
          </div>
          <p className="muted">Profiles stay in memory on this device.</p>
        </div>
      )}
    </div>
  );
}
