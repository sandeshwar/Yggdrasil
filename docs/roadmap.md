# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles, test links and [Git playback with heatmaps](evolution.md) | Historical imports, branch comparisons and verified coverage revisions |
| Trace behavior | [Knowledge graph](knowledge.md), [value flow](dataflow.md) across JS and TS, static call trees for JS, TS and Python, import fallback, stack jumps, recorded OTLP and [CPU profiles](profiles.md) | Live debugger, breakpoints and variable inspection, data flow across services, richer call resolution for other languages |
| Review changes | [Local Git review](review.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview and [GitHub PRs, CI and annotations](github.md) | Enterprise Server, publishing review comments, uncommitted changes and multi-file refactoring simulation |
| Investigate with [Auri](auri.md) | [Semantic search, local investigations, repository memory and bounded model review](intelligence.md), repeated blocks, reports, reviewed edits and undo | Retrieval quality benchmarks, longer investigations, team-approved knowledge sharing |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), reviewed changes to up to five files and batch undo | Other package systems, isolated full-project test suites and crash recovery across files |
| Understand agent work | [Activity replay](activity.md) for imported logs and local Auri outcomes, filters, overlapping edits and failures | Live feeds from external agents, authenticated attribution and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | Persistent desktop index, CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions | Persistent multi-project indexes, third-party extension distribution, enterprise deployment and signing |

## Suggested next sequence

1. Qualify the release on supported systems. Test signed packages, high fan-out, sustained workloads, accessibility, local data retention and private GitHub repositories with organization policies.
2. Measure Auri on resolved issues. Compare keyword and semantic retrieval, check citation accuracy and extend isolated checks to full project builds in disposable environments.
3. Connect review and diagnosis. Include staged and unstaged changes, verify coverage and checkout revisions, and link build failures with affected symbols.
4. Expand runtime evidence. Link debugger frames to symbols and follow values across service boundaries using recorded traces.
5. Expand team workflows. Add review ownership from CODEOWNERS, shared discussions and live agent feeds with authentication, retention settings and per-project permissions.
