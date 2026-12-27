# Yggdrasil

Yggdrasil is a local code explorer for investigating unfamiliar repositories and reviewing the effects of a change. Start at a directory, follow an import to a definition, find the tests that depend on a file, or work backwards from a stack frame or CPU hotspot.

The desktop app keeps a persistent SQLite index and [watches for changes](docs/continuous.md) in the active checkout and up to three linked repositories. The browser keeps a smaller workspace in memory. Both expose the same file maps, impact analysis and source navigation. The CLI provides JSON for scripts and coding agents.

See the [feature tracker](docs/roadmap.md) for current capabilities, limits and planned work.

## Start here

Use Node 24.12 or newer with SQLite FTS5, npm, Git and a desktop supported by Electron 45. Node 24 is the tested release line.

```sh
npm ci
npm run electron:install
npm run dev
```

The development launcher compiles the desktop code and starts Vite on `127.0.0.1:5173` before launching Electron. Renderer changes update in place. Restart the app after changing the desktop process or preload bridge. If an HTTPS proxy is required, use Electron's `ELECTRON_GET_USE_PROXY=1` with the system proxy and CA settings when installing the runtime and packaging.

For [browser mode](docs/browser.md), use `npm run dev:renderer` after `npm ci`. Choose a folder in a recent browser with directory input support. No server receives the selected files. The browser workspace has a 10,000-file, 32 MiB limit. Git and persistent indexing require desktop.

