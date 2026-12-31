import { AskAuri } from './AskAuri';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowLeft, Brain, CodeXml, File, Search, TextSearch } from 'lucide-react';
import type { Hit } from '../shared/platform';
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

const groups = {
  files: { title: 'Files', Icon: File },
  symbols: { title: 'Definitions', Icon: CodeXml },
  text: { title: 'Text', Icon: TextSearch },
  semantic: { title: 'Meaning', Icon: Brain },
};
type Kind = keyof typeof groups;
type Selection = { kind: Kind; hit: Hit; uniqueSymbol: boolean };
/** Rows a group shows until it is expanded, so that every group stays in reach. */
const PREVIEW = 5;
const STACK_LIMIT = 24000;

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

/** Splits 'in:src words' and 'path:line'. A scope still being typed is incomplete. */
function readInput(input: string) {
  const scope = input.match(/^in:(?:"([^"]+)"|([^"\s]+))\s+/);
  const text = input.slice(scope?.[0].length ?? 0);
  const phrase = text.trim();
  const suffix = phrase.match(/:(\d+)(?::\d+)?$/);
  return {
    dir: (scope?.[1] ?? scope?.[2] ?? '').replace(/\/$/, ''),
    text,
    phrase,
    file: suffix ? phrase.slice(0, -suffix[0].length) : phrase,
    line: suffix ? Math.min(2000000, Math.max(1, Number(suffix[1]))) : undefined,
    incomplete: /^in:/.test(phrase),
  };
}

function isStack(text: string) {
  return (/\n/.test(text.trim()) || /^\s*(?:at\s|File ")/.test(text)) && parseFrames(text).length > 0;
}

export type SearchState = {
  query?: string;
  /** Pick a file as the end of a dependency path. */
  target?: boolean;
  stack?: boolean;
  first?: 'text';
};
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
  choose: (hit: Hit) => void;
  ask?: (hit: Hit) => void;
  close: () => void;
}) {
  const [stack, showStack] = useState<string | undefined>(initial.stack ? stackText : undefined);
  return (
    <Modal title={initial.target ? 'Trace dependency to…' : 'Search workspace'} close={close}>
      {stack === undefined ? (
        <Everything
          initial={initial}
          choose={choose}
          ask={ask}
          openStack={(text) => {
            const kept = text.slice(0, STACK_LIMIT);
            saveStack(kept);
            showStack(kept);
          }}
        />
      ) : (
        <Stack initial={stack} choose={choose} ask={ask} save={saveStack} back={() => showStack(undefined)} />
      )}
    </Modal>
  );
}

