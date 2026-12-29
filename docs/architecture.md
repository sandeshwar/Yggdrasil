# Architecture and operating model

A useful first screen for a million-line tree is a bounded question. Which folders depend on this one? Who imports this file? What is the shortest known path from the entry point to the code that failed? The index has the full set of extracted facts. The renderer requests small projections to answer each question.

```mermaid
flowchart LR
  UI[React workbench] --> Protocol[Typed workspace queries]
  Protocol --> Bridge[Electron preload]
  Protocol --> Browser[Browser worker]
  Bridge --> Host[Desktop host]
  Host --> Worker[Workspace worker]
  CLI[JSON CLI] --> Index[WorkspaceIndex]
  Worker --> Index
  Index --> SQL[(SQLite and FTS5)]
  Index --> Analyzers[Language and framework registries]
  Browser --> Analyzers
  Index --> Graph[Bounded graph queries]
  Browser --> Graph
  Worker --> Git[Local Git reads]
  UI --> CPU[CPU profile worker]
  UI --> Reports[Report plugins]
```

The [read-only MCP host](agents.md) reuses this worker through a private query channel. See [agent architecture](agent-architecture.md) for the snapshot, capability and queue design.

## Responsibilities

| Location | Contract |
| --- | --- |
| [Shared protocol](../src/shared/platform.ts) | Structured-cloneable messages, result types, paging constants and summaries. All file identifiers are relative POSIX paths. Source lines start at one. |
| [Electron host](../src/main/main.ts) and [preload](../src/preload/index.ts) | Own the window, native directory picker, recent workspace identifiers, permissions and index lifecycle. The renderer receives a narrow bridge without Node access. |
| [Worker session](../src/main/session.ts) | Own the worker, request queue, per-operation watchdog and cancellation signal. Reject pending work on exit or replacement. |
| [Desktop index](../src/main/core/index.ts) | Own discovery, file metadata, contentless text index, definitions, resolution, and incoming and outgoing lookup tables. |
| [Browser adapter](../src/renderer/browser/index.ts) | Accept explicitly selected browser files, process in a worker and discard the in-memory index at page close. |
| [Navigation](../src/renderer/navigation.ts) and [workbench](../src/renderer/Workbench.tsx) | Maintain bounded back and forward entries. Keep the inspected file separate from the graph root, so selecting an adjacent file preserves spatial context. |
| [Visualization](../src/renderer/map/DependencyMap.tsx) | Apply layout and projection only to the visible result. 2D cards and the 3D camera share the same directed graph. |
| [Profile viewer](../src/renderer/profile/Profile.tsx) | Load a recording in a separate worker, aggregate stacks and map frame locations to the workspace on demand. |

## Opening a desktop project

1. A native picker supplies a folder. Subsequent opens can use an identifier from the ten-entry recent list. The host canonicalizes the root and derives a cache key from that path. Browsing different Git branches in the same directory uses the same index and requires a refresh.
2. A candidate worker opens the database. Discovery and analysis run synchronously in that worker. The UI receives progress messages. Cancellation is checked between work items through a shared atomic flag.
3. The scan updates file records, definitions, search tokens and resolved edges in one transaction. Failed refreshes roll back. An unreadable file or failed analyzer can produce a partial index. Read the skipped count and warnings under **Indexed**.
4. On success the host promotes the candidate and closes the prior worker. A cancelled or failed open keeps the prior workspace selected. Real desktop checkouts enable a [directory monitor](continuous.md) on each index worker. It batches filesystem hints through the session queue, rechecks stamps and eligibility and publishes a bounded change set only after a successful commit. Ordinary edits reuse the resolver for the same database generation. Topology or configuration changes require a discovery pass. The main process aggregates watch counts and health across checkouts. For a linked change it publishes the alias and total without sending the linked root or changed paths to the renderer. Unlinking retires the worker and late replies are ignored. Pause or resume all workers from the status bar. Use manual refresh after branch switches.
5. The workbench requests the selected file's details, directory pages and one graph. Source is read on demand. A stale file stamp causes a refresh prompt. Full source and Git comparisons have separate time and byte limits.

## Query budgets and semantics

