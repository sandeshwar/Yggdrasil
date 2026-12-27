import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { partition } from '../map/semantic';
import { number } from '../ui';
import { heat, metrics, type Metric, type Snapshot } from './replay';

type MapProps = {
  rows: Snapshot[];
  metric: Metric;
  peak: number;
  missing: boolean;
  selected: string;
  select: (key: string) => void;
};
const weight = (row: Snapshot) => row.files ?? row.frequency;
const value = (row: Snapshot, metric: Metric) =>
  row[metric] < 0
    ? '—'
    : metric === 'gap'
      ? row.gap + '%'
      : metric === 'ownership'
        ? row.frequency
          ? row.ownership + '%'
          : '—'
        : number(row[metric]);
function unit(row: Snapshot, metric: Metric) {
  switch (metric) {
    case 'frequency':
      return row.frequency === 1 ? 'commit' : 'commits';
    case 'churn':
      return row.churn === 1 ? 'line' : 'lines';
    case 'authors':
      return row.authors === 1 ? 'author' : 'authors';
    case 'exposure':
      return 'exposure';
    case 'complexity':
      return 'peak';
    case 'ownership':
      return 'lead share';
    case 'gap':
      return 'missed';
  }
}

function legend(row: Snapshot, metric: Metric) {
  return [
    row.area.key,
    row.files === null ? '' : number(row.files) + (row.files === 1 ? ' file' : ' files'),
    metrics[metric] + ' ' + value(row, metric),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function Heatmap({ rows, metric, peak, selected, select, missing }: MapProps) {
  // Keep ties in path order when switching overlays. The table retains all
  // entries, including files which disappeared before the selected revision.
  const present = useMemo(
    () =>
      rows
        .filter((row) => weight(row) > 0)
        .sort((a, b) => weight(b) - weight(a) || a.area.key.localeCompare(b.area.key)),
    [rows],
  );
  const tiles = useMemo(
    () =>
      partition(
        present.slice(0, 24).map((row) => ({
          path: row.area.key,
          language: '',
          incoming: 0,
          outgoing: 0,
          weight: 1 + Math.log2(weight(row)),
        })),
        100,
        60,
      ),
    [present],
  );

  return (
    <>
      <div className="ev-map" role="group" aria-label="Historical code heatmap">
        {tiles.map(({ block, x, y, width, height, index }) => {
          const row = present[index];
          const label = legend(row, metric);
          return (
            <button
              className="ev-tile"
              key={block.path}
              data-heat={heat(row[metric], peak, metric)}
              aria-label={label}
              title={label}
              aria-pressed={selected === block.path}
              onClick={() => select(block.path)}
              style={{ left: x + '%', top: y / 0.6 + '%', width: width + '%', height: height / 0.6 + '%' }}
            >
              <strong className="clip">{row.area.label}</strong>
              <span className="clip">
                {row[metric] < 0
                  ? 'No data'
                  : metric === 'ownership' && !row.frequency
                    ? 'No changes'
                    : value(row, metric) + ' ' + unit(row, metric)}
              </span>
              {row.files !== null && (
                <span>
                  {number(row.files)} {row.files === 1 ? 'file' : 'files'}
                </span>
              )}
            </button>
          );
        })}
        {!tiles.length && (
          <div className="empty">
            {missing ? 'No changes yet in this folder.' : 'No files at this revision.'}
          </div>
        )}
      </div>
      <div className="ev-key">
        <span>
          {present.length > tiles.length
            ? 'Largest ' + tiles.length + ' of ' + number(present.length) + ' · '
            : ''}
          Area by {missing ? 'commits' : 'files'} · log scale
        </span>
        <span className="ev-swatches">
          0{' '}
          <span aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <i key={i} data-heat={i} />
            ))}
          </span>{' '}
          {number(peak)}
          {metric === 'ownership' || metric === 'gap' ? '%' : ''}
        </span>
      </div>
    </>
  );
}

const pageSize = 12;
export function Ranking({ rows, metric, peak, selected, select }: MapProps) {
  const [filter, search] = useState('');
  const [page, turn] = useState(0);
  const found = useMemo(
    () => (filter ? rows.filter((row) => row.area.label.toLowerCase().includes(filter.toLowerCase())) : rows),
    [rows, filter],
  );
  const pages = Math.max(1, Math.ceil(found.length / pageSize));
  const current = Math.min(page, pages - 1);
  return (
    <div className="ev-rank">
      <div className="ev-rank-head">
        <input
          aria-label="Filter historical paths"
          placeholder="Find in this folder"
          value={filter}
          maxLength={256}
          onChange={(e) => {
            search(e.target.value);
            turn(0);
          }}
        />
        <small>
          {number(found.length)} {found.length === 1 ? 'path' : 'paths'}
        </small>
        {pages > 1 && (
          <>
            <button
              className="icon"
              aria-label="Previous paths"
              disabled={!current}
              onClick={() => turn(current - 1)}
            >
              <ChevronLeft size={14} />
            </button>
            <small>
              {current + 1}/{pages}
            </small>
            <button
              className="icon"
              aria-label="Next paths"
              disabled={current === pages - 1}
              onClick={() => turn(current + 1)}
            >
              <ChevronRight size={14} />
            </button>
          </>
        )}
      </div>
      <div className="ev-row">
        <span>Path</span>
        <span>Files</span>
        <span>{metrics[metric]}</span>
      </div>
      {found.slice(pageSize * current, pageSize * (current + 1)).map((row) => (
        <button
          className="ev-row"
          key={row.area.key}
          title={legend(row, metric)}
          aria-pressed={row.area.key === selected}
          onClick={() => select(row.area.key)}
        >
          <span className="clip">{row.area.label}</span>
          <span>{row.files === null ? '—' : number(row.files)}</span>
          <span>
            <i data-heat={heat(row[metric], peak, metric)} />
            {value(row, metric)}
          </span>
        </button>
      ))}
      {!found.length && <p className="muted">No matching paths.</p>}
    </div>
  );
}
