# Benchmark the repository tools

Measure response time separately from the outcome of an engineering task. A fast lookup can still miss the relevant test. Use the [impact study](agent-impact.md) for the baseline, evaluation design and proposed pilot thresholds.

## Time the local MCP host

Use a trusted installation with `npm ci` and `npm run build:main`. Supply a quiet checkout, a relative file in it, the number of reads per client per tool (1 to 1,000) and either one or four clients.

```sh
node scripts/benchmark-agents.mjs /home/me/project src/format.ts 100 1
node scripts/benchmark-agents.mjs /home/me/project src/format.ts 100 4
```

Each client negotiates MCP, builds a separate in-memory index, polls for readiness and pins its snapshot. After one warm-up per tool, clients issue sequential requests concurrently with the other clients. The timer includes the SDK round trip. Each request uses metadata only. The context query supplies a path. The runner does not edit the checkout. A changed snapshot can invalidate the run.

Read `cold` for time to readiness, file counts and watches. In `measurements`, compare attempts, errors and partial reads alongside latency. Percentiles and mean structured bytes use successful replies. Any measured errors produce a nonzero exit. The final per-host counters include warm-ups, peak resident memory in KiB, mean queue wait, stale rejections and aggregate structured response bytes. Use `npm run test:agents` to measure an edit becoming visible on a separate disposable fixture, including polling delay.

### Sample on Yggdrasil

The following run used an archive of `1cde6de` with 549 files, 43 watches per client and the target `src/shared/packageExports.ts`. These figures come from one shared Linux development environment running Node 24.22.3. Other development tasks ran concurrently. Treat the figures as a reproducible workload and an illustration of contention. Neither row establishes an expected speedup for a new project.

| Clients | Time to ready | Reads per tool | Impact p50 / p95 | Context p50 / p95 | Failed or partial reads |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 7.63 s | 100 | 11.9 / 31.2 ms | 16.7 / 42.8 ms | 0 |
| 4 | 54.17 to 59.90 s | 400 | 43.7 / 225.5 ms | 41.4 / 197.4 ms | 0 |

The mean structured reply was 2,818 bytes for impact and 1,551 bytes for context. Startup and concurrent indexing were substantially more expensive than warm reads. Repeat on the intended hardware before sizing client counts.

## Held-out repair pilot

Across three selected TypeScript repairs, all nine patches passed the hidden checks. All nine agents also identified at least one relevant implementation file and the relevant test among their first five candidates. There is **no evidence of a productivity gain** from this small sample. Each CLI or MCP invocation included cold startup, and concurrent builds and tests contended for CPU.

| Tools | First-pass successes | Verification timeouts | Mean editing time | Mean shell calls | Verified citations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal shell | 3/3 | 0 | 27.76 s | 5.33 | 6/6 |
| Shell and CLI | 2/3 | 1 | 47.08 s | 5.00 | 6/6 |
| Shell and MCP | 2/3 | 1 | 59.98 s | 5.00 | 6/6 |

The six hidden checks passed in every arm. On the first run of the 25 original checks, the Systems UI test hit its 15-second limit in the CLI and MCP arms. A second UI lookup also failed in the MCP arm. There were no other failures. The three Systems edits were byte-identical. On a sequential rerun without a concurrent production build, all 25 original checks passed in every arm without changing any patch or test. The [raw observations](agent-trials.json) retain both first-pass timeouts. No agent exceeded its own budget.

MCP minus normal averaged +32.22 seconds (paired 95% bootstrap interval +22.03 to +42.34) and -33 percentage points in first-pass success (-100 to 0). MCP minus CLI averaged +12.90 seconds (-10.77 to +31.01) and 0 percentage points (0 to 0). With just three pairs these intervals are highly discrete. They describe this sample only. Latency covers the first shell command through the last edit or inspection. It excludes agent dispatch, final summaries and separate verification. Shell calls are agent-reported. The runner did not expose billed tokens or monetary cost. Those fields are explicitly unmetered, so cost per success and token comparisons remain unknown.

```sh
node scripts/benchmark-agents.mjs --score docs/agent-trials.json
```

### How to reproduce the pilot

1. Extract a separate archive of `bd3ab62c5b6a0bae0a151de61991dd49575dbebe` for every run. Leave out the Git history, installed dependencies and all later tests. Run the agent tools from a separate trusted build of this tree. The pilot used the changes in this revision on top of `435b48f`, Node 24.22.3 and Linux.
2. Use a fresh Codex GPT-6 session for each task and arm. Permit production edits inside that copy, ordinary shell searches and file reads. Allow no network, Git, other agents, builds, test execution or changes to tests. Set the same budget of 10 shell commands and 180 seconds. Count a compound shell command as one. Ask for the first five candidate implementation paths and test paths in retrieval order and up to two precise citations for the fix.
3. For the CLI arm, require at least one lookup against that copy using the CLI with `--no-cache`. For MCP require at least one local stdio lookup. The pilot used [the SDK client](../scripts/mcp-client.mjs) with `--source`, a readiness poll and a pinned snapshot. The client started a new host for each invocation and could group calls in one invocation. The normal arm used only shell tools. The launch order was normal A, CLI B, MCP C, normal C, CLI A, MCP B, normal B, CLI C, MCP A. This rotated the arms without full randomization.
4. Use the prompts below. After each run, verify citations against its edited lines and check that only production files changed. Run the original three test files with the project dependencies. Then use their versions from `2382aa1388d7967a05bde5d81adac6ef63306e14` with the name filter below. Keep the implementation at the starting revision plus the agent edits. Score a repair only if its original suite and hidden checks pass. The pilot tested each arm's disjoint patches together, running the hidden checks first. The unpatched checkout failed five of six hidden checks. The edit-order control already passed. The reference revision passed all six.

