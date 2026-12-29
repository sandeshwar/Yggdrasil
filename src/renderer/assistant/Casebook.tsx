import { updateMemory } from './memory';
import { Protection } from '../Protection';
import { useEffect, useState, useRef } from 'react';
import { Archive, RotateCcw, NotebookPen, Trash2 } from 'lucide-react';
import type { Reference } from '../../shared/assistant';
import {
  caseNoteLimit,
  memoryLimit,
  redactCase,
  type MemoryEntry,
  type RecallQuery,
} from '../../shared/recall';
import { api, message } from '../ui';

type Checkpoint = { title: string; refs: Reference[] };
type Props = {
  workspace: string;
  generation: number;
  checkpoint?: Checkpoint;
  busy: boolean;
  onBusy: (saving: boolean) => void;
  onMemory: (list: MemoryEntry[]) => void;
  onResume: (entry: Checkpoint) => void;
};

export function Casebook({ workspace, generation, checkpoint, busy, onBusy, onMemory, onResume }: Props) {
  const [isOpen, open] = useState(false);
  const [loaded, show] = useState<{ generation: number; rows: MemoryEntry[] }>();
  const [error, fail] = useState('');
  const [status, announce] = useState('');
  const [query, filter] = useState('');
  const [draft, write] = useState('');
  const [draftFor, bind] = useState('');
  const currentSet = JSON.stringify([generation, checkpoint]);
  const moved = !!draft && draftFor !== currentSet;
  const [pending, confirm] = useState<{ id: string; action: 'remove' | 'promote' }>();
  const [refresh, reload] = useState(0);
  const ticket = useRef(0);
  const rows = loaded?.generation === generation ? loaded.rows : undefined;
  const valid = !!rows && !busy;
  const note = redactCase(draft).slice(0, caseNoteLimit);
  const matches = rows?.filter((entry) =>
    [entry.title, entry.note, ...entry.refs.map((r) => r.path)].some((s) =>
      s.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const base = { type: 'recall', workspace, scope: 'cases', generation } as const;

  // Never fetch saved material until the user opens the history. Stale results
  // and pending confirmations cannot carry over to a new index generation.
  useEffect(() => {
    confirm(undefined);
    announce('');
    fail('');
    show(undefined);
    if (!isOpen) return;
    const key = ++ticket.current;
    api()
      .query({ ...base, action: 'list' })
      .then(
        (list) => {
          if (key === ticket.current) show({ generation, rows: list });
        },
        (err) => {
          if (key === ticket.current) fail(message(err));
        },
      );
    return () => {
      ticket.current++;
    };
  }, [isOpen, workspace, generation, refresh]);

  async function update(q: RecallQuery) {
    if (!valid) return;
    const token = ++ticket.current;
    fail('');
    announce('');
    onBusy(true);
    try {
      const list = await updateMemory(q);
      if (token !== ticket.current) return;
      if (q.scope === 'cases') {
        show({ generation, rows: list });
        if (q.action === 'save') {
          write('');
          filter('');
          announce('Investigation saved locally.');
        } else announce('Investigation removed from history.');
      } else {
        onMemory(list);
        announce('A separate note was saved in repository memory.');
      }
      confirm(undefined);
    } catch (err) {
      if (token === ticket.current) fail(message(err));
    } finally {
      onBusy(false);
    }
  }

  return (
    <details className="casebook" onToggle={(event) => open(event.currentTarget.open)}>
      <summary>Investigation history{rows && ' · ' + rows.length + '/' + memoryLimit}</summary>
      {isOpen && (
        <>
          {error && (
            <p role="alert" className="warning wrap">
              {error}{' '}
              <button className="small" disabled={busy} onClick={() => reload((n) => n + 1)}>
                Reload history
              </button>
            </p>
          )}
          {status && <p role="status">{status}</p>}
          {!rows && !error && <p role="status">Checking saved locations…</p>}
          <p>
            Save a category, paths, line numbers, file stamps and an optional note in this checkout’s local
            index. Logs, source excerpts, prompts, answers and approvals stay out of history.
          </p>
          {(checkpoint || draft) && (
            <fieldset disabled={busy}>
              <label>
                Follow-up note · optional
                <textarea
                  maxLength={caseNoteLimit}
                  value={draft}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    if (!draft) bind(currentSet);
                    write(event.target.value);
                  }}
                  placeholder="What should the next investigation check?"
                />
              </label>
              {checkpoint && (
                <>
                  <details>
                    <summary>Review saved locations · {checkpoint.refs.length}</summary>
                    <strong>{checkpoint.title}</strong>
                    {checkpoint.refs.map((ref) => (
                      <div className="wrap" key={ref.path}>
                        {ref.path} · L{ref.line}
                      </div>
                    ))}
                  </details>
                  {note && (
                    <div className="wrap">
                      <small>Note preview</small>
                      <div className="auri-answer">{note}</div>
                    </div>
                  )}
                  <p>
                    Common credentials are masked. Review the preview for private data before saving.{' '}
                    <Protection label="Saved investigations" />
                  </p>
                  {moved && (
                    <p className="warning" role="status">
                      This note belongs to an earlier set of locations.{' '}
                      <button className="small" onClick={() => bind(currentSet)}>
                        Keep note for these locations
                      </button>
                    </p>
                  )}
                  <button
                    className="small"
                    disabled={!valid || moved || rows?.length === memoryLimit}
                    onClick={() => update({ ...base, action: 'save', draft: { ...checkpoint, note } })}
                  >
                    <Archive size={14} /> Save investigation
                  </button>
                  {rows?.length === memoryLimit && <p>Remove a saved investigation first to make room.</p>}
                </>
              )}
              {!checkpoint && (
                <p>The evidence changed. Review your note and the next set of locations before saving.</p>
              )}
              {draft && (
                <button className="auri-link" onClick={() => write('')}>
                  Discard note
                </button>
              )}
            </fieldset>
          )}
          {rows?.length === 0 && (
            <p>No saved investigations. Run a local trace or investigation to save locations here.</p>
          )}
          {!!rows?.length && (
            <>
              <label className="inquiry-filter">
                Search investigations
                <input type="search" value={query} onChange={(e) => filter(e.target.value)} maxLength={256} />
              </label>
              {!matches?.length && <p>No matching investigations.</p>}
              {matches?.map((row) => {
                const current = row.refs
                  .filter((r) => r.state === 'current')
                  .map(({ path, line }) => ({ path, line }));
                const stale = current.length !== row.refs.length;
                const action = pending?.id === row.id && pending.action;
                return (
                  <details key={row.id}>
                    <summary className="wrap">
                      {row.title} · {row.refs[0]?.path} {stale && '· Recheck sources'}
                    </summary>
                    <small>{new Date(row.time).toLocaleString()}</small>
                    {row.note && <div className="auri-answer wrap">{row.note}</div>}
                    {row.refs.map((r, i) => (
                      <div className="wrap" key={i}>
                        {r.path} · L{r.line} · {r.state}
                      </div>
                    ))}
                    <p>
                      Resume starts a fresh local search from unchanged locations. Changed and missing
                      locations are excluded as starting points. Notes stay local.
                    </p>
                    {action ? (
                      <>
                        <p>
                          {action === 'remove'
                            ? 'Remove this investigation from the local index? Any separate repository memory is kept.'
                            : 'Save the category, note and listed locations to repository memory? Future local searches can use that separate copy. Remove it separately under Investigate with Auri.'}
                        </p>
                        <div className="auri-options">
                          <button
                            className="small"
                            disabled={!valid}
                            onClick={() =>
                              action === 'remove'
                                ? update({ ...base, action: 'delete', id: row.id })
                                : update({
                                    type: 'recall',
                                    workspace,
                                    generation,
                                    action: 'save',
                                    draft: { title: row.title, note: row.note, refs: current },
                                  })
                            }
                          >
                            {action === 'remove' ? 'Confirm removal' : 'Confirm memory'}
                          </button>
                          <button className="small" disabled={busy} onClick={() => confirm(undefined)}>
                            Cancel
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="auri-options">
                        <button
                          className="small"
                          disabled={!valid || !current.length}
                          onClick={() => {
                            confirm(undefined);
                            announce('');
                            onResume({ title: row.title, refs: current });
                          }}
                        >
                          <RotateCcw size={14} /> Resume locally
                        </button>
                        {!!row.note && !stale && (
                          <button
                            className="small"
                            disabled={!valid}
                            onClick={() => confirm({ id: row.id, action: 'promote' })}
                          >
                            <NotebookPen size={14} /> Add to repository memory
                          </button>
                        )}
                        <button
                          className="small"
                          disabled={!valid}
                          onClick={() => confirm({ id: row.id, action: 'remove' })}
                        >
                          <Trash2 size={14} /> Remove investigation
                        </button>
                      </div>
                    )}
                  </details>
                );
              })}
            </>
          )}
        </>
      )}
    </details>
  );
}
