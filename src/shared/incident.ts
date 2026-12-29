import type { Reference } from './assistant.js';
import type { Platform } from './platform.js';
import { RESULT_LIMIT } from './platform.js';
import { traceFile } from './requests.js';

export const incidentLimit = 16000;
export const frameLimit = 8;
type Frame = { file: string; line: number; row: number; kind: 'Stack' | 'Diagnostic' };
export type MappedFrame = Reference & Pick<Frame, 'row' | 'kind'>;
export type MissingFrame = Pick<Frame, 'row'> & { reason: string };
export type FrameMap = { frames: MappedFrame[]; missing: MissingFrame[]; limited: boolean };

function location(row: string): Pick<Frame, 'file' | 'line' | 'kind'> | undefined {
  // GitHub Actions, TypeScript, Python, Node, JVM, Go, Rust and conventional
  // compiler diagnostics. Only recognize coordinates. Never interpret commands.
  const annotation = /::(?:error|warning|notice) ([^:]+)::/i.exec(row);
  if (annotation) {
    const attrs = annotation[1].split(',');
    const file = attrs.find((a) => a.startsWith('file='))?.slice(5);
    const line = attrs.find((a) => a.startsWith('line='))?.slice(5);
    if (file && line && /^\d+$/.test(line)) return { file, line: Number(line), kind: 'Diagnostic' };
    return;
  }
  const ts = /^\s*(.+?\.\w+)\((\d+),\d+\):\s*(error|warning)/i.exec(row);
  if (ts) return { file: ts[1], line: Number(ts[2]), kind: 'Diagnostic' };
  const python = /\bFile "([^"]+)", line (\d+)/.exec(row);
  if (python) return { file: python[1], line: Number(python[2]), kind: 'Stack' };
  // Ignore secondary locations mentioned in a diagnostic message.
  const frame = row.replace(/(?<=\d):\s*(?:fatal |error|warning|note).*/i, '');
  // Strip known frame prefixes, then take the coordinates from the right.
  // A space inside a path must never turn its last word into a filename.
  const bare = frame.replace(/^(?:at\s+(?:async\s+)?|-->\s+|[^\s@/\\]*@(?=\/|\w+:))/i, '');
  const standard =
    /\(([^()]+?\.\w+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?\)/.exec(frame) ??
    /^(.+\.\w+(?:[?#][^():\s]*)?):(\d+)(?::\d+)?(?=[:)\s]|$)/.exec(bare);
  if (standard)
    return {
      file: standard[1],
      line: Number(standard[2]),
      kind: frame === row ? 'Stack' : 'Diagnostic',
    };
}

export function parseIncident(text: string) {
  if (text.length > incidentLimit) throw new Error('Paste up to 16,000 characters.');
  const rows = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r\n?|\n/);
  const locations: Frame[] = [];
  let limited = false;
  let python = false;
  const messages: string[] = [];
  for (const [i, raw] of rows.entries()) {
    if (raw.length > 2048) {
      limited = true;
      continue;
    }
    const row = raw.trim();
    if (!row) continue;
    if (/^Traceback \(most recent call last\)/.test(row)) python = true;
    const found = location(row);
    if (found) locations.push({ ...found, row: i + 1 });
    if (!found || found.kind === 'Diagnostic') messages.push(row);
  }
  // Deduplicate in diagnostic priority order. Recursive Python tracebacks
  // repeat a location, and the last occurrence is the innermost one.
  if (python) locations.reverse();
  const seen = new Set<string>();
  const frames = locations.filter(({ file, line }) => {
    const key = file + '\0' + line;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // These terms are for local queries only. Never put them in the model prompt,
  // saved notes or exported report. Prefer a specific error to log headers.
  const error =
    messages.find((s) => /\b(?:\w*error|\w*exception|panic|failed|failure|fatal)\b/i.test(s)) ?? messages[0];
  const query = (error ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, 200);
  return { frames: frames.slice(0, frameLimit), limited: limited || frames.length > frameLimit, query };
}

export async function mapFrames(
  api: Pick<Platform, 'query'>,
  parsed: ReturnType<typeof parseIncident>,
  signal: AbortSignal,
): Promise<FrameMap> {
  const mapped: FrameMap = { frames: [], missing: [], limited: parsed.limited };
  for (const { file, line, row, kind } of parsed.frames) {
    signal.throwIfAborted();
    const path = file.replace(/\\/g, '/').replace(/^(?:file|webpack):\/\//, '');
    const candidate = traceFile(path);
    if (!candidate || line < 1 || line > 2000000 || !Number.isSafeInteger(line)) {
      mapped.missing.push({ row, reason: 'Unsupported path or line' });
      continue;
    }
    const hits = await api.query({ type: 'search', mode: 'files', query: candidate.name });
    signal.throwIfAborted();
    const matches = hits.filter((hit) => candidate.matches({ ...hit, repo: 'r0' }));
    if (hits.length >= RESULT_LIMIT || matches.length !== 1) {
      mapped.missing.push({
        row,
        reason:
          hits.length >= RESULT_LIMIT
            ? 'File search reached its limit'
            : matches.length
              ? 'Ambiguous filename. Include a project-relative path.'
              : 'No matching indexed path',
      });
      continue;
    }
    const hit = matches[0];
    const detail = await api.query({ type: 'detail', path: hit.path });
    signal.throwIfAborted();
    if (detail.lines < line) {
      mapped.missing.push({ row, reason: 'Line outside the indexed file' });
      continue;
    }
    mapped.frames.push({ path: hit.path, line, row, kind });
  }
  return mapped;
}

const symptoms = [
  [
    /\b(?:undefined|null|nullpointerexception|attributeerror|nonetype|nil pointer)\b/i,
    'Missing value',
    'Check the value immediately before the failing access. Reproduce with an absent or empty input.',
  ],
  [
    /\b(?:etimedout|timeout|timeouterror|timed out|deadline exceeded)\b/i,
    'Timeout',
    'Measure the wait at each boundary. Compare the caller deadline with the downstream timeout.',
  ],
  [
    /\b(?:assertionerror|assertion|expected|assert)\b/i,
    'Assertion failure',
    'Compare the expected and actual values. Trace the first input where the behaviors diverge.',
  ],
  [
    /\b(?:modulenotfounderror|cannot find module|importerror|cannot resolve|unresolved import)\b/i,
    'Import failure',
    'Check the import spelling, package entry point and module search path in the failing environment.',
  ],
  [
    /\b(?:json|syntaxerror|parseerror|unexpected token)\b/i,
    'Parsing error',
    'Check the input format at the parser boundary. Test a malformed and a valid example.',
  ],
  [
    /\b(?:indexerror|out of bounds|out of range|arrayindexoutofboundsexception)\b/i,
    'Invalid index',
    'Check the collection length and index at the failing line. Exercise the empty and last element cases.',
  ],
] as const;
export function classifyFailure(query: string, savedLabel?: string) {
  // Only known categories can be restored. Saved titles and notes never
  // become model questions, including after a local database modification.
  const match = savedLabel
    ? symptoms.find(([, label]) => label === savedLabel)
    : symptoms.find(([pattern]) => pattern.test(query));
  return match
    ? { label: match[1], check: match[2] }
    : {
        label: savedLabel === 'Investigation' ? 'Investigation' : 'Failure',
        check:
          'Reproduce the failing input and inspect the first unexpected value. Compare the local revision with the failing build.',
      };
}
