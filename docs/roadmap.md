# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Coordinate reviews | [Engineering overview](overview.md) with role views, ownership hints, recent changes, agent activity and copyable team brief, plus a [shared review board](board.md) with assignments, revision checks and discussion | Shared dashboards, managed identities and policy enforcement |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles, test links, [Git playback with heatmaps](evolution.md) and [refactoring simulation](simulation.md) | Historical imports, branch comparisons and verified coverage revisions |
| Trace behavior | [Knowledge graph](knowledge.md), [value flow](dataflow.md) across JS and TS, static call trees for JS, TS, Python and Go, import fallback, stack jumps, [live Node debugger with source maps](debugger.md), [local OTLP JSON receiver](runtime.md), [HTTP, message and database diagrams](systems.md), [recorded OTLP requests across services](requests.md) and [CPU profiles](profiles.md) | Debugger adapters for other runtimes, verified deployment revisions and richer call resolution |
| Review changes | [Local Git review](review.md), [staged and unstaged changes, review priorities and contract hints](changes.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview and [GitHub PRs, CI and annotations](github.md) | Enterprise Server, publishing review comments and verified coverage links |
| Investigate with [Auri](auri.md) | [Semantic search, local investigations, repository memory and bounded model review](intelligence.md), repeated blocks, [failure investigations and a retrieval benchmark](incident.md), proactive checks on recent changes, reports, reviewed edits and undo | Independent diagnosis and repair benchmarks, longer investigations, team-approved knowledge sharing |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), [bounded model repairs and optional Docker test runs](repair.md), reviewed changes to up to five files and batch undo | Other package systems, cross-repository project suites and crash recovery across files |
| Understand agent work | [Activity replay](activity.md) and [live agent monitoring](live-agents.md), local agent tokens, filters, overlapping edits and failures | Managed identities, vendor adapters and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | [Continuous indexing across linked repositories](continuous.md), [opt-in linked disk cache and cross-package impact](linked.md), CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions | Distributed indexing, third-party extension distribution, enterprise deployment and signing |

## Suggested next sequence

1. Qualify the release on supported systems. Test signed packages, high fan-out, sustained workloads, accessibility, local data retention and private GitHub repositories with organization policies.
2. Evaluate Auri on an independent set of resolved issues. Measure root-cause identification and repair success, and broaden isolated checks beyond JavaScript and TypeScript.
3. Connect review outcomes to exact coverage and checkout revisions. Verify cross-package version matches and extend impact beyond root package imports.
4. Add debugger adapters for other runtimes, deployment revision checks and richer trace correlation.
5. Extend team workflows with authenticated identities, per-project permissions, retention policies and managed review and agent reporting.
