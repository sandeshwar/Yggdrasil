# Yggdrasil feature tracker

This tracker distinguishes implemented behavior from the longer-term ideas in the [prototype plan](bring_to_life.md). The order below is a development recommendation. It does not imply delivery dates.

See the [agent architecture](agent-architecture.md) and [impact study](agent-impact.md) for implementation boundaries and pilot criteria.

## What works today

| Workflow | Available | Still open |
| --- | --- | --- |
| Coordinate reviews | [Engineering overview](overview.md) with role views, ownership hints, recent changes, agent activity and copyable team brief, plus a [shared review board](board.md) with [signed assignments, line notes and workload filters](teams.md) and [central review roles with optional federated access and SCIM user provisioning](hub.md) | Identity provider compatibility drills, group synchronization and organization dashboards |
| Explore structure | [2D and 3D maps](maps.md), semantic zoom, treemap, code city, import matrix, coupling, cycles, test links, [Git playback with heatmaps](evolution.md) [refactoring simulation](simulation.md) and [CI import boundaries](boundaries.md) | Historical playback of import evolution and verified deployment overlays |
| Trace behavior | [Knowledge graph and cached TypeScript compiler links](knowledge.md), [value flow](dataflow.md) across JS and TS, static call trees for JS, TS, Python and Go, import fallback, stack jumps, [live Node debugging and local DAP attach for Python, Go, Java and Rust](debugger.md), [local OTLP JSON receiver](runtime.md), [HTTP, message and database diagrams](systems.md), [recorded requests, comparisons and local source revision checks](requests.md) and [CPU profiles](profiles.md) | Signed build provenance, cross-platform debugger qualification and richer call resolution |
| Review changes | [Local Git review](review.md), [staged and unstaged changes, review priorities and contract hints](changes.md), merge-base patches, impact, suggested tests, first-parent timeline, symbol removal preview and [GitHub PRs, CI and annotations](github.md), local revision checks, [before-and-after import structure and commit-matched coverage](review.md) | Enterprise Server, publishing review comments and attested build provenance |
| Investigate with [Auri](auri.md) | [Semantic search, local investigations, repository memory and bounded model review](intelligence.md), repeated blocks, [ranked statements, compiler call paths, runtime handoff, a local casebook and historical replay](incident.md), proactive checks on recent changes, reports, reviewed edits and undo | Independent diagnosis and repair benchmarks, longer investigations, team-approved knowledge sharing |
| Diagnose a bug | [Linked repositories](linked.md), package import evidence, local or model-assisted drafts, [isolated JS and TS checks](verification.md), [bounded model repairs, private regression checks and optional Docker test runs](repair.md), reviewed changes to up to five files, batch undo, [interrupted edit recovery](repair.md) and [profile protection](profile.md) | Other package systems and cross-repository project suites |
| Prepare a coding task | [Persistent MCP host and CLI](agents.md), ranked tests, cited context, Git comparisons, [VS Code and language references](agent-ide.md), [approved decisions and advisory plans](agent-coordination.md), [benchmark tools](agent-benchmarks.md) | Evaluate on held-out tasks, more language providers and larger concurrent deployments |
| Understand agent work | [Activity replay](activity.md) and [live agent monitoring](live-agents.md), local agent tokens, filters, overlapping edits and failures | Managed identities, vendor adapters and durable audit history |
| Hand off findings | [Guided tours and offline discussion](investigations.md), mergeable replies, resolution, portable JSON | Live shared sessions, identity, permissions and conflict handling for edits to the same note |
| Scale and extend | [Continuous indexing across linked repositories](continuous.md), [opt-in linked disk cache and cross-package impact](linked.md), CLI, local browser mode, [language](languages.md) and [report](reports.md) extensions, [distributed catalog exports](catalog.md), [self-hosted symbol search](hub.md), [release signing and verification tools](distribution.md) | High-availability deployment, third-party extension distribution and enterprise deployment |

## Release qualification

1. Protect the release branch, require checks and enroll the independently reviewed [signing environment](distribution.md). Verify signed setup, update, profile migration and rollback on clean hosts. Run the new Windows recovery tests on Windows.
2. Check privacy with an actual managed credential store, directory provider, TLS proxy, private source host and model endpoint. Exercise credential rotation, revocation, restore and data expiry.
3. Run [extended workloads](release.md) on representative repositories and network conditions. Test accessibility with assistive technology and users. Validate that operators can diagnose failures using the aggregate support report.
4. Recheck the four [live adapter profiles](debugger.md) across target operating systems. Validate recorded revisions against deployed artifact manifests. Expand compiler resolution and package matching beyond the current language and npm coverage.
5. Validate Auri with newly collected symptoms and independent project regression suites. Keep explicit approval for writes. Track reproductions, unsuccessful attempts and regressions alongside file and line localization.
