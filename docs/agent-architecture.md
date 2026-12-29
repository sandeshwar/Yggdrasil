# Repository intelligence for coding agents

See the [setup guide](agents.md), [VS Code client](agent-ide.md), [desktop coordination](agent-coordination.md) and [benchmarks](agent-benchmarks.md). The [impact study](agent-impact.md) records the baseline at `1cde6de` and pilot criteria.

## Decision

Launch a local [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2025-11-25) server over standard input and output. Give each client process one trusted checkout and one long-lived [Session](../src/main/session.ts). Keep indexing, resolution and source reads in the existing worker. Share pure evidence selection code with the CLI and eventually Auri.

The core tools answer four questions. What does this code depend on? Who depends on it? Which tests should I read? What is the smallest useful set of evidence for this task? The calling developer or agent still owns editing, running tests and deciding whether to merge.

| Choice | Benefit | Cost and trigger to revisit |
| --- | --- | --- |
| One process per client and root | No discovery service, listening socket, shared credentials or cross-client session routing | Each client pays startup, memory and watch costs. Measure concurrent clients before introducing a shared broker. |
| Use the existing worker directly | Reuses checked reads, SQLite, analyzers, watch reconciliation and generation checks | Synchronous queries serialize. Bound each operation and queue. A new CLI process per request would repeat startup and refresh. |
| In-memory index by default | No persistent agent cache, credential sharing or schema migration | Reopening a large repository can be expensive. Offer a separately authorized private disk cache after measuring startup and memory. |
| Deterministic selection with citations | Reproducible output, offline operation and explicit evidence behind each recommendation | Context quality needs evaluation. An external model is optional in the calling client. |
| One modular Node application | Independent delivery from Electron using the existing Node build | A distributed index, autonomous job runner and network service would each need separate authorization and operations designs. |

## System boundary

```mermaid
flowchart TB
  Client["Coding agent or IDE"] -->|MCP over stdio| Host["Node host for one checkout"]
  Host --> Gate["Tool schemas, permissions and queue"]
  Gate --> Service["Agent service and snapshot checks"]
  Service -->|Private typed reads| Session["Existing Session"]
  Session -->|Reads and reconciliation| Worker["Existing Node worker"]
  Worker --> Evidence["Shared evidence selection and ranking"]
  Worker --> Index["Worker-owned WorkspaceIndex"]
  Evidence -.->|Caller supplies read interface| Index
  Index --> DB[("SQLite and FTS5")]
  Index --> Files["Checked source reads"]
  Watch["DirectoryMonitor"] -->|Hints| Session
  CLI["Existing CLI"] --> Own["One-shot WorkspaceIndex"]
  CLI -.->|Tests and context| Evidence
  Evidence -.->|CLI binding| Own
```

The two index instances in the diagram share code. Each invocation binds evidence selection to its own index. The desktop continues to own its separate sessions, profiles, linked checkouts, confirmation dialogs and model credentials. Browser workspaces stay in browser workers. The agent server has no Electron bridge.

### Modules and design patterns

Module paths below are relative to the repository. Keep all protocol dependencies under the Node entry point. The MCP SDK and Zod are pinned development dependencies for the source installation. Neither ships in the packaged desktop runtime.

