import { AskAuri } from './AskAuri';
import { useEffect, useId, useRef, useState } from 'react';
import { File, CodeXml, Brain, Search, Terminal, TextSearch, ArrowDownLeft } from 'lucide-react';
import type { Hit, SearchMode } from '../shared/platform';
import { RESULT_LIMIT } from '../shared/platform';
import { api, message, Modal, base, Pending, useQuery, FileMark } from './ui';

export function parseFrames(text: string) {
  const frames: { file: string; line: number }[] = [];
  for (const row of text.split(/\r?\n/)) {
    const python = row.match(/File "([^"]+)", line (\d+)/);
    const native =
      row.match(/\(([^()\r\n]+\.[a-zA-Z0-9]+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?\)/) ??
      row.match(/(?:^|[\s@])([^()\s@]+\.[a-zA-Z0-9]+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?(?:\)|\s|$)/);
    const match = python || native;
    if (!match) continue;
    const file = match[1].replace(/\\/g, '/').replace(/^(?:file:\/\/|webpack:\/\/|\.\/)/, '');
    const line = Number(match[2]);
    if (line > 0 && Number.isSafeInteger(line)) frames.push({ file, line });
    if (frames.length === 25) break;
  }
  return frames;
}
export async function resolveLocation(file: string, line: number): Promise<Hit | undefined> {
  let path = file.replace(/\\/g, '/').replace(/[?#].*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    /* Preserve literal % in filenames. */
  }
  const pieces = path.split('/').filter((part) => part && part !== '.');
  const supplied = pieces.join('/');
  const absolute = /^(?:[a-z]+:|\/)/i.test(path);
  if (!pieces.length || !Number.isSafeInteger(line) || line < 1) return;
  // Refine a crowded basename search using the trailing path components.
  for (let n = 1; n <= Math.min(8, pieces.length); n++) {
    const query = pieces.slice(-n).join('/');
    if (query.length > 256) return;
    const hits = await api().query({ type: 'search', mode: 'files', query });
    // Narrow only when the results might be incomplete. A unique basename
    // must never override a conflicting directory in a stack or CPU profile.
    if (hits.length >= RESULT_LIMIT) continue;
    const matches = hits.filter(
      ({ path }) =>
        supplied === path || supplied.endsWith('/' + path) || (!absolute && path.endsWith('/' + supplied)),
    );
    if (matches.length === 1) return { ...matches[0], line, label: matches[0].path };
    return;
  }
}
async function resolveFrames(text: string, active: () => boolean) {
  const frames = parseFrames(text);
  const result: Hit[] = [];
  for (const { file, line } of frames) {
    if (!active()) break;
    const resolved = await resolveLocation(file, line);
    if (resolved) result.push(resolved);
  }
  return { result, missing: frames.length - result.length };
}

const modes = { files: File, symbols: CodeXml, text: TextSearch, semantic: Brain, stack: Terminal };
type Mode = keyof typeof modes;
export type SearchState = { mode: Mode; query?: string; target?: boolean };
export function Finder({
  initial,
  choose,
  ask,
  close,
  stackText,
  saveStack,
}: {
  stackText: string;
  saveStack: (text: string) => void;
  initial: SearchState;
  choose: (hit: Hit, mode: Mode) => void;
  ask?: (hit: Hit) => void;
  close: () => void;
}) {
  const helpId = useId();
  const [mode, change] = useState(initial.mode);
  const [input, set] = useState(initial.mode === 'stack' ? stackText : initial.query || '');
  const [index, pick] = useState(0);
  const active = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [frames, update] = useState<{ result: Hit[]; missing: number; error?: string }>();
  const stack = mode === 'stack';
  const suffix = mode === 'files' ? input.match(/:(\d+)(?::\d+)?$/) : null;
  const query = suffix ? input.slice(0, -suffix[0].length) : input;
  const meaning = mode === 'semantic';
  const scope = meaning ? query.match(/^in:(?:"([^"]+)"|([^"\s]+))\s+/) : null;
  const phrase = query.slice(scope?.[0].length ?? 0).trim();
  const dir = (scope?.[1] ?? scope?.[2] ?? '').replace(/\/$/, '');
  const semantic = useQuery(
    meaning && phrase && !/^in:/.test(phrase) ? { type: 'semantic', query: phrase, dir } : null,
    230,
  );
  const { data, error } = useQuery(
    stack || meaning ? null : { type: 'search', mode: mode as SearchMode, query },
    110,
  );
  const hits = stack
    ? frames?.result
    : meaning
      ? phrase && !/^in:/.test(phrase)
        ? semantic.data?.hits
        : []
      : data;
  useEffect(() => {
    if (!stack) return;
    let live = true;
    const timer = setTimeout(
      () =>
        resolveFrames(input, () => live).then(
          (r) => {
            if (live) update(r);
          },
          (e) => {
            if (live) update({ result: [], missing: 0, error: message(e) });
          },
        ),
      260,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [input, stack]);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index, hits]);
  useEffect(() => {
    field.current?.focus();
  }, [mode]);
  function open(hit: Hit) {
    choose(suffix ? { ...hit, line: Math.min(2000000, Math.max(1, Number(suffix[1]))) } : hit, mode);
  }
  return (
    <Modal title={initial.target ? 'Trace dependency to…' : 'Search workspace'} close={close}>
      <div
        className="finder"
        onKeyDown={(e) => {
          if (
            !hits?.length ||
            e.nativeEvent.isComposing ||
            e.defaultPrevented ||
            stack ||
            e.target !== field.current
          )
            return;
          if (e.key === 'Enter') {
            e.preventDefault();
            open(hits[index] ?? hits[0]);
          }
          if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            pick((index + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
          }
        }}
      >
        {!initial.target && (
          <div className="finder-modes">
            {(Object.keys(modes) as Mode[]).map((m) => {
              const Icon = modes[m];
              return (
                <button
                  key={m}
                  aria-pressed={m === mode}
                  onClick={() => {
                    change(m);
                    pick(0);
                    if (m === 'stack' || stack) {
                      set(m === 'stack' ? stackText : '');
                      update(undefined);
                    }
                  }}
                >
                  <Icon size={15} />
                  {m === 'stack' ? 'Stack trace' : m[0].toUpperCase() + m.slice(1)}
                </button>
              );
            })}
          </div>
        )}
        {stack ? (
          <textarea
            autoFocus
            aria-label="Stack trace"
            rows={5}
            maxLength={24000}
            value={input}
            placeholder={
              'Paste a stack trace to locate frames in this workspace.\n    at App (src/App.tsx:14:5)'
            }
            onChange={(e) => {
              saveStack(e.target.value);
              set(e.target.value);
              update(undefined);
              pick(0);
            }}
          />
        ) : (
          <label className="search-input">
            <Search size={17} />
            <input
              ref={field}
              aria-label={'Search ' + mode}
              aria-describedby={helpId}
              maxLength={256}
              placeholder={
                meaning
                  ? 'Describe what the code does…'
                  : mode === 'files'
                    ? 'Find a file or path:line…'
                    : mode === 'text'
                      ? 'Search for text (3+ characters)…'
                      : 'Find a definition…'
              }
              value={input}
              onChange={(e) => {
                set(e.target.value);
                pick(0);
              }}
            />
          </label>
        )}
        <div className="hits scroll">
          {!hits ? (
            <Pending error={meaning ? semantic.error : error} />
          ) : hits.length === 0 ? (
            <div className="empty">
              {(meaning &&
                (!phrase || /^in:/.test(phrase)) &&
                'Search file names and definitions by meaning. Try “in:src login sessions” to narrow the results.') ||
                (stack && frames?.error) ||
                (stack
                  ? 'No matching frames yet'
                  : mode === 'text' && query.length < 3
                    ? 'Enter at least three characters'
                    : 'No matches')}
            </div>
          ) : (
            hits.map((h, i) => {
              const hit = (
                <button
                  ref={i === index ? active : null}
                  aria-current={!stack && i === index ? 'true' : undefined}
                  key={i}
                  className={i === index ? 'current' : ''}
                  title={stack ? h.path + ' · L' + h.line : undefined}
                  onClick={() => open(h)}
                >
                  {mode === 'files' || stack ? <FileMark lang={h.kind} /> : <CodeXml size={16} />}
                  <span className="clip">
                    <b>{mode === 'files' || stack ? base(h.path) : h.label}</b>
                    <small>
                      {h.path}
                      {!stack && mode !== 'files' && ' · L' + h.line}
                    </small>
                  </span>
                  <span className="muted">
                    {meaning
                      ? semantic.data?.hits[i]?.matched.length
                        ? 'Hybrid'
                        : 'Meaning'
                      : stack
                        ? 'L' + h.line
                        : h.kind}
                  </span>
                  {!stack && i === index && <ArrowDownLeft size={14} />}
                </button>
              );
              if ((!stack && !meaning) || !ask) return hit;
              return (
                <div key={i} className="auri-evidence">
                  {hit}
                  <AskAuri
                    variant="frame"
                    about={
                      (meaning ? 'the semantic match in ' : 'the stack frame in ') +
                      h.path +
                      ' at line ' +
                      h.line
                    }
                    ask={() => ask(h)}
                  />
                </div>
              );
            })
          )}
        </div>
        <span className="sr-only" role="status" aria-atomic="true">
          {hits &&
            (hits.length
              ? stack
                ? hits.length + ' matching frames'
                : index +
                  1 +
                  ' of ' +
                  hits.length +
                  ' · ' +
                  hits[index]?.label +
                  ' · ' +
                  hits[index]?.path +
                  (hits[index]?.line ? ' · line ' + hits[index].line : '')
              : 'No matches')}
        </span>
        <footer id={helpId}>
          {hits?.length ?? 0}
          {hits?.length === RESULT_LIMIT ? '+' : ''} {hits?.length === 1 ? 'result' : 'results'}{' '}
          {meaning && semantic.data
            ? ' · Local embeddings · ' +
              semantic.data.files.toLocaleString() +
              (semantic.data.files === 1 ? ' file' : ' files') +
              (semantic.data.partial ? ' · Limited sample' : '')
            : stack
              ? ' · ' + (frames?.missing || 0) + ' unmatched or ambiguous · First 25 frames'
              : ' · ↑ ↓ navigate · Enter to open'}
        </footer>
      </div>
    </Modal>
  );
}
