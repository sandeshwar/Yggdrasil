import { sessionStore } from '../session';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  GitCompareArrows,
  History,
  Pause,
  Play,
  X,
} from 'lucide-react';
import { validRef } from '../../shared/review';
import { type EvolutionResult, validEvolutionDir } from '../../shared/evolution';
import type { Workspace } from '../../shared/platform';
import { api, number, Pending, useQuery, type Go } from '../ui';
import { Heatmap, Ranking } from './Heatmap';
import { atFrame, hottest, metrics, replay, type Metric, type Snapshot } from './replay';
import '../review/review.css';
import { Report } from './Report';
import { overlays, type Coverage } from './coverage';
import './evolution.css';

interface Props {
  workspace: Workspace;
  go: Go;
  compare: (base: string, head: string) => void;
}
type Range = { head: string; dir: string; limit: number };
type ViewState = {
  range: Range;
  folder: string;
  frame?: string;
  starting: boolean;
  selected: string;
  metric: Metric;
};
const sessions = sessionStore<ViewState>();

export function Evolution(props: Props) {
  const [inputs, edit] = useState<Range>(
    () => sessions.get(props.workspace)?.range ?? { head: 'HEAD', dir: '', limit: 40 },
  );
  const [range, load] = useState(inputs);
  const [version, refresh] = useState(0);
  const valid = validRef(inputs.head) && validEvolutionDir(inputs.dir);
  return (
    <div className="pr-shell ev">
      <form
        className="pr-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          sessions.delete(props.workspace);
          load(inputs);
          refresh((n) => n + 1);
        }}
      >
        <h2>
          <History size={18} />
          Time machine
        </h2>
        <label>
          Head
          <input
            value={inputs.head}
            maxLength={256}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={!validRef(inputs.head)}
            onChange={(e) => edit({ ...inputs, head: e.target.value })}
          />
        </label>
        <label>
          Folder
          <input
            value={inputs.dir}
            maxLength={4096}
            spellCheck={false}
            autoComplete="off"
            placeholder="Entire workspace"
            aria-invalid={!validEvolutionDir(inputs.dir)}
            onChange={(e) => edit({ ...inputs, dir: e.target.value })}
          />
        </label>
        <select
          aria-label="Time machine window"
          value={inputs.limit}
          onChange={(e) => edit({ ...inputs, limit: Number(e.target.value) })}
        >
          {[5, 10, 20, 40, 100].map((n) => (
            <option key={n} value={n}>
              Last {n} commits
            </option>
          ))}
        </select>
        <button className="primary" disabled={!valid}>
          Load revisions
        </button>
        {!valid && (
          <small className="warning">Use a local revision and a relative folder such as src/lib.</small>
        )}
      </form>
      <HistoryWindow key={version} range={range} {...props} />
    </div>
  );
}

function HistoryWindow(props: Props & { range: Range }) {
  const { data, error } = useQuery({ type: 'evolution', ...props.range });
  // The upload belongs to this loaded view and its resolved inventory, even
  // when a background read temporarily unmounts the player.
  const [overlay, setOverlay] = useState<{ head: string; report: Coverage }>();
  useEffect(() => {
    if (data && overlay && (data.head !== overlay.head || !data.tip)) setOverlay(undefined);
  }, [data, overlay]);
  useEffect(() => {
    if (data && !data.commits.length && !data.tip?.length) {
      const saved = sessions.get(props.workspace);
      if (saved)
        sessions.set(props.workspace, {
          ...saved,
          frame: undefined,
          starting: false,
          selected: '',
          folder: props.range.dir,
        });
    }
  }, [data, props.workspace, props.range]);
  if (!data) return <Pending error={error} />;
  if (!data.commits.length && !data.tip?.length)
    return (
      <div className="empty">
        <h3>No history to show</h3>
        {data.reducedWindow && <p className="warning">Git retried with a shorter history window.</p>}
        <p>
          {data.tip === null
            ? 'The file inventory is unavailable. Load a smaller folder.'
            : 'Check the folder and revision.'}
        </p>
      </div>
    );
  return (
    <Player
      {...props}
      history={data}
      report={data.tip && overlay?.head === data.head ? overlay.report : undefined}
      load={(report) => setOverlay(report && { head: data.head, report })}
    />
  );
}