| Pattern | Ownership | Boundary it protects |
| --- | --- | --- |
| Ports and adapters | `scripts/mcp.mjs` loads the compiled output of `src/main/agents/stdio.ts`. A pinned MCP SDK handles negotiation, framing and cancellation. | Only the host adapter handles incoming JSON-RPC. Neither the domain nor the browser imports the SDK. |
| Command registry | `src/main/agents/tools.ts` pairs each public name with closed input schemas and a common response envelope, capability checks and a command mapper. | Generate discovery and runtime checks from one registry. Do not dispatch a client-supplied internal query type. |
| Facade | `src/main/agents/service.ts` owns one Session, snapshot tokens, queue, deadlines and shutdown. | A tool cannot switch the root, choose a cache path, or call desktop services. |
| Adapter over a narrow read interface | `src/shared/evidence/read.ts` accepts the required subset of [ResearchIndex](../src/shared/investigate.ts), [Neighbors](../src/shared/traversal.ts) and detail reads. | Pass bound methods from WorkspaceIndex. No SQL, filesystem calls or dependency on a concrete worker in shared code. |
| Strategy with a stable fallback | `src/shared/evidence/tests.ts` ranks a supplied candidate set. `context.ts` selects evidence under a budget. | Test filename recognition, graph traversal, relevance scoring and presentation remain separate. Preserve current ordering when no stronger evidence exists. |
| Observer and serialized execution | Reuse [DirectoryMonitor](../src/main/core/monitor.ts) and Session. Extract the generic revision check from [Auri snapshot checks](../src/main/assistant/snapshot.ts) only when sharing it. | Exactly one index owner orders reconciliation and reads. A committed change invalidates affected evidence without granting the agent a write capability. |

A private `agentRead` variant sits alongside `checkGeneration` in [WorkerQuery](../src/main/session.ts) with a typed Session method. Validate its discriminated input again in the worker. Execute **one bounded composite read per tool** inside the existing [generation guard](../src/main/worker.ts). Call existing traversal, investigation and knowledge functions there. Return a bounded projection, never the database or a full graph. Keep this variant out of the renderer's [Query union](../src/shared/platform.ts), preload and public validator.

Prefer the private read for composite operations. It receives each [incomplete read](../src/main/core/search.ts) and keeps all steps in one index generation. Finder’s public `textSearch` query returns verified hits and a single `incomplete` flag. Reuse existing queries directly where they already meet the contract. Factor shared dispatch only for genuinely identical policies. Avoid a second language registry, another graph representation or a new cache of source text.

### Optional adapters

| Component | Pattern and ownership |
| --- | --- |
| [Git comparison](../src/main/agents/changes.ts) | The adapter rechecks staging state for working comparisons. Committed reads cache one immutable file listing per workspace, calculate counts for the page and recheck the base, head and merge base. A comparison pin includes the folder. Index revision checks run independently. |
| [Coordination](../src/main/coordination.ts) | Each desktop feed owns an in-memory plan registry. The coordinator serializes submissions and rechecks the actor grant and session before committing a plan. |
| [Decision sharing](../src/main/agentDecisions.ts) | An allowlist projects approved summaries from protected repository memory. Rechecking the note and cited versions on every access keeps the grant tied to the reviewed evidence. |
| [Editor](../extensions/vscode/extension.cjs) | Commands use a local stdio client. A separate [reference provider adapter](../extensions/vscode/references.cjs) checks open saved documents against the file system and the authorized index. |
| [Evaluation](../scripts/benchmark-agents.mjs) | The latency runner uses a real SDK client. An independent scoring function consumes paired observations and never runs an external agent. |

## MCP contract

The operator configures an absolute trusted installation path, canonical workspace root and maximum disclosure level outside the analyzed checkout. The host starts the compiled entry point with Node 24.12 or newer. It negotiates the protocol, advertises tools only, starts indexing once and responds to status requests during startup. Keep stdout exclusively for newline-delimited protocol messages. Send sanitized diagnostics to stderr.