To ask a model about your code, open **Auri → Set up a model**, choose a provider and select **Fetch models** or enter the model ID. Auri remembers the connection across workspaces and restarts. Saving credentials requires profile protection. [Connection options and privacy](docs/auri.md#connect-a-model-on-desktop) cover ChatGPT, OpenAI, Anthropic, OpenCode, OpenCode Go, OpenRouter and local servers.

## Explore a question

| Goal | Where to start |
| --- | --- |
| Share CI indexes and review assignments | [Team service](docs/hub.md) connects project-scoped search, membership, retention and shared review queues |
| Check import rules in CI | [Architecture → Boundaries](docs/boundaries.md) creates a policy and links findings to source and Auri |
| Verify trace evidence | [Compare traces](docs/runtime.md) and check recorded revisions against a local file |
| Protect saved investigations | [Profile protection](docs/profile.md) explains OS-backed encryption and how to export support diagnostics |
| Search across teams | [Architecture → Systems → Catalog](docs/catalog.md) combines independently indexed repositories with local packages and checks declared version compatibility |
| Verify team updates | [Overview → Review board → Verified reviews](docs/teams.md) signs assignments and line comments and filters work by reviewer |
| Compare architecture | [Review → Changes](docs/review.md) examines historical imports, callers and coverage for a specific commit |
| Trace a failure | [Auri → Trace a failure](docs/incident.md) matches stack frames or CI annotations to source, tests and recent edits |
| Review work before committing | [Review → Changes](docs/changes.md) separates staged, unstaged and committed patches and highlights possible contract changes |
| Assign reviews | [Overview → Review board](docs/board.md) connects teammates through a trusted shared folder and checks file revisions |
| Follow live requests | [Live traces](docs/runtime.md) receives local OTLP JSON with a temporary token and lets you inspect captured spans |
| Decide what to review | Desktop [Overview](docs/overview.md) brings together recent commits, CODEOWNERS, dependency impact and agent activity. Switch between Developer, Maintainer and Leadership |
| Catch a broken import after an edit | On desktop, open [Auri](docs/auri.md) and expand **Since last index** to inspect affected callers and investigate locally. Create a regression with [Generate regression tests](docs/repair.md) |
| Browse multiple checkouts | Under [Architecture → Systems → Repositories](docs/linked.md), link folders, check cross-package impact and optionally cache indexes |
| Follow a recorded service failure | Import an [OTLP trace](docs/requests.md) in **Architecture → Systems → Requests**. Check the service crossings and jump to an indexed source or possible handler |
| Debug a running process | [Flow → Live debugger](docs/debugger.md) supports Node and local Debug Adapter Protocol connections for Python, Go, Java and Rust. Investigate stopped locations with Auri |
| Follow a request across services | [Architecture → Systems](docs/systems.md) connects HTTP calls and routes, SQL and Prisma schemas, and message publishers and subscribers. Try the demo order service |
| Assess a refactor | [Architecture → Refactoring simulator](docs/simulation.md) compares moves, deletions, dependency changes and boundary rules without saving edits |
| Reproduce and fix a bug | [Auri → Diagnose a bug → Resolve with Auri](docs/repair.md) tests up to three model proposals against a fixed regression probe and supports optional isolated project checks |
| Follow external coding agents | On desktop, [Review → Live agents](docs/live-agents.md) accepts events from local clients with individual tokens and flags failures and overlapping edits |
| Find code from a description | Press **⌘ K** or **Ctrl K**, choose [Semantic](docs/intelligence.md) and try `in:src format count` |
| Trace a bug from a symptom | Choose [Auri → Investigate with Auri](docs/intelligence.md) to collect evidence locally. On desktop, save repository notes, request a model review or continue into diagnosis |
| Follow a value across files | Open `src/Counter.tsx` in the demo and choose [Flow → Data flow](docs/dataflow.md) to trace `count` through parameters and return values |
| Find frequently changed, poorly tested code | On desktop, use [Review → Time machine](docs/evolution.md) to replay Git history and optionally import Cobertura coverage |
| Triage a failing pull request | On desktop, open [Review → GitHub](docs/github.md) and load a PR to inspect patches, head checks and annotations. The integration is read-only |

## Auri

Open **Auri** in the workspace header or press **⌘ J** on macOS or **Ctrl J** on Windows and Linux. Start from a symbol, call site, matching stack frame, impacted file or review patch. Keep the panel beside the code as you follow evidence, or expand it to review a fix.

Try it without an account. In the demo, open `src/format.ts` and choose **Ask Auri**. Inspect linked tests, incoming dependencies and repeated code. Desktop users can connect a local or hosted model to diagnose a failure, review a change or propose an edit. [Connect a model and review how edits work](docs/auri.md).

### Diagnose a bug across repositories

In a local desktop workspace, choose **Auri → Diagnose a bug**. Describe the failure and [link the other checkouts](docs/linked.md) involved. Trace a symbol locally, inspect package imports, then select the exact excerpts to share. Auri can propose coordinated changes through a model, or you can draft them offline.

Review the diffs and [run an isolated check](docs/verification.md) against the original and proposed JavaScript or TypeScript. Auri enables saving when the check reproduces the failure and passes with the fix. Confirm the batch in the native dialog. **Undo last edit** restores the batch while the saved files still match.

### Trace a feature across files

Open **Auri → Investigate a feature** in the demo and search for `useCounter`. Inspect the matching definition and its callers. **Save brief** downloads the paths, line numbers, import links and checks to perform. On desktop you can select exact read-only excerpts from multiple files for a model request.

Use **Map → Lenses** to find coupled files, cycles or test links in the visible graph. In desktop **Review → Activity**, try [the sample agent session](scripts/fixtures/activity.json) and choose **Next failure**. Open a saved investigation to discuss a step and hand off a [portable copy](docs/investigations.md).

## Appearance

Choose **Light**, **Dark**, or **System** from the theme selector at the right end of the top toolbar. On smaller screens, look for the sun, moon, or monitor icon. **System** is the default and follows operating system changes while you work. The desktop app and browser each remember their choice locally across workspaces. If storage is disabled, the preference lasts for the current session.

Switching themes preserves the current view, including graph zoom and source navigation. SVG exports use the active palette.

## Try a real investigation

1. The app opens a bundled React example. Start with `src/App.tsx` and switch the map between **2D** and **3D**. Drag to pan or orbit, scroll to zoom, and double-click a node to explore its neighborhood.
2. Choose **Impact → Choose destination**, search for `src/utils.ts`, then **Show path on map**. The arrows show how the app reaches that utility through an imported component.
3. Select `utils.ts` and open **Impact** again. Trace a dependent back to the utility, or open its source. For a test-selection example, inspect `src/format.ts`.
4. Press **Ctrl K** or **⌘ K**. Search for a file, an exact `path:line`, a symbol, or source text. Paste `at App (src/App.tsx:14:5)` into **Stack trace** to jump to that frame. Ctrl-click or ⌘-click an import line to follow its target, or a word to look up definitions.
5. Use **Open folder** to inspect a local project. Choose **Architecture** in the scope menu to drill through folders. Click **Indexed** for language counts, detected frameworks and the manifest paths behind each match.
6. In a Git repository, select **History → Compare** to compare a recent committed file with its indexed working copy. Click a changed line to open the current source. If the index is paused, resume it after editing files on disk.
7. Import an existing V8 CPU profile or sampled Speedscope recording under **Profile**. Follow a hotspot through its call path and open the corresponding source. [Profile guide](docs/profiles.md)

### Investigate a change across views

- In **Zoom**, switch between a treemap, a rotatable code city and an import matrix. Explore a folder, file and symbol, then open its source.
- In **Flow**, follow the demo's `App → Header → titleCase` call chain. Select **Knowledge graph** to filter relationships. Choose **Recorded trace** to import `scripts/fixtures/checkout.otlp.json` and inspect a synthetic request across services.
- Use **Impact → Simulate removing a symbol** to see possible callers before changing a definition. This is a read-only analysis.
- In the desktop app, **Review** compares local Git commits from their merge base. Use **Timeline** to explore when a path changed. Use the bookmark button to save a guided investigation.
- Open **Auri** for local checks. To use a model on desktop, choose a trusted provider and model. Choose context, preview it, then select **Send to model**. Review proposed edits before applying them. Read [Auri setup and safeguards](docs/auri.md) before using private code.

### Automation

```sh
npm run build:main
npm run --silent cli -- demo-project summary
npm run --silent cli -- demo-project trace src/App.tsx src/utils.ts
npm run --silent cli -- demo-project impact src/utils.ts
npm run --silent cli -- demo-project report src/format.ts
```

Read [CLI commands and cache controls](docs/cli.md) for more options. Pass `--no-cache` for an in-memory index.

## Verify and package

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check the renderer, main process and preload, run Vitest, rebuild all targets and exercise real CLI and worker processes |
| `npm start` | Run the built application without Vite |
| `npm run test:desktop` | Build and run Playwright against Electron with an isolated user profile and the checkout as a Git fixture |
| `npm run test:connected` | Exercise shared reviews, cross-package impact, working tree review, live OTLP and Auri failure investigation |
| `npm run benchmark:incidents` | Check retrieval and citations on fixtures, with optional historical Vue cases described in the [benchmark guide](docs/incident.md) |
| `npm run test:continuous` | Exercise the desktop monitor, overview, change review, saved checkouts and recorded requests |
| `npm run benchmark:hub -- /path/to/one /path/to/two` | Index independent Git checkouts and measure shared service search and publication reuse |
| `node scripts/endurance.mjs 60` | Rehearse a sustained index session after a build |
| `npm run benchmark:catalog -- 30` | Validate a 500-project catalog and test burst saves in a separate 5,000-file checkout |
| `npm run benchmark:continuous -- 1000000` | Generate one million TypeScript files on disk, build a worker index and verify an automatic edit. [Resource requirements and measurements](docs/continuous.md) |
| `npm run test:control` | Build and exercise the Node debugger, repair loop, systems, simulator and live feed. The Docker step is opt-in |
| `npm run test:package` | Verify security settings and startup of an already packaged build in an isolated desktop profile |
| `npm run benchmark:simulation` | Measure in-memory analysis of a 100,000-file dependency graph |
| `npm run test:intelligence` | Verify semantic search, memory, Auri investigation, data flow, history and GitHub review using local fixtures |
| `npm run test:diagnosis` | Verify linked search, local drafts, regression checks, confirmation and undo in two temporary repositories |
| `npm run test:exploration` | Verify the new views and Auri's reviewed edit workflow with a temporary Git checkout and a loopback model fixture |
| `npm run test:browser` | Build and test in Chromium. Set `CHROMIUM_PATH` if the executable is outside `/usr/bin/chromium` |
| `npm run package` | Build an unsigned application directory for the current platform under `release/` |
| `npm run benchmark` | Measure the local index on generated TypeScript files |
| `npm run benchmark:semantic` | Measure local vector indexing and retrieval for 100,000 synthetic files |
| `npm run benchmark:hub -- /path/to/a /path/to/b` | Measure publication, reuse and prefix search across trusted Git checkouts |
| `npm run benchmark:polyglot` | Exercise five languages, high fan-out, and an 800-file change |
| `npm run test:scale` | Build and exercise 100,000 generated modules through the Electron UI |

Run build-dependent checks sequentially. The build cleans `dist` and `dist-electron`. Electron checks require a real or virtual display and a functioning Chromium sandbox. Tests never need a developer's active Electron profile.

## Architecture and evidence

- [Knowledge graph, static calls and recorded traces](docs/knowledge.md)
- [Visual review and revision timeline](docs/review.md)
- [Saved investigations and tours](docs/investigations.md)
- [Core, extension boundaries and operational limits](docs/architecture.md)
- [Language coverage and adding an analyzer](docs/languages.md)
- [Framework discovery](docs/frameworks.md) and [report extensions](docs/reports.md)
- [Field tests with Vue, Flask and Django](docs/field-test.md)
- [Map controls, grouping and exports](docs/maps.md)
- [Index behavior, measured performance and reproduction steps](docs/index.md)

## Scope of this release

Use this build for local evaluation. It reads UTF-8 source files up to 1 MiB, skips common generated directories and symbolic links, and supports nested ignore rules. Language support varies. JavaScript, TypeScript, Vue, Svelte, Python, Go, Rust, Java, C, C++ and PHP use syntax trees. Other analyzers use heuristics. Validate inferred dependencies against source and test results. The debugger can attach to a local Node inspector or supported local debug adapters. The desktop can also receive live OTLP spans. Stack and CPU imports use recorded data. See [release checks](docs/release.md) for packaging and deployment boundaries.

Indexes and exported reports can contain sensitive data. Use a trusted machine and protect the application profile like the repository. An organizational rollout still needs representative repository tests, platform-specific release qualification, signing, update controls and security review. Teams can self-host the optional [team service](docs/hub.md) for symbol search and reviews. Source checkouts stay under your existing version control workflow.