| Task | Prompt |
| --- | --- |
| A | Auri repair sometimes spends another model request on a proposal that would stage exactly the same file contents as an earlier failed proposal. This happens when the model chose different replacement spans, or reordered changes to two files. Stop as a repeated proposal before attempting that duplicate. Preserve retry feedback and ordering semantics. |
| B | A Hub publication ages out while a replacement upload is still in progress. A cleanup pass at the retention deadline should keep the previous publication readable until its live replacement commits, aborts, or expires. After abort or expiry, cleanup should again be able to retire the old publication. Preserve normal publication checks. |
| C | In Systems, follow a foreign-key relationship from Connections by file. After going Back, Open source and Ask Auri land on the start of the table instead of the foreign-key reference. Preserve the precise source location in the navigation trail and keep the target jump correct. |

```sh
node_modules/.bin/vitest run --maxWorkers=1 --testTimeout=30000 --hookTimeout=30000 \
  src/test/hub.test.ts src/test/repair.test.ts src/test/systems-ui.test.tsx \
  -t 'keeps the prior publication through|different replacements stage identical|recognizes a repeated multi-file|returns from a connected table'
```

The [observations](agent-trials.json) contain the reported candidate order. Each arm reported two citations per task. The checked line pairs in the edited files were

| Task | Normal | CLI | MCP |
| --- | --- | --- | --- |
| A, `src/main/assistant/repair.ts` | 154, 159 | 153, 157 | 153, 158 |
| B, `src/main/hub/store.ts` | 59, 62 | 59, 62 | 59, 62 |
| C, `Connections.tsx` then `Systems.tsx` | 88, 358 | 88, 358 | 88, 358 |

To check retrieval independently, issue `ygg_tests` without a focus or limit against the unpatched archive for each path in `expectedPaths`. The relevant test file ranked fourth for A, first for B and second for both C paths. None of those replies was partial or truncated. These ranks measure graph retrieval with a known file. The first-five results in the trial also reflect ordinary shell searches.

## Score paired task trials

Collect observations in isolated worktrees with the same starting revision, model, permissions, budget and hidden regression suite. Randomize trial order, clear model state between arms and record timeouts. Use `normal` for the usual editor and shell tools, `cli` for those tools plus the CLI and `mcp` for those tools plus the MCP host. Record paths and tests in retrieval order, one consistent currency for cost and only independently checked citations as verified.

Save an array as `trials.json`. The following synthetic example demonstrates the format. It contains no experimental results.

```json
[
  {
    "repository": "fixture",
    "revision": "abc",
    "task": "rename-counter",
    "kind": "refactor",
    "language": "ts",
    "model": "fixture",
    "budget": "fixed",
    "expectedPaths": ["counter.ts"],
    "expectedTests": ["counter.test.ts"],
    "runs": [
      {"arm":"normal","outcome":"timeout","paths":[],"tests":[],"citations":0,"verified":0,"tokens":100,"calls":3,"elapsedMs":500,"cost":0.02},
      {"arm":"cli","outcome":"fail","paths":["counter.ts"],"tests":[],"citations":1,"verified":1,"tokens":90,"calls":2,"elapsedMs":300,"cost":0.02},
      {"arm":"mcp","outcome":"pass","paths":["counter.ts"],"tests":["counter.test.ts"],"citations":2,"verified":2,"tokens":90,"calls":2,"elapsedMs":300,"cost":0.02}
    ]
  }
]
```

```sh
node scripts/benchmark-agents.mjs --score trials.json
```

The scorer validates one run per arm and rejects duplicate task identities. It reports success, timeouts, first-five file and test hits, citation accuracy, elapsed time, token and call counts and total cost per successful task. Tasks without expected tests are excluded from test hit rate. Undefined ratios are `null`. If the runner lacks metering, set `tokens` or `cost` to `null`. Any aggregate or paired difference that needs the missing measurement stays `null`. Each combination of repository, model and budget gets its own report with language and task groups. This keeps separate experiments independent even when they share an input file.

Differences are paired by task, with MCP minus each baseline. The scorer resamples tasks 1,000 times using a fixed seed and gives percentile intervals for success, milliseconds and tokens. One observation has no interval. Small or selected samples give weak estimates even if an interval is narrow. Keep raw task observations for review. The scorer never invokes a model, executes an agent's output or decides whether a repair passed.