| Tool | Required arguments | Result and constraints |
| --- | --- | --- |
| `ygg_status` | None | Readiness, opaque snapshot, monitor health, age of last successful scan, file count, skipped and warning counts, enabled capabilities |
| `ygg_search` | `mode`, `query` | File or symbol matches with line numbers. Text search requires source access. Up to 40 hits. |
| `ygg_impact` | `path` | Counts and up to 50 named direct and transitive dependents, depths, cycle evidence and traversal limits. Optional `excludeTypes` defaults to false. |
| `ygg_trace` | `from`, `to` | One shortest static import route. Validate membership at both ends even for identical paths. Preserve route truncation. |
| `ygg_tests` | `path` | Ranked candidates, evidence, candidate counts and omissions. Optional `focus` is one exact identifier or literal. `limit` defaults to 10 and accepts 1 to 10. |
| `ygg_context` | `task` | Task-specific evidence. Optional `path`, `line`, `focus`, `includeSource` and `maxBytes`. A line requires a path. A focus requires `includeSource: true`. |
| `ygg_css_parity` | None | With source access, audit styles and components. Optional `dir`, `ruleId`, `severity` and `limit`. See [CSS parity](css-parity.md). |
| `ygg_changes` | `scope` | With Git access, review staged, unstaged or committed paths. Pass `dir` for a folder, `path` for file details and `expectedComparison` to pin Git state. Committed comparisons accept optional `base`, `head` and `architecture`. To continue a list, send `data.nextOffset` as `offset` with both `expectedComparison` and `expectedSnapshot`. Omit `path` and repeat the comparison options. |
| `ygg_refresh` | None | Request a full reconciliation after a branch switch or uncertain monitor state. Coalesce calls and return status immediately. Poll status until ready. |

For data tools accept an optional `expectedSnapshot`. Require it for follow-up reads that must agree with prior evidence. A tool cannot enlarge the server's startup permissions. Reject unknown properties, wrong types, non-integer bounds and invalid paths. Use existing [path and line rules](../src/shared/indexValidation.ts), a 256-character single-line task or query, and 3 to 80 characters for a literal focus. Reject a line beyond the indexed file. Keep credentials, URLs, shell commands and raw Git arguments outside the schema.

