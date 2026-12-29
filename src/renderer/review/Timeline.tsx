import { sessionStore } from '../session';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, History } from 'lucide-react';
import { validRef } from '../../shared/review';
import type { Workspace } from '../../shared/platform';
import type { TimelineCommit, TimelineResult } from '../../shared/timeline';
import { api, number, Pending, useQuery, type Go } from '../ui';
import './review.css';
import './timeline.css';

type Controls = { go: Go; compare: (base: string, head: string) => void };
const stamp = (commit: TimelineCommit) => commit.date.slice(0, 10);
const title = (commit: TimelineCommit) => stamp(commit) + ' · ' + commit.author + ' · ' + commit.subject;
const ranges = sessionStore<{ head: string; limit: number; hash?: string }>();

export function Timeline({ workspace, go, compare }: Controls & { workspace: Workspace }) {
  const [inputs, edit] = useState(() => ranges.get(workspace) ?? { head: 'HEAD', limit: 40 });
  const [scope, set] = useState(inputs);
  const [version, refresh] = useState(0);
  return (
    <div className="pr-shell">
      <form
        className="pr-bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (!validRef(inputs.head)) return;
          const next = { head: inputs.head, limit: inputs.limit };
          set(next);
          ranges.set(workspace, next);
          refresh((v) => v + 1);
        }}
      >
        <h2>
          <History size={18} />
          Timeline
        </h2>
        <label>
          Head{' '}
          <input
            aria-invalid={!validRef(inputs.head)}
            spellCheck={false}
            autoComplete="off"
            maxLength={256}
            value={inputs.head}
            onChange={(e) => edit({ ...inputs, head: e.target.value })}
          />
        </label>
        <select
          aria-label="History window"
          value={inputs.limit}
          onChange={(e) => edit({ ...inputs, limit: Number(e.target.value) })}
        >
          {[5, 10, 20, 40, 100].map((n) => (
            <option key={n} value={n}>
              Last {n} commits
            </option>
          ))}
        </select>
        <button className="primary" disabled={!validRef(inputs.head)}>
          Load history
        </button>
        <small className="muted">Local commits · First parent</small>
      </form>
      <HistoryWindow
        key={version}
        workspace={workspace}
        head={scope.head}
        limit={scope.limit}
        compare={compare}
        go={go}
      />
    </div>
  );
}

function HistoryWindow({
  workspace,
  head,
  limit,
  go,
  compare,
}: Controls & { workspace: Workspace; head: string; limit: number }) {
  const { data, error } = useQuery({ type: 'timeline', head, limit });
  useEffect(() => {
    if (data && !data.commits.length) ranges.set(workspace, { head, limit });
  }, [data, workspace, head, limit]);
  if (!data) return <Pending error={error} />;
  if (!data.commits.length)
    return (
      <div className="empty">
        <History size={24} />
        <h3>No comparable changes in this window</h3>
        {data.reducedWindow && <p className="warning">Git retried with a shorter history window.</p>}
        <p>
          {data.truncated
            ? 'Only part of the history was checked. Try an earlier head revision or a smaller folder.'
            : data.shallow
              ? 'This checkout is shallow. Earlier commits are unavailable.'
              : 'Try a different revision or branch. Initial snapshots are excluded.'}
        </p>
      </div>
    );
  return <Chart history={data} go={go} compare={compare} workspace={workspace} head={head} limit={limit} />;
}

