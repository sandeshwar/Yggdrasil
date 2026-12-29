import { workspaceSession } from '../session';
import { useContext, useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type { RecordedSpan, RecordedTrace } from '../../shared/otlp';
import type { FleetLocation } from '../../shared/fleet';
import type { RepoInfo } from '../../shared/repositories';
import { RESULT_LIMIT } from '../../shared/platform';
import {
  routeCandidates,
  serviceIdentity,
  servicePairs,
  servicePath,
  traceFile,
  type Crossing,
} from '../../shared/requests';
import { api, IndexRevision, message, number, useQuery } from '../ui';
import { baselineIndex } from '../../shared/traceComparison';
import { useDeployment } from '../flow/Deployment';
import { Recorded, duration } from '../flow/Recorded';
import { TRACE_PAGE_SIZE as pageSize, type Capture } from '../flow/captures';
import { Evidence, type SystemsProps } from './Evidence';

type Props = SystemsProps & { repos: RepoInfo[] };
const aliases = new WeakMap<RecordedTrace[], Map<string, string>>();

const rowLimit = 50;

export function Requests(props: Props) {
  return (
    <section aria-label="Distributed requests">
      <Recorded
        session={workspaceSession(props.workspace)}
        go={props.go}
        view={(capture, save) => (
          <Traffic
            {...props}
            capture={capture}
            save={save}
            key={capture.filename + '-' + capture.traces[0].id}
          />
        )}
      />
    </section>
  );
}

function Traffic({ capture, save, ...props }: Props & { capture: Capture; save: (next: Capture) => void }) {
  const { traces } = capture;
  const data = useMemo(() => servicePairs(traces), [traces]);
  const [filter, find] = useState('');
  const [problems, errorsOnly] = useState(false);
  const [page, offset] = useState(0);
  const [pick, set] = useState<Crossing>();
  const [mappings, bind] = useState(() => aliases.get(traces) ?? new Map<string, string>());
  useEffect(() => {
    bind(aliases.get(traces) ?? new Map<string, string>());
    set(undefined);
    find('');
    offset(0);
    errorsOnly(false);
  }, [traces]);
  const rows = data.rows.filter(
    (row) =>
      (!problems || row.failures) &&
      (row.from + ' ' + row.to).toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const selected = pick && rows.find((row) => row.calls.includes(pick));
  const pair = selected || rows[0];
  const calls = pair?.calls.filter((call) => !problems || call.child.status === 'Error') ?? [];
  const index = Math.max(0, pick ? calls.indexOf(pick) : -1);
  const call = calls[index];
  function select(next: Crossing, compare = false) {
    set(next);
    const spanIndex = next.trace.spans.indexOf(next.child);
    save({
      ...capture,
      active: true,
      index: next.index,
      baseline: compare ? baselineIndex(traces, next.index) : undefined,
      service: '',
      selected: next.child.id,
      offset: pageSize * Math.floor(spanIndex / pageSize),
    });
  }
  return (
    <>
      <div className="fleet-summary">
        <span>
          <b>{number(data.total)}</b> {data.total === 1 ? 'crossing' : 'crossings'}
        </span>
        <span>
          <b>{number(data.services)}</b> {data.services === 1 ? 'service' : 'services'}
        </span>
        <span>
          <b>{number(traces.length)}</b> {traces.length === 1 ? 'trace' : 'traces'}
        </span>
      </div>
      <p className="sys-legend">
        Each crossing joins a recorded parent and child in different named services. The 95th percentile
        measures child duration, including downstream work.
      </p>
      {(data.missing > 0 || data.unnamed > 0) && (
        <p className="warning">
          {number(data.missing)} missing parents · {number(data.unnamed)} unnamed service spans. Incomplete
          connections are excluded.
        </p>
      )}
      {!data.rows.length ? (
        <p className="sys-legend">
          No cross-service parent and child pairs found. Inspect individual spans in Flow → Recorded trace.
        </p>
      ) : (
        <>
          <div className="sys-bar sys-filter">
            <label className="sys-search">
              <Search size={14} aria-hidden />
              <input
                type="search"
                placeholder="Filter service pairs"
                aria-label="Filter service pairs"
                maxLength={256}
                value={filter}
                onChange={(e) => {
                  find(e.target.value);
                  set(undefined);
                  offset(0);
                }}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={problems}
                onChange={(e) => {
                  errorsOnly(e.target.checked);
                  set(undefined);
                  offset(0);
                }}
              />{' '}
              Error spans only
            </label>
          </div>
          {!call || !pair ? (
            <p>No matching crossings.</p>
          ) : (
            <div className="req-layout">
              <nav className="fleet-results" aria-label="Service pairs">
                <header className="sys-bar">
                  <b>
                    {page + 1}–{Math.min(rows.length, page + rowLimit)} of {number(rows.length)}{' '}
                    {rows.length === 1 ? 'pair' : 'pairs'}
                  </b>
                  <button
                    className="icon"
                    aria-label="Previous pairs"
                    disabled={!page}
                    onClick={() => {
                      offset(page - rowLimit);
                      select(
                        rows[page - rowLimit].calls.find((c) => !problems || c.child.status === 'Error')!,
                      );
                    }}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    className="icon"
                    aria-label="Next pairs"
                    disabled={page + rowLimit >= rows.length}
                    onClick={() => {
                      offset(page + rowLimit);
                      select(
                        rows[page + rowLimit].calls.find((c) => !problems || c.child.status === 'Error')!,
                      );
                    }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </header>
                <div className="scroll">
                  {rows.slice(page, page + rowLimit).map((row, i) => (
                    <button
                      key={i}
                      className="fleet-match"
                      aria-pressed={pair === row}
                      onClick={() => select(row.calls.find((c) => !problems || c.child.status === 'Error')!)}
                    >
                      <strong className="wrap">
                        {row.from} → {row.to}
                      </strong>
                      <small>
                        {number(row.calls.length)} total ·{' '}
                        <span className={row.failures ? 'warning' : ''}>
                          {number(row.failures)} {row.failures === 1 ? 'error' : 'errors'}
                        </span>{' '}
                        · p95 {duration(row.p95)}
                      </small>
                    </button>
                  ))}
                </div>
              </nav>
              <section className="req-detail" aria-label="Crossing detail">
                <div className="sys-bar">
                  <button
                    className="icon"
                    aria-label="Previous crossing"
                    disabled={!index}
                    onClick={() => select(calls[index - 1])}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>
                    {index + 1} of {number(calls.length)} · Slowest first
                  </span>
                  <button
                    className="icon"
                    aria-label="Next crossing"
                    disabled={index + 1 >= calls.length}
                    onClick={() => select(calls[index + 1])}
                  >
                    <ChevronRight size={14} />
                  </button>
                  <button
                    className="small"
                    title="Select this span in Flow → Recorded trace"
                    onClick={() => {
                      select(call);
                      if (props.workspace.entry) props.go(props.workspace.entry, 'Flow', 1);
                    }}
                    disabled={!props.workspace.entry}
                  >
                    Open waterfall
                  </button>
                  {traces.length > 1 && (
                    <button
                      className="small"
                      disabled={!props.workspace.entry}
                      onClick={() => {
                        select(call, true);
                        if (props.workspace.entry) props.go(props.workspace.entry, 'Flow', 1);
                      }}
                    >
                      Compare traces
                    </button>
                  )}
                </div>
                <p className="sys-legend wrap">Trace {call.trace.id}</p>
                <CrossingDetail
                  key={JSON.stringify([call.trace.id, call.child.id, call.index])}
                  {...props}
                  call={call}
                  serviceLabel={data.serviceLabel}
                  mappings={mappings}
                  map={(service, repo) => {
                    const next = new Map(mappings);
                    if (repo) next.set(service, repo);
                    else next.delete(service);
                    bind(next);
                    aliases.set(traces, next);
                  }}
                />
              </section>
            </div>
          )}
        </>
      )}
    </>
  );
}

function CrossingDetail({
  call,
  map,
  mappings,
  serviceLabel,
  ...props
}: Props & {
  call: Crossing;
  map: (service: string, repo: string) => void;
  mappings: Map<string, string>;
  serviceLabel: (span: RecordedSpan) => string;
}) {
  const path = useMemo(() => servicePath(call), [call]);
  const [source, focus] = useState<'child' | 'parent'>('child');
  const span = call[source];
  const { repos } = props;
  const service = serviceIdentity(span);
  const alias = repos.find((r) => r.alias === mappings.get(service))?.alias ?? '';
  return (
    <>
      {path.length > 2 && (
        <div className="req-path wrap">
          {path.length > 8 && '… → '}
          {path.slice(-8).map(serviceLabel).join(' → ')}
        </div>
      )}
      <div className="req-spans">
        {(['parent', 'child'] as const).map((side) => {
          const s = call[side];
          return (
            <button
              key={side}
              aria-pressed={source === side}
              onClick={() => focus(side)}
              aria-label={(side === 'parent' ? 'Caller' : 'Receiver') + ' · ' + serviceLabel(s)}
            >
              <small className="wrap">
                {side === 'parent' ? 'Caller' : 'Receiver'} · {serviceLabel(s)}
              </small>
              <strong className="wrap">{s.name}</strong>
              <small className={s.status === 'Error' ? 'warning' : ''}>
                {s.status} · {duration(s.duration)}
              </small>
            </button>
          );
        })}
        <ArrowRight size={16} aria-hidden />
      </div>
      {repos.length > 1 && (
        <div className="sys-bar req-map">
          <label>
            Repository for {serviceLabel(span)}
            <select
              value={alias}
              aria-label="Service repository"
              onChange={(e) => map(service, e.target.value)}
            >
              <option value="">All linked sources</option>
              {repos.map((r) => (
                <option key={r.alias} value={r.alias}>
                  {r.alias} · {r.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <Locate
        {...props}
        key={JSON.stringify([span.id, alias, span.source, span.name, span.revision])}
        span={span}
        alias={alias}
        receiver={source === 'child'}
      />
    </>
  );
}

function Locate({
  span,
  alias,
  receiver,
  ...props
}: Props & { span: RecordedSpan; alias: string; receiver: boolean }) {
  const { workspace, repos } = props;
  const revision = useContext(IndexRevision);
  const [attempt, retry] = useState(0);
  const [loading, busy] = useState(false);
  const [messageText, inform] = useState('');
  const [locations, show] = useState<FleetLocation[]>([]);
  // An inferred handler can move or disappear even without a recorded file
  // lookup. Require a new selection from the refreshed candidates.
  const [selection, select] = useState<{ point: FleetLocation; revision: typeof revision }>();
  const point = selection?.revision === revision ? selection.point : undefined;
  function open(point?: FleetLocation) {
    select(point && { point, revision });
  }
  const [routes, scan] = useState(false);
  const graph = useQuery(
    routes ? { type: 'systems', dir: '', ...(repos.length > 1 ? { linked: workspace.id } : {}) } : null,
  );
  const inferred = useMemo(
    () => (graph.data ? routeCandidates(span, graph.data.nodes, alias) : []),
    [graph.data, span, alias],
  );
  // Re-run a user-requested lookup when the underlying index changes. Keep
  // the recording and the service mapping intact, and discard stale replies.
  const file = span.source?.file;
  const line = span.source?.line;
  useEffect(() => {
    if (!attempt || file === undefined || line === undefined) return;
    const parsed = traceFile(file);
    if (!parsed) {
      inform('Cannot map this recorded filename.');
      return;
    }
    busy(true);
    inform('');
    show([]);
    open(undefined);
    let live = true;
    async function match(parsed: NonNullable<ReturnType<typeof traceFile>>, line: number) {
      try {
        const lookup = { mode: 'files' as const, query: parsed.name };
        const fleet = workspace.id !== 'demo' ? api().fleet : undefined;
        const result = fleet
          ? await fleet.request({ kind: 'find', workspace: workspace.id, ...lookup })
          : undefined;
        const hits =
          result?.kind === 'matches'
            ? result.hits
            : (await api().query({ type: 'search', ...lookup })).map((h) => ({ ...h, repo: 'r0' }));
        if (!live) return;
        const limited =
          result?.kind === 'matches'
            ? result.partial.some((repo) => !alias || alias === repo)
            : hits.length >= RESULT_LIMIT;
        const found = hits
          .filter((hit) => (!alias || hit.repo === alias) && parsed.matches(hit))
          .map(({ repo, path }) => ({ repo, path, line }));
        show(found);
        if (limited) inform('File lookup reached the result limit. Verify the path or search manually.');
        else if (!found.length)
          inform('No indexed path matches this recording. Check service mapping and revision.');
        else if (found.length > 1) inform('Several paths match. Choose the correct source.');
        else open(found[0]);
      } catch (e) {
        if (live) inform(message(e));
      } finally {
        if (live) busy(false);
      }
    }
    void match(parsed, line);
    return () => {
      live = false;
    };
  }, [file, line, alias, workspace.id, attempt, revision]);
  return (
    <>
      <div className="sys-bar req-lookup">
        {span.source ? (
          <>
            <code className="wrap">
              {span.source.file} · L{span.source.line}
            </code>
            <button className="small" disabled={loading} onClick={() => retry((n) => n + 1)}>
              {loading ? 'Matching…' : 'Match recorded file'}
            </button>
          </>
        ) : (
          <span>No source recorded for this span.</span>
        )}
        {receiver && /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE) \//.test(span.name) && (
          <button className="small" disabled={routes} onClick={() => scan(true)}>
            Find HTTP handlers
          </button>
        )}
      </div>
      {messageText && (
        <p role="status" className="warning">
          {messageText}
        </p>
      )}
      {locations.length > 0 && messageText && (
        <div className="req-links scroll">
          {locations.map((location, i) => (
            <button key={i} className="small wrap" onClick={() => open(location)}>
              {location.repo} / {location.path}
            </button>
          ))}
        </div>
      )}
      {routes && (
        <div className="req-links scroll">
          {!graph.data ? (
            <p className="sys-legend">{graph.error ?? 'Checking indexed routes…'}</p>
          ) : (
            <>
              <p className="sys-legend">
                {inferred.length} inferred handler {inferred.length === 1 ? 'candidate' : 'candidates'} by
                method and path. Verify against the deployed revision.
              </p>
              {(graph.data.limited || graph.data.skipped > 0) && (
                <p className="warning">Partial route scan.</p>
              )}
              {inferred.slice(0, 30).map((node) => (
                <button
                  key={node.id}
                  className="small wrap"
                  onClick={() => open({ repo: node.repo, path: node.path, line: node.line })}
                >
                  {node.repo} / {node.path} · L{node.line} · {node.label}
                </button>
              ))}
              {inferred.length > 30 && <p>Showing the first 30 candidates.</p>}
            </>
          )}
        </div>
      )}
      {point && (
        <SelectedSource
          key={JSON.stringify(point)}
          {...props}
          linked={repos.length > 1}
          point={point}
          revision={span.revision}
        />
      )}
      <p className="sys-legend">
        Source comes from the current index. Auri receives source coordinates only. Recorded timings, IDs and
        service names stay here.
      </p>
    </>
  );
}

function SelectedSource({
  point,
  revision,
  ...props
}: SystemsProps & { point: FleetLocation; revision?: string | null; linked: boolean }) {
  const { verify, note, blocked } = useDeployment(props.workspace.id, revision);
  const [busy, wait] = useState(false);
  const check =
    revision === undefined
      ? undefined
      : async () => {
          wait(true);
          try {
            return await verify(point);
          } finally {
            wait(false);
          }
        };
  return (
    <>
      {note}
      {check && !blocked && (
        <button className="small" disabled={busy} onClick={check}>
          Check revision
        </button>
      )}
      <Evidence {...props} point={point} verify={check} blocked={blocked || busy} />
    </>
  );
}
