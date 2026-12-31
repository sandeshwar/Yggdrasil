# Yggdrasil for codebase visualization and change impact analysis

Yggdrasil is a local code explorer that turns a repository into an interactive 2D or 3D dependency graph. Follow function calls, find affected files, and identify tests to run before a refactor. Explore the graph in a browser, the Electron desktop app, or the CLI. No account or API key is required.

[Quick start](#quick-start) · [Walkthrough](#which-files-depend-on-this-code) · [CLI](#query-the-dependency-graph-from-the-command-line) · [FAQ](#frequently-asked-questions) · [Feature tracker](docs/roadmap.md)

![Yggdrasil’s 3D dependency graph with App.tsx at the center, its React components, and the imports listed in the inspector](docs/screenshots/dependency-graph.png)

*The bundled React demo in browser mode. In **Map**, select `src/App.tsx`, choose **2 hops**, and switch to **3D**. Each arrow points from a file to a file it imports.*

## Quick start

Use Node.js 24.12 or newer with SQLite FTS5, npm, and Git. Node 24 is the tested release line.

### Try the browser demo

```sh
git clone https://github.com/sandeshwar/Yggdrasil.git
cd Yggdrasil
npm ci
npm run dev:renderer
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). The demo loads automatically. To explore your own project, choose **Open folder** in a browser that supports directory selection.

### Run the desktop app

For Git history, live debugging, or a persistent SQLite index, stop the browser dev server and run these commands from the same checkout on a system that supports Electron 45.

```sh
npm run electron:install
npm run dev
```

The desktop app [watches for changes](docs/continuous.md) in the active checkout and up to three [linked repositories](docs/linked.md). Both development modes use port 5173.

## Which files depend on this code?

Select a file and open **Impact**. Yggdrasil follows imports backwards to find direct and indirect dependents. It highlights likely tests using file names and dependency paths.

Select `src/format.ts` in the demo explorer. **Three files depend on it.** `Counter.tsx` and `format.test.ts` import it directly. `App.tsx` reaches it through `Counter.tsx`.

![Change impact for format.ts shows two direct dependents, one indirect dependent, and format.test.ts as the suggested test](docs/screenshots/change-impact.png)

### What does the test actually check?

Open `src/format.test.ts:9` with **Ctrl K** or **⌘ K**. In the browser, open **Auri** and search for `formatCount`. Follow the first match to compare the assertion with the implementation.

![Auri local search beside the highlighted formatCount assertion, with links to the definition, test, and Counter component](docs/screenshots/auri-code-search.png)

The [test](demo-project/src/format.test.ts#L9) expects `"42"`. The [formatter](demo-project/src/format.ts#L2) returns `"Current count is 42"`. Open the [component that displays the value](demo-project/src/Counter.tsx#L12) to decide where the label belongs. Yggdrasil finds the test by following imports. It does not run the test during indexing.

### What would change if I moved the file?

In **Architecture → Refactoring simulator**, choose **Move or rename file**. Enter `src/format.ts` and `src/text/format.ts`, then select **Add to plan**. The [simulator](docs/simulation.md) assumes imports are updated. In this example the number of cross-folder links rises from 9 to 11. No files change on disk.

<details>
<summary>View the simulated move and dependency ranking</summary>

![Refactoring simulator showing the proposed move of format.ts, two additional cross-folder links, and one suggested test](docs/screenshots/refactoring-simulator.png)

</details>

## See what your change affects

```sh
npm run build:main
npm run --silent cli -- . affected main --format markdown
```

This lists the declarations your branch and uncommitted edits change, the files that use them, the tests to run and any import that still points to a deleted file. To use it in other projects and connect a coding agent with one command, [install `ygg`](docs/install.md).

## Query the dependency graph from the command line

After `npm ci`, build the CLI once. Each query prints one JSON value for scripts, CI jobs, or coding agents.

```sh
npm run build:main
npm run --silent cli -- demo-project trace src/App.tsx src/format.ts --no-cache
```

The shortest import path from `App.tsx` to `format.ts` is two hops.

```json
{"path":["src/App.tsx","src/Counter.tsx","src/format.ts"],"truncated":false}
```

To find dependents in the opposite direction, run `npm run --silent cli -- demo-project impact src/format.ts --no-cache`. Omit `--no-cache` to reuse the local index. See the [CLI reference](docs/cli.md) and [CI import policies](docs/boundaries.md#ci).

## Use Yggdrasil with coding agents

The [local MCP server](docs/agents.md) keeps one checkout indexed across requests. After [installing `ygg`](docs/install.md), run `ygg init` in your project to connect it. Ask what a change affects, or for callers, import paths, ranked tests or compact task context. Start with metadata and grant source or Git access separately. To try the same test ranking on Yggdrasil after building the CLI, run

```sh
node scripts/yggdrasil.mjs . tests src/shared/packageExports.ts --source --focus module-sync --limit 2 --no-cache
```

Open citations in the [VS Code extension](docs/agent-ide.md). On desktop, [share selected decisions and check overlapping plans](docs/agent-coordination.md) before several agents edit the same checkout.

## Explore a repository

Map, Source, Impact and Review are always in the toolbar. Overview, Zoom, Flow, Architecture, History and Profile are under **More**.

| Question | Where to start |
| --- | --- |
| What does my change affect? | On desktop, open **Review** and choose **Find affected files and tests**. For one declaration, open **Impact** and pick it under **Changing**. |
| Where is a feature implemented? | **Ctrl K** or **⌘ K** → [describe it in your own words](docs/intelligence.md). Try `format the counter` and open a result under **Meaning**. |
| How does a value reach this function? | Open [Flow → Call tree](docs/knowledge.md) to follow callers, then [Data flow](docs/dataflow.md) to trace arguments and return values. |
| Which modules are tightly coupled? | Use [Map → Lenses](docs/maps.md) to find cycles and inspect dependencies. Export the map as SVG. |
| Where are CSS tokens missing or used inconsistently? | Open [Architecture → CSS parity](docs/css-parity.md) to check variables, themes, selectors and hardcoded styles. Review suggested replacements at the source line. |
| What changed in a pull request? | On desktop, compare [Git changes](docs/changes.md), [architecture across commits](docs/review.md), or [GitHub pull requests and checks](docs/github.md). |
| Which service handled a failing request? | Compare [inferred service links](docs/systems.md) with [recorded OpenTelemetry traces](docs/requests.md) or [live OTLP spans](docs/runtime.md). |
| Where did a failure start? | Match [stack frames and CI annotations](docs/incident.md) to source. On desktop, [attach a debugger](docs/debugger.md) to Node.js, Python, Go, Java, or Rust. |

## Frequently asked questions

### Which programming languages does Yggdrasil support?

The desktop and browser apps use the same 21 language analyzers. JavaScript, TypeScript, Vue, Svelte, Python, Go, Rust, Java, C, C++, and PHP use syntax trees. Static call trees cover JavaScript, TypeScript, Python, and Go. Value tracing covers JavaScript and TypeScript. The [language matrix](docs/languages.md) lists symbol extraction and import resolution by language.

### Does my source code leave my machine?

[Browser mode](docs/browser.md) reads the selected folder in a local worker. It does not upload the files. Desktop indexing and [semantic search](docs/intelligence.md) also run locally. Optional integrations can send data to other services. Review what you share and protect [local indexes](docs/index.md), [profiles](docs/profile.md), and exported reports like the source itself.

### Do I need an AI model to use Auri?

No. [Auri](docs/auri.md) can investigate code locally. On desktop, you can [connect a local or hosted model](docs/auri.md#connect-a-model-on-desktop), preview the context, and request a proposed fix. In **Diagnose a bug**, Auri requires a [regression check](docs/verification.md) that fails on the original JavaScript or TypeScript and passes on the proposed fix before you can approve the edit.

### How large a repository can I open?

Browser mode supports up to 10,000 files and 32 MiB after ignore rules. Reloading discards the snapshot. Use the desktop app for larger repositories. Both modes read UTF-8 files up to 1 MiB each. See [browser limits](docs/browser.md#limits-and-exclusions) and [desktop index measurements](docs/index.md).

### Does a dependency path prove that code ran?

No. The graph shows resolved static imports. Dynamic behavior and unresolved imports can leave gaps. Check the source, run the relevant tests, or compare the graph with a [recorded trace](docs/knowledge.md#inspect-an-observed-trace) or [CPU profile](docs/profiles.md).

## Development and release status

Yggdrasil is available for local evaluation. Run `npm run check` to type-check, test, build, and exercise the compiled CLI and workers. Review the [release checklist](docs/release.md) before deploying to a team.

- [Development, testing, and benchmarks](docs/development.md) · [Architecture](docs/architecture.md) · [Field tests on Vue, Flask, and Django](docs/field-test.md)
- [Saved investigations](docs/investigations.md) · [Regression tests and repair](docs/repair.md) · [Review board](docs/board.md) · [Self-hosted team service](docs/hub.md)
