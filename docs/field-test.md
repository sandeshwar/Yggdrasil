# Real repository checks

Yggdrasil was tested locally on Linux x64. The desktop test operated the built Electron workbench through Playwright. It supplied directories to the native picker and kept the profile in a temporary directory. Django was a resolver test over tracked Python source, separate from the desktop workflows. No dependencies from the three checkouts were installed and no project code was run.

## Reproduce

Use clean checkouts outside Yggdrasil. Vue's 20-commit shallow history is intentional. The test verifies the commits before analysis and checks a known history boundary.

```sh
git clone --depth=20 --single-branch --branch v3.5.13 https://github.com/vuejs/core.git ../vue-core
git clone --depth=1 --single-branch --branch 3.1.0 https://github.com/pallets/flask.git ../flask
git clone --depth=1 --single-branch --branch 5.1.4 https://github.com/django/django.git ../django
npm ci
npm run electron:install
npm run check
node scripts/oss-smoke.mjs ../vue-core ../flask ../django
```

Run from a graphical session that supports Electron's sandbox. Set `YGGDRASIL_EXECUTABLE` to a [test-driver package](release.md) for Playwright runs against the packaged app. Set `YGGDRASIL_SCREENSHOTS` to a private directory for the source, change brief, Auri, timeline, review and flow captures. The script prints the brief and timing information. The normal unit and integration suites work without these checkouts.

