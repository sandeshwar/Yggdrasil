import { TeamSetup, ReviewSummary, CaseNote } from './Team';
import { useEffect, useState, useRef } from 'react';
import { ArrowLeft, FolderOpen, FileCode2, Users, MessageSquareText, RefreshCw } from 'lucide-react';
import {
  boardLimit,
  reviewStates,
  latestReviews,
  validNote,
  type BoardBridge,
  type BoardSnapshot,
  type ReviewState,
} from '../../shared/board';
import type { FocusFile } from '../../shared/overview';
import type { Workspace } from '../../shared/platform';
import { message, useQuery, base, type Go } from '../ui';
import './board.css';

type Props = {
  workspace: string;
  session?: Workspace;
  generation?: number;
  bridge: BoardBridge;
  initial: string;
  files: FocusFile[];
  back: () => void;
  go: Go;
  ask: (path: string) => void;
};
type Draft = {
  line: string;
  assignee: string;
  note: string;
  state: ReviewState;
  previous: number;
  previousId?: string;
  version: string;
};

// Retain only local edits across navigation. Always poll before showing a room or its permissions.
type LocalEdits = { room: string; author: string; drafts: Map<string, Draft> };
const pending = new WeakMap<Workspace | BoardBridge, LocalEdits>();

export function Board(props: Props) {
  const { workspace, bridge, initial, files, go, ask, back } = props;
  const session = props.session ?? bridge;
  const [snapshot, set] = useState<BoardSnapshot>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [local, setLocal] = useState(() => pending.get(session));
  const author = local?.author ?? '';
  const drafts = local?.drafts ?? new Map<string, Draft>();
  const team = snapshot?.team;
  const readOnly = team?.role === 'viewer';
  const reviewers = team?.members.filter((r) => r.role === 'reviewer').map((r) => r.name);
  const [assigned, restrict] = useState('');
  const [filter, scope] = useState('Open');
  const [path, select] = useState(initial);
  const [term, search] = useState('');
  const generation = useRef(0);
  const latest = latestReviews(snapshot?.events ?? []);
  const file = files.find((row) => row.path === path);
  const active = latest.find((e) => e.path === path);
  const history = snapshot?.events.filter((event) => event.path === path).reverse() ?? [];
  const version = useQuery(snapshot?.room && path ? { type: 'fileVersion', path } : null);
  const hits = useQuery(term.trim() ? { type: 'search', mode: 'files', query: term.trim() } : null, 180);
  const old = !!active && active.version !== version.data;
  const previous = active?.sequence ?? 0;
  const start: Draft = {
    line: '',
    assignee:
      active?.assignee ??
      (reviewers
        ? (reviewers.find((name) => file?.owners.includes(name)) ?? reviewers[0])
        : file?.owners[0]) ??
      '',
    note: '',
    state: active && !old ? active.state : 'Requested',
    previous,
    previousId: active?.eventId,
    version: version.data ?? '',
  };
  const draft = drafts.get(path) ?? start;
  const stale =
    draft.previous !== previous || draft.previousId !== active?.eventId || draft.version !== version.data;
  const full = !team?.central && (snapshot?.events.length ?? 0) >= boardLimit;
  const change = {
    path,
    author: team?.name ?? author.trim(),
    ...(draft.line ? { line: Number(draft.line) } : {}),
    assignee: draft.assignee.trim(),
    state: draft.state,
    note: draft.note.trim(),
    version: draft.version,
  };
  const [syncError, report] = useState('');
  const canReview = !team || (team.role === 'reviewer' && team.name === change.assignee);
  const invalidReviewer = reviewers && !reviewers.includes(change.assignee);
  const invalidStatus = change.state === 'Reviewed' && !canReview;
  const canPublish =
    !readOnly &&
    !invalidReviewer &&
    !invalidStatus &&
    !busy &&
    !full &&
    !!version.data &&
    !syncError &&
    !stale &&
    validNote(change);
  const discardOnLeave = !!syncError && drafts.size > 0 && (!snapshot || team?.central);
  const open = latest.filter((e) => e.state !== 'Reviewed');
  const filtered = latest
    .filter((row) => !assigned || row.assignee === assigned)
    .filter((e) => filter === 'All' || (filter === 'Open' ? e.state !== 'Reviewed' : e.state === filter));
  function save(next?: LocalEdits) {
    if (next) pending.set(session, next);
    else pending.delete(session);
    setLocal(next);
  }
  function checkRoom(room?: string) {
    const saved = pending.get(session);
    if (saved?.room === room) {
      setLocal(saved);
      return;
    }
    save(room ? { room, author: '', drafts: new Map() } : undefined);
    restrict('');
  }
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const token = ++generation.current;
    async function refresh() {
      try {
        const next = await bridge.request({ workspace, kind: 'read' });
        if (!live || token !== generation.current) return;
        checkRoom(next.room);
        set((prev) =>
          !next.team?.central && prev?.room === next.room && prev?.events.length === next.events.length
            ? prev
            : next,
        );
        report('');
      } catch (e) {
        if (live && token === generation.current) {
          report(message(e));
          set((prev) =>
            prev?.team?.central
              ? { ...prev, events: [], team: { ...prev.team, role: 'viewer', members: [] } }
              : prev,
          );
        }
      } finally {
        if (live) timer = setTimeout(refresh, 3000);
      }
    }
    if (!busy) void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [bridge, workspace, session, busy]);
  function update(value: Partial<Draft>) {
    if (local) save({ ...local, drafts: new Map(drafts).set(path, { ...draft, ...value }) });
  }
  function discard() {
    // An earlier publish may finish after the board was reopened and edited again.
    const current = pending.get(session);
    if (!current || current.drafts.get(path) !== draft) return;
    const remaining = new Map(current.drafts);
    remaining.delete(path);
    save({ ...current, drafts: remaining });
  }
  function choose(next: string) {
    select(next);
    search('');
    fail('');
  }
  async function run(kind: 'service' | 'connect' | 'managed' | 'leave' | 'publish') {
    if (busy) return;
    const room = snapshot?.room;
    if (kind === 'publish' && (!room || !canPublish)) return;
    wait(true);
    fail('');
    generation.current++;
    try {
      const next = await bridge.request(
        kind === 'publish'
          ? { workspace, kind, room: room!, previous: draft.previous, previousId: draft.previousId, change }
          : { workspace, kind },
      );
      if (kind === 'publish' && next.room === room) {
        discard();
        scope('All');
      } else checkRoom(next.room);
      report('');
      set(next);
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="overview scroll">
      <div className="ov-inner board">
        <header>
          <div>
            <button className="board-back" onClick={back} disabled={busy}>
              <ArrowLeft size={14} /> Overview
            </button>
            <h2>Review board</h2>
          </div>
          {(snapshot?.room || (!snapshot && syncError)) && (
            <button
              className="small"
              disabled={busy || (drafts.size > 0 && !discardOnLeave)}
              title={
                drafts.size
                  ? discardOnLeave
                    ? 'Disconnect and discard drafts'
                    : readOnly
                      ? 'Discard drafts before disconnecting'
                      : 'Discard or post drafts before disconnecting'
                  : undefined
              }
              onClick={() => run('leave')}
            >
              {discardOnLeave ? 'Disconnect and discard drafts' : 'Disconnect'}
            </button>
          )}
        </header>
        {syncError && (
          <p role="alert" className="warning wrap">
            Sync paused. {syncError}
          </p>
        )}
        {error && (
          <p role="alert" className="warning wrap">
            {error}
          </p>
        )}
        {!snapshot ? (
          <p role="status">
            {syncError
              ? 'Retrying the board connection. Disconnect to choose another board.'
              : 'Checking board connection…'}
          </p>
        ) : !snapshot.room ? (
          <section className="board-intro">
            <h3>Team service</h3>
            <p>
              Use your private connection file for a shared review queue. The service checks your project role
              on every request.
            </p>
            <button className="small" disabled={busy} onClick={() => run('service')}>
              <Users size={15} /> Connect team board
            </button>
            <hr />
            <Users size={24} />
            <h3>Coordinate reviews in a shared folder</h3>
            <p>
              Choose a trusted folder outside your checkouts. Teammates with access to the same folder can
              assign reviews, leave notes and follow changes. Use a different folder for each project.
            </p>
            <button className="primary" disabled={busy} onClick={() => run('connect')}>
              <FolderOpen size={15} /> Connect folder
            </button>
            <p>
              Names, paths, file fingerprints and notes are saved on that share. Anyone with write access can
              change them. Names are self-reported.
            </p>
            {bridge.identity && (
              <TeamSetup workspace={workspace} bridge={bridge} busy={busy} connect={() => run('managed')} />
            )}
          </section>
        ) : (
          <>
            <div className="board-info">
              <span className="clip" title={snapshot.name}>
                <FolderOpen size={15} />
                {snapshot.name}
              </span>
              <span>
                {open.length} open · {latest.length - open.length} reviewed ·{' '}
                {team?.central
                  ? `${snapshot.events.length} recent ${snapshot.events.length === 1 ? 'update' : 'updates'}`
                  : `${snapshot.events.length}/${boardLimit} updates`}
              </span>
              <span>{syncError ? 'Offline' : 'Checks every 3 seconds'}</span>
            </div>
            <ReviewSummary
              team={team}
              latest={latest}
              selected={assigned}
              select={(v) => {
                restrict(v);
                scope('All');
                search('');
              }}
            />
            <div className="board-columns">
              <aside>
                <label>
                  Find indexed file
                  <input
                    type="search"
                    placeholder="Search by filename"
                    maxLength={256}
                    value={term}
                    onChange={(e) => search(e.target.value)}
                  />
                </label>
                {term.trim() ? (
                  <div className="board-list scroll">
                    {hits.data?.slice(0, 24).map((row) => (
                      <button
                        key={row.path}
                        disabled={busy}
                        onClick={() => choose(row.path)}
                        className="wrap"
                      >
                        {row.path}
                      </button>
                    ))}
                    {!hits.data?.length && (
                      <p role="status">{hits.error ?? (hits.data ? 'No matching files' : 'Searching…')}</p>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="spread">
                      <h3>Assignments</h3>
                      <select
                        aria-label="Review board filter"
                        value={filter}
                        onChange={(e) => scope(e.target.value)}
                      >
                        {['Open', ...reviewStates, 'All'].map((label) => (
                          <option key={label}>{label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="board-list scroll">
                      {filtered.map((item) => (
                        <button
                          key={item.path}
                          disabled={busy}
                          aria-pressed={path === item.path}
                          onClick={() => choose(item.path)}
                        >
                          <strong className="clip">{base(item.path)}</strong>
                          <small className="clip">{item.path}</small>
                          <span className="wrap" data-state={item.state}>
                            {item.state} · {item.assignee}
                          </span>
                        </button>
                      ))}
                      {!filtered.length && <p>No matching assignments. Find a file to start a review.</p>}
                    </div>
                  </>
                )}
                {drafts.size > 0 && (
                  <>
                    <h3>Unsent drafts</h3>
                    {[...drafts.keys()].map((key) => (
                      <button
                        className="board-back wrap"
                        key={key}
                        onClick={() => choose(key)}
                        disabled={busy}
                      >
                        {key}
                      </button>
                    ))}
                  </>
                )}
              </aside>
              <section>
                {!path ? (
                  <p>Select a file or assignment to begin.</p>
                ) : (
                  <>
                    <div className="board-title">
                      <h3 className="wrap">{path}</h3>
                      {version.data && (
                        <>
                          <button className="small" onClick={() => go(path, 'Source')}>
                            <FileCode2 size={14} /> Source
                          </button>
                          <button className="small" onClick={() => ask(path)}>
                            <MessageSquareText size={14} /> Ask Auri
                          </button>
                        </>
                      )}
                    </div>
                    {version.error ? (
                      <p role="status" className="warning">
                        This file is unavailable in the current index. Check the revision or refresh.
                      </p>
                    ) : version.data ? (
                      <p className={old ? 'warning' : ''}>
                        {old
                          ? 'The latest review covers different source. Request a review of this version.'
                          : active
                            ? 'Current source matches the latest review.'
                            : 'New review'}{' '}
                        · <code>{version.data.slice(0, 12)}</code>
                      </p>
                    ) : (
                      <p role="status">Checking source…</p>
                    )}
                    {((!readOnly && version.data) || drafts.has(path)) && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void run('publish');
                        }}
                      >
                        <fieldset disabled={readOnly || busy || full || !version.data}>
                          <div className="board-fields">
                            <label>
                              Your name
                              <input
                                readOnly={!!team}
                                value={team?.name ?? author}
                                maxLength={80}
                                onChange={(e) => local && save({ ...local, author: e.target.value })}
                              />
                            </label>
                            <label>
                              Reviewer
                              <input
                                list="board-owners"
                                value={draft.assignee}
                                maxLength={80}
                                onChange={(e) => update({ assignee: e.target.value })}
                              />
                            </label>
                            <datalist id="board-owners">
                              {(reviewers ?? file?.owners)?.map((owner) => (
                                <option key={owner}>{owner}</option>
                              ))}
                            </datalist>
                            <label>
                              Status
                              <select
                                value={draft.state}
                                disabled={!active || old || stale}
                                onChange={(e) => update({ state: e.target.value as ReviewState })}
                              >
                                {reviewStates.map((label) => (
                                  <option disabled={label === 'Reviewed' && !canReview} key={label}>
                                    {label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                          {!readOnly && invalidReviewer && (
                            <p role="status" className="warning">
                              Choose a current reviewer on this board.
                            </p>
                          )}
                          {!readOnly && invalidStatus && (
                            <p role="status" className="warning">
                              Only the assigned reviewer can mark this file reviewed. Choose another status.
                            </p>
                          )}
                          {!!file?.owners.length && (
                            <small className="wrap">CODEOWNERS · {file.owners.join(', ')}</small>
                          )}
                          <label>
                            Review note
                            <textarea
                              rows={3}
                              maxLength={1500}
                              value={draft.note}
                              onChange={(e) => update({ note: e.target.value })}
                              placeholder="What needs a closer look?"
                            />
                          </label>
                          <label className="board-pin">
                            Source line (optional)
                            <input
                              type="number"
                              min={1}
                              max={2000000}
                              value={draft.line}
                              onChange={(e) => update({ line: e.target.value })}
                            />
                          </label>
                          {props.generation && !stale && version.data ? (
                            <CaseNote
                              key={JSON.stringify([path, props.generation])}
                              workspace={workspace}
                              generation={props.generation}
                              path={path}
                              existing={draft.note}
                              insert={(note, line) => update({ note, line: draft.line || String(line) })}
                            />
                          ) : null}
                          {stale && (
                            <p role="status" className="warning">
                              A newer review or file version is available. Check the latest activity before
                              posting.{' '}
                              <button
                                type="button"
                                className="small"
                                onClick={() =>
                                  update({
                                    ...start,
                                    note: draft.note,
                                    line: draft.version === version.data ? draft.line : '',
                                  })
                                }
                              >
                                <RefreshCw size={14} /> Keep note and reload assignment
                              </button>
                            </p>
                          )}
                        </fieldset>
                        <div className="board-actions">
                          <button className="primary" disabled={!canPublish}>
                            {active && !old ? 'Post update' : 'Request review'}
                          </button>
                          {drafts.has(path) && (
                            <button className="small" disabled={busy} type="button" onClick={discard}>
                              Discard draft
                            </button>
                          )}
                        </div>
                      </form>
                    )}
                    {full && (
                      <p className="warning">This board is full. Connect a new folder for further reviews.</p>
                    )}
                    <h3>Activity</h3>
                    {!history.length && <p>No reviews yet.</p>}
                    {history.map((row) => (
                      <article key={row.sequence}>
                        <div className="spread">
                          <strong className="wrap">
                            {row.author} · {row.state}
                            {row.line &&
                              (row.version === version.data ? (
                                <button className="small" onClick={() => go(path, 'Source', row.line)}>
                                  Line {row.line}
                                </button>
                              ) : (
                                <span> · Line {row.line} on prior source</span>
                              ))}
                          </strong>
                          <small>{new Date(row.at).toLocaleString()}</small>
                        </div>
                        <p className="wrap">{row.note}</p>
                        <small className="wrap">
                          Reviewer · {row.assignee} · {row.version.slice(0, 12)}
                        </small>
                      </article>
                    ))}
                  </>
                )}
              </section>
            </div>
            <p>
              {team?.central
                ? 'The latest 512 updates appear here. Your service manages membership and retention.'
                : team
                  ? 'Folder permissions control access. The roster identifies authors.'
                  : 'Folder permissions control access. Names are self-reported.'}{' '}
              Review notes are never sent to Auri automatically.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
