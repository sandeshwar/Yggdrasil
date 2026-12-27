import type { Reference } from '../../shared/assistant';
import type { Evidence, Trail } from './agent';

export type Hypothesis = Reference & {
  claim: string;
  support: string[];
  challenge: string;
  related?: Trail;
};

type Rule = { pattern: RegExp; claim: string; challenge: string; observation: string };
const rules = new Map<string, Rule>([
  [
    'Missing value',
    {
      pattern: /(?:\b[\w$]+|\)|\])(?:\.[\w$]+|\[[^\]]+\])/,
      claim: 'A missing value may reach an unchecked access.',
      observation: 'Member or index access on this line',
      challenge:
        'Inspect the receiver before the access. If it exists, follow the next access and compare the caller’s input.',
    },
  ],
  [
    'Timeout',
    {
      pattern: /\b(?:await|timeout|fetch|wait|sleep|request|connect|send|recv|select|deadline)\b/i,
      claim: 'An operation may exceed the caller’s time budget.',
      observation: 'Possible wait or I/O on this line',
      challenge:
        'Compare span durations with the caller deadline. If this operation completes quickly, inspect queueing and retries upstream.',
    },
  ],
  [
    'Import failure',
    {
      pattern: /\b(?:require|import|from|use|include)\b/,
      claim: 'An import may resolve differently in the failing environment.',
      observation: 'Possible module reference on this line',
      challenge:
        'Compare the installed package version, path casing and entry point across environments. If they agree, check the build configuration.',
    },
  ],
  [
    'Parsing error',
    {
      pattern: /\b(?:json|parse|decode|loads|unmarshal|deserialize)\b/i,
      claim: 'Input may violate the parser’s expected format.',
      observation: 'Possible conversion on this line',
      challenge:
        'Try a minimal valid value and a malformed one. If both fail, check the parser configuration and content encoding.',
    },
  ],
  [
    'Invalid index',
    {
      pattern: /\[[^\]]+\]|\.at\(|\.get\(/,
      claim: 'A boundary case may use an unavailable element.',
      observation: 'Possible collection access on this line',
      challenge:
        'Compare the index with the current length. If both are valid, check whether another operation modifies the collection.',
    },
  ],
  [
    'Assertion failure',
    {
      pattern: /\b(?:assert|expect|equal|require|toBe|toEqual)\b/,
      claim: 'The implementation may disagree with the expected behavior.',
      observation: 'Possible assertion on this line',
      challenge:
        'Compare expected and actual values. If the contract changed intentionally, check whether the assertion needs updating.',
    },
  ],
]);

// Rank observed coordinates ahead of speculative search hits. Use bounded,
// explainable tie-breakers, never probabilities or claims of runtime execution.
export function rankHypotheses(
  label: string,
  evidence: Evidence[],
  anchors: Reference[],
  recent: Trail[],
  trail: Trail[],
): Hypothesis[] {
  const rule = rules.get(label);
  const leads = evidence.filter((entry) => !entry.test);
  const targets = leads.length ? leads : evidence;
  const ranked = targets.map(({ path, line, sample, why, test, statement }, order) => {
    const position = anchors.findIndex((item) => item.path === path && item.line === line);
    const text = sample.text.split('\n')[line - sample.start]?.trim() ?? '';
    const matches = rule && !/^(?:\/\/|#|\/\*|\*)/.test(text) && rule.pattern.test(text) ? rule : undefined;
    const change = recent.find((entry) => entry.path === path);
    const link = trail.find(
      (entry) =>
        entry.to &&
        entry.path !== entry.to &&
        ((entry.path === path && anchors.some((a) => a.path === entry.to)) ||
          (entry.to === path && anchors.some((a) => a.path === entry.path))),
    );
    const support = [why];
    if (position < 0 && statement) {
      support.push(
        statement.kind +
          ' · ' +
          statement.matches +
          ' matching ' +
          (statement.matches === 1 ? 'term' : 'terms') +
          (statement.nearby ? ' and ' + statement.nearby + ' more nearby' : ''),
      );
    }
    if (matches) support.push(matches.observation);
    if (change) support.push(change.text);
    // Call sites, recent edits and pattern matches are independent clues.
    const score =
      (position >= 0 ? 100 - position * 3 : 0) +
      (change?.git ? 12 : change ? 2 : 0) +
      (matches ? 8 : 0) +
      (link ? 4 : 0) +
      (statement?.strength ?? 0) -
      order;
    const lead: Hypothesis = {
      path,
      line,
      support,
      related: link,
      claim: test
        ? 'The test setup or expectation may be stale.'
        : matches
          ? matches.claim
          : change?.git
            ? 'A nearby edit may have introduced a regression.'
            : link
              ? 'The caller and dependency may disagree on an input or return value.'
              : 'This path may be involved in the failure.',
      challenge: test
        ? 'Run the same input against the implementation without this fixture. Compare it with the expected contract.'
        : matches
          ? matches.challenge
          : change?.git
            ? 'Replay the same failing input on both revisions. A failure on both weakens the case for the edit.'
            : link
              ? 'Inspect both sides of the call with the same input. If values agree, check the next dependency.'
              : 'Confirm the failing request reaches this location. If it does not, rule out this lead.',
    };
    return { score, lead };
  });
  return ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ lead }) => lead);
}
