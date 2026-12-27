# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Coordinate reviews | [Engineering overview](overview.md) with role views, ownership hints, recent changes, agent activity and copyable team brief, plus a [shared review board](board.md) with [signed assignments, line notes and workload filters](teams.md) | Central membership, SSO, retention policies and organization dashboards |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles, test links, [Git playback with heatmaps](evolution.md) and [refactoring simulation](simulation.md) | Historical playback of import evolution and verified deployment overlays |
| Trace behavior | [Knowledge graph](knowledge.md), [value flow](dataflow.md) across JS and TS, static call trees for JS, TS, Python and Go, import fallback, stack jumps, [live Node debugging and local DAP attach for Python, Go, Java and Rust](debugger.md), [local OTLP JSON receiver](runtime.md), [HTTP, message and database diagrams](systems.md), [recorded OTLP requests across services](requests.md) and [CPU profiles](profiles.md) | Real adapter qualification across Go, Java and Rust, deployment revision checks and richer call resolution |
| Review changes | [Local Git review](review.md), [staged and unstaged changes, review priorities and contract hints](changes.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview and [GitHub PRs, CI and annotations](github.md), local revision checks, [before-and-after import structure and commit-matched coverage](review.md) | Enterprise Server, publishing review comments and attested build provenance |
| Investigate with [Auri](auri.md) | [Semantic search, local investigations, repository memory and bounded model review](intelligence.md), repeated blocks, [ranked failure hypotheses, runtime handoff, a local casebook and historical replay](incident.md), proactive checks on recent changes, reports, reviewed edits and undo | Independent diagnosis and repair benchmarks, longer investigations, team-approved knowledge sharing |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), [bounded model repairs and optional Docker test runs](repair.md), reviewed changes to up to five files, batch undo and [interrupted edit recovery](repair.md) | Other package systems and cross-repository project suites |
| Understand agent work | [Activity replay](activity.md) and [live agent monitoring](live-agents.md), local agent tokens, filters, overlapping edits and failures | Managed identities, vendor adapters and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | [Continuous indexing across linked repositories](continuous.md), [opt-in linked disk cache and cross-package impact](linked.md), CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions, [distributed catalog exports](catalog.md), [release signing and verification tools](distribution.md) | Hosted search, third-party extension distribution and enterprise deployment |

## Suggested next sequence

1. Qualify the packaged builds on all supported platforms, including signed upgrade and rollback drills, extended workloads, accessibility and private repository access.
2. Improve Auri’s line-level localization and measure actual reproductions and verified repairs on new projects. Broaden isolated checks beyond JavaScript and TypeScript.
3. Correlate coverage, deployed binaries and recorded traces with verified build artifacts. Expand package matching beyond npm to other ecosystems.
4. Exercise the debugger against real Delve, Java and LLDB installations. Connect distributed traces to deployment history.
5. Add centrally managed project permissions, retention policies and a shared search service for large organizations.