- Directory pages contain 100 entries. A search returns up to 80 hits. Text searches require three characters. The desktop verifies candidate text against the indexed file version. If a candidate changed or could not be read, Finder keeps the verified matches and warns that the search is incomplete. Refresh the index to include recent edits. Some Unicode searches need several groups of trigrams. If verifying those candidates reaches the result limit plus 512 files, Finder asks for a more specific search.
- The source reader pages every 500 lines. In-page search covers that page. Use workspace text search for other pages. Syntax highlighting can lack preceding multiline context at a page boundary.
- File details return at most 500 entries of each kind. The inspector exposes unresolved imports, which may be dependencies outside the selected root.
- A map shows at most 80 nodes and 320 edges. A folder architecture query counts links across the entire requested subtree before limiting its presentation. Grouping by folder instead aggregates the current graph. Map filters further narrow that loaded result. Exported diagrams describe the visible projection.
- Impact traverses incoming links and looks for a cycle through the selection. The path finder follows outgoing imports in breadth-first order. Each direction examines at most 500 neighbors per file. Impact and trace budgets are 1,500 and 4,000 visited files respectively, with additional edge budgets. A truncated result can miss a path or a shorter alternative.
- File history reads up to 40 local revisions at the current path. It does not follow renames. A package opened inside a larger Git worktree uses the enclosing repository, while file queries and comparisons stay relative to the selected folder. In shallow clones Git can report a commit with no available parents for every file in its tree. Yggdrasil conservatively labels such rows as snapshots and omits author attribution. Each Git command has a four-second timeout. History listings can use up to 16 MiB. If a listing exceeds either limit, Git retries from the same commit with a shorter window. File history shows a notice after a retry and uses only complete revisions. Comparison reads a listed revision's raw blob and compares it against the indexed working file. Only local UTF-8 source blobs up to 1 MiB can be compared. A large patch can be refused or clipped.
- The desktop host queues up to 128 requests per session. A running query has a 30-second watchdog. A refresh has a 30-minute watchdog. A worker failure rejects requests and requires reopening the workspace.

## Extensions and trust

Extension code ships with the application. Review and test it like any other code change. There is no discovery or execution of workspace-provided plugin scripts.

1. A [language plugin](languages.md) maps file types to definitions and imports and optionally builds a workspace resolver. Add it to the registry and bump the language version to invalidate stale facts.
2. A [framework rule](frameworks.md) associates manifest declarations or configuration filenames with framework evidence. Keep the evidence path visible to users. Changes that affect cached evidence also require a version bump.
3. A [report plugin](reports.md) gets bounded copies of file and impact facts and returns findings with source locations. Exceptions and malformed output are isolated. A report executes in the renderer or CLI and must remain cheap and synchronous.
4. A new query needs a shared request/result, runtime validation, worker handler and browser implementation or explicit unsupported result. Add unit tests for the shared logic and integration tests for boundary behavior.

These are trusted build-time extension points. Worker threads protect responsiveness. They are not a sandbox for third-party code.

## Data handling and rollout

- The Electron renderer uses sandboxing, context isolation, a restrictive content security policy and sender checks. The main process chooses workspace roots. Git invocations use argument arrays, disable text conversion and external diff drivers, clear inherited Git selectors and prohibit lazy network fetches. Use a trusted local Git installation.
- Under Electron's user data directory, `workspaces.json` holds recent paths and `indexes/` contains private SQLite databases. Derived search data remains unencrypted. Auri notes and private signing identities support [OS-backed protection](profile.md). Deleting a repository does not purge its index. With all app instances closed, removing these application-owned files clears local history and derived data. The CLI has a [separate cache](cli.md).
- Browser files, pasted stacks and imported recordings stay in process memory. Exports and screenshots may reveal repository details. Limit access to them. Ignore rules and filename exclusions do not detect all secrets.
- The package script stages an explicit set of runtime directories and example files, includes dependency notices and produces a host-native unsigned folder. Protect the installation directory. Before deployment, review archive integrity and Electron fuses, sign installers, verify update and rollback paths, review license obligations and validate accessibility and performance against representative workloads.
- The [benchmark report](index.md) includes Linux cloud results for synthetic workspaces. Other platforms, networked filesystems, organization-wide concurrent access, long-running soak behavior and cross-service runtime relationships require separate evaluation.

## Extended exploration

