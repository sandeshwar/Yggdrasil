# Impact and delivery plan for repository intelligence

This study records the baseline at `1cde6de` and the criteria for a pilot. For the implementation see [system architecture and tool contracts](agent-architecture.md), the [setup guide](agents.md) and [end-to-end measurements](agent-benchmarks.md). The targets below are evaluation criteria.

## What changes for users

| User | First useful outcome | Where to keep human judgment |
| --- | --- | --- |
| Developer | Ask which callers and tests matter for an edit, then open the exact lines. | Check that the referenced test exercises the behavior. |
| Reviewer or architect | See the import path behind a finding and separate type-only links from likely execution dependencies. | Check dynamic dispatch, framework conventions and generated code. |
| Coding agent | Obtain compact, versioned evidence over repeated requests without rebuilding context from scratch. | Recheck current source before editing, run the project tests and verify the diff. |
| QA or platform engineer | Compare candidate test quality and total task cost against current tools on replayable changes. | Keep required CI suites independent of a recommendation. |

**Start with a long-lived read-only session and test ranking.** The strongest immediate evidence is a measurable gap in test selection and a large difference between repeat worker and CLI costs. Neither proves that an agent will solve tasks faster. Measure that separately.

## Dependency impact

Yggdrasil analyzed its own checkout using [static impact traversal](../src/shared/traversal.ts). Direct counts are depth one. Reachable counts include direct dependents, excluding the target itself. The fourth column removes explicit type-only imports and exports. The last column counts [test-like paths](../src/shared/reports/index.ts) in the full reachable set. No traversal reported truncation. Sets overlap and cannot be added together.

| Existing module under `src/` | Direct | Reachable | Reachable excluding explicit types | Test-like paths |
| --- | ---: | ---: | ---: | ---: |
| [shared/platform.ts](../src/shared/platform.ts) | 128 | 283 | 76 | 88 |
| [shared/analysisQuery.ts](../src/shared/analysisQuery.ts) | 3 | 24 | 22 | 19 |
| [shared/inspection.ts](../src/shared/inspection.ts) | 6 | 283 | 39 | 88 |
| [shared/reports/index.ts](../src/shared/reports/index.ts) | 22 | 283 | 124 | 88 |
| [shared/investigate.ts](../src/shared/investigate.ts) | 9 | 283 | 38 | 88 |
| [shared/traversal.ts](../src/shared/traversal.ts) | 6 | 283 | 41 | 88 |
| [main/core/index.ts](../src/main/core/index.ts) | 31 | 34 | 29 | 28 |
| [main/session.ts](../src/main/session.ts) | 19 | 28 | 5 | 13 |
| [main/worker.ts](../src/main/worker.ts) | 0 | 0 | 0 | 0 |
| [main/validation.ts](../src/main/validation.ts) | 21 | 63 | 53 | 40 |
| [renderer/assistant/agent.ts](../src/renderer/assistant/agent.ts) | 7 | 35 | 17 | 19 |
| [main/feed.ts](../src/main/feed.ts) | 4 | 5 | 4 | 3 |
| [shared/packageExports.ts](../src/shared/packageExports.ts) | 2 | 65 | 51 | 40 |

**How this affects the design**

- Keep MCP contracts independent of `platform.ts`. A new public query would affect desktop, browser, validation and test doubles. A private worker command can reuse existing functions without exposing more IPC.
- Treat the worker as critical despite its zero count. Session starts it with `new Worker(new URL(...))`. An import graph misses this dependency. Run the compiled [session tests](../scripts/session.test.mjs) on every worker change. CLI scripts, launch configuration and IPC also require manual impact review.
- Keep test classification and scoring separate. Changing `looksLikeTest` would also affect search ranking, the simulator, reports, review, catalog and team search. A task-specific ranker can accept the same candidate paths without changing those consumers.
- Preserve existing return shapes. The [CLI](../scripts/yggdrasil.mjs) calls analysis functions directly. The desktop worker and browser share [runAnalysis](../src/shared/analysisQuery.ts). Reuse pure selection code at these seams gradually. Avoid a simultaneous migration of all callers.

