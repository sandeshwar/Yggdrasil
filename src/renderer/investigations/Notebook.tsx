import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookmarkPlus,
  Download,
  Pencil,
  Play,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { Location } from '../navigation';
import { api, base, download, Modal, type Go } from '../ui';
import { capture, decode, encode, maxBytes, move, workspaceKey, type Step } from './steps';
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
    if (!desktop || memory.has(workspace)) return { id, steps: memory.get(workspace) ?? [], persist: false };
    const json = localStorage.getItem(keyFor(id));
    return { id, steps: json ? decode(id, json) : [], persist: true, raw: json };
  } catch {
    return {
      id: '',
      steps: memory.get(workspace) ?? [],
      persist: false,
      error: 'Local notes unavailable. Existing data was left untouched.',
    };
  }
}
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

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
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const cursor = steps.findIndex((s) => s.id === visited.get(workspace));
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
          memory.set(workspace, next);
        }
      } else memory.set(workspace, next);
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
  async function visit(step: Step, source = false) {
    wait(true);
    report('');
    const location = step.location;
    try {
      const detail = await api().query({ type: 'detail', path: location.path });
      if (!active.current) return;
      if (
        !source &&
        (['Source', 'Flow'].includes(location.view) || location.zoom?.line) &&
        (location.zoom?.line ?? location.line) > Math.max(detail.lines, 1)
      ) {
        report('This line is outside the current file. Open its first line to review changes.');
        return;
      }
      if (!source) {
        if (location.view === 'Map' && location.root && location.root !== location.path)
          await api().query({ type: 'detail', path: location.root });
        const dir = location.zoom?.dir ?? location.dir;
        if (dir && !(await api().query({ type: 'list', dir, offset: 0 })).length) throw new Error();
      }
      if (!active.current) return;
      visited.set(workspace, step.id);
      if (source || (!desktop && ['Review', 'History'].includes(location.view)))
        go(location.path, 'Source', location.line > detail.lines ? 1 : location.line);
      else restore(location, step.mode);
      close();
    } catch {
      if (active.current)
        report('This step is no longer available in the current index. Refresh or choose a different step.');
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
      const imported = decode(workspaceKey(workspace, desktop), text);
      const extra = imported.filter((step) => !steps.some((s) => s.id === step.id));
      commit(
        [...steps, ...extra],
        extra.length ? 'Added ' + extra.length + ' steps.' : 'No new steps to import.',
      );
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
            disabled={busy}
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
        </div>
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
                onClick={() => visit(step, true)}
              >
                <span className="clip">
                  {step.location.view} · {step.location.path} · L{step.location.line}
                </span>
                <ArrowUpRight size={13} />
              </button>
              {step.note && <p>{step.note}</p>}
              {removing === step.id && (
                <div className="nb-actions">
                  <small>Remove this step?</small>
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
            ? 'Reopen Investigations to continue the tour. Exports include paths and notes.'
            : 'Save a view, then add more steps to build a guided tour.'}
        </p>
      </div>
    </Modal>
  );
}