function Chart({
  history,
  workspace,
  head,
  limit,
  go,
  compare,
}: Controls & { history: TimelineResult; workspace: Workspace; head: string; limit: number }) {
  const commits = history.commits;
  const [selected, pick] = useState(() =>
    Math.max(
      0,
      commits.findIndex((c) => c.hash === ranges.get(workspace)?.hash),
    ),
  );
  const current = commits[selected];
  const peak = Math.max(1, ...commits.map((c) => c.additions + c.deletions));
  const active = useRef<HTMLButtonElement>(null);
  const latest = useRef(0);
  const [notice, warn] = useState('');
  const [rows, show] = useState(8);
  useEffect(() => {
    ranges.set(workspace, { head, limit, hash: current.hash });
    active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    show(8);
    warn('');
    return () => {
      latest.current++;
    };
  }, [workspace, head, limit, current]);
  const stats = useMemo(() => {
    const authors = new Map<string, number>();
    const paths = new Map<string, number>();
    for (const c of commits.slice(selected)) {
      authors.set(c.author, (authors.get(c.author) ?? 0) + 1);
      for (const file of c.files) paths.set(file.path, (paths.get(file.path) ?? 0) + 1);
    }
    const ranked = (map: Map<string, number>) =>
      [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 10);
    return { authors: ranked(authors), paths: ranked(paths), files: paths.size, names: authors.size };
  }, [commits, selected]);
  async function open(path: string) {
    const request = ++latest.current;
    try {
      await api().query({ type: 'detail', path });
      if (latest.current === request) go(path, 'History');
    } catch {
      if (latest.current === request)
        warn(
          'This path is absent from the current index. Use Compare revision to inspect its committed changes.',
        );
    }
  }
  const oldest = commits[commits.length - 1];
  const index = commits.length - 1 - selected;
  return (
    <div className="tl scroll">
      <div className="tl-legend">
        <h3>Lines changed per commit</h3>
        <span className="positive">Added</span>
        <span className="negative">Removed</span>
        <span>
          {commits.length} shown · {head} at {history.head.slice(0, 8)}
        </span>
        {history.truncated && <span>Earlier revisions available</span>}
        {history.reducedWindow && <span className="warning">Git retried with a shorter history window.</span>}
        {history.shallow && <span className="warning">Shallow checkout</span>}
        {!!history.skipped && <span>{number(history.skipped)} changes excluded</span>}
      </div>
      <div className="tl-scrub">
        <div className="tl-bars" style={{ minWidth: Math.max(240, commits.length * 10) }}>
          {[...commits].reverse().map((c) => (
            <button
              key={c.hash}
              ref={c === current ? active : undefined}
              aria-pressed={c === current}
              aria-label={title(c)}
              title={title(c) + ' · +' + c.additions + ' −' + c.deletions}
              onClick={() => pick(commits.indexOf(c))}
            >
              <i style={{ height: (100 * c.additions) / peak + '%' }} />
              <i style={{ height: (100 * c.deletions) / peak + '%' }} />
            </button>
          ))}
        </div>
      </div>
      <div className="tl-slider">
        <button
          className="icon"
          aria-label="Previous commit"
          disabled={current === oldest}
          onClick={() => pick(selected + 1)}
        >
          <ChevronLeft size={16} />
        </button>
        <small>{stamp(oldest)}</small>
        <input
          aria-label="Select revision"
          type="range"
          min={0}
          max={commits.length - 1}
          value={index}
          aria-valuetext={title(current)}
          onChange={(e) => pick(commits.length - 1 - Number(e.target.value))}
        />
        <small>{stamp(commits[0])}</small>
        <button
          className="icon"
          aria-label="Next commit"
          disabled={selected === 0}
          onClick={() => pick(selected - 1)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="tl-columns">
        <section>
          <p className="tl-caption">
            {index + 1} / {commits.length} · {stamp(current)} · {current.hash.slice(0, 8)}
          </p>
          <h2 className="wrap">{current.subject || 'No commit subject'}</h2>
          <p className="wrap">
            {current.author} · {number(current.files.length)} files ·{' '}
            <span className="positive">+{number(current.additions)}</span>{' '}
            <span className="negative">−{number(current.deletions)}</span>
          </p>
          <div className="tl-actions">
            <button className="primary" onClick={() => compare(current.parent, current.hash)}>
              Compare revision
              <ArrowRight size={14} />
            </button>
            {selected !== 0 && (
              <button className="small" onClick={() => compare(current.hash, commits[0].hash)}>
                Compare to latest shown
              </button>
            )}
          </div>
          <h3>Changed paths</h3>
          <p className="muted">Choose a path to open its history in the current checkout.</p>
          {notice && (
            <p role="status" className="warning">
              {notice}
            </p>
          )}
          {current.files.slice(0, rows).map((f) => (
            <button className="tl-path" key={f.path} onClick={() => open(f.path)} title={f.path}>
              <span className="clip">{f.path}</span>
              {f.boundary ? (
                <span title="Moved across an exclusion. Line counts unavailable.">
                  {f.boundary === 'A' ? 'Added' : 'Deleted'}
                </span>
              ) : f.binary ? (
                <span>Binary</span>
              ) : (
                <span className="pr-counts">
                  <span className="positive">+{number(f.additions)}</span>{' '}
                  <span className="negative">−{number(f.deletions)}</span>
                </span>
              )}
            </button>
          ))}
          {current.files.length > rows && (
            <button className="small" onClick={() => show(rows + 50)}>
              Show more paths
            </button>
          )}
        </section>
        <section>
          <p className="tl-caption">
            First {index + 1} of {commits.length} shown
          </p>
          <h3>Frequently changed files · {number(stats.files)} paths</h3>
          <p className="muted">Number of commits per path through the selected revision.</p>
          {stats.paths.map(([path, count]) => (
            <button key={path} title={path} className="tl-ranked" onClick={() => open(path)}>
              <span className="clip">{path}</span>
              <i style={{ width: (100 * count) / stats.paths[0][1] + '%' }} />
              <b>{count}</b>
            </button>
          ))}
          <h3>Contributors · {number(stats.names)} names</h3>
          <p className="muted">Grouped by recorded author name. Merge commits count once.</p>
          {stats.authors.map(([author, count]) => (
            <div key={author} className="tl-ranked">
              <span className="clip" title={author}>
                {author}
              </span>
              <i style={{ width: (100 * count) / stats.authors[0][1] + '%' }} />
              <b>{count}</b>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