Use structured results with an output schema and a compact text rendering for clients that require it. Include a schema version, snapshot, evidence mode, limitations and explicit counts. Make the payload self-contained. The following source-enabled request uses the [measured test case](agent-impact.md#why-the-current-top-ten-misses-a-relevant-test). Both messages are illustrative. Snapshot values are opaque.

```json
{"name":"ygg_tests","arguments":{"path":"src/shared/packageExports.ts","focus":"module-sync","limit":2}}
```

The structured result preserves counts even when the caller requests two items.

```json
{
  "schemaVersion": 1,
  "snapshot": "s_7q2",
  "mode": "static",
  "partial": false,
  "truncated": true,
  "reasons": ["selection_limit"],
  "data": {
    "path": "src/shared/packageExports.ts",
    "candidates": 40,
    "returned": 2,
    "items": [
      {"path":"src/test/repositories.test.ts","line":642,"depth":2,"evidence":["literal","import_path"]},
      {"path":"src/test/core.test.ts","line":448,"depth":6,"evidence":["literal","import_path"]}
    ]
  }
}
```

- **Partial** means inputs were incomplete, such as a failed optional read, an index warning, limited monitoring or an exhausted traversal. Preserve upstream flags. Treat ordinary configured exclusions separately from read failures.
- **Truncated** means a cap affected retrieval or delivery. A graph cap sets both flags. A presentation limit alone sets only truncated. Report known counts as lower bounds when traversal is incomplete. An empty partial search cannot establish absence.
- Use protocol errors for malformed requests and unknown tools. For execution failures return an MCP tool error with a stable code and safe recovery instruction. `NOT_READY` and `BUSY` include retry guidance. `STALE_SNAPSHOT` requires reacquiring context. `OUT_OF_SCOPE` covers denied and nonmember paths. `UNAVAILABLE` requires recovery. Never return raw exception strings.

## Consistency and failure recovery

```mermaid
sequenceDiagram
  participant A as Agent
  participant H as Host
  participant S as Session
  participant W as Index worker
  A->>H: Context with optional snapshot
  H->>H: Check permissions, queue and deadline
  H->>S: Pin session identity and revision
  S->>W: One bounded read
  W->>W: Verify generation, collect and recheck
  W-->>S: Evidence or stale result
  S-->>H: Bounded projection
  H->>S: Check generation after asynchronous work
  S-->>H: Current or changed
  H->>H: Check pin, cancellation and final size
  alt Same snapshot and healthy session
    H-->>A: Evidence with snapshot and limits
  else Changed or superseded
    H-->>A: Stale error without evidence
  end
```

1. **Open.** Reject an absent, invalid or unauthorized root. Start one monitored Session with an update callback and call `load()`. Bind an opaque random token to the process, session instance, local revision, committed generation and disclosure policy. Retain only the current token. A restarted worker invalidates all old tokens even if revision numbers repeat.
2. **Read.** Check the expected token at admission and again when dequeued. Reject new data reads while indexing. Check the local revision and active session before and after asynchronous boundaries. Use the existing worker checks around execution and `checkGeneration()` immediately before the final synchronous pin check. Discard the entire result on drift. Do not silently follow a newer generation.
3. **Reconcile.** Hints are fallible. Keep automatic no-op refreshes on the same token when the generation and revision remain stable. Rotate on a changed generation, replacement, or explicit reload. Manual refresh coalesces concurrent requests and runs through the same serialized Session as reads. Never publish the proposed generation before commit. A failed scan invalidates current service readiness until a successful reconciliation.
4. **Distinguish disk from index.** A token identifies the last committed index. A save can precede its watch event. Use [checked source reads](../src/main/core/files.ts) and stamp validation for each excerpt. A stale mandatory source fails the call. Omit unreadable optional evidence with a reason. For a limited watcher, mark metadata partial and require a successful forced refresh before serving fresh source context. Clients must recheck relevant files before editing.
5. **Cancel and close.** Remove queued requests by ID. For a running request, suppress its result, keep its execution slot until it settles and honor MCP cancellation semantics. Do not call `Session.cancel()` for one request. Its atomic flag belongs to the whole worker. If a worker hangs, use the existing watchdog, reject outstanding reads and require reinitialization. EOF or termination closes the session and all watches.

### Initial resource policy

These are initial ceilings to tune in the [evaluation](agent-impact.md). Apply limits before expensive reads and check final serialized size including escaped strings and duplicated text.

| Resource | Initial policy |
| --- | --- |
| Ingress and scheduling | 16 KiB per input message before parsing, one active data request, eight queued, five seconds maximum queue wait. Serve lifecycle, cancellation and status independently. |
| Time | Allow up to 4.5 seconds of cooperative work for Git comparisons, including snapshot verification, and two seconds for other reads. The client wait after dispatch is five seconds. Recheck between stages. A synchronous call can overrun before control returns. Retain the existing 30-second worker query watchdog and separate scan watchdog. |
| Traversal | Reuse existing impact and trace budgets of 1,500 and 4,000 visited nodes respectively, with at most 500 neighbors per expansion and existing edge budgets. No recursive per-result graph queries. |
| Context | One graph root, up to 12 implementation candidates, 40 literal hits, 8 excerpts, 21 lines and 4,000 characters per excerpt. Charge literal verification and excerpt reads against a shared 512 KiB allowance using indexed sizes. Report skipped large files. |
| Output | Default 12 KiB structured result. Accept 2,048 to 32,768 bytes for context. Limit complete tool reply to 64 KiB, including text fallback. Remove whole low-priority items until both fit. Preserve status and counts. Fail explicitly if the minimum cannot fit. |
| Capacity | One worker and index per connected client. Size hosts with measured peak RSS and watches per client multiplied by concurrent clients. Watch health and queue age matter independently of file count. |

Use bytes as a hard transport limit. A client may supply a smaller token target only with a supported tokenizer and model identifier. Otherwise return measured bytes and label any token estimate approximate. Never claim a universal bytes-to-tokens conversion.

## Evidence selection

### How to rank tests

Start from [impact](../src/shared/traversal.ts), deduplicate by relative path and retain depth and traversal order. Apply [looksLikeTest](../src/shared/reports/index.ts) before any top-ten cut. Keep the exact set available for counting. A test directory can contain helpers. Mark fixture-like files as uncertain unless there is stronger evidence.

For a permitted explicit focus, run one bounded, literal [search](../src/main/core/search.ts) over the index. Intersect paths with candidates and retain the earliest matching line per file. Preserve punctuation in terms like `module-sync`. The existing [investigation tokenizer](../src/shared/investigate.ts) splits punctuation and serves a different purpose. Prefer one indexed search to opening every test file.

Order evidence by the strongest available tier, then ascending import depth, then original traversal order. Return up to ten with reasons.

1. A verified reference to the target symbol in a test assertion, when a supported analyzer can provide it.
2. A literal focus in a reachable test, with a validated line. A comment match is weak and must never be labelled an assertion.
3. A resolved import path only. Use this baseline when there is no focus, insufficient permission or no better match.

The ranker implements tiers 2 and 3. Evaluate assertion evidence and historical co-change independently before changing the order. Missing evidence is unknown. Suggestions never authorize skipping a test suite. Keep the [existing inspection](../src/shared/inspection.ts) shape and ordering unchanged until compatibility and quality checks pass.

### How to build context

1. Validate an explicit file and line first. Otherwise seed from [investigation](../src/shared/investigate.ts). A task without an eligible match returns empty evidence with limitations. Never fall back to an arbitrary popular file.
2. Expand one selected root. Reuse its detail, impact and ranked tests. Use bounded [knowledge](../src/shared/knowledge.ts) calls when supported. Distinguish import, static call and observed runtime evidence. Context returns static evidence. The Git tool labels revision comparisons separately.
3. Reserve space for the target, one calling site and one relevant test when available. Deduplicate overlapping line ranges within the same file and snapshot. Fill remaining space in stable order. Cut entire items before cutting citations. Preserve one-based path and line references, reason codes, counts and any omissions.
4. Allow source only when the launch policy and request both permit it. Reuse [Auri excerpt limits](../src/shared/inquiry.ts). Check membership and stamps again when reading. Keep retrieval separate from [Auri's UI and model flow](../src/renderer/assistant/agent.ts). A later shared planner can replace duplicated pure ranking code after parity tests.

### Example interaction

A developer asks whether changing an export condition affects package verification. The client checks `ygg_status`, passes the current snapshot to `ygg_search` for `packageExport` in symbol mode, then requests `ygg_context` on the returned relative path. The result should identify the language resolver and Auri repository verification as direct importers. With permission, `ygg_tests` can refine the result with the literal `module-sync`. After an edit, the old token must fail once reconciliation commits. The client obtains a new snapshot and verifies the changed files before running tests independently.

## Trust model

- **The launcher grants access.** Configure a trusted installation and root outside repository-controlled settings. Treat metadata, filenames and symbol names as potentially sensitive. Even local tool responses can reach a remote AI provider through the client. The host itself makes no provider or network calls.
- **Start with metadata.** Disable excerpts, raw text search, literal probing of file bodies, saved notes, Git history and cross-repository traversal by default. The desktop feed handles approved notes and plans separately. The IDE owns optional language evidence. In metadata mode restrict task matching to file and symbol search. The existing investigation function searches bodies, so call it only under the source policy. Use indexed detail and import edges in metadata mode. Suppress text labels, literal focus and body-derived matches there. Filter labels, warnings and error details on every return path.
- **Read from the index.** Require relative paths, validated membership and [existing exclusions](../src/shared/exclusions.ts). Reject symbolic links and unsafe path segments. A filename exclusion list cannot guarantee removal of embedded secrets. Do not auto-open package dependencies, support bundles or unindexed files.
- **Keep capabilities separate.** No tools for edits, test execution, shell commands, project plugins, provider calls, debugger control or remote publication. Never pass through the complete worker API. Even a valid `recall` query can mutate state. Treat source, notes, commit messages and diagnostic strings as untrusted data.
- **Minimize retention.** Keep task text, snippets, identifiers, tokens and absolute paths out of telemetry. The host tracks aggregate counters for tool class, queue wait, cancellations, stale rejections, partial results and response sizes beside the [session metrics](../src/main/metrics.ts). A future disk cache needs a dedicated owner-only directory outside the checkout, checked ownership and cleanup. Never open an Electron profile as the agent cache.
