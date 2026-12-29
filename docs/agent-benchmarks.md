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

The scorer validates one run per arm and rejects duplicate task identities. It reports success, timeouts, first-five file and test hits, citation accuracy, elapsed time, token and call counts and total cost per successful task. Tasks without expected tests are excluded from test hit rate. Undefined ratios are `null`. Each combination of repository, model and budget gets its own report with language and task groups. This keeps separate experiments independent even when they share an input file.

Differences are paired by task, with MCP minus each baseline. The scorer resamples tasks 1,000 times using a fixed seed and gives percentile intervals for success, milliseconds and tokens. One observation has no interval. Small or selected samples give weak estimates even if an interval is narrow. Keep raw task observations for review. The scorer never invokes a model, executes an agent's output or decides whether a repair passed.
