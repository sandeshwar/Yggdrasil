# Release checks

Run checks on clean, supported hosts using the Node version specified in the README. Keep build commands sequential because the build cleans its output directories. Electron checks require a working Chromium sandbox. On Linux set `YGGDRASIL_HEADLESS=1` to use Chromium’s virtual display for scripted Electron checks. On other hosts use a graphical session.

## Verify locally

1. Install the lockfile with `npm ci`, then `npm run electron:install`. Run `npm audit --omit=dev` and review advisories for build tools separately.
2. Run `npm run check` for type checking, unit tests, production builds and process-level checks.
3. Run the browser, desktop, exploration, diagnosis and intelligence walkthroughs under `scripts/*-smoke.mjs` on that build. The [CI workflow](../.github/workflows/check.yml) lists exact commands and platforms.
4. Run `node scripts/control-smoke.mjs`, `node scripts/debugger-smoke.mjs` and `node scripts/repair-smoke.mjs`. These use a disposable checkout, local HTTP fixtures and a local Node inspector. The repair test skips project containers unless `YGGDRASIL_TEST_IMAGE` names a trusted installed Linux image with Node 24 and no declared volumes. See [Docker requirements](repair.md). Only the disposable project runs in the containers.
5. Run `node scripts/continuous-smoke.mjs` and `node scripts/fleet-smoke.mjs`. These verify directory notifications, pause and recovery, broken callers, file ownership, saved checkout confirmation and navigation from recorded spans.
6. Run `npm run test:connected` in a graphical session. It rebuilds the app and uses temporary folders and a loopback trace receiver. Check the [Auri incident benchmark](incident.md) separately.
7. Run `node scripts/benchmark-simulator.mjs` for a synthetic graph test. Run `node scripts/desktop-scale.mjs` for an end-to-end desktop check on 100,000 generated files. Inspect timing, memory and responsiveness on representative hardware. For a separate [disk and indexing benchmark](continuous.md), run `node scripts/benchmark-continuous.mjs 1000000` on a host with sufficient disk space and free inodes.

## Verify the actual package

Run `node scripts/package.mjs` after building, or use `npm run package` to rebuild and package. Inspect packaging and attribution output. Then run `npm run test:package` from a graphical session. The smoke test checks the binary flags, starts it with an isolated user profile and confirms that the bundled demo reaches the SQLite index.

The default package disables and reads back three Electron fuses. The executable cannot be switched into Node mode using ELECTRON_RUN_AS_NODE, load Node options through NODE_OPTIONS, or accept main-process Node inspector arguments. These settings leave intentional [attachment to a separate local Node process](debugger.md) available. The development runtime remains unchanged.

For Playwright checks that must attach to a packaged main process, build a separate test package with `node scripts/package.mjs --test-driver`. It lives under `release/qa` and retains Node inspector access. Set `YGGDRASIL_EXECUTABLE` to that executable when running the interactive walkthroughs. Never distribute this QA copy. Clear the variable for tests of the development runtime.

For staging and verifying signed archives, checking for updates from a local manifest and authorizing a rollback, follow [the distribution guide](distribution.md).

## Deployment responsibility

The output is a host-native application folder. Verify final archives with checksums from a trusted source. Protect the unpacked application, private index, logs and exported reports. Anyone with write access to application resources can change executable code. The fuses alone provide no integrity guarantee for those files. Signing, macOS notarization, managed installation, authenticated updates and rollback require a release owner and trusted credentials. Ad hoc macOS signing for local launches does not establish publisher identity.

Before organization-wide deployment, test the final signed artifacts on each target architecture, review security and data retention with the organization, exercise real private repository access and provider policies, and evaluate accessibility, model accuracy and sustained load on representative checkouts. Restrict local agent and debugger access to trusted processes. Never expose an inspector or activity listener through a public tunnel.

## Exercise a long session

From a completed build, run `node scripts/endurance.mjs 60` to rehearse the test or `node scripts/endurance.mjs 86400` for a full day. This runs a disposable index of 2,001 TypeScript files. Each cycle writes five versions, waits for the automatic refresh and issues eight searches for the newest symbol. It reopens the worker every twenty cycles and checks full reuse. Review peak memory, rolling latency and any failed cycles. A short rehearsal gives no evidence of day-long stability.

Run the [team service benchmark](hub.md) with representative projects. Check service CPU, disk usage, concurrent publishers and a deployment behind your TLS proxy separately. The local measurement includes no WAN latency. Use [support diagnostics](profile.md) for aggregate timing and runtime details.