The query protocol now exposes versioned neighborhood graphs, local inspections, merge-base comparisons and first-parent history. Both index adapters supply bounded source and detail reads to the graph engine. The desktop Git reader stays in the workspace worker. Trace recordings are parsed in a separate browser worker. Semantic maps and symbol removal scenarios reuse the existing index.

[Auri](auri.md) has a separate optional preload bridge. The main process validates the request, binds a proposed edit to the active session and stages at most one exact change. Only the main process handles provider traffic and file replacement. The CLI has read-only analysis commands. The browser does not expose the model bridge.

## Feature investigations and team handoff

`investigate` runs against a small search, detail and source interface in both workers and the CLI. It issues bounded literal searches, ranks unique files, adds direct neighbors and scans a limited source sample for repeated blocks. The result contains locations and metadata. Source previews use a separate indexed query. Attached lines are read-only context and the desktop controller verifies them against the active workspace before a request. An attachment cannot authorize an edit.

The Activity worker validates imported logs and passes only supported fields to the renderer. Auri outcomes are kept in a separate per-workspace memory buffer across refresh, with no model payloads. The notebook persists portable discussion events independently. Offline merges use identifiers and parent links to preserve concurrent replies. The [review board](board.md) uses a separate append-only journal on a trusted filesystem. The main process checks the current indexed source fingerprint and the previous assignment sequence before posting. Atomic file creation detects competing writes. Display names across these features are self-reported.

## Optional analysis and hosted review

The browser worker and desktop worker share [semantic ranking](intelligence.md) and [data flow](dataflow.md). Each builds vectors in memory using bundled weights. On desktop the SQLite workspace also holds explicitly saved Auri notes. Investigation planning runs in the renderer over a fixed set of local queries. The desktop controller validates any approved model evidence against the active index. It accepts requests for more evidence only by number within that catalog.

[Time machine](evolution.md) uses local Git objects and reconstructs file inventories from first-parent changes. Playback and optional coverage overlays run in the renderer. The [GitHub integration](github.md) uses a separate desktop bridge restricted to read operations on the GitHub.com API. Its temporary credential and review data are independent of Auri model settings and saved notes.

## Architecture, live inputs and repair

The [simulator](simulation.md) operates on directed resolved imports in the index worker. It uses iterative strongly connected components and reverse reachability, then sends bounded result lists to the renderer. The [systems map](systems.md) reads eligible indexed files in each worker, then combines the extracted contracts across explicitly linked checkouts. The combined graph retains repository aliases, which are needed to disambiguate paths.

[Linked impact](linked.md) traverses reverse imports inside each index and follows unambiguous JS and TS package entry imports between workers. A saved list contains paths. Reopening with a disk cache requires separate consent and stores the SQLite files under the primary workspace’s private profile namespace. Cache cleanup waits for retired workers to exit.

The desktop main process owns three separate opt-in local connections. The [debugger](debugger.md) is a client with a command allowlist for a single Node inspector. The [agent feed](live-agents.md) is a loopback HTTP server accepting a small event schema and per-agent credentials. Separate grants on that listener authorize [advisory plans and selected decisions](agent-coordination.md). The [trace receiver](runtime.md) accepts OTLP JSON on a separate loopback port with its own temporary credential and bounded buffer. The renderer bridge never exposes raw sockets or process handles. Reloads, workspace replacement and renderer termination close all three connections.

[Auri repair](repair.md) keeps the verification program and original contents fixed while testing a bounded set of model proposals. Optional project tests run through an explicit native confirmation and a local Docker daemon. There is no project command string or container option controlled by the model. Review the [release procedure](release.md) for distribution and host security requirements.

## Verified workflows

[Catalog snapshots](catalog.md) let independent CLI workers reuse their local SQLite indexes and export a bounded package and symbol directory. The desktop application reads selected snapshot folders in a separate worker. Imported paths cannot become source-read capabilities. [Revision checks](review.md) run against repository-local Git objects inside the active index worker, separately from the catalog.

[Verified reviews](teams.md) use a separately provisioned roster. The main process checks signatures, project membership, reviewer permissions and the source revision before appending an event. The local signing key and profile paths stay out of the renderer. The [Auri casebook](incident.md) stores minimal local checkpoints in a separate SQLite table. A handoff to the board creates an unsent draft. The [recovery journal](repair.md) tracks interrupted multi-file edits using metadata and existing staged copies.
