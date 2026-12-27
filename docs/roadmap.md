# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles and test links | Ownership and change-frequency overlays, branch-to-branch architecture playback |
| Trace behavior | [Knowledge graph](knowledge.md), static call trees for JS, TS and Python, import fallback, stack jumps, recorded OTLP and [CPU profiles](profiles.md) | Live debugger, breakpoints and variable inspection, data flow across services, richer call resolution for other languages |
| Review changes | [Local Git review](review.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview | Hosted PR retrieval and publishing, uncommitted changes in Review, multi-file refactoring simulation |
| Investigate with [Auri](auri.md) | Local feature search, ranked definitions and links, repeated blocks, text reports, optional model, cross-file context, suggested checks and searches, reviewed edit and undo | Semantic retrieval using embeddings and model quality benchmarks |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), reviewed changes to up to five files and batch undo | Other package systems, isolated full-project test suites and crash recovery across files |
| Understand agent work | [Activity replay](activity.md) for imported logs and local Auri outcomes, filters, overlapping edits and failures | Live feeds from external agents, authenticated attribution and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | Persistent desktop index, CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions | Persistent multi-project indexes, third-party extension distribution, enterprise deployment and signing |

## Suggested next sequence

1. Connect review and diagnosis. Read hosted pull requests with explicit repository scope, compare local staged and unstaged work, then associate build failures and coverage with changed symbols.
2. Improve Auri's evidence. Evaluate retrieval and citation precision on known issues, compare local keyword and semantic retrieval, and extend isolated checks to full project builds and tests in disposable environments.
3. Expand runtime evidence. Link debugger frames to symbols, follow values through calls and correlate traces with cross-repository service and package relationships.
4. Expand team workflows. Add ownership and churn layers, shared discussions and live agent feeds with authentication, retention settings and per-project permissions.
5. Qualify releases. Test signed packages on supported systems, exercise high fan-out and sustained loads, audit accessibility and local data handling, and make extension permissions explicit.
