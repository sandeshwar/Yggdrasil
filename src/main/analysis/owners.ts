// A bounded CODEOWNERS subset. No repository-provided regular expressions.
// A single star stays within a path component. Double star spans directories.
function component(pattern: string, name: string) {
  let p = 0,
    n = 0,
    star = -1,
    match = 0;
  while (n < name.length) {
    if (pattern[p] === '*') {
      star = p++;
      match = n;
    } else if (pattern[p] === '?' || pattern[p] === name[n]) {
      p++;
      n++;
    } else if (star >= 0) {
      p = star + 1;
      n = ++match;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}
function matches(pattern: string, parts: string[]) {
  const directory = pattern.endsWith('/');
  const clean = pattern.replace(/^\//, '').replace(/\/$/, '');
  if (!clean.includes('/') && !pattern.startsWith('/')) {
    if (!directory && /[*?]/.test(clean)) return component(clean, parts[parts.length - 1]);
    return parts.some((part, i) => (!directory || i < parts.length - 1) && component(clean, part));
  }
  const rules = clean.split('/');
  let r = 0,
    i = 0,
    star = -1,
    back = 0;
  while (i < parts.length) {
    // A trailing file glob matches one component, unlike a folder or a recursive glob.
    if (r === rules.length) {
      if (directory || rules[r - 1] === '**' || !/[*?]/.test(rules[r - 1])) return true;
      if (star < 0) return false;
      r = star + 1;
      i = ++back;
      continue;
    }
    if (rules[r] === '**') {
      star = r++;
      back = i;
    } else if (component(rules[r], parts[i])) {
      r++;
      i++;
    } else if (star >= 0) {
      r = star + 1;
      i = ++back;
    } else return false;
  }
  return !directory && r === rules.length;
}
export function ownership(text: string) {
  const result = { partial: false, owners: (_: string): string[] => [] };
  const rules: { pattern: string; names: string[] }[] = [];
  // A truncated suffix could override every earlier line. Omit assignments.
  if (text.length > 131072) {
    result.partial = true;
    return result;
  }
  for (const line of text.split(/\r?\n/)) {
    const [pattern, ...names] = line.split('#', 1)[0].trim().split(/\s+/);
    if (!pattern) continue;
    if (
      pattern.length > 256 ||
      /[\[\]\\!]/.test(pattern) ||
      pattern === '/' ||
      names.some((name) => !/^(@[\w.-]+(?:\/[\w.-]+)?|[^\s@]+@[^\s@]+)$/.test(name) || name.length > 128)
    ) {
      result.partial = true;
      continue;
    }
    if (names.length > 12) result.partial = true;
    rules.push({ pattern, names: names.slice(0, 12) });
  }
  if (rules.length > 1000) {
    result.partial = true;
    return result;
  }
  let budget = 12000000;
  result.owners = (path: string) => {
    const parts = path.split('/');
    for (let i = rules.length - 1; i >= 0; i--) {
      const { pattern, names } = rules[i];
      budget -= path.length + pattern.length;
      if (budget < 0) {
        result.partial = true;
        return [];
      }
      if (matches(pattern, parts)) return names;
    }
    return [];
  };
  return result;
}
