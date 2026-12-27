# Trace a failure with Auri

Start in **Auri → Trace a failure**. Paste a stack trace, compiler diagnostic, test output or short description. If the Search panel already has a stack trace, choose **Use trace from Search** to copy it into the form. Select **Trace locally** to start. The browser supports the local pass. Git comparisons, model review and diagnosis require the desktop app.

For a failed [GitHub check](github.md), open its annotations and choose **Trace failure with Auri**. Yggdrasil checks the annotated path and line against the current index and carries those coordinates into Auri. The remote annotation message, patch and token stay out of the investigation. Add build output manually if useful. Confirm that the checkout matches the failing revision.

From **Flow → Recorded trace**, choose a captured span with a source location and select **Investigate span**. Yggdrasil looks for one matching indexed path, checks the line and reads it against the indexed file stamp. Auri displays the span status, elapsed time and estimated self time locally. Names, attributes, identifiers and remote paths stay in the viewer. Check the deployment revision independently. A high self time can also indicate unrecorded work or gaps in instrumentation.

A debugger handoff prefills local stack locations. Check the coordinates before choosing **Trace locally**. A mismatch between the checkout and the attached process can place a frame on an unrelated line.

## Read the evidence

**Ranked hypotheses** proposes up to three causes and a check that could rule each one out. Auri considers implementation files first, using tests when no implementation was found. Within that set, matched coordinates outrank inferred hits. Nearby edits, line patterns and static call relationships help order the candidates. A symbol match may be far from the failing line. Use **Inspect excerpt** to reveal the underlying source without selecting it for sharing.

For a mapped JavaScript or TypeScript lead, **Local value flow** can show inputs and uses connected to that line within four static steps. The sample includes up to four non-literal inputs and three uses. It stops at external operations and can include different callers. Check actual runtime values before drawing conclusions.

1. **Reported locations** shows which input lines map to indexed source. Ambiguous names, missing paths, incomplete search results and invalid line numbers stay unresolved. Open a citation to inspect the current code.
2. **Recent changes** highlights nearby added or modified lines when Git comparison is enabled. Auri compares current files with the most recent two available commits touching each file. The comparison can include local edits. It cannot establish which commit caused a failure. A file changed in the most recent index update can also appear here.
3. **How to verify** suggests a reproduction and points to a possible regression test. These checks are suggestions. The local trace runs no project code or shell commands from the pasted text.
4. **Static evidence** shows supporting imports, inferred calls, duplicate blocks or dependency cycles where available. **Steps and limits** lists searches, constraints and warnings. A search lead can still be useful when a frame has no local match.

**Stop** abandons pending results. A worker query already underway can finish. Editing the input or changing the Git option clears findings. A new primary index revision clears stale findings and excerpt approvals, preserving the input for a fresh run.

## Review before sharing

The log is processed locally. The trace does not add it to repository memory or attach it to a model request. On desktop, expand each candidate to inspect the exact source, then select only the excerpts you want to use. Auri proposes a generic question based on the failure category. Review or edit it before continuing.

- **Investigate with model** makes up to three read-only requests to your configured endpoint. **Review sharing scope** shows the question, instructions, approved paths, line ranges and excerpts. The first request includes the first selected excerpt and the catalog. Subsequent requests can include more approved excerpts. The desktop host rechecks the source against each selection. Verify the endpoint and remove secrets from the question and source before sending.
- **Build regression test** opens the local [regression builder](repair.md) in diagnosis with selected excerpts in read-only mode. Choose a named JS or TS export, supply arguments and an expected result, and review the generated assertion. **Test original locally** runs the probe in isolation. A model-assisted repair requires a separate action and edit permission. Verify the same test against the proposal and inspect the diff before saving.
- **Continue in diagnosis** transfers the question and selected excerpts as read-only evidence. This action alone sends no request. See [diagnosis](linked.md) and [reviewed repairs](repair.md).
- **Save report** writes the question, local summary, sampled static evidence, warnings and any model answer as plain text. Treat it as sensitive project material.

## Keep a checkpoint

On desktop, in a local checkout, expand **Investigation history** under either **Trace a failure** or **Investigate with Auri**. Nothing is saved automatically.

