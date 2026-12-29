import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import {
  decisionLimit,
  type FeedAction,
  type PlanAccess,
  type PlanSnapshot,
  type SharedDecision,
} from '../../shared/live';
import type { MemoryEntry } from '../../shared/recall';
import { api } from '../ui';

export function IssueToken({
  workspace,
  enabled,
  busy,
  run,
}: {
  workspace: string;
  enabled: boolean;
  busy: boolean;
  run: (action: FeedAction) => void;
}) {
  const [actor, name] = useState('');
  const [plans, permission] = useState<PlanAccess | ''>('');
  const [memories, list] = useState<MemoryEntry[]>();
  const [pending, loading] = useState(false);
  const [error, fail] = useState(false);
  const [selected, select] = useState<SharedDecision[]>([]);
  const [id, choose] = useState('');
  const [summary, edit] = useState('');
  const entry = memories?.find((m) => m.id === id);
  const locations = selected.reduce((n, d) => n + d.refs.length, 0);
  async function review() {
    loading(true);
    fail(false);
    try {
      const entries = await api().query({ type: 'recall', workspace, action: 'list' });
      list(entries.filter((e) => e.refs.length && e.refs.every((r) => r.state === 'current')));
    } catch {
      fail(true);
    } finally {
      loading(false);
    }
  }
  const canAdd =
    entry &&
    selected.length < decisionLimit &&
    locations + entry.refs.length <= 24 &&
    summary.trim() &&
    (summary === entry.title || entry.note.includes(summary));
  return (
    <div className="live-permissions">
      <div className="activity-filters">
        <label>
          Agent name
          <input
            maxLength={48}
            value={actor}
            disabled={busy}
            onChange={(e) => name(e.target.value)}
            placeholder="e.g. Checkout tests"
          />
        </label>
        {enabled && (
          <label>
            Advisory plans
            <select
              value={plans}
              disabled={busy}
              onChange={(e) => permission(e.target.value as PlanAccess | '')}
            >
              <option value="">No access</option>
              <option value="view">View all plans</option>
              <option value="submit">View and submit plans</option>
            </select>
          </label>
        )}
        {enabled && !memories && (
          <button className="small" disabled={busy || pending} onClick={review}>
            Review repository memory
          </button>
        )}
      </div>
      {plans && (
        <p>
          This agent can see all submitted names, paths and intents in this feed. Plans expire after five
          minutes.
        </p>
      )}
      {error && (
        <p role="alert" className="warning">
          Unable to load repository memory. Check profile access and retry.
        </p>
      )}
      {memories && (
        <div className="live-review">
          <div className="activity-head">
            <b>Choose decisions</b>
            <button
              className="small"
              disabled={busy}
              onClick={() => {
                list(undefined);
                choose('');
                edit('');
              }}
            >
              Close picker
            </button>
          </div>
          {!memories.length ? (
            <p>
              No saved decisions have current references. Save repository memory in Investigate with Auri.
            </p>
          ) : (
            <>
              <p>
                Review the summary and all cited locations. Choose up to {decisionLimit} decisions and 24
                locations. Exclude secrets and source text.
              </p>
              <div className="activity-filters">
                <label>
                  Saved memory
                  <select
                    value={id}
                    disabled={busy}
                    onChange={(e) => {
                      choose(e.target.value);
                      edit(memories.find((m) => m.id === e.target.value)?.title ?? '');
                    }}
                  >
                    <option value="">Select a note</option>
                    {memories.map((m) => (
                      <option key={m.id} value={m.id} disabled={selected.some((d) => d.id === m.id)}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {entry && (
                <>
                  <details key={entry.id}>
                    <summary>Preview private note</summary>
                    <p>{entry.note}</p>
                  </details>
                  <p>Use the title or an exact single-line excerpt from the note.</p>
                  <div className="activity-filters">
                    <label>
                      Summary to share
                      <input
                        maxLength={600}
                        value={summary}
                        disabled={busy}
                        onChange={(e) => edit(e.target.value)}
                      />
                    </label>
                    <button
                      className="small"
                      disabled={busy || !canAdd}
                      onClick={() => {
                        select([
                          ...selected,
                          {
                            id: entry.id,
                            summary: summary.trim(),
                            refs: entry.refs.map(({ path, line }) => ({ path, line })),
                          },
                        ]);
                        choose('');
                        edit('');
                      }}
                    >
                      Add decision
                    </button>
                  </div>
                  <Citations refs={entry.refs} />
                </>
              )}
            </>
          )}
        </div>
      )}
      {!!selected.length && (
        <>
          <p>
            Issuing this token shares the following summaries, decision IDs and locations. The agent may send
            them to a remote provider. Revocation cannot recall copies.
          </p>
          {selected.map((d) => (
            <div className="live-review" key={d.id}>
              <div className="activity-head">
                <b>{d.summary}</b>
                <button
                  className="small"
                  disabled={busy}
                  onClick={() => select(selected.filter((item) => item.id !== d.id))}
                >
                  Remove
                </button>
              </div>
              <Citations refs={d.refs} />
            </div>
          ))}
        </>
      )}
      <button
        className="small"
        disabled={busy || !actor.trim() || !!entry || pending}
        onClick={() =>
          run({
            kind: 'issue',
            actor: actor.trim(),
            ...(plans && { plans }),
            ...(selected.length && { decisions: selected }),
          })
        }
      >
        <KeyRound size={14} />{' '}
        {selected.length ? 'Issue token and share with ' + (actor.trim() || 'agent') : 'Issue token'}
      </button>
    </div>
  );
}

function Citations({ refs }: { refs: SharedDecision['refs'] }) {
  return (
    <div>
      {refs.map(({ path, line }, i) => (
        <code key={i}>
          {path} · L{line}
        </code>
      ))}
    </div>
  );
}

export function AdvisoryPlans({ state }: { state: PlanSnapshot }) {
  if (!state.plans.length) return null;
  return (
    <section className="live-shared live-plans" aria-label="Advisory plans">
      <strong>Advisory plans · {state.plans.length}</strong>
      <small>Agents report their own intent. Coordinate before editing. Plans do not lock files.</small>
      {state.overlaps.map(({ path, actors }) => (
        <div key={path} className="warning" role="alert">
          <b>Write overlap</b> · <code>{path}</code> · {actors.join(', ')}
        </div>
      ))}
      {state.dependencies.map(({ from, to }) => (
        <div key={JSON.stringify([from, to])}>
          <b>Possible dependency conflict</b> · <code>{from}</code> imports <code>{to}</code>
        </div>
      ))}
      {state.partial && (
        <small>Dependency checks are incomplete. Review changed files and imports independently.</small>
      )}
      {state.plans.map((plan) => (
        <details key={plan.id}>
          <summary>
            <b>{plan.actor}</b> · {plan.intent} · {plan.paths.length}{' '}
            {plan.paths.length === 1 ? 'path' : 'paths'} · Expires{' '}
            {new Date(plan.expires).toLocaleTimeString()}
            {state.baseRevision !== plan.baseRevision && ' · Older index revision'}
          </summary>
          {plan.paths.map((path) => (
            <code key={path}>{path}</code>
          ))}
        </details>
      ))}
    </section>
  );
}
