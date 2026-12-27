import { systemLimits } from '../systems.js';
import { name, tokenize, type Context, type Emit, type Token } from './lex.js';
import { prisma, sql } from './sql.js';

const verbs = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i;
const server = /^(app|server|router|routes|api|bp|blueprint|fastify|express|mux|r|route|web)$/i;
const client =
  /^(axios|http|https|client|httpclient|requests|httpx|got|ky|session|resttemplate|superagent)$/i;
const topic = /^[a-z0-9_][a-z0-9_.:/-]{0,127}$/i;

function endpoint(value: string) {
  // Match path shapes. Discard origins (including credentials), fragments,
  // query strings and arbitrary template expressions before retaining labels.
  if (value.length > 1024) return;
  const input = value
    .replace(/^(?:https?:)?\/\/[^/?#]+/i, '')
    .replace(/^\$\{[^}]{1,150}\}(?=\/)/, '')
    .split(/[?#]/, 1)[0];
  if (!input.startsWith('/') || input.length > 300 || input.includes('//')) return;
  const parts = input.split('/');
  if (parts.length > 32) return;
  if (parts.length > 2 && !parts[parts.length - 1]) parts.pop();
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (/^\$\{[^}]+\}$/.test(p)) parts[i] = ':param';
    else if (/^<(\w+:)?\w+>$/.test(p)) parts[i] = ':' + p.slice(p.lastIndexOf(':') + 1, -1).replace(/^</, '');
    else if (/^\{\w+(?::\w+)?\}$/.test(p)) parts[i] = ':' + p.slice(1, -1).split(':')[0];
    else if (p && !/^(:\w+|[a-z0-9_~.%-]+)$/i.test(p)) return;
  }
  return parts.join('/');
}

function options(tokens: Token[], i: number) {
  let depth = 0;
  const methods: string[] = [];
  let known = false;
  for (let k = i; k < tokens.length && k < i + 96; k++) {
    const tok = tokens[k];
    if (tok.word === '(' || tok.word === '[' || tok.word === '{') depth++;
    if (tok.word === ')' || tok.word === ']' || tok.word === '}') depth--;
    if (depth < 0) return { methods, known };
    if (depth === 1 && tok.word === '.' && tokens[k + 1]?.word === '.' && tokens[k + 2]?.word === '.')
      return { methods: [], known: true };
    if (depth > 1 || !/^methods?$/i.test(tok.word || tok.text || '')) continue;
    known = true;
    if (tokens[k + 1]?.word !== ':' && tokens[k + 1]?.word !== '=') continue;
    for (let j = k + 2; j < Math.min(k + 18, tokens.length); j++) {
      const x = tokens[j];
      if (x.text && verbs.test(x.text)) methods.push(x.text.toUpperCase());
      else if (x.word !== '[' && x.word !== '(' && x.word !== ',') break;
    }
  }
  return { methods: [], known: true };
}
function http(tokens: Token[], i: number, emit: Emit, prefixes: Map<string, string>) {
  const { word, line } = tokens[i];
  const owner = tokens[i - 2]?.word ?? '';
  const member = tokens[i - 1]?.word === '.';
  const decorated = tokens[i - 1]?.word === '@';
  const mapping = word.match(/^(get|post|put|patch|delete)Mapping$/i);
  const fetch = /^fetch$/.test(word);
  const flask = word === 'route' && member && tokens[i - 3]?.word === '@';
  const go = member && word === 'HandleFunc';
  let kind: 'request' | 'route';
  let methods: string[] = [];
  let j = i + 2;
  if (fetch && (!member || /^(window|globalThis|self)$/.test(owner)) && tokens[i - 1]?.word !== 'function')
    kind = 'request';
  else if (go || flask) kind = 'route';
  else if (decorated && mapping) {
    kind = 'route';
    methods = [mapping[1].toUpperCase()];
  } else if (verbs.test(word)) {
    if (decorated || (member && (server.test(owner) || tokens[i - 3]?.word === '@'))) kind = 'route';
    else if (member && client.test(owner)) kind = 'request';
    else return true;
    methods = [word.toUpperCase()];
  } else return true;
  if ((tokens[j]?.word === 'f' || tokens[j]?.word === '$') && tokens[j + 1]?.text) j++;
  if (mapping && /^(path|value)$/.test(tokens[j]?.word) && tokens[j + 1]?.word === '=') j += 2;
  let raw = tokens[j]?.text;
  if (go && raw) {
    const match = raw.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\/.*)$/);
    if (!match) return true;
    methods = [match[1]];
    raw = match[2];
  }
  if (fetch || flask) {
    const cfg = options(tokens, j + 1);
    methods = cfg.known ? cfg.methods : ['GET'];
    if (
      fetch &&
      !cfg.known &&
      tokens[j + 1]?.word === ',' &&
      tokens[j + 2]?.word !== '{' &&
      tokens[j + 2]?.word !== ')'
    )
      methods = [];
  }
  // Concatenation is unresolved, even when the first operand is a literal.
  const literal = tokens[j + 1]?.word === ',' || tokens[j + 1]?.word === ')';
  const prefix = kind === 'route' && member ? prefixes.get(owner) : undefined;
  const path = raw && literal ? endpoint(prefix ? prefix.replace(/\/$/, '') + raw : raw) : undefined;
  if (!path && kind === 'route') return true;
  if (!path && !fetch) return true;
  if (!methods.length) methods = ['?'];
  for (const method of new Set(methods)) {
    if (
      !emit({
        kind,
        method,
        line,
        label: path || 'Dynamic URL',
        ...(!path || method === '?' ? { dynamic: true } : {}),
      })
    )
      return false;
  }
  return true;
}