## Measured baseline

A Linux run with Node 24.22.3 indexed **549 files, 5,648 symbols and 1,474 resolved import occurrences**. One monitored in-memory Session used 43 watches and reported no index warnings. Starting the worker and loading the checkout took 8.37 seconds, excluding initial host imports.

| Warm read | Median | p95 |
| --- | ---: | ---: |
| File detail | 0.93 ms | 2.62 ms |
| Impact | 2.18 ms | 4.05 ms |
| Inspection | 9.33 ms | 20.04 ms |
| Literal search | 2.71 ms | 8.73 ms |
| Investigation | 65.26 ms | 157.55 ms |

Each row used one warm-up and 30 sequential requests with a generation check after each. A separate preliminary run measured 1.66 ms median impact. Five standalone CLI impact calls using an already populated disk cache took 745, 1,133, 1,939, 2,307 and 2,410 ms. They include process startup, index reconciliation and JSON serialization. These are different operations and storage modes. The comparison supports testing a persistent worker. It does not establish an MCP speedup or a universal performance ratio.

A second run of the [embedded script](#reproduce-the-baseline) on a clean archive reproduced every impact count and both literal matches. The warm median for impact was 2.15 ms and the median CLI call was 1,183 ms. The difference between CLI samples is another reason to run a controlled end-to-end trial.

For a large-checkout reference, the [existing million-file synthetic test](continuous.md#reproduce-the-load-test) reported a 290.42-second initial load, a 718 ms edit cycle and a 793 MiB database on its own host. A healthy protocol handshake must remain possible throughout a long load. Validate memory and watch budgets on representative projects before enabling several clients on one machine.

### Why the current top ten misses a relevant test

Consider a task to change Node's `module-sync` package export condition.

1. [packageExports.ts](../src/shared/packageExports.ts) has two direct consumers, the [language resolver](../src/main/languages/modules.ts) and [Auri repository verification](../src/main/assistant/repositories.ts). A change must preserve both behaviors.
2. Full impact reaches 65 files. Of those, 39 have `.test.` in the name and the classifier includes one additional helper, `src/test/indexFixtures.ts`. This explains the earlier estimate of 39 tests and the difference between positions 33 and 34.
3. [Inspection](../src/shared/inspection.ts) takes the first ten matching paths. [repositories.test.ts](../src/test/repositories.test.ts#L642) ranks fourth. [core.test.ts](../src/test/core.test.ts#L448) ranks 34th despite directly checking condition ordering. Excluding explicit type-only edges still leaves it 30th.
4. In a local experiment, intersecting text hits for the exact literal `module-sync` with all 40 candidates returned just those two test paths. This works when the task supplies that distinctive term. It offers no guarantee for a vague symptom, a renamed identifier or an unindexed dynamic import.

**Regression fixture.** Without a focus, retain the current top-ten order. With source permission and this literal focus, require both relevant files in the first two on the pinned fixture, each linked to a matching line. Add negative cases for a helper containing the term, a comment-only match, an unrelated test with the same literal and a stale source. Preserve other candidates and report omissions.

## Delivery sequence and ownership

```mermaid
flowchart TD
  B["Baseline and evaluation fixtures"] --> S["Long-lived worker and snapshot contract"]
  S --> M["Read-only MCP tools"]
  S --> R["Test ranking"]
  M --> C["Task context"]
  R --> C
  C --> D["Change-aware context"]
  C --> K["Opt-in repository decisions"]
  D --> A["Advisory multi-agent plans"]
  C --> L["Language server evidence"]
  M --> E["IDE client"]
  D --> E
```

Start measuring from day one. These are independently reviewable changes. The order reflects dependencies. Delivery dates depend on the pilot results.

| Priority and work | Implementation boundary | Acceptance and fallback |
| --- | --- | --- |
| P0. Incremental agent queries | Give the Node host one monitored Session. Add a private worker read path. Keep the existing schema, analyzer versions and CLI cache behavior. | Editing a file changes its token after reconciliation. No-op watch sweeps preserve it. Disabling the host leaves the existing CLI usable. |
| P0. Native MCP server | Add the stdio entry point, tool registry and bounded queue. Start with status, refresh, search, impact and trace. Verify the SDK stays out of the renderer and review dependency notices. | Exercise initialize, discovery, schema failures, cancellation, backpressure and EOF with a real client. No unauthorized paths, output leakage or stdout noise. |
| P0. Intelligent test selection | Add the pure ranker and `ygg_tests`. Compare it with [inspection](../src/shared/inspection.ts), [reports](../src/shared/reports/index.ts) and [review suggestions](../src/main/analysis/review.ts). | Pass the focus fixture and a held-out evaluation. Keep graph-only ordering as the fallback. Preserve existing UI results until evidence supports changing them. |
| P0. Task context | Add `ygg_context` using the same ranker, budgets and source policy. Reuse [evidence limits](../src/shared/inquiry.ts). Optionally expose identical payloads through additive CLI commands. | Compare output for a fixed snapshot, schema and budget. Missing citations, stale mixtures or response cap violations block release. |
| P1. Change-aware context | Wrap [working changes](../src/main/analysis/working.ts), [review](../src/main/analysis/review.ts) and [committed architecture](../src/main/analysis/reviewProof.ts) with a distinct Git permission. | Keep staged, unstaged and committed comparisons separate. Fall back to file impact when the requested Git evidence is unavailable and label the omission. |
| P1. Persistent repository knowledge | Reuse the [note reference states](../src/shared/recall.ts) and [profile protection](profile.md). Introduce an explicit read-only export of selected decisions. | Exclude stale or revoked content. Default to an empty knowledge source. Never expose the entire note store. |
| P1. Multi-agent coordination | Add advisory plans beside the [live event feed](live-agents.md) in the desktop host. Do not add write authority to analysis tools. | Two active agents targeting the same file produce a warning before edits. Expired plans disappear. Existing activity events remain compatible. |
| P1. Language server integration | Define a symbol evidence provider. Pilot one opt-in language client against the existing [knowledge graph](knowledge.md) and measure missing references. | Bound time and response size. Discard stale, out-of-root and unsupported locations. Static evidence remains usable when the provider fails. |
| P2. IDE extensions | Start with one client that displays citations, freshness, omissions and candidate tests. Use the same tool contracts and editor trust settings. | Clicking a current citation opens the expected file and line. Disable stale navigation on unsaved buffer divergence. No new index inside the extension. |
| P2. Agent effectiveness benchmarks | Extend the [incident replay methodology](incident.md#reproduce-the-retrieval-checks) into paired task trials. Capture baseline tasks during P0. | Publish task-level results, cost, uncertainty and failures. Withhold productivity claims when the comparison is inconclusive. |

## State beyond the first release

| Data | Ownership and consistency | Retention |
| --- | --- | --- |
| Index and task context | One worker per process. No shared result cache initially. If introduced, key entries by root identity, session, generation, policy, tool version, normalized arguments and budget. | Drop queries and responses after delivery. Invalidate on replacement, refresh or policy change. |
| Change evidence | Capture scope and [working snapshot](../src/shared/working.ts) or immutable base, head and merge-base IDs. Bind to the agent snapshot. Read staged content from Git, never infer it from the working file. | Recheck both identities before reply. Mark deleted, binary, untracked, conflicted and renamed paths explicitly. A deleted file needs prior graph evidence. Distinguish current dependents from historical callers. |
| Repository decisions | Desktop owns decision ID, approved summary, workspace, cited paths, file versions and optional expiry. A separate user-authorized bridge resolves selected IDs, checks grants and validates references at request time. | No automatic export. Revoke future access on removal, expiry or workspace switch. Previously delivered copies cannot be recalled. |
| Agent plans | An opt-in desktop coordinator owns a table of workspace, authenticated actor, plan ID, base revision, touched paths, intent and expiry. Separate permission for submitting plans. | Initially in memory. Cap at 32 agents, one active plan per agent and 64 paths each. Expire after five minutes unless renewed. Drop on revoke, disconnect or root change. |
| Language evidence | A trusted IDE supplies versioned definitions or references. Match URI, document version and bytes to the authorized snapshot. Convert negotiated position encoding to repository line coordinates. | Request scoped. Mark provenance and conflicts. A language server can execute project code, so never auto-launch one from repository configuration. |

A coordinator should warn on exact write overlap and separately label potential dependency conflicts. Serialize plan replacement per actor, reject stale renewals and compare only plans for the authorized checkout. Treat plans as advisory. Git, tests and the human merge decision remain authoritative. Server processes do not gain access to each other's memory or desktop credentials.

## Qualification and rollback

| Risk | Required checks |
| --- | --- |
| Incorrect or stale context | Exercise no-op and real refreshes, a foreign writer on a disk fixture, manifest redirects, changes during selection, watcher failures and process replacement. Build on [session tests](../scripts/session.test.mjs) and [index contracts](../src/test/index-contract.test.ts). |
| Data disclosure | Test unknown properties, absolute paths, sibling checkouts, symlinks, ignored files, source-disabled searches, malicious source text, invalid paths in errors and oversized frames. Assert that diagnostics and metadata do not contain fixture secrets. |
| Resource exhaustion | Test high fan-out, long single lines, Unicode escaping, slow readers, cancellation before dispatch and during work, repeated refreshes and a stuck worker. Check flat queue bounds and cleanup after EOF. |
| Behavior drift | Compare CLI and MCP path sets with identical type filters. For browser-compatible functions run the same fixtures against both hosts. Preserve [CLI integration](../scripts/cli.test.mjs), [reports](../src/test/reports.test.ts), [investigation](../src/test/investigation.test.ts) and [incident ranking](../src/test/incident-quality.test.ts). |
| Mistaking hints for proof | Label static, historical and observed evidence independently. A missing route under truncation stays inconclusive. Never suppress CI, apply an edit or report a passing test from a ranking. |

**Proposed pilot gates.** On a fixed host and the pinned checkout, collect at least 100 warm end-to-end requests per class with one client, then repeat with four clients. Aim for single-client p95 below 100 ms for impact queries and below 750 ms for context. Measure startup, queue wait, watch-to-visible latency, peak memory, stale rejections and response bytes separately. Refresh and cold loads have separate distributions. Require zero cross-root disclosures, mixed-generation replies or invalid citations in the test corpus. Report failures and timeouts in the denominator.

The [first held-out pilot](agent-benchmarks.md#held-out-repair-pilot) covers three historical repairs in this repository. More repositories, languages, review and refactoring tasks, and a metered runner are needed to assess broader effects.

**Effectiveness trial.** Compare an agent with its normal editor and shell tools, the same agent with the current CLI, and the same agent with MCP. Hold model, tool permissions, starting revision, budget and hidden tests fixed. Use separate worktrees, randomize order and reset model state per run. Stratify by language, task and repository size. Use a held-out set of historical defects, review questions and refactors. Exclude post-fix code and revealing commit titles from the prompts.

Measure correct files and relevant tests in the first five, citation accuracy, regression-free task completion, elapsed time, tokens, tool calls and total cost per successful task. Report paired differences and confidence intervals by repository. Existing [symptom-only results](incident.md#symptom-only-replay-on-python-and-typescript-fixes) localized a nearby line in only one of eleven cases. Keep retrieval, diagnosis and actual repair metrics separate.

**Rollout.** Keep the new host opt-in. Pilot metadata first, then source-enabled context with approved clients, then add Git permissions separately. Revert a ranking change by selecting graph order. Disable individual capabilities through launch policy. Roll back the entire first phase by removing the client launch entry and stopping its process. No database rollback or change to desktop profiles is required.

## Reproduce the baseline

Use a clean, trusted checkout at `1cde6de`, Node 24, `npm ci` and `npm run build:main`. Save the following ES module outside the checkout. Run it with Node from the repository root. Set `YGGDRASIL_CACHE_DIR` to a fresh, absolute private directory outside the checkout to include the CLI measurements. That cache contains sensitive derived repository data. Timing varies by host.

<details>
<summary>Worker, dependency and CLI measurement script</summary>

```js
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (file) => import(pathToFileURL(resolve('dist-electron/main', file)));
const { Session } = await load('main/session.js');
const { looksLikeTest } = await load('shared/reports/index.js');
const root = process.cwd();
const path = 'src/shared/packageExports.ts';
const queries = [
  { type: 'detail', path },
  { type: 'impact', path },
  { type: 'inspect', path },
  { type: 'investigate', query: 'How does Yggdrasil resolve conditional package exports?' },
  { type: 'search', mode: 'text', query: 'module-sync' },
];
const now = () => performance.now();
const start = now();
const worker = new Session(
  { id: 'sample', name: 'sample', location: root },
  root,
  ':memory:',
  () => {},
  () => {},
);
try {
  const { summary } = await worker.load();
  const rev = worker.indexRevision;
  console.log(
    'load',
    Math.round(now() - start),
    summary.files,
    summary.symbols,
    summary.edges,
    summary.warnings,
    worker.status().watching,
  );
  async function query(q) {
    const result = await worker.query(q);
    await worker.checkGeneration();
    const status = worker.status();
    if (rev !== worker.indexRevision || status.updating || status.error || status.limited)
      throw Error('Repeat on a quiet checkout with a healthy monitor');
    return result;
  }
  for (const q of queries) {
    await query(q);
    const ms = [];
    for (let i = 0; i < 30; i++) {
      const t = now();
      await query(q);
      ms.push(now() - t);
    }
    ms.sort((a, b) => a - b);
    console.log(q.type, ms[14].toFixed(2), ms[28].toFixed(2));
  }
  for (const name of [
    'shared/platform',
    'shared/analysisQuery',
    'shared/inspection',
    'shared/reports/index',
    'shared/investigate',
    'shared/traversal',
    'main/core/index',
    'main/session',
    'main/worker',
    'main/validation',
    'renderer/assistant/agent',
    'main/feed',
    'shared/packageExports',
  ]) {
    const file = 'src/' + name + '.ts';
    const count = async (excludeTypes) => {
      const { affected, truncated } = await query({ type: 'impact', path: file, excludeTypes });
      if (truncated) throw Error('Partial graph');
      return [
        affected.filter((x) => x.depth === 1).length,
        affected.length,
        affected.filter((x) => looksLikeTest(x.path)).length,
      ];
    };
    console.log(file, await count(false), await count(true));
  }
  const tests = (await query(queries[1])).affected.filter((x) => looksLikeTest(x.path));
  const hits = new Set((await query(queries[4])).map((x) => x.path));
  console.log('original', (await query(queries[2])).tests);
  console.log(
    'literal overlap',
    tests.flatMap((x, i) => (hits.has(x.path) ? [[x.path, i + 1]] : [])),
  );
} finally {
  await worker.close();
}
if (process.env.YGGDRASIL_CACHE_DIR) {
  const cli = () => execFileSync(process.execPath, ['scripts/yggdrasil.mjs', '.', 'impact', path]);
  cli();
  const ms = [];
  for (let i = 0; i < 5; i++) {
    const t = now();
    cli();
    ms.push(now() - t);
  }
  console.log('CLI ms', ms.sort((a, b) => a - b).map(Math.round));
}

```

</details>
