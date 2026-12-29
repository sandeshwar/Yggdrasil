import { workspaceSession } from '../session';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookmarkPlus,
  Download,
  Pencil,
  Play,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { Location } from '../navigation';
import { api, base, download, Modal, type Go } from '../ui';
import { Discussion } from './Discussion';
import { newId } from './threads';
import {
  capture,
  decode,
  encode,
  maxBytes,
  move,
  workspaceKey,
  type Step,
  mergeSteps,
  readExport,
} from './steps';
import './notebook.css';

type Props = {
  workspace: Workspace;
  current: Location;
  mode: '2d' | '3d';
  go: Go;
  restore: (location: Location, mode: '2d' | '3d') => void;
  close: () => void;
  desktop: boolean;
};
const memory = new WeakMap<Workspace, Step[]>();
const visited = new WeakMap<Workspace, string>();
const keyFor = (id: string) => 'yggdrasil.investigations.v1.' + id;

function load(workspace: Workspace, desktop: boolean) {
  try {
    const id = workspaceKey(workspace, desktop);
    if (!desktop || memory.has(workspaceSession(workspace)))
      return { id, steps: memory.get(workspaceSession(workspace)) ?? [], persist: false };
    const json = localStorage.getItem(keyFor(id));
    return { id, steps: json ? decode(id, json) : [], persist: true, raw: json };
  } catch {
    return {
      id: '',
      steps: memory.get(workspaceSession(workspace)) ?? [],
      persist: false,
      error: 'Local notes unavailable. Existing data was left untouched.',
    };
  }
}
export function Notebook({ workspace, current, mode, go, restore, close, desktop }: Props) {
  const [initial] = useState(() => load(workspace, desktop));
  const [steps, setSteps] = useState(initial.steps);
  const [persist, setPersist] = useState(initial.persist);
  const previous = useRef(initial.raw);
  const [status, report] = useState(initial.error ?? '');
  const [editing, edit] = useState('');
  const [removing, remove] = useState('');
  const [name, rename] = useState('');
  const [note, write] = useState('');
  const [busy, wait] = useState(false);
  const [author, setAuthor] = useState('');
  const [copy, preview] = useState<Step[]>();
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const cursor = steps.findIndex((s) => s.id === visited.get(workspaceSession(workspace)));
  const next = cursor + 1 === steps.length ? 0 : cursor + 1;
  const sourceOnly = ['Profile', 'Assist'].includes(current.view);
  const label = (sourceOnly ? 'Source' : current.view) + ' · ' + base(current.path);
  function cancel() {
    edit('');
    rename('');
    write('');
  }
  function commit(next: Step[], notice = '') {
    try {
      const id = initial.id || workspaceKey(workspace, desktop);
      const json = encode(id, next);
      if (persist) {
        try {
          const key = keyFor(id);
          if (localStorage.getItem(key) !== previous.current) {
            report('Investigations changed in another window. Reopen this panel to load them.');
            return false;
          }
          localStorage.setItem(key, json);
          previous.current = json;
        } catch {
          setPersist(false);
          notice = 'Storage unavailable. Export your notes before leaving this workspace.';
          memory.set(workspaceSession(workspace), next);
        }
      } else memory.set(workspaceSession(workspace), next);
      setSteps(next);
      remove('');
      report(notice);
      return true;
    } catch (error) {
      report(error instanceof Error ? error.message : 'Unable to save this step.');
      return false;
    }
  }
  function save() {
    if (!name.trim()) {
      report('Enter a name for this step.');
      return;
    }
    try {
      const next = editing
        ? steps.map((s) => (s.id === editing ? { ...s, name: name.trim(), note } : s))
        : [...steps, { id: newId(), name: name.trim(), note, mode, location: capture(current) }];
      if (commit(next)) cancel();
    } catch {
      report('This position cannot be saved. Open a file and try again.');
    }
  }
  async function visit(step: Step, target?: 'Source' | 'Assist') {
    wait(true);
    report('');
    const location = step.location;
    try {
      const detail = await api().query({ type: 'detail', path: location.path });
      if (!active.current) return;
      const line = location.zoom?.line ?? location.line;
      if (
        target !== 'Source' &&
        (target === 'Assist' || ['Source', 'Flow'].includes(location.view) || location.zoom?.line) &&
        line > Math.max(detail.lines, 1)
      ) {
        report('This line is outside the current file. Open its first line to review changes.');
        return;
      }
      if (!target) {
        if (location.view === 'Map' && location.root && location.root !== location.path)
          await api().query({ type: 'detail', path: location.root });
        const dir = location.zoom?.dir ?? location.dir;
        if (dir && !(await api().query({ type: 'list', dir, offset: 0 })).length) throw new Error();
      }
      if (!active.current) return;
      if (target !== 'Assist') visited.set(workspaceSession(workspace), step.id);
      if (target || (!desktop && ['Review', 'History'].includes(location.view)))
        go(location.path, target ?? 'Source', line > detail.lines ? 1 : line);
      else restore(location, step.mode);
      close();
    } catch {
      if (active.current)
        report('This step is no longer available in the current index. Refresh or choose a different step.');
    } finally {
      if (active.current) wait(false);
    }
  }
  async function merge(incoming: Step[], portable = false) {
    wait(true);
    try {
      const merged = mergeSteps(steps, incoming);
      if (portable) {
        for (const { location } of incoming) {
          const detail = await api()
            .query({ type: 'detail', path: location.path })
            .catch(() => null);
          if (!active.current) return;
          if (!detail || (location.zoom?.line ?? location.line) > Math.max(1, detail.lines))
            throw new Error(
              'Missing file or line in this workspace: ' + location.path + '. No changes imported.',
            );
        }
      }
      const notice =
        merged.added || merged.events
          ? 'Steps added · ' + merged.added + '  /  Discussion entries added · ' + merged.events
          : 'No new steps or discussion entries.';
      if (commit(merged.steps, notice + (merged.differences ? ' Kept your local titles and notes.' : '')))
        preview(undefined);
    } catch (error) {
      if (active.current) report(error instanceof Error ? error.message : 'Unable to merge these steps.');
    } finally {
      if (active.current) wait(false);
    }
  }
  async function read(file: File) {
    wait(true);
    try {
      if (file.size > maxBytes) throw new Error('Select a JSON file under 256 KiB.');
      const text = await file.text();
      if (!active.current) return;
      const imported = readExport(workspaceKey(workspace, desktop), text, true);
      report('');
      if (imported.portable) preview(imported.steps);
      else await merge(imported.steps);
    } catch (error) {
      if (active.current) report(error instanceof Error ? error.message : 'Cannot read this file.');
    } finally {
      if (active.current) wait(false);
    }
  }
  return (
    <Modal title="Investigations" close={close}>
      <div className="nb scroll">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) save();
          }}
        >
          <div className="nb-anchor">
            <BookmarkPlus size={16} />
            <b className="clip" title={current.path}>
              {editing ? 'Edit step' : label}
            </b>
          </div>
          <input
            required
            ref={title}
            aria-label="Step name"
            placeholder="Name this step"
            maxLength={100}
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
          <textarea
            aria-label="Investigation notes"
            rows={2}
            maxLength={2000}
            placeholder="What should a reviewer look for?"
            value={note}
            onChange={(e) => write(e.target.value)}
          />
          <div className="nb-actions">
            <small>
              {sourceOnly
                ? 'Saves a source link only.'
                : current.route
                  ? 'Saves the file map without the traced route.'
                  : persist
                    ? 'Saved on this device.'
                    : 'Session only. Export to keep notes.'}
            </small>
            {editing && (
              <button type="button" className="small" onClick={cancel}>
                Cancel
              </button>
            )}
            <button className="primary" disabled={busy || !current.path || !name.trim()}>
              {editing ? 'Save changes' : 'Add step'}
            </button>
          </div>
        </form>
        {status && (
          <p role="status" className="warning">
            {status}
          </p>
        )}
        <div className="nb-tools">
          <button className="small" disabled={busy || !steps.length} onClick={() => visit(steps[next])}>
            <Play size={14} />
            {next ? 'Next step ' + (next + 1) : cursor >= 0 ? 'Restart tour' : 'Start tour'}
          </button>
          <span>
            {steps.length} {steps.length === 1 ? 'step' : 'steps'}
          </span>
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            aria-label="Import investigation file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void read(file);
            }}
          />
          <button
            className="icon"
            title="Import steps"
            disabled={busy || !!copy}
            onClick={() => input.current?.click()}
          >
            <Upload size={16} />
          </button>
          <button
            className="icon"
            title="Export steps"
            disabled={busy || !steps.length}
            onClick={() => {
              try {
                download('investigations.json', encode(workspaceKey(workspace, desktop), steps));
              } catch {
                report('Unable to export these steps.');
              }
            }}
          >
            <Download size={16} />
          </button>
          <button
            className="small"
            title="Download for another checkout"
            disabled={busy || !steps.length}
            onClick={() => {
              try {
                download('investigations-share.json', encode(null, steps));
              } catch {
                report('Unable to export these steps.');
              }
            }}
          >
            <Share2 size={14} />
            Share copy
          </button>
        </div>
        {copy && (
          <div className="nb-preview">
            <b>Shared investigation · {copy.length} steps</b>
            <p>
              This copy can come from another checkout. Confirm these paths belong to this project. Names and
              dates are unverified.
            </p>
            <div className="nb-check scroll">
              {copy.map(({ id, location }) => (
                <div key={id}>
                  {location.path} · L{location.zoom?.line ?? location.line}
                </div>
              ))}
            </div>
            <div className="nb-actions">
              <button className="small" disabled={busy} onClick={() => preview(undefined)}>
                Cancel
              </button>
              <button className="primary" disabled={busy} onClick={() => merge(copy, true)}>
                Import copy
              </button>
            </div>
          </div>
        )}
        <ol>
          {steps.map((step, index) => (
            <li key={step.id} aria-current={index === cursor ? 'step' : undefined}>
              <div className="nb-line">
                <span>{String(index + 1).padStart(2, '0')}</span>
                <button
                  disabled={busy}
                  className="nb-name"
                  title={'Open ' + step.name}
                  onClick={() => visit(step)}
                >
                  {step.name}
                </button>
                <button
                  className="icon"
                  title="Move up"
                  disabled={!index || busy}
                  onClick={() => commit(move(steps, index, -1))}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  className="icon"
                  title="Move down"
                  disabled={index === steps.length - 1 || busy}
                  onClick={() => commit(move(steps, index, 1))}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  className="icon"
                  title="Edit step"
                  disabled={busy}
                  onClick={() => {
                    edit(step.id);
                    rename(step.name);
                    write(step.note);
                    remove('');
                    title.current?.focus();
                  }}
                >
                  <Pencil size={14} />
                </button>
                <button className="icon" title="Remove step" disabled={busy} onClick={() => remove(step.id)}>
                  <Trash2 size={14} />
                </button>
              </div>
              <button
                className="nb-file"
                title="Open linked file"
                disabled={busy}
                onClick={() => visit(step, 'Source')}
              >
                <span className="clip">
                  {step.location.view} · {step.location.path} · L
                  {step.location.zoom?.line ?? step.location.line}
                </span>
                <ArrowUpRight size={13} />
              </button>
              {step.note && <p>{step.note}</p>}
              <Discussion
                step={step}
                busy={busy}
                author={author}
                setAuthor={setAuthor}
                ask={() => visit(step, 'Assist')}
                add={(event) =>
                  commit(
                    steps.map((s) =>
                      s.id === step.id ? { ...s, discussion: [...(s.discussion ?? []), event] } : s,
                    ),
                  )
                }
              />
              {removing === step.id && (
                <div className="nb-actions">
                  <small>
                    {step.discussion?.length ? 'Remove step and discussion?' : 'Remove this step?'}
                  </small>
                  <button className="small" onClick={() => remove('')}>
                    Cancel
                  </button>
                  <button
                    className="small"
                    disabled={busy}
                    onClick={() => {
                      if (commit(steps.filter((s) => s !== step)) && editing === step.id) cancel();
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
        <p className="nb-foot">
          {steps.length
            ? 'Reopen to continue the tour. Exports include paths, notes, names and comments. Share copy downloads a file for another checkout.'
            : 'Save a view, then add more steps to build a guided tour.'}
        </p>
      </div>
    </Modal>
  );
}