export function extract(path: string, body: string, add: Emit): boolean {
  let exhausted = false;
  const emit: Emit = (item) => {
    if (!exhausted) exhausted = !add(item);
    return !exhausted;
  };
  const state: Context = { limited: false, emit };
  const tokens = tokenize(body, path, state);
  const prefixes = new Map<string, string>();
  const python = /\.py$/i.test(path);
  if (/\.sql$/i.test(path)) sql(tokens, state);
  else if (/\.prisma$/i.test(path)) prisma(tokens, state);
  else
    for (let i = 0; i < tokens.length && !exhausted; i++) {
      const { word, line, text } = tokens[i];
      if (
        text &&
        !(python && tokens[i - 1]?.word === ':') &&
        /^\s*(?:select|insert|update|delete|create|with|merge|replace)\b/i.test(text)
      ) {
        // Python concatenates adjacent literals. Keep their physical lines so
        // a FROM or JOIN on a later line still opens the correct evidence.
        const statements = tokenize(text, 'statement.sql', state, line);
        while (python && tokens[i + 1]?.text !== undefined && statements.length < systemLimits.tokens) {
          const part = tokens[++i];
          for (const token of tokenize(part.text!, 'statement.sql', state, part.line)) statements.push(token);
        }
        sql(statements, state);
        continue;
      }
      if (
        python &&
        (word === 'Blueprint' || word === 'APIRouter') &&
        tokens[i - 1]?.word === '=' &&
        name(tokens[i - 2]?.word)
      ) {
        for (let k = i + 2; k < i + 48 && tokens[k] && tokens[k].word !== ')'; k++) {
          if (
            tokens[k].word !== (word === 'Blueprint' ? 'url_prefix' : 'prefix') ||
            tokens[k + 1]?.word !== '='
          )
            continue;
          const prefix = tokens[k + 2]?.text;
          if (prefix && endpoint(prefix)) prefixes.set(tokens[i - 2].word, prefix);
        }
      }
      if (word === '__tablename__' && tokens[i + 1]?.word === '=' && name(tokens[i + 2]?.text)) {
        emit({ kind: 'table', label: tokens[i + 2].text!, line });
      }
      if (tokens[i + 1]?.word !== '(' || !word) continue;
      if (!http(tokens, i, emit, prefixes)) break;
      if (tokens[i - 1]?.word !== '.') continue;
      const literal = tokens[i + 2]?.text;
      if (
        literal &&
        !literal.includes('//') &&
        topic.test(literal) &&
        (tokens[i + 3]?.word === ',' || tokens[i + 3]?.word === ')')
      ) {
        if (/^(?:publish|sendToQueue|basic_publish)$/i.test(word))
          emit({ kind: 'publisher', label: literal, line });
        if (/^(?:subscribe|consume|basic_consume)$/i.test(word))
          emit({ kind: 'subscriber', label: literal, line });
      }
      if (
        tokens[i - 3]?.word === '.' &&
        /^(?:prisma|db)$/i.test(tokens[i - 4]?.word) &&
        name(tokens[i - 2]?.word)
      ) {
        const label = tokens[i - 2].word;
        if (/^(findUnique|findFirst|findMany|count|aggregate|groupBy)$/.test(word))
          emit({ kind: 'read', label, line });
        if (/^(create|createMany|update|updateMany|upsert|delete|deleteMany)$/.test(word))
          emit({ kind: 'write', label, line });
      }
    }
  return state.limited || exhausted;
}
