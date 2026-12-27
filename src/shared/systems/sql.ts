import type { ForeignKey, SystemColumn } from '../systems.js';
import { name, type Context, type Token } from './lex.js';

function tableAt(tokens: Token[], i: number) {
  const first = tokens[i]?.word;
  if (!name(first)) return;
  if (tokens[i + 1]?.word === '.' && name(tokens[i + 2]?.word))
    return { label: first + '.' + tokens[i + 2].word, end: i + 3 };
  return { label: first, end: i + 1 };
}

function describe(
  tokens: Token[],
  state: Context,
  start: number,
  columns: SystemColumn[],
  references: ForeignKey[],
) {
  const segment = (a: number, b: number) => {
    const item = tokens[a];
    if (!item || !name(item.word)) return;
    if (/^constraint$/i.test(item.word)) {
      a += 2;
    }
    const plain = !/^(?:unique|constraint|foreign|check|primary|index|key|exclude)$/i.test(item.word);
    let column: SystemColumn | undefined;
    if (plain && name(tokens[a + 1]?.word)) {
      column = { line: item.line, name: item.word, type: tokens[a + 1].word };
      if (columns.length < 128) columns.push(column);
      else state.limited = true;
    }
    for (let i = a; i < b; i++) {
      const t = tokens[i];
      if (/^primary$/i.test(t.word) && /^key$/i.test(tokens[i + 1]?.word)) {
        if (column) column.primary = true;
        else if (tokens[i + 2]?.word === '(') {
          for (let k = i + 3; k < b && tokens[k].word !== ')'; k++) {
            const col = columns.find((c) => c.name === tokens[k].word);
            if (col) col.primary = true;
          }
        }
      }
      if (!/^references$/i.test(t.word)) continue;
      const target = tableAt(tokens, i + 1);
      if (!target) continue;
      const fk: ForeignKey = { table: target.label, line: t.line };
      if (column) fk.column = column.name;
      else if (tokens[a + 2]?.word === '(' && name(tokens[a + 3]?.word) && tokens[a + 4]?.word === ')')
        fk.column = tokens[a + 3].word;
      if (
        tokens[target.end]?.word === '(' &&
        name(tokens[target.end + 1]?.word) &&
        tokens[target.end + 2]?.word === ')'
      )
        fk.target = tokens[target.end + 1].word;
      if (references.length < 64) references.push(fk);
      else state.limited = true;
    }
  };
  let a = start + 1;
  let depth = 0;
  for (let j = a; j < tokens.length && j < start + 2000; j++) {
    const v = tokens[j].word;
    if (!depth && (v === ',' || v === ')')) {
      segment(a, j);
      if (v === ')') return j;
      a = j + 1;
    } else if (v === '(') depth++;
    else if (v === ')') depth--;
    else if (v === ';') break;
  }
  state.limited = true;
  return start;
}

// Extract identifiers only. A quoted value can never become a query string in
// an export. Names that are interpolated or supplied separately remain unknown.
export function sql(tokens: Token[], state: Context) {
  let selecting = false;
  for (let i = 0; i < tokens.length; i++) {
    const { word, line } = tokens[i];
    const tag = word.toUpperCase();
    if (tag === ';') {
      selecting = false;
      continue;
    }
    if (tag === 'SELECT') {
      selecting = true;
      continue;
    }
    const next = tokens[i + 1]?.word.toUpperCase();
    if (tag === 'CREATE') {
      let j = i + 1;
      if (/^(TEMP|TEMPORARY|UNLOGGED)$/i.test(next)) j++;
      if (!/^table$/i.test(tokens[j]?.word)) continue;
      j++;
      if (
        /^if$/i.test(tokens[j]?.word) &&
        /^not$/i.test(tokens[j + 1]?.word) &&
        /^exists$/i.test(tokens[j + 2]?.word)
      )
        j += 3;
      const table = tableAt(tokens, j);
      if (!table) continue;
      const columns: SystemColumn[] = [];
      const references: ForeignKey[] = [];
      if (tokens[table.end]?.word === '(') i = describe(tokens, state, table.end, columns, references);
      if (!state.emit({ kind: 'table', label: table.label, columns, references, line })) return;
      continue;
    }
    const read = (tag === 'FROM' && selecting) || tag === 'JOIN';
    const into = (tag === 'INSERT' || tag === 'MERGE' || tag === 'REPLACE') && next === 'INTO';
    const remove = tag === 'DELETE' && next === 'FROM';
    if (!read && !into && !remove && tag !== 'UPDATE') continue;
    const table = tableAt(tokens, i + (into || remove ? 2 : 1));
    if (!table || /^(?:SELECT|SET|ONLY)$/i.test(table.label)) continue;
    if (tag === 'UPDATE' && !tokens.slice(table.end, table.end + 4).some((t) => /^set$/i.test(t.word)))
      continue;
    if (read && tokens[table.end]?.word === '(') continue;
    if (!state.emit({ kind: read ? 'read' : 'write', label: table.label, line })) return;
    if (remove) i++;
  }
}

export function prisma(tokens: Token[], state: Context) {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].word !== 'model' || !name(tokens[i + 1]?.word) || tokens[i + 2]?.word !== '{') continue;
    const model = tokens[i + 1].word;
    let label = model;
    const line = tokens[i].line;
    const columns: SystemColumn[] = [];
    const references: ForeignKey[] = [];
    i += 3;
    while (i < tokens.length && tokens[i].word !== '}') {
      let end = i + 1;
      while (end < tokens.length && tokens[end].line === tokens[i].line && tokens[end].word !== '}') end++;
      const row = tokens.slice(i, end);
      i = end;
      if (row[0].word === '@' && row[1]?.word === '@' && row[2]?.word === 'map' && name(row[4]?.text)) {
        label = row[4].text;
        continue;
      }
      if (!name(row[0].word) || !name(row[1]?.word)) continue;
      if (row.some((t) => t.word === 'relation')) {
        const key = row.findIndex((t) => t.word === 'fields');
        const dest = row.findIndex((t) => t.word === 'references');
        if (key >= 0 && references.length < 64)
          references.push({
            table: row[1].word,
            line: row[0].line,
            ...(name(row[key + 3]?.word) ? { column: row[key + 3].word } : {}),
            ...(dest >= 0 && name(row[dest + 3]?.word) ? { target: row[dest + 3].word } : {}),
          });
        continue;
      }
      if (columns.length < 128)
        columns.push({
          name: row[0].word,
          type: row[1].word,
          line: row[0].line,
          primary: row.some((t, j) => t.word === 'id' && row[j - 1]?.word === '@'),
        });
      else state.limited = true;
    }
    if (!state.emit({ kind: 'table', model, label, line, columns, references })) return;
  }
}
