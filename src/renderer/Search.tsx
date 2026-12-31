import { AskAuri } from './AskAuri';
import { useEffect, useId, useRef, useState } from 'react';
import { File, CodeXml, Brain, Search, Terminal, TextSearch, ArrowDownLeft } from 'lucide-react';
import type { Hit, SearchMode } from '../shared/platform';
import { RESULT_LIMIT } from '../shared/platform';
import { api, useIndexRead, Modal, base, Pending, useQuery, FileMark } from './ui';

export function parseFrames(text: string) {
  const frames: { file: string; line: number }[] = [];
  for (const row of text.split(/\r?\n/)) {
    const python = row.match(/File "([^"]+)", line (\d+)/);
    // A bare V8 frame has no function delimiter. Preserve the entire path
    // before considering Firefox's function@location or a single-token frame.
    // Keep a leading scoped directory such as @acme/. Anonymous Firefox
    // frames can start with @ followed by a URL or an absolute path.
    const location = row.trim().replace(/^at\s+(?:async\s+)?|^[^@/\\:\s]+@|^@(?=[a-z]+:|[/\\])/i, '');
    const native =
      location.match(/^(.+\.[a-zA-Z0-9]+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?$/) ??
      row.match(/\(([^()\r\n]+\.[a-zA-Z0-9]+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?\)/) ??
      row.match(/(?:^|\s)([^()\s]+\.[a-zA-Z0-9]+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?(?:\)|\s|$)/);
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
type Selection = { hit: Hit; uniqueSymbol: boolean };

function sameSymbol(a: Hit, b: Hit) {
  return a.path === b.path && a.label === b.label && a.kind === b.kind;
}

function selectionIndex(hits: Hit[], { hit, uniqueSymbol }: Selection) {
  const exact = hits.indexOf(hit);
  if (exact >= 0) return exact;
  const location = hits.findIndex((item) => item.line === hit.line && sameSymbol(item, hit));
  if (location >= 0 || !uniqueSymbol) return location;
  // A line insertion can move an otherwise unchanged declaration.
  const matches = hits.filter((item) => sameSymbol(item, hit));
  return matches.length === 1 ? hits.indexOf(matches[0]) : -1;
}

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
  const [selected, pick] = useState<Selection>();
  const active = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const stack = mode === 'stack';
  const { data: frames, error: frameError } = useIndexRead(stack ? input : null, resolveFrames, 260);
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
  const literal = useQuery(mode === 'text' ? { type: 'textSearch', query } : null, 110);
  const { data, error } = useQuery(
    stack || meaning || mode === 'text' ? null : { type: 'search', mode: mode as SearchMode, query },
    110,
  );
  const hits = stack
    ? frames?.result
    : meaning
      ? phrase && !/^in:/.test(phrase)
        ? semantic.data?.hits
        : []
      : mode === 'text'
        ? literal.data?.hits
        : data;
  // A refresh can reorder or remove results without changing the search text.
  // The visual cursor, live region and Enter action must agree on a single hit.
  const position = selected && hits ? selectionIndex(hits, selected) : -1;
  const index = Math.max(0, position);
  useEffect(() => {
    if (selected && hits && position < 0) pick(undefined);
  }, [selected, hits, position]);
  const incomplete = mode === 'text' && literal.data?.incomplete;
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
            open(hits[index]);
          }
          if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
            e.preventDefault();
            const hit = hits[(index + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length];
            const uniqueSymbol =
              mode === 'symbols' && hits.filter((item) => sameSymbol(item, hit)).length === 1;
            pick({ hit, uniqueSymbol });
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
                    pick(undefined);
                    if (m === 'stack' || stack) {
                      set(m === 'stack' ? stackText : '');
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
              pick(undefined);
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
                pick(undefined);
              }}
            />
          </label>
        )}
        <div className="hits scroll">
          {incomplete && (
            <p className="warning" role="status">
              {literal.data?.limited
                ? 'Search reached the file verification limit. Try a more specific search.'
                : 'Some matching files changed or could not be read. Refresh the index to check them.'}
            </p>
          )}
          {!hits ? (
            <Pending
              error={stack ? frameError : meaning ? semantic.error : mode === 'text' ? literal.error : error}
            />
          ) : hits.length === 0 ? (
            <div className="empty" role="status">
              {(meaning &&
                (!phrase || /^in:/.test(phrase)) &&
                'Ask in your own words. Try “in:src login sessions” to narrow the results.') ||
                (stack
                  ? 'No matching frames yet'
                  : incomplete
                    ? 'No verified matches'
                    : mode === 'text' && [...query].length < 3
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
                      ? !semantic.data?.hits[i]?.matched.length
                        ? 'Meaning'
                        : 'Hybrid'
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
          {!!hits?.length &&
            (stack
              ? hits.length + ' matching frames'
              : index +
                1 +
                ' of ' +
                hits.length +
                ' · ' +
                hits[index]?.label +
                ' · ' +
                hits[index]?.path +
                (hits[index]?.line ? ' · line ' + hits[index].line : ''))}
        </span>
        <footer id={helpId}>
          {hits?.length ?? 0}
          {hits?.length === RESULT_LIMIT || (meaning && semantic.data?.more) ? '+' : ''}{' '}
          {hits?.length === 1 ? 'result' : 'results'}{' '}
          {meaning && semantic.data
            ? ' · Words and local embeddings · ' +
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