function Everything({
  initial,
  choose,
  ask,
  openStack,
}: {
  initial: SearchState;
  choose: (hit: Hit) => void;
  ask?: (hit: Hit) => void;
  openStack: (text: string) => void;
}) {
  const helpId = useId();
  const [input, set] = useState(initial.query ?? '');
  const [selected, pick] = useState<Selection>();
  const [expanded, expand] = useState<Kind>();
  const active = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const { target, first } = initial;
  const { dir, text, phrase, file, line, incomplete } = readInput(input);
  const scope = dir ? { dir } : {};
  const all = !target && !!phrase && !incomplete;
  const wanted = {
    files: !incomplete,
    symbols: all,
    text: all && [...text].length >= 3,
    // Meaning always finds something, which would only be noise below a location.
    semantic: all && line === undefined && [...phrase].length >= 3,
  };
  const files = useQuery(wanted.files ? { type: 'search', mode: 'files', query: file, ...scope } : null, 110);
  const symbols = useQuery(
    wanted.symbols ? { type: 'search', mode: 'symbols', query: phrase, ...scope } : null,
    110,
  );
  const literal = useQuery(wanted.text ? { type: 'textSearch', query: text, ...scope } : null, 110);
  // The first of these can read files for a second or more, so wait for a pause in typing.
  const semantic = useQuery(wanted.semantic ? { type: 'semantic', query: phrase, dir } : null, 350);
  const found: Record<Kind, { hits?: Hit[]; error?: string }> = {
    files: { hits: files.data, error: files.error },
    symbols: { hits: symbols.data, error: symbols.error },
    text: { hits: literal.data?.hits, error: literal.error },
    semantic: { hits: semantic.data?.hits, error: semantic.error },
  };
  const waiting = (kind: Kind) => wanted[kind] && !found[kind].hits && !found[kind].error;
  const order: Kind[] =
    first === 'text'
      ? ['text', 'files', 'symbols', 'semantic']
      : // A name typed in full most likely asks for its definition.
        phrase && symbols.data?.[0]?.label === phrase
        ? ['symbols', 'files', 'text', 'semantic']
        : ['files', 'symbols', 'text', 'semantic'];
  const asked = order.filter((kind) => wanted[kind]);
  // Results only ever arrive below the ones on screen, so Enter keeps its target.
  const ready = first !== 'text' && waiting('symbols') ? 0 : asked.findIndex(waiting);
  const settled = ready < 0;
  const groupsShown = (settled ? asked : asked.slice(0, ready))
    .map((kind) => ({ kind, hits: found[kind].hits ?? [] }))
    .filter(({ hits }) => hits.length)
    .map((group, _, { length }) => {
      const only = settled && length === 1;
      const rows = only || expanded === group.kind ? group.hits : group.hits.slice(0, PREVIEW);
      return { ...group, only, rows };
    });
  const rows = groupsShown.flatMap(({ kind, rows }) => rows.map((hit) => ({ kind, hit })));
  const errors = [...new Set(asked.flatMap((kind) => found[kind].error ?? []))];
  // A refresh can reorder or remove results without changing the search text.
  // The visual cursor, live region and Enter action must agree on a single hit.
  let position = -1;
  if (selected) {
    const { hits = [] } = found[selected.kind];
    const hit = hits[selectionIndex(hits, selected)];
    position = rows.findIndex((row) => row.kind === selected.kind && row.hit === hit);
  }
  // Until its group is back, a missing selection may still return.
  const absent = !!selected && position < 0;
  const lost = absent && (settled || asked.slice(0, ready).includes(selected.kind));
  const index = absent && !lost ? -1 : Math.max(0, position);
  const current = rows[index]?.hit;
  useEffect(() => {
    if (lost) pick(undefined);
  }, [lost]);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  useEffect(() => {
    field.current?.focus();
  }, []);
  function open({ kind, hit }: { kind: Kind; hit: Hit }) {
    choose(kind === 'files' && line ? { ...hit, line } : hit);
  }
  let offset = 0;
  return (
    <div
      className="finder"
      onKeyDown={(e) => {
        if (!rows.length || e.nativeEvent.isComposing || e.defaultPrevented || e.target !== field.current)
          return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (rows[index]) open(rows[index]);
        }
        if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          const step = e.key === 'ArrowDown' ? 1 : -1;
          const { kind, hit } = rows[(Math.max(0, index) + step + rows.length) % rows.length];
          const uniqueSymbol =
            kind === 'symbols' && found.symbols.hits!.filter((item) => sameSymbol(item, hit)).length === 1;
          pick({ kind, hit, uniqueSymbol });
        }
      }}
    >
      <label className="search-input">
        <Search size={17} />
        <input
          ref={field}
          aria-label={target ? 'Search files' : 'Search'}
          aria-describedby={helpId}
          maxLength={256}
          placeholder={target ? 'Find a file…' : 'Find a file, name or text, or describe what the code does…'}
          value={input}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text');
            if (target || !isStack(pasted)) return;
            e.preventDefault();
            openStack(pasted);
          }}
          onChange={(e) => {
            set(e.target.value);
            pick(undefined);
            expand(undefined);
          }}
        />
      </label>
      <div className="hits scroll">
        {literal.data?.incomplete && (
          <p className="warning" role="status">
            {literal.data.limited
              ? 'Text search reached the file verification limit. Try a more specific search.'
              : 'Some files with matching text changed or could not be read. Refresh the index to check them.'}
          </p>
        )}
        {!!rows.length &&
          errors.map((error) => (
            <p key={error} className="warning" role="status">
              {error}
            </p>
          ))}
        {!rows.length &&
          (!settled ? (
            <Pending />
          ) : errors.length ? (
            <Pending error={errors.join(' ')} />
          ) : (
            <div className="empty" role="status">
              {incomplete
                ? 'Type a folder, a space and your search, such as “in:src login sessions”.'
                : literal.data?.incomplete
                  ? 'No verified matches'
                  : 'No matches'}
            </div>
          ))}
        {groupsShown.map(({ kind, hits, only, rows: shown }) => {
          const { title, Icon } = groups[kind];
          const start = offset;
          offset += shown.length;
          const more = hits.length === RESULT_LIMIT || (kind === 'semantic' && semantic.data?.more);
          return (
            <section key={kind} className="hit-group" aria-label={title}>
              <h3>
                {title}
                <span>
                  {kind === 'semantic'
                    ? (only ? 'No exact matches. ' : '') +
                      'Closest code by words and meaning' +
                      (semantic.data?.partial ? ' · Limited sample' : '')
                    : hits.length + (more ? '+' : '')}
                </span>
                {!only && hits.length > PREVIEW && (
                  <button
                    aria-expanded={expanded === kind}
                    aria-label={(expanded === kind ? 'Show fewer: ' : 'Show all: ') + title}
                    onClick={() => {
                      expand(expanded === kind ? undefined : kind);
                      field.current?.focus();
                    }}
                  >
                    {expanded === kind ? 'Show fewer' : 'Show all ' + hits.length}
                  </button>
                )}
              </h3>
              {shown.map((hit, i) => {
                const here = start + i === index;
                const row = (
                  <button
                    ref={here ? active : null}
                    aria-current={here ? 'true' : undefined}
                    key={i}
                    className={here ? 'hit current' : 'hit'}
                    onClick={() => open({ kind, hit })}
                  >
                    {kind === 'files' ? <FileMark lang={hit.kind} /> : <Icon size={16} />}
                    <span className="clip">
                      <b>{kind === 'files' ? base(hit.path) : hit.label}</b>
                      <small>
                        {hit.path}
                        {kind !== 'files' && ' · L' + hit.line}
                      </small>
                    </span>
                    <span className="muted">
                      {kind === 'semantic'
                        ? semantic.data?.hits[i]?.matched.length
                          ? 'Hybrid'
                          : 'Meaning'
                        : kind === 'text'
                          ? ''
                          : hit.kind}
                    </span>
                    {here && <ArrowDownLeft size={14} />}
                  </button>
                );
                if (kind !== 'semantic' || !ask) return row;
                return (
                  <div key={i} className="auri-evidence">
                    {row}
                    <AskAuri
                      variant="frame"
                      about={'the semantic match in ' + hit.path + ' at line ' + hit.line}
                      ask={() => ask(hit)}
                    />
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
      <span className="sr-only" role="status" aria-atomic="true">
        {current &&
          (settled || selected) &&
          index +
            1 +
            ' of ' +
            rows.length +
            ' · ' +
            groups[rows[index].kind].title +
            ' · ' +
            current.label +
            ' · ' +
            current.path +
            (current.line ? ' · line ' + current.line : '')}
      </span>
      <footer id={helpId}>
        ↑ ↓ navigate · Enter to open
        {!target && ' · Paste a stack trace to open its frames'}
        {!settled && !!rows.length && ' · Searching…'}
      </footer>
    </div>
  );
}

function Stack({
  initial,
  choose,
  ask,
  save,
  back,
}: {
  initial: string;
  choose: (hit: Hit) => void;
  ask?: (hit: Hit) => void;
  save: (text: string) => void;
  back: () => void;
}) {
  const [input, set] = useState(initial);
  const { data: frames, error } = useIndexRead(input, resolveFrames, 260);
  const hits = frames?.result;
  return (
    <div className="finder">
      <button className="finder-back" onClick={back}>
        <ArrowLeft size={15} /> Back to search
      </button>
      <textarea
        autoFocus
        aria-label="Stack trace"
        rows={5}
        maxLength={STACK_LIMIT}
        value={input}
        placeholder={'Paste a stack trace to locate frames in this workspace.\n    at App (src/App.tsx:14:5)'}
        onChange={(e) => {
          save(e.target.value);
          set(e.target.value);
        }}
      />
      <div className="hits scroll">
        {!hits ? (
          <Pending error={error} />
        ) : !hits.length ? (
          <div className="empty" role="status">
            No matching frames yet
          </div>
        ) : (
          hits.map((hit, i) => {
            const row = (
              <button
                key={i}
                className={i === 0 ? 'hit current' : 'hit'}
                title={hit.path + ' · L' + hit.line}
                onClick={() => choose(hit)}
              >
                <FileMark lang={hit.kind} />
                <span className="clip">
                  <b>{base(hit.path)}</b>
                  <small>{hit.path}</small>
                </span>
                <span className="muted">L{hit.line}</span>
              </button>
            );
            if (!ask) return row;
            return (
              <div key={i} className="auri-evidence">
                {row}
                <AskAuri
                  variant="frame"
                  about={'the stack frame in ' + hit.path + ' at line ' + hit.line}
                  ask={() => ask(hit)}
                />
              </div>
            );
          })
        )}
      </div>
      <span className="sr-only" role="status" aria-atomic="true">
        {!!hits?.length && hits.length + ' matching frames'}
      </span>
      <footer>
        {hits?.length ?? 0} {hits?.length === 1 ? 'result' : 'results'} · {frames?.missing || 0} unmatched or
        ambiguous · First 25 frames
      </footer>
    </div>
  );
}
