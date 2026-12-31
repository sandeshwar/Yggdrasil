# Developing Yggdrasil

Follow the [quick start](../README.md#quick-start) to install dependencies and choose a development mode.

The development launcher compiles the desktop code and starts Vite on `127.0.0.1:5173` before launching Electron. Renderer changes update in place. Restart the app after changing the desktop process or preload bridge. If an HTTPS proxy is required, use Electron's `ELECTRON_GET_USE_PROXY=1` with the system proxy and CA settings when installing the runtime and packaging.

## Appearance

Choose **Light**, **Dark**, or **System** from the theme selector at the right end of the top toolbar. On smaller screens, look for the sun, moon, or monitor icon. **System** is the default and follows operating system changes while you work. The desktop app and browser each remember their choice locally across workspaces. If storage is disabled, the preference lasts for the current session.

Switching themes preserves the current view, including graph zoom and source navigation. SVG exports use the active palette.

## Verify and package

| Command | Purpose |
| --- | --- |
| `npm run check` | Type-check the renderer, main process and preload, run Vitest, rebuild all targets and exercise real CLI, MCP and worker processes |
| `npm start` | Run the built application without Vite |
| `npm run test:desktop` | Build and run Playwright against Electron with an isolated user profile and the checkout as a Git fixture |
| `npm run test:connected` | Exercise shared reviews, cross-package impact, working tree review, live OTLP and Auri failure investigation |
| `npm run pack:cli` | Build the [installable command line and agent server](install.md) under `release/cli/` |
| `npm run test:agents` | After `npm run build:main`, check the [agent tools](agents.md), CLI parity and [VS Code client](agent-ide.md) against the compiled host |
| `npm run benchmark:agents -- demo-project src/format.ts 100 1` | After `npm run build:main`, measure [MCP startup and warm reads](agent-benchmarks.md) with one local client |
| `npm run benchmark:incidents` | Check retrieval and citations on fixtures, with optional historical Vue cases described in the [benchmark guide](incident.md) |
| `npm run test:continuous` | Exercise the desktop monitor, overview, change review, saved checkouts and recorded requests |
| `npm run benchmark:hub -- /path/to/one /path/to/two` | Index independent Git checkouts and measure shared service search and publication reuse |
| `node scripts/endurance.mjs 60` | Rehearse a sustained index session after a build |
| `npm run benchmark:catalog -- 30` | Validate a 500-project catalog and test burst saves in a separate 5,000-file checkout |
| `npm run benchmark:continuous -- 1000000` | Generate one million TypeScript files on disk, build a worker index and verify an automatic edit. [Resource requirements and measurements](continuous.md) |
| `npm run test:control` | Build and exercise the Node debugger, repair loop, systems, simulator, live feed and [decision sharing and plans](agent-coordination.md). The Docker step is opt-in |
| `npm run test:package` | Verify security settings and startup of an already packaged build in an isolated desktop profile |
| `npm run benchmark:simulation` | Measure in-memory analysis of a 100,000-file dependency graph |
| `npm run test:intelligence` | Verify semantic search, memory, Auri investigation, data flow, history and GitHub review using local fixtures |
| `npm run test:diagnosis` | Verify linked search, local drafts, regression checks, confirmation and undo in two temporary repositories |
| `npm run test:exploration` | Verify the new views and Auri's reviewed edit workflow with a temporary Git checkout and a loopback model fixture |
| `npm run test:browser` | Build and test in Chromium. Set `CHROMIUM_PATH` if the executable is outside `/usr/bin/chromium` |
| `npm run package` | Build an unsigned application directory for the current platform under `release/` |
| `npm run benchmark` | Measure the local index on generated TypeScript files |
| `npm run benchmark:search` | Measure search accuracy with tuned and held-out questions |
| `npm run benchmark:semantic` | Measure local vector indexing and retrieval for 100,000 synthetic files |
| `npm run benchmark:polyglot` | Exercise five languages, high fan-out, and an 800-file change |
| `npm run test:scale` | Build and exercise 100,000 generated modules through the Electron UI |

Run build-dependent checks sequentially. The build cleans `dist` and `dist-electron`. Electron checks require a real or virtual display and a functioning Chromium sandbox. Tests never need a developer's active Electron profile.

For platform requirements and release qualification, see the [release checks](release.md) and [distribution guide](distribution.md).
