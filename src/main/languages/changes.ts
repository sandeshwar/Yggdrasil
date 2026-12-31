import type { Seed, Usage } from '../../shared/symbolImpact.js';
import { analyzeScript } from './javascript.js';

/** Languages whose declarations can be compared one by one. */
export function comparable(path: string) {
  return /\.[cm]?[jt]sx?$/i.test(path);
}

type Facts = ReturnType<typeof analyzeScript>;
/** Where each imported or forwarded name comes from. */
function origins({ imports, bindings }: Facts) {
  const locals = new Map<string, string>();
  const forwarded = new Map<string, string>();
  bindings.forEach((names, i) => {
    for (const { name, local, as } of names ?? []) {
      const origin = imports[i].specifier + '\0' + name;
      if (local && !local.startsWith('@')) locals.set(local, origin);
      if (as) forwarded.set(as === '*' ? '*' + imports[i].specifier : as, origin);
    }
  });
  return { locals, forwarded };
}

function differing(before: Map<string, string>, after: Map<string, string>) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k));
}

function grouped(usage: Usage, prints: string[]) {
  const named = new Map<string, string>();
  const statements = new Map<string, string[]>();
  usage.units.forEach((unit, i) => {
    if (unit.statement) statements.set(prints[i], [...(unit.writes ?? []), ...unit.names]);
    // Overloads and merged declarations share a name.
    for (const name of unit.names) named.set(name, (named.get(name) ?? '') + '\x01' + prints[i]);
  });
  return { named, statements };
}

/** Undefined if either side can only be compared as a whole file. */
export function changedDeclarations(
  oldPath: string,
  before: string,
  path: string,
  after: string,
): (Required<Omit<Seed, 'path'>> & { declarations: string[] }) | undefined {
  if (!comparable(oldPath) || !comparable(path)) return;
  let old: Facts, next: Facts;
  try {
    old = analyzeScript(oldPath, before, true);
    next = analyzeScript(path, after, true);
  } catch {
    return;
  }
  // The parser recovers from broken syntax by guessing at declarations.
  if (old.broken || next.broken) return;
  const a = grouped(old.usage, old.prints);
  const b = grouped(next.usage, next.prints);
  const declarations = differing(a.named, b.named);
  const names = new Set(declarations);
  const from = origins(old);
  const to = origins(next);
  for (const name of differing(from.locals, to.locals)) names.add(name);
  const exports = new Set(
    differing(from.forwarded, to.forwarded).map((name) => (name.startsWith('*') ? '*' : name)),
  );
  // Several entries can share an exported name when declarations merge.
  for (const name of differing(new Map(old.usage.exports), new Map(next.usage.exports))) exports.add(name);
  let effects = false;
  for (const [mine, others] of [
    [a.statements, b.statements],
    [b.statements, a.statements],
  ])
    for (const [print, writes] of mine) {
      if (others.has(print)) continue;
      effects = true;
      writes.forEach((name) => names.add(name));
    }
  return { names: [...names], exports: [...exports], effects, declarations };
}
