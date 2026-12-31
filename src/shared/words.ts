/** Words of a sentence, path or identifier in lower case. */
export function words(input: string) {
  return (
    input
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** A prefix shared by common forms of a word. */
export function stem(word: string) {
  if (!/^[a-z]{5,}$/.test(word)) return word;
  for (const suffix of [
    'ations',
    'ation',
    'ings',
    'ing',
    'ions',
    'ion',
    'ers',
    'ies',
    'ed',
    'er',
    'es',
    's',
    'e',
    'y',
  ]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
      const root = word.slice(0, -suffix.length);
      return /([b-df-hj-np-tv-z])\1$/.test(root) && !/(?:ll|ss)$/.test(root) ? root.slice(0, -1) : root;
    }
  }
  return word;
}

const endings =
  's|e|es|ed|er|ers|or|ors|ing|ings|ion|ions|ation|ations|ator|y|ies|ied|ment|ments|able|al|ive|ity';
const inflected = new RegExp('^(?:' + endings + ')?$');

/** Whether a word is a form of the word behind root, and not just a longer one. */
export function sameWord(word: string, root: string) {
  return (word.startsWith(root) && inflected.test(word.slice(root.length))) || stem(word) === root;
}

const patterns = new Map<string, RegExp>();
/** Matches forms of a word in text, including inside camelCase and snake_case names. */
export function wordPattern(root: string) {
  let pattern = patterns.get(root);
  if (!pattern) {
    const escaped = root.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    if (!/^[a-z]+$/.test(root)) pattern = new RegExp(escaped, 'giu');
    else {
      const last = root[root.length - 1];
      // The stem of "logging" is "log", so allow a doubled last letter.
      const tail = '(?:' + last + '?(?:' + endings + '))?';
      const title = root[0].toUpperCase() + root.slice(1);
      const upper = (root + tail).toUpperCase();
      pattern = new RegExp(
        `(?:(?<![A-Za-z])${root}|${title})${tail}(?![a-z])|(?<![A-Z])${upper}(?![A-Za-z])`,
        'g',
      );
    }
    if (patterns.size > 500) patterns.clear();
    patterns.set(root, pattern);
  }
  pattern.lastIndex = 0;
  return pattern;
}
