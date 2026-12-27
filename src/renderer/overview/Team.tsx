import { Protection } from '../Protection';
import { useState } from 'react';
import { ShieldCheck, Download } from 'lucide-react';
import type { BoardBridge, BoardEvent, TeamAccess } from '../../shared/board';
import { download, message, useQuery } from '../ui';
import './team.css';

export function TeamSetup({
  bridge,
  workspace,
  busy,
  connect,
}: {
  bridge: BoardBridge;
  workspace: string;
  busy: boolean;
  connect: () => void;
}) {
  const [key, set] = useState('');
  const [error, warn] = useState('');
  async function showKey() {
    try {
      set(await bridge.identity!(workspace));
      warn('');
    } catch (e) {
      warn(message(e));
    }
  }
  function save() {
    const roster = { project: crypto.randomUUID(), members: [{ name: 'reviewer', role: 'reviewer', key }] };
    download('reviews.roster.json', JSON.stringify(roster, null, 2));
  }
  return (
    <section className="team-setup">
      <h3>
        <ShieldCheck size={18} /> Verified reviews
      </h3>
      <p>
        Use a trusted project roster to verify signatures and enforce reviewer, contributor and viewer roles.
        Choose the roster first, then the shared folder.
      </p>
      <button className="small" disabled={busy} onClick={connect}>
        Connect with roster
      </button>
      <details>
        <summary>Set up a team or join one</summary>
        <p>
          Generate a signing identity in this private application profile. Share only your public key with the
          administrator over a trusted channel. Access to your local account allows someone to post as you.{' '}
          <Protection label="Signing key" />
        </p>
        {!key ? (
          <button className="small" disabled={busy} onClick={showKey}>
            Get public key
          </button>
        ) : (
          <>
            <label>
              Your public key
              <input readOnly value={key} onFocus={(e) => e.target.select()} />
            </label>
            <p>
              Starting a new project? Edit the template to set your name, add teammates and assign roles.
              Distribute it independently of the review folder. Everyone must use the same trusted roster.
            </p>
            <button className="small" onClick={save}>
              <Download size={14} /> New roster template
            </button>
          </>
        )}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
      </details>
    </section>
  );
}

export function ReviewSummary({
  team,
  latest,
  select,
  selected,
}: {
  team?: TeamAccess;
  latest: BoardEvent[];
  select: (name: string) => void;
  selected: string;
}) {
  const counts = new Map<string, { open: number; blocked: number; done: number }>();
  for (const row of latest) {
    const item = counts.get(row.assignee) ?? { open: 0, blocked: 0, done: 0 };
    if (row.state === 'Reviewed') item.done++;
    else item.open++;
    if (row.state === 'Blocked') item.blocked++;
    counts.set(row.assignee, item);
  }
  return (
    <div className="team-summary">
      {team && (
        <p>
          <ShieldCheck size={15} /> {team.central ? 'Connected as' : 'Signed as'} <b>{team.name}</b> ·{' '}
          {team.role} · {team.members.length} {team.members.length === 1 ? 'member' : 'members'}
        </p>
      )}
      {latest.length > 0 && (
        <details>
          <summary>
            Reviewer workload · {latest.filter((r) => r.state === 'Blocked').length} blocked{' '}
            {selected && ' · ' + selected}
          </summary>
          <div className="team-load scroll">
            <button aria-pressed={!selected} onClick={() => select('')}>
              Everyone
            </button>
            {[...counts]
              .sort((a, b) => b[1].blocked - a[1].blocked || b[1].open - a[1].open)
              .map(([name, row]) => (
                <button
                  aria-pressed={selected === name}
                  key={name}
                  onClick={() => select(selected === name ? '' : name)}
                >
                  <b>{name}</b>
                  <span>
                    {row.open} open · {row.blocked} blocked · {row.done} reviewed
                  </span>
                </button>
              ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function CaseNote({
  workspace,
  generation,
  path,
  existing,
  insert,
}: {
  workspace: string;
  generation: number;
  path: string;
  existing: string;
  insert: (note: string, line: number) => void;
}) {
  const [open, toggle] = useState(false);
  const cases = useQuery(
    open ? { type: 'recall', workspace, generation, action: 'list', scope: 'cases' } : null,
  );
  const matches = cases.data?.flatMap((row) => {
    const location = row.refs.find((r) => r.path === path && r.state === 'current');
    if (!location) return [];
    const text = [row.title, row.note].filter(Boolean).join('\n');
    return [{ id: row.id, line: location.line, text, note: [existing, text].filter(Boolean).join('\n\n') }];
  });
  return (
    <div className="team-cases">
      <button className="small" type="button" aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? 'Hide investigations' : 'Add from Auri history'}
      </button>
      {open && (
        <>
          <p>
            Only local investigations with a current reference to this file appear here. Check the text for
            sensitive details before posting it to the shared folder.
          </p>
          {cases.error ? (
            <p role="alert">{cases.error}</p>
          ) : !matches ? (
            <p role="status">Loading…</p>
          ) : !matches.length ? (
            <p>No matching investigations.</p>
          ) : (
            <div className="scroll">
              {matches.map((row) => (
                <div key={row.id}>
                  <p className="wrap">{row.text}</p>
                  <button
                    type="button"
                    className="small"
                    disabled={row.note.length > 1500}
                    onClick={() => {
                      insert(row.note, row.line);
                      toggle(false);
                    }}
                  >
                    Insert into unsent note · Line {row.line}
                  </button>
                  {row.note.length > 1500 && (
                    <p className="warning">Shorten your draft to fit this investigation.</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