1. Run a local investigation. Add an optional follow-up note of up to 1,200 characters. Review the note preview and the locations, then select **Save investigation**. The preview masks common credential formats. Remove any remaining private information yourself.
2. Each checkout keeps up to 80 checkpoints in a separate table in the local SQLite index. They contain a category, time, relative paths, line numbers, file stamps and the optional note. Raw logs, model answers, source excerpts, requests and approvals are excluded. The database is unencrypted. A stamp tracks local file metadata and does not prove a Git revision.
3. Search by category, note or path. **Resume locally** starts a fresh search from unchanged locations. The app excludes changed or missing locations as seeds, although independent searches may rediscover those files. If all locations are stale, run a new investigation. Review each excerpt again before sharing.
4. **Add to repository memory** is available for a saved note with current locations. Confirm to save a separate copy for local semantic retrieval. History stays out of repository memory until you do this. **Remove investigation** deletes the checkpoint after confirmation. Remove any separate memory under **Investigate with Auri**. Ordinary SQLite deletion does not guarantee secure erasure from disk or backups.

## Limits

Auri considers up to eight unique locations from a 16,000-character input and ignores individual lines longer than 2,048 characters. Supported examples include Node and Java frames, Python tracebacks, TypeScript and Go diagnostics, Rust source pointers and GitHub Actions annotations. Python tracebacks start with the innermost frame. Mapping uses filename and suffix matches in the primary checkout. A matching path is not proof that a deployed binary or generated source matches that checkout.

Up to five distinct reported files receive priority in the evidence queue. The local pass combines semantic and literal search ranks, samples up to twelve candidate reads, expands up to three files through the static graph, and returns at most eight excerpts of up to 21 lines and 4,000 characters each. Recent Git comparisons cover up to two candidate files. Static links and test associations can be incomplete.

## Reproduce the retrieval checks

Run `npm run benchmark:incidents` for six mixed TypeScript and Python cases. For historical replay, point `YGGDRASIL_VUE` at a trusted local clone of [Vue core](https://github.com/vuejs/core) containing the eight fix commits and their parents from the run-up to v3.5.13.

```sh
YGGDRASIL_VUE=/path/to/vue-core npm run benchmark:incidents
```

The [benchmark](../src/test/incident-quality.test.ts) reads pre-fix Git blobs into a fresh in-memory index per case. It uses hand-written symptom descriptions based on resolved issues, without stack coordinates, and checks the expected path against the actual fix. The eight historical snapshots each contained 231 TypeScript source files under package source folders. Each returned source excerpt must include its cited line and exactly match the indexed text.

| Retrieval method | First result | Within eight results | Mean reciprocal rank at eight |
| --- | ---: | ---: | ---: |
| Literal search | 2/8 | 5/8 | 0.341 |
| Semantic search | 3/8 | 7/8 | 0.528 |
| Auri incident investigation | 3/8 | 7/8 | 0.526 |

All 64 incident excerpts matched the historical index in this development run. The missing case was the resolved async component hydration issue in Vue commit `da7ad5e`. The cases informed ranking changes during development. The small sample measures retrieval and excerpt fidelity only. It cannot establish independent accuracy, causal diagnosis or repair success.

### Held-out Python and TypeScript fixes

The same benchmark accepts separate local clones containing four other Vue fixes and seven [Flask](https://github.com/pallets/flask) fixes and their parents. The run used Vue v3.5.13 at clone depth 20 and Flask 3.1.0 at clone depth 350. The test file pins all eleven fixes and symptom descriptions.

```sh
YGGDRASIL_VUE_HOLDOUT=/path/to/vue-core \
YGGDRASIL_FLASK_HOLDOUT=/path/to/flask \
npm run benchmark:incidents
```

| Project | Fixed path in first eight excerpts | Fixed path in three hypotheses | First hypothesis on fixed path | Citation near a fix |
| --- | ---: | ---: | ---: | ---: |
| Vue | 4/4 | 3/4 | 2/4 | 0/4 |
| Flask | 6/7 | 4/7 | 3/7 | 1/7 |

All 88 excerpts matched their pre-fix sources. A citation counts as near a fix if a hypothesis points within three lines of an old-side changed range in that file. The low hit rate shows why a search result alone should never authorize an edit. Literal search and semantic search each found the fixed path within eight results in 10 of 11 cases, matching Auri overall. This small, hand-written sample uses symptom descriptions without reported coordinates. It measures retrieval and localization. It cannot establish that a diagnosis or patch is correct.

After building, run `node scripts/incident-smoke.mjs` in a graphical environment to exercise live evidence invalidation, Git changes, checkpoint resumption and local reproduction in an isolated checkout.
