# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Coordinate reviews | [Engineering overview](overview.md) with role views, ownership hints, recent changes, agent activity and copyable team brief | Shared dashboards, policy enforcement and review assignments |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles, test links, [Git playback with heatmaps](evolution.md) and [refactoring simulation](simulation.md) | Historical imports, branch comparisons and verified coverage revisions |
| Trace behavior | [Knowledge graph](knowledge.md), [value flow](dataflow.md) across JS and TS, static call trees for JS, TS, Python and Go, import fallback, stack jumps, [live Node debugger](debugger.md), [HTTP, message and database diagrams](systems.md), [recorded OTLP requests across services](requests.md) and [CPU profiles](profiles.md) | Source maps, debugger adapters for other runtimes, live trace ingestion and verified deployment revisions and richer call resolution |
| Review changes | [Local Git review](review.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview and [GitHub PRs, CI and annotations](github.md) | Enterprise Server, publishing review comments, uncommitted changes and verified coverage links |
| Investigate with [Auri](auri.md) | [Semantic search, local investigations, repository memory and bounded model review](intelligence.md), repeated blocks, proactive checks on recent changes, reports, reviewed edits and undo | Retrieval quality benchmarks, longer investigations, team-approved knowledge sharing |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), [bounded model repairs and optional Docker test runs](repair.md), reviewed changes to up to five files and batch undo | Other package systems, cross-repository project suites and crash recovery across files |
| Understand agent work | [Activity replay](activity.md) and [live agent monitoring](live-agents.md), local agent tokens, filters, overlapping edits and failures | Managed identities, vendor adapters and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | [Continuous indexing across linked repositories](continuous.md), CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions | Persistent multi-project indexes, third-party extension distribution, enterprise deployment and signing |

## Suggested next sequence

1. Qualify the release on supported systems. Test signed packages, high fan-out, sustained workloads, accessibility, local data retention and private GitHub repositories with organization policies.
2. Measure Auri on resolved issues. Compare keyword and semantic retrieval, check citation accuracy and broaden isolated project checks beyond JavaScript and TypeScript snapshots.
3. Connect review and diagnosis. Include staged and unstaged changes, verify coverage and checkout revisions, and link build failures with affected symbols.
4. Expand runtime evidence. Add source map resolution and follow values across service boundaries using recorded traces.
5. Expand team workflows. Connect owner hints to review assignments, shared discussions and agent reporting with managed identity, retention settings and per-project permissions.