function Player({
  history,
  report,
  load,
  range,
  workspace,
  go,
  compare,
}: Props & { range: Range; history: EvolutionResult; report?: Coverage; load: (report?: Coverage) => void }) {
  const commits = history.commits;
  const end = commits.length;
  const start = commits[0]?.parent ?? history.head;
  const session = sessions.get(workspace);
  const [frame, seek] = useState(() => {
    // A commit that just fell off the window can become its starting tree.
    if (session?.starting && session.frame === start) return 0;
    const index = commits.findIndex((c) => c.hash === session?.frame);
    return index < 0 ? end : index + 1;
  });
  const [playing, play] = useState(false);
  const [speed, pace] = useState(1200);
  const [mode, change] = useState<Metric>(session?.metric ?? 'churn');
  const active = frame === end ? report : undefined;
  const metric = mode in overlays && !active ? 'churn' : mode;
  function importReport(data?: Coverage) {
    if (data) {
      jump(end);
      change('gap');
    } else if (mode in overlays) change('churn');
    load(data);
  }
  const [folder, scope] = useState(session?.folder ?? range.dir);
  const [selected, pick] = useState(session?.selected ?? '');
  const [notice, warn] = useState('');
  const request = useRef(0);
  const tape = useMemo(() => replay(history, folder), [history, folder]);
  const { rows, summary, peak } = useMemo(
    () => atFrame(tape, frame, metric, active),
    [tape, frame, metric, active],
  );
  const focus = rows.find((r) => r.area.key === selected) ?? summary;
  const current = commits[frame - 1];
  const hash = current?.hash ?? start;
  const label = current
    ? current.subject || 'Untitled commit'
    : end
      ? 'Starting snapshot'
      : 'Committed snapshot';
  useEffect(() => {
    sessions.set(workspace, {
      range,
      frame: hash,
      starting: frame === 0,
      folder,
      selected,
      metric: mode in overlays && !report ? 'churn' : mode,
    });
    warn('');
    return () => {
      request.current++;
    };
  }, [workspace, range, hash, frame, folder, selected, mode, report]);
  useEffect(() => {
    if (!playing) return;
    if (frame >= end) {
      play(false);
      return;
    }
    const id = setTimeout(() => seek((f) => Math.min(end, f + 1)), speed);
    return () => clearTimeout(id);
  }, [playing, frame, end, speed]);
  function jump(index: number) {
    play(false);
    seek(index);
  }
  function move(dir: string) {
    play(false);
    pick('');
    scope(dir);
  }
  function select(path: string) {
    play(false);
    pick(path === selected ? '' : path);
  }
  async function open(path: string) {
    play(false);
    const seq = ++request.current;
    try {
      await api().query({ type: 'detail', path });
      if (seq === request.current) go(path, 'Source', 1);
    } catch {
      if (seq === request.current)
        warn(
          'This path is absent from the current index. Compare its last change to see the committed patch.',
        );
    }
  }
  const layer = { rows, metric, peak, selected, select, missing: summary.files === null };
  const parent = folder.slice(0, Math.max(0, folder.lastIndexOf('/')));
  return (
    <div className="ev-body scroll">
      <div className="ev-transport">
        <button
          className="small"
          disabled={!end}
          aria-label={playing ? 'Pause history' : 'Play history'}
          onClick={() => {
            if (!playing && frame === end) seek(0);
            play(!playing);
          }}
        >
          {playing ? (
            <>
              <Pause size={14} />
              Pause
            </>
          ) : (
            <>
              <Play size={14} />
              Play
            </>
          )}
        </button>
        <button
          className="icon"
          aria-label="Previous snapshot"
          disabled={!frame}
          onClick={() => jump(frame - 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <input
          aria-label="Revision snapshot"
          aria-valuetext={label + ' · ' + hash.slice(0, 8)}
          type="range"
          min={0}
          max={end}
          disabled={!end}
          value={frame}
          onChange={(e) => jump(Number(e.target.value))}
        />
        <button
          className="icon"
          aria-label="Next snapshot"
          disabled={frame === end}
          onClick={() => jump(frame + 1)}
        >
          <ChevronRight size={16} />
        </button>
        <span>
          {frame + 1} / {end + 1}
        </span>
        <select aria-label="Playback speed" value={speed} onChange={(e) => pace(Number(e.target.value))}>
          <option value={2400}>0.5×</option>
          <option value={1200}>1×</option>
          <option value={600}>2×</option>
        </select>
      </div>
      <div className="ev-caption">
        <div>
          <h2 className="clip" title={label}>
            {label}
          </h2>
          <p className="clip">
            <code>{hash.slice(0, 8)}</code>
            {current && ' · ' + current.date.slice(0, 10) + ' · ' + current.author} · First parent
          </p>
        </div>
        {current && (
          <button className="small" onClick={() => compare(current.parent, current.hash)}>
            <GitCompareArrows size={14} />
            Compare revision
          </button>
        )}
        {frame > 1 && (
          <button className="small" onClick={() => compare(start, hash)}>
            Compare from start
          </button>
        )}
      </div>
      {(!end ||
        history.shallow ||
        history.skipped > 0 ||
        history.truncated ||
        history.reducedWindow ||
        history.tip === null) && (
        <div className="ev-notes">
          {!end && <span>No comparable changes. Initial snapshots are excluded from churn.</span>}
          {history.shallow && <span>Shallow checkout</span>}
          {history.truncated && <span>Earlier revisions available</span>}
          {history.reducedWindow && (
            <span className="warning">Git retried with a shorter history window.</span>
          )}
          {!!history.skipped && (
            <span>
              {number(history.skipped)} {history.skipped === 1 ? 'change' : 'changes'} excluded
            </span>
          )}
          {history.tip === null && (
            <span className="warning">
              File inventory unavailable. Showing activity only. Load a smaller folder for file counts.
            </span>
          )}
        </div>
      )}
      <div className="ev-columns">
        <section>
          <div className="ev-focus">
            {folder !== range.dir && (
              <button className="icon" aria-label="Parent folder" onClick={() => move(parent)}>
                <ArrowLeft size={15} />
              </button>
            )}
            <h3 className="clip" title={folder || workspace.name}>
              {folder ? folder + '/' : workspace.name}
            </h3>
            <select
              aria-label="Heatmap metric"
              value={metric}
              onChange={(e) => change(e.target.value as Metric)}
            >
              {Object.entries(metrics)
                .filter(([key]) => active || !(key in overlays))
                .map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
            </select>
          </div>
          <Heatmap {...layer} />
          {history.tip && (
            <Report
              tip={history.tip}
              head={history.head}
              active={frame === end}
              report={report}
              load={importReport}
              stop={() => play(false)}
            />
          )}
          <Ranking key={folder} {...layer} />
        </section>
        <section>
          <div className="ev-focus">
            <h3 className="clip" title={focus.area.key}>
              {focus === summary ? 'Folder overview' : focus.area.label}
            </h3>
            {focus !== summary && (
              <>
                {focus.area.folder ? (
                  <button className="small" onClick={() => move(focus.area.key.slice(0, -1))}>
                    <FolderOpen size={14} />
                    Explore folder
                  </button>
                ) : (
                  <button className="small" onClick={() => open(focus.area.key)}>
                    Current source <ArrowUpRight size={14} />
                  </button>
                )}
                <button className="icon" aria-label="Clear focus" onClick={() => pick('')}>
                  <X size={15} />
                </button>
              </>
            )}
          </div>
          {active && (
            <div className="ev-quality">
              {focus.reported ? (
                <>
                  <h3>
                    Coverage · {number(focus.reported)} of {number(focus.files ?? 0)}{' '}
                    {focus.files === 1 ? 'file' : 'files'}
                  </h3>
                  <p>
                    {number(focus.missed)} of {number(focus.lines)} reported{' '}
                    {focus.lines === 1 ? 'line' : 'lines'} missed.{' '}
                    {metric === 'exposure'
                      ? 'Exposure sums missed lines times commits per path.'
                      : metric === 'complexity'
                        ? 'Peak positive class complexity in the report.'
                        : 'Gaps use reported lines only.'}
                  </p>
                </>
              ) : (
                <p>No coverage here.</p>
              )}
            </div>
          )}
          <Details key={focus.area.key} {...{ history, focus, frame, jump, compare, open, notice }} />
        </section>
      </div>
    </div>
  );
}

function Details({
  history,
  focus,
  frame,
  jump,
  compare,
  open,
  notice,
}: {
  history: EvolutionResult;
  focus: Snapshot;
  frame: number;
  jump: (frame: number) => void;
  compare: Props['compare'];
  open: (path: string) => void;
  notice: string;
}) {
  const [limit, show] = useState(6);
  const events = new Map(focus.area.activity.map((event) => [event.frame, event]));
  const authors = [...focus.contributions].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const paths = useMemo(() => hottest(focus, frame), [focus, frame]);
  const peak = Math.max(1, ...focus.area.activity.map((e) => e.additions + e.deletions));
  return (
    <div className="ev-details">
      <div className="ev-stats">
        <div>
          Files
          <strong>
            {focus.files === null ? '—' : number(focus.files)}{' '}
            {focus.delta !== 0 && (
              <small className={focus.delta > 0 ? 'positive' : 'negative'}>
                {focus.delta > 0 ? '+' : ''}
                {number(focus.delta)}
              </small>
            )}
          </strong>
        </div>
        <div>
          Churn<strong>{number(focus.churn)}</strong>
        </div>
        <div>
          Commits<strong>{number(focus.frequency)}</strong>
        </div>
        <div>
          Authors<strong>{number(focus.authors)}</strong>
        </div>
      </div>
      <p>
        Through this snapshot · <span className="positive">+{number(focus.additions)}</span>{' '}
        <span className="negative">−{number(focus.deletions)}</span> lines
      </p>
      {!!focus.uncounted && (
        <p>
          {number(focus.uncounted)} {focus.uncounted === 1 ? 'change' : 'changes'} without line counts
        </p>
      )}
      {history.commits.length > 0 && (
        <>
          <h3>Churn by revision</h3>
          <div className="ev-bars" aria-label="Lines changed per commit" role="group">
            {history.commits.map((c, index) => {
              const event = events.get(index + 1);
              const lines = event ? event.additions + event.deletions : 0;
              const title =
                c.date.slice(0, 10) +
                ' · ' +
                c.subject +
                ' · ' +
                number(lines) +
                (lines === 1 ? ' line' : ' lines');
              return (
                <button
                  key={c.hash}
                  title={title}
                  aria-label={title}
                  tabIndex={-1}
                  aria-pressed={frame === index + 1}
                  data-future={frame < index + 1}
                  onClick={() => jump(index + 1)}
                >
                  <i style={{ height: event ? Math.max(6, (100 * lines) / peak) + '%' : '0' }} />
                </button>
              );
            })}
          </div>
          <p>
            {events.has(frame)
              ? number(events.get(frame)!.files.length) +
                (events.get(frame)!.files.length === 1 ? ' path' : ' paths') +
                ' touched at this step'
              : frame
                ? 'No changes here at this step.'
                : 'Baseline before the first change.'}
          </p>
        </>
      )}
      <h3>Ownership by commit share</h3>
      {authors.length ? (
        authors.slice(0, limit).map(([name, count]) => (
          <div className="ev-contributor" key={name}>
            <span className="clip" title={name}>
              {name || 'Unknown'}
            </span>
            <i style={{ width: (100 * count) / focus.frequency + '%' }} />
            <span>{Math.round((100 * count) / focus.frequency)}%</span>
          </div>
        ))
      ) : (
        <p>No recorded changes in this window yet.</p>
      )}
      <p>Based on author names in this window. A merge counts once under its author.</p>
      <h3>Changed paths · {number(paths.length)}</h3>
      {notice && (
        <p className="warning" role="status">
          {notice}
        </p>
      )}
      {paths.slice(0, limit).map((path) => {
        const change = history.commits[path.last - 1];
        return (
          <div key={path.path} className="ev-path">
            <button
              className="clip"
              title={'Open current source for ' + path.path}
              onClick={() => open(path.path)}
            >
              {path.path}
            </button>
            <span title={path.frequency + (path.frequency === 1 ? ' commit' : ' commits')}>
              {number(path.lines)} {path.lines === 1 ? 'line' : 'lines'}
            </span>
            <button
              className="icon"
              aria-label={'Compare last change to ' + path.path}
              title="Compare last change"
              onClick={() => compare(change.parent, change.hash)}
            >
              <GitCompareArrows size={14} />
            </button>
          </div>
        );
      })}
      {(authors.length > limit || paths.length > limit) && (
        <button className="small" onClick={() => show(limit + 20)}>
          Show more
        </button>
      )}
    </div>
  );
}
