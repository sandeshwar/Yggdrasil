import { Board } from './Board';
import { workspaceSession } from '../session';
import { useEffect, useState, useMemo } from 'react';
import {
  ArrowUpRight,
  Clipboard,
  ClipboardList,
  GitCommitHorizontal,
  Activity,
  Users,
  Code2,
  BookOpen,
  ChevronRight,
} from 'lucide-react';
import { api, number, base, useQuery, Pending, type Go } from '../ui';
import type { Workspace } from '../../shared/platform';
import { summarize, type ActivityLog } from '../../shared/activity';
import type { FeedSnapshot } from '../../shared/live';
import type { OverviewQuery, Overview as Report, FocusFile } from '../../shared/overview';
import './overview.css';

const perspectives = ['Developer', 'Maintainer', 'Leadership'] as const;
type Props = {
  workspace: Workspace;
  go: Go;
  recorded?: ActivityLog;
  openReview: (tab: string) => void;
  ask: (path: string) => void;
  compare: (base: string, head: string) => void;
};
function useSignals(id: string, recorded?: ActivityLog) {
  const [snapshot, set] = useState<FeedSnapshot>();
  const [error, fail] = useState(false);
  useEffect(() => {
    const bridge = api().feed;
    if (!bridge) return;
    let live = true,
      sequence = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      timer = undefined;
      const token = ++sequence;
      bridge.request({ workspace: id, kind: 'snapshot' }).then(
        (data) => {
          if (live && token === sequence) {
            set(data);
            fail(false);
          }
        },
        () => {
          if (live && token === sequence) fail(true);
        },
      );
    };
    refresh();
    const unsubscribe = bridge.onChange((key) => {
      if (key === id && !timer) timer = setTimeout(refresh, 500);
    });
    return () => {
      live = false;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [id]);
  return {
    signals: summarize([...(snapshot?.events ?? []), ...(recorded?.events ?? [])]),
    error,
    dropped: snapshot?.dropped ?? 0,
  };
}

const reason = (row: FocusFile) =>
  row.reason === 'edited'
    ? 'Last update'
    : row.reason === 'importer'
      ? 'Lost import'
      : row.commits
        ? row.commits + (row.commits === 1 ? ' commit' : ' commits')
        : 'Indexed';
function HistoryStrip({ report, compare }: { report: Report; compare: Props['compare'] }) {
  const maximum = Math.max(1, ...report.commits.map((c) => c.added + c.removed));
  return (
    <section className="ov-chart">
      <div>
        <h3>
          <GitCommitHorizontal size={16} />
          Change volume
        </h3>
        <span>{report.commits.length ? 'Older → latest' : 'Local Git'}</span>
      </div>
      {report.commits.length ? (
        <div className="ov-columns">
          {report.commits
            .slice()
            .reverse()
            .map((c) => {
              const title =
                c.hash.slice(0, 7) +
                ' · ' +
                c.subject +
                ' · +' +
                number(c.added) +
                ' −' +
                number(c.removed) +
                ' · ' +
                c.author;
              return (
                <button
                  key={c.hash}
                  title={title}
                  aria-label={'Review ' + title}
                  onClick={() => compare(c.parent, c.hash)}
                >
                  <i style={{ height: (100 * c.added) / maximum + '%' }} />
                  <i style={{ height: (100 * c.removed) / maximum + '%' }} />
                </button>
              );
            })}
        </div>
      ) : (
        <p>{report.historyError || 'No first-parent changes in this history window.'}</p>
      )}
      {!!report.commits.length && (
        <div>
          <span>
            <i /> Added lines
          </span>
          <span>
            <i /> Removed lines
          </span>
          <small>Choose a bar to review that commit</small>
        </div>
      )}
    </section>
  );
}

export default function Overview({ workspace, go, openReview, recorded, ask, compare }: Props) {
  const board = workspace.id === 'demo' ? undefined : api().board;
  const [assignment, assign] = useState<string>();
  const [role, select] = useState<(typeof perspectives)[number]>('Developer');
  const [limit, windowSize] = useState<OverviewQuery['limit']>(30);
  const [owner, filter] = useState('');
  const [selection, inspect] = useState('');
  const [copied, show] = useState('');
  const { data, error } = useQuery({ type: 'overview', limit }, 100);
  const { signals, error: offline, dropped } = useSignals(workspace.id, recorded);
  const owners = useMemo(
    () => Array.from(new Set(data?.files.flatMap((f) => f.owners) ?? [])).sort(),
    [data],
  );
  const team = role === 'Leadership';
  const maintainer = role === 'Maintainer';
  const rows = useMemo(() => {
    const items = (data?.files ?? []).filter(
      (f) => !owner || (owner === '?' ? !f.owners.length : f.owners.includes(owner)),
    );
    if (maintainer) items.sort((a, b) => b.dependents - a.dependents || b.commits - a.commits);
    else if (team) items.sort((a, b) => b.churn - a.churn || b.commits - a.commits);
    return items;
  }, [data, owner, maintainer, team]);
  useEffect(() => {
    show('');
    inspect('');
  }, [role, owner, limit, workspace]);
  useEffect(() => {
    if (owner && owner !== '?' && data && !owners.includes(owner)) filter('');
  }, [data]);
  if (assignment !== undefined && board)
    return (
      <Board
        key={workspace.id}
        workspace={workspace.id}
        session={workspaceSession(workspace)}
        bridge={board}
        generation={workspace.summary.updated}
        initial={assignment}
        files={data?.files ?? []}
        back={() => assign(undefined)}
        go={go}
        ask={ask}
      />
    );
  if (!data) return <Pending error={error} />;
  const commits = data.commits;
  const selected = rows.find((r) => r.path === selection) ?? rows[0];
  const unassigned = data.files.filter((f) => !f.owners.length).length;
  const changes = workspace.changes?.total ?? 0;
  const { files, edges } = workspace.summary;
  const added = commits.reduce((n, c) => n + c.added, 0);
  const deleted = commits.reduce((n, c) => n + c.removed, 0);
  const busiest = data.files.filter((f) => f.commits).sort((a, b) => b.commits - a.commits)[0];
  const brief = [
    workspace.name + ' · ' + number(files) + ' indexed files and ' + number(edges) + ' local imports.',
    commits.length
      ? number(commits.length) +
        ' recent commits touched ' +
        number(data.changed) +
        ' paths, including ' +
        number(data.tests) +
        ' likely test files.'
      : data.historyError || 'No recent commits.',
    busiest ? busiest.path + ' changed in ' + busiest.commits + ' of these commits.' : '',
    data.ownership
      ? unassigned + ' of ' + data.files.length + ' highlighted files have no matching owner.'
      : 'No indexed CODEOWNERS file.',
    offline || signals.actors === 0
      ? offline
        ? 'Agent activity unavailable.'
        : 'No agent activity recorded.'
      : signals.failures +
        ' reported agent failures and ' +
        signals.overlaps.length +
        ' files edited by multiple agents.',
    data.partial || data.ownershipPartial ? 'Partial results.' : '',
  ].filter(Boolean);
  async function copy() {
    try {
      await navigator.clipboard.writeText(brief.join('\n'));
      show('Copied');
    } catch {
      show('Clipboard unavailable');
    }
  }
  const stats = team
    ? [
        [data.changed, 'Paths touched'],
        [data.tests, 'Likely tests touched'],
        [signals.failures, 'Agent failures'],
      ]
    : maintainer
      ? [
          [owners.length, 'Owners in list'],
          [unassigned, 'Without owner'],
          [signals.overlaps.length, 'Multiple writers'],
        ]
      : [
          [changes, 'Last index changes'],
          [data.changed, 'Paths in Git history'],
          [signals.tests, 'Agent test events'],
        ];
  return (
    <div className="overview scroll">
      <div className="ov-inner">
        <header>
          <div>
            <div className="ov-kicker">Workspace overview</div>
            <h2 className="clip">{workspace.name}</h2>
          </div>
          <select
            aria-label="Commit window"
            value={limit}
            onChange={(e) => windowSize(Number(e.target.value) as OverviewQuery['limit'])}
          >
            {[10, 30, 75].map((n) => (
              <option key={n} value={n}>
                Last {n} commits
              </option>
            ))}
          </select>
        </header>
        <div className="ov-roles">
          {perspectives.map((p, i) => {
            const Icon = [Code2, Users, BookOpen][i];
            return (
              <button key={p} aria-pressed={role === p} onClick={() => select(p)}>
                <Icon size={15} />
                {p}
              </button>
            );
          })}
          {board && (
            <button className="board-tab" onClick={() => assign('')}>
              <ClipboardList size={15} /> Review board
            </button>
          )}
        </div>
        <section className="ov-stats">
          {stats.map(([value, label]) => (
            <div key={label}>
              <b>{number(+value)}</b>
              <span>{label}</span>
            </div>
          ))}
        </section>
        {team && (
          <section className="ov-brief">
            <h3>
              Team brief
              <button onClick={copy}>
                <Clipboard size={14} />
                {copied || 'Copy brief'}
              </button>
            </h3>
            <p>{brief.join(' ')}</p>
          </section>
        )}
        <div className="ov-top">
          <HistoryStrip report={data} compare={compare} />
          <section className="ov-agents">
            <h3>
              <Activity size={16} />
              Agent activity
            </h3>
            {offline ? (
              <p>Activity unavailable</p>
            ) : !signals.actors ? (
              <>
                <p>No activity recorded</p>
                <button onClick={() => openReview('live')}>
                  Open live agents <ArrowUpRight size={14} />
                </button>
                <small>Local feed and Auri</small>
              </>
            ) : (
              <>
                <p>
                  {signals.actors} {signals.actors === 1 ? 'actor' : 'actors'} ·{' '}
                  {signals.tests ? signals.passed + '/' + signals.tests + ' tests passed' : 'No test events'}
                </p>
                <button onClick={() => openReview('live')}>
                  {signals.failures} failures · {signals.overlaps.length} shared files{' '}
                  <ArrowUpRight size={14} />
                </button>
                <small>
                  Local feed and Auri{dropped ? ' · ' + number(dropped) + ' older events omitted' : ''}
                </small>
              </>
            )}
          </section>
        </div>
        <header className="ov-listbar">
          <h3>
            {team ? 'Most lines changed' : maintainer ? 'Most direct dependents' : 'Files to review'}{' '}
            <small>{rows.length}</small>
          </h3>
          <select aria-label="Filter by owner" value={owner} onChange={(e) => filter(e.target.value)}>
            <option value="">All owners</option>
            <option value="?">Without owner</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </header>
        <div className="ov-work">
          <div className="ov-files scroll">
            {rows.map((row) => (
              <button
                key={row.path}
                aria-pressed={row === selected}
                onClick={() => inspect(row.path)}
                title={row.path}
              >
                <span className="clip">
                  <strong>{base(row.path)}</strong>
                  <small className="clip">{row.path}</small>
                </span>
                <span>
                  {team
                    ? number(row.churn) + ' lines'
                    : maintainer
                      ? number(row.dependents) + (row.dependents > 500 ? '+' : '') + ' direct'
                      : reason(row)}
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
            {!rows.length && <p>No matching files in this selection.</p>}
          </div>
          {selected && (
            <section className="ov-detail">
              <button className="wrap" onClick={() => go(selected.path, 'Source')}>
                {selected.path} <ArrowUpRight size={14} />
              </button>
              <p className="wrap">
                {selected.owners.join(', ') ||
                  (data.ownership ? 'No matching owner' : 'No indexed owner file')}
              </p>
              <p>
                {number(selected.dependents)}
                {selected.dependents > 500 ? '+' : ''} direct{' '}
                {selected.dependents === 1 ? 'dependent' : 'dependents'} · {number(selected.churn)}{' '}
                {selected.churn === 1 ? 'line' : 'lines'} changed
              </p>
              {selected.tests.length ? (
                <>
                  <h3>Possible tests</h3>
                  {selected.tests.map((test) => (
                    <button className="clip" key={test} title={test} onClick={() => go(test, 'Source')}>
                      {test}
                    </button>
                  ))}
                </>
              ) : (
                <small>No direct test import found</small>
              )}
              <div>
                <button onClick={() => go(selected.path, 'Impact')}>View impact</button>
                <button onClick={() => ask(selected.path)}>Ask Auri</button>
                {board && <button onClick={() => assign(selected.path)}>Assign review</button>}
              </div>
            </section>
          )}
        </div>
        <div className="ov-note">
          <button onClick={() => openReview('timeline')}>
            Timeline <ArrowUpRight size={13} />
          </button>{' '}
          · {commits.length} first-parent commits · +{number(added)} −{number(deleted)}
          {data.ownership && (
            <>
              {' '}
              · <button onClick={() => go(data.ownership!, 'Source')}>{data.ownership}</button>
            </>
          )}
          {data.partial && ' · Partial history or file sample'}
          {data.ownershipPartial && ' · Partial ownership rules'}
          <p>
            List includes recent edits, changed paths and selected dependency hubs. Test names suggest review
            targets. They do not measure coverage.
          </p>
        </div>
      </div>
    </div>
  );
}