| Checkout | Pinned commit | Scope |
| --- | --- | --- |
| [Vue core 3.5.13](https://github.com/vuejs/core/tree/6eb29d345aa73746207f80c89ee8b37ff7b949c9) | `6eb29d34` | Desktop navigation, maps, stack traces, impact, exports, static calls, Auri checks, visual review and package history |
| [Flask 3.1.0](https://github.com/pallets/flask/tree/ab8149664182b662453a563161aa89013c806dc9) | `ab814966` | Desktop navigation, Python import targets and static calls |
| [Django 5.1.4](https://github.com/django/django/tree/2d4add11fd57b05f7ea48e8b3e89e743c9871aa3) | `2d4add11` | Analyzer and resolver across 2,788 tracked Python files |

## Findings

The baseline was Yggdrasil `1e62ddb`. The script checks current behavior. Baseline comparisons, visual inspections and the Flask AST cross-check were separate measurements.

### Maintaining a package

- Opening Vue's `packages/reactivity` by itself lost Git history. The workbench now resolves revisions and comparisons relative to the opened package. A shallow boundary that previously appeared to attribute a CSS change to `src/ref.ts` is now a labeled snapshot. Its comparison against the checkout shows zero additions and zero deletions.
- Vue indexed 698 files, 5,271 symbols and 1,855 resolved import occurrences. Starting from `packages/reactivity/src/ref.ts`, 439 other files were reachable, including nine direct links and 188 likely tests. Excluding explicit type-only links left 418 files and seven direct links. The shortest path from `packages/vue/src/index.ts` grew from three to four links. Neither count predicts runtime breakage.
- In the 80-node workspace view, 30 labels originally clipped in 2D. No 2D label clipped in the retest at the same window size. The 3D view still suppresses overlapping labels at low zoom. Find on map can locate, select and center a hidden node. Larger graphs require narrowing the scope or drilling down in Architecture.

### Developing and diagnosing

- Five Vue import rows previously read `index.ts`. The Inspector now displays their module names and lines. Exact symbol spelling distinguishes `ref` at line 55 from `Ref` at line 26. Identically named test helpers and benchmarks rank below implementation candidates.
- A stack with two valid frames and a nonexistent `/packages/foo/src/ref.ts` previously returned three matches. Only the two matching frames now open. The first contains spaces in its checkout path. Missing or ambiguous paths stay unresolved.
- Flask indexed 240 files. An independent comparison against Python's AST matched all 1,577 function and class name locations and 677 distinct import statement lines across 83 indexed Python files. Resolved occurrences increased from 315 to 318. The import at `tests/test_json.py:10` now opens `src/flask/json/__init__.py` directly.
- Across Django, unresolved relative or `django.*` imports fell from 88 to one, the deliberate broken import at `tests/sphinx/testdata/package/import_error.py:1`. False self-links fell from four to zero. Distinct resolved file pairs increased from 8,055 to 8,374. These checks measure file links. They cannot verify Python attribute resolution or interpreter behavior.

### Exploring calls with Auri

- The packaged application followed Vue’s `ref` implementation to `createRef` from a resolved stack frame. Invoking **Ask Auri** in Flow pinned `packages/reactivity/src/ref.ts`. Its local checks showed 9 direct and 439 total dependents, matching the Impact view with type-only links included. A local feature search for `Where does createRef work?` returned the corresponding source preview in `ref.ts`. The first-parent timeline and revision comparison both opened in the shallow Vue checkout.
- The static call view for Flask’s `src/flask/cli.py:941` included `show_server_banner`. Neither project was executed or shared with a model.
- The separate `scripts/exploration-smoke.mjs` exercise uses two synthetic commits and a loopback Chat Completions server. It tests preview, opt-in cross-file sharing, draft persistence, citation navigation, suggested local searches, follow-up context, edit refusal, confirmation, undo and replaying the resulting four events. It also checks 2D and 3D lenses, resolving a discussion and navigating from an imported failure to Auri. It cannot measure model accuracy or the quality of a suggested change.

### Reviewing a change

The change brief lists files to review, direct and indirect counts, likely tests, the largest folder groups and index scope. It can be shared as plain text without source excerpts or the absolute checkout path. Folder names do not identify team ownership. A test name does not prove coverage. No tests from the opened project run automatically.

## Scale and upgrade checks

A separate `node scripts/desktop-scale.mjs` run on Linux x64 with Electron 45.8.2 covered 100,000 generated TypeScript modules. The packaged app took 33.36 seconds to reach the first map. Switching to the top-level architecture took 365 ms. Drilling into one area took 303 ms and switching the resulting 80-node view to 3D took 638 ms. A symbol search through source navigation took 1.31 seconds. Opening Auri at the cursor through local checks took 417 ms. Investigating the generated function name through the matching preview button took 882 ms. Following the static flow to a linked function and displaying the knowledge graph took another 753 ms. These analyses use bounded results for one selected location. Refresh after editing one file took 4.30 seconds, reused 99,999 files and replaced the old search hit. These are single runs including UI automation. Real repositories have different file sizes, languages and graph density.

The index schema changed from version 2 to version 3 to retain Python member names and explicit type-only links. Opening a version 2 Flask cache reindexed all 240 files once and increased the resolved import count from 315 to 318. The next open reused all 240 files. The original checkout stayed clean.

## Rollout limits

Before an organizational rollout, qualify signed builds on the supported operating systems, audit handling of local source and index data, and compare results against ground truth on representative internal repositories. Include build-generated sources, mixed languages, dynamic imports, very high fan-out and renames. The current Git view follows the selected path only. Map limits and search budgets are documented in [the index notes](index.md).

## Auri diagnosis on Vue 3.5.13

Run `node scripts/diagnosis-vue.mjs ../vue-core` after building, using the clean Vue checkout above. This optional check indexes two sibling package directories as separate workspaces and runs a single selected TypeScript module in the isolated verifier.

Searching for `hasChanged` found the import in `packages/reactivity/src/ref.ts` at line 7 and the definition in `packages/shared/src/general.ts` at line 143. The search reported 11 package links and marked the results partial. The manifest entry `packages/shared/index.js` is a CommonJS wrapper for built files. Follow the definition lead for the implementation. A package link alone cannot identify the code running in a deployed app.

For a reproducible regression check, the script substitutes a pipe for the comma delimiter in Vue’s `makeMap` function in memory. The first membership assertion failed on that seeded fault. All three assertions passed against the original Vue module. The checkout stayed clean. This exercise tests the verifier with real source and a controlled change. It does not identify a Vue defect or evaluate a model.

## Additional investigation checks

- Reconstructed file inventories matched Git across 56 historical snapshots, covering 19 in Vue, four in Flask and 33 in Yggdrasil. A depth-one Django checkout showed 6,696 regular files at its shallow boundary. These were comparisons against the tracked tree, independent of the source index and any coverage report.
- A Vue value trace reached the analysis limits of 18 files and 2,400 values. The UI reports a partial analysis. Narrow the entry point for more detail.
- An unauthenticated read of public GitHub data returned 25 closed Vue PRs and two changed files and three CI entries for PR #16868. [GitHub integration limits](github.md) explain why these checks cannot determine merge eligibility.
- The Linux vector benchmark over 100,000 synthetic paths with recurring terms built the in-memory index in about 1.6 seconds and ran one search in 74 ms. [Benchmark scope and reproduction](intelligence.md) describe the exclusions. This does not measure end-to-end repository indexing.

### Search relevance

After building, run `node scripts/semantic-oss.mjs ../vue-core ../flask ../django` with the pinned sources above. The script creates disposable indexes in memory. It reports the position of one preselected implementation file for each question, both across the checkout and within that file's parent directory. Other results can also answer the question.

| Checkout | Question | Target | Whole checkout | Within folder |
| --- | --- | --- | ---: | ---: |
| Vue | reactive effect scheduler | `packages/runtime-core/src/scheduler.ts` | 5 | 1 |
| Vue | convert template to render function | `packages/compiler-core/src/compile.ts` | Outside top 32 | 6 |
| Vue | track reactive references | `packages/reactivity/src/ref.ts` | 23 | 8 |
| Flask | signed session cookies | `src/flask/sessions.py` | 2 | 1 |
| Flask | map request to route | `src/flask/app.py` | 9 | 3 |
| Flask | render an HTML template | `src/flask/templating.py` | 1 | 1 |
| Django | password reset email | `django/contrib/auth/forms.py` | 4 | 1 |
| Django | hash user credentials | `django/contrib/auth/hashers.py` | 13 | 4 |
| Django | upload a file | `django/core/files/uploadhandler.py` | 7 | 1 |

In this small sample, matching identifiers in stylesheets, templates, tests or unrelated modules sometimes ranked above the target. If you know the subsystem, try a scoped question such as `in:django/core/files upload a file`. The scoped trial assumes prior knowledge of the folder. These nine examples cannot establish relevance for unseen issues or languages.

## Systems, simulation and live workflows

A local scan of Flask 3.1.0 under `examples/tutorial` found 47 locations across 11 eligible files and 34 candidate links. These are static matches. A route inferred from a decorator or Blueprint does not establish that a request reached the handler.

A Linux x64 desktop run on Electron 45.8.2 with 100,000 generated TypeScript modules opened the map in 46.30 seconds while other package checks were running. Removing one simulated import split the single cyclic group in 2.27 seconds. The impact traversal included all 100,000 paths. A real one-file edit took 5.55 seconds to refresh through the changed source line, reusing 99,999 indexed files. Run `node scripts/desktop-scale.mjs` on the compiled app to repeat this test. Timings depend on storage, hardware and concurrent workload.

The separate simulator benchmark closed a cycle over 100,000 synthetic paths and 199,997 original links, identified 101 projected boundary violations, and returned a sample of 200 import findings in 6.73 seconds during a concurrent build. The benchmark uses in-memory paths and edges. It excludes parsing, file IO and drawing.

The [release checks](release.md) also exercised a disposable Node debugger, a loopback provider that proposed a wrong fix and a correct fix, two offline Docker runs, a linked HTTP client and server, and two token-authenticated agent senders reporting edits to the same file. These tests establish behavior under controlled conditions. Real model quality and real organization policies require separate evaluation.
