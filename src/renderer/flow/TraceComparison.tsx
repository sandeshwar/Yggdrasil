import { useMemo, useState } from 'react';
import { ArrowLeftRight, ChevronLeft, ChevronRight } from 'lucide-react';
import type { RecordedSpan, RecordedTrace } from '../../shared/otlp';
import { baselineIndex, compareTraces, type OperationChange } from '../../shared/traceComparison';
import { duration, type Capture } from './captures';
import { number } from '../ui';

const sample = 8;
const delta = (value: bigint) => (value < 0n ? '−' + duration(-value) : (value ? '+' : '') + duration(value));

export function comparedSpan(row?: OperationChange) {
  if (row?.baseline?.calls !== 1 || row?.current?.calls !== 1) return;
  return {
    status: row.baseline.representative.status,
    baseline: duration(row.baseline.elapsed),
    delta: delta(row.durationDelta),
    selfDelta: delta(row.selfDelta),
  };
}

type Props = {
  capture: Capture;
  change: (baseline?: number) => void;
  selected: RecordedSpan;
  jump: (span: RecordedSpan) => void;
  comparison?: ReturnType<typeof compareTraces>;
};
export function TraceComparison(props: Props) {
  const { capture, change, comparison } = props;
  if (capture.traces.length < 2) return null;
  return (
    <>
      <button
        className="small"
        aria-expanded={!!comparison}
        onClick={() => change(comparison ? undefined : baselineIndex(capture.traces, capture.index))}
      >
        <ArrowLeftRight size={14} /> Compare traces
      </button>
      {comparison && (
        <Comparison {...props} comparison={comparison} key={capture.index + '-' + capture.baseline} />
      )}
    </>
  );
}

function Comparison({
  capture,
  change,
  selected,
  jump,
  comparison,
}: Props & { comparison: ReturnType<typeof compareTraces> }) {
  const { traces, index, baseline } = capture;
  const prior = traces[baseline!],
    current = traces[index];
  const [offset, move] = useState(0);
  const [changesOnly, filter] = useState(false);
  const { rows, added, removed, repeated, clipped } = comparison;
  const visible = useMemo(
    () =>
      changesOnly
        ? rows.filter(
            (row) =>
              !row.current || !row.baseline || row.errorDelta || row.current.calls !== row.baseline.calls,
          )
        : rows,
    [rows, changesOnly],
  );
  return (
    <section aria-label="Trace comparison" className="trace-compare">
      <label>
        Baseline
        <select aria-label="Baseline trace" value={baseline} onChange={(e) => change(Number(e.target.value))}>
          {traces.map((item, i) =>
            index === i ? null : (
              <option key={item.id} value={i}>
                {item.errors ? number(item.errors) + ' errors' : item.spans[0].status} · {item.spans[0].name}{' '}
                · {duration(item.duration)} · {item.id}
              </option>
            ),
          )}
        </select>
      </label>
      <p className="flow-note" role="status">
        {delta(current.duration - prior.duration)} elapsed · {prior.errors} → {current.errors} errors ·{' '}
        {number(added)} new paths · {number(removed)} missing paths
      </p>
      <p className="flow-note">
        All services. Matched by service, span name and parent chain.
        {repeated > 0 && ' Repeated calls are summed. Overlapping time can count more than once.'}
        {prior.spans[0].status === 'Unset' && ' Baseline root has no recorded outcome.'}
      </p>
      {(clipped || current.missing > 0 || prior.missing > 0) && (
        <p className="warning">Missing parents or clock differences can distort the comparison.</p>
      )}
      <div className="recorded-actions">
        <label>
          <input
            type="checkbox"
            checked={changesOnly}
            onChange={(e) => {
              move(0);
              filter(e.target.checked);
            }}
          />{' '}
          Call or error count changed
        </label>
        {visible.length > sample && (
          <div className="recorded-pages">
            <button
              className="icon"
              aria-label="Previous comparisons"
              disabled={!offset}
              onClick={() => move(offset - sample)}
            >
              <ChevronLeft size={14} />
            </button>
            {offset + 1}–{Math.min(visible.length, offset + sample)} of {number(visible.length)}
            <button
              className="icon"
              aria-label="Next comparisons"
              disabled={offset + sample >= visible.length}
              onClick={() => move(offset + sample)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="trace-compare-row">
        <span>Operation</span>
        <span>Calls</span>
        <span>Errors</span>
        <span>Self time Δ</span>
      </div>
      {visible.slice(offset, offset + sample).map((row) => {
        const { current: now, baseline: before } = row;
        const span = (now ?? before)!.representative;
        const title =
          (row.parent ? row.parent.service + ' / ' + row.parent.name + ' → ' : '') +
          span.service +
          ' / ' +
          span.name;
        return (
          <button
            type="button"
            key={JSON.stringify([!!now, span.id])}
            className="trace-compare-row"
            title={title}
            disabled={!now}
            aria-pressed={comparison.selected(selected.id) === row}
            onClick={() => jump(span)}
          >
            <span className="clip">
              <small className="clip">
                {row.parent ? row.parent.service + ' → ' : ''}
                {span.service}
              </small>
              {span.name}
            </span>
            <span>
              {before?.calls ?? 0} → {now?.calls ?? 0}
            </span>
            <span data-regression={row.errorDelta > 0}>
              {before?.errors ?? 0} → {now?.errors ?? 0}
            </span>
            <span>{!now ? 'Missing' : !before ? 'New' : delta(row.selfDelta)}</span>
          </button>
        );
      })}
      {!visible.length && <p className="flow-note">No call or error count changed.</p>}
      <p className="flow-note">
        Baseline → current. Select a row to see the first error or first call in the current trace.
      </p>
    </section>
  );
}
