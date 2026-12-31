# Reviewing changes and history

For proposed structural changes, open the [refactoring simulator](simulation.md). To monitor edits as agents report them, open [Live agents](live-agents.md).

Open a Git worktree in the desktop app and choose **Review**. Comparisons and history use local Git objects. The checkout stays on its current branch. The browser and the packaged demo do not provide a Git worktree.

Choose [Time machine](evolution.md) for historical structure, churn, ownership and coverage. The separate [GitHub tab](github.md) reads hosted pull requests and CI on demand. You can open a PR there without fetching its branch.

## Changes

For uncommitted work, choose [Staged or Unstaged](changes.md). For committed snapshots, choose **Commits**, enter **Base** and **Head** and choose **Compare**. The initial range shows the latest commit relative to its first parent. To inspect a feature branch, set Base to your local copy of the target branch, for example `origin/main`, and Head to the feature branch or `HEAD`. Branch tips must already be available locally. Git 2.31 or newer is recommended.

The comparison starts at the common ancestor of the two tips and ends at Head. This leaves unrelated commits on the target branch out of the review. The caption shows the resolved merge base and head IDs. The patch reader pins those IDs even if a branch moves. Choose Compare again to update them.

- [Review priorities and contract evidence](changes.md#follow-a-change) highlight candidate compatibility changes and likely gaps in test updates.
- The folder chart groups files by immediate parent and shows line additions and removals. Choose a folder to narrow the file list. Search both old and new paths or filter by status, likely tests and unreviewed files.
- Select a file for a unified patch. Renames, permission changes, binary files and unavailable source have distinct indicators. The analyzer compares definition names and written import occurrences, so a body-only edit can change behavior without changing the list of definitions.
- A patch line opens Source only when the current indexed file matches the committed head, allowing normalized CRLF line endings. **Ask Auri**, when enabled, opens the assistant for that matching source with the comparison range. Check the proposed context before sending anything to a provider.
- **Workspace impact** and likely direct tests come from the current index, which can differ from either revision. Refresh after switching branches. Suggested tests are based on naming, and reviewing changes runs no tests.
- **Mark reviewed** records progress in memory for this comparison. **Next unreviewed** follows the current filter. Refreshing or closing the workspace clears progress. **Export JSON** downloads a summary with IDs, paths, counts and reviewed paths. Source text is omitted. Treat file names and derived data as sensitive.

## Find affected files and tests

In the change overview, choose **Find affected files and tests**. Yggdrasil compares each changed declaration with the merge base and follows only the files that use it. A changed comment or a reformatted function affects nothing. The result lists broken imports, tests to run, users of the change, and files such as `package.json` whose effect cannot be followed through imports. That includes changed files in folders the index leaves out, such as `dist` or `vendor`, with a count per folder. Choose **Download summary** for Markdown that fits a pull request comment.

The links come from the files on disk, including uncommitted edits. If you compare a head that is not checked out, Yggdrasil asks you to check it out first. The command line has the same result under [`affected`](cli.md).

## Compare committed architecture

In the change overview, choose **Compare architecture**. For a large repository, set **Scope** to a workspace-relative folder such as `packages/runtime-core` first. Include any leading or trailing spaces in the folder name. Yggdrasil reads the two pinned Git trees, resolves imports using each tree’s own paths and manifests and compares directed links. A repeated import counts once per source, target and type-only status. Moving a line leaves the count unchanged. A rename can appear as removals and additions.

- Open **Local link changes** for the new or removed edge, source path and line. **Patch** opens the corresponding change when either endpoint is in the review list. A changed manifest can redirect imports of unchanged source.
- **Unchanged files that depend on changed paths** follows incoming imports from files whose contents or presence changed. Each side shows a shortest route in that revision. For an indirect route, the first hop and final changed path are shown. Choose a linked path to review its patch. **Likely tests only** uses filename conventions.
- A folder scope excludes outside callers, external manifests and destinations. Counts can differ from a whole-repository comparison. Unresolved imports include third-party packages. Dynamic behavior and unsupported syntax can hide connections.
- Each tree inventory must fit within 16 MiB. Comparing incomplete trees could report false additions or removals. The analysis prioritizes manifests and changed source, then other eligible source. It reads up to 512 paths, 256 KiB per version of a file, 4 MiB of paired source and 16,000 import occurrences. A skipped source is omitted on both sides. Display limits are 100 additions, 100 removals and 100 dependents, with likely tests first. **Partial comparison** indicates missing evidence or a clipped list.

## Review coverage gaps

Choose **Check test coverage** and import [Cobertura XML](evolution.md#import-a-coverage-report) from a trusted job on the exact head commit. Include the full Git object ID in the root element’s optional `commit` attribute, or enter the full ID from the CI job in **CI commit** before selecting the file. Mismatched, shortened or conflicting IDs prevent import. Matching metadata identifies the declared commit. It does not authenticate the report or prove how the job ran.

The overview ranks changed text files by missed lines across the whole file. A missing report is shown separately. Open a patch to count hits, zero hits and unreported lines among its displayed additions. The first 30 missed additions have shortcuts to the corresponding rows even when no workspace copy matches. Context and removed lines do not count. The report stays in this comparison’s memory and clears on recompare. No report or PR description is attached to Auri automatically.

## Timeline

Pick a local Head and a window of up to 100 commits, then choose **Load history**. Bars show added and removed lines from oldest to newest. Use the slider, previous or next buttons, or select a bar. The selected change shows paths and line counts. If a rename crosses an exclusion, Timeline shows only the eligible endpoint as added or deleted and omits its line counts. In Review, open that path for a one-sided patch and its counts. When a regular file becomes a submodule or symlink, Timeline records a deletion with no line counts. The reverse transition appears as an addition with no line counts. File history marks deleted snapshots and compares them against the current file using an empty starting version. The cumulative view ranks the ten most frequently changed paths and ten most frequent recorded author names through the selection. Counts group by exact names and paths, so renames and aliases can split the results. Commit counts do not measure an individual's productivity.

**Compare revision** opens the selected commit against its first parent. **Compare to latest shown** summarizes changes after the selected revision. Choose a file to view its local history if the path still exists in the current index. The timeline follows the first parent and counts merges once. Root snapshots and shallow boundaries are omitted to avoid attributing an entire codebase to one commit. A window can contain fewer changes than requested when commits have no eligible files.

## Command line

After building the main process, run these from the application checkout with a local worktree path.

```sh
node scripts/yggdrasil.mjs /path/to/project review
node scripts/yggdrasil.mjs /path/to/project review origin/main HEAD
node scripts/yggdrasil.mjs /path/to/project review origin/main HEAD src/app.ts
node scripts/yggdrasil.mjs /path/to/project review-architecture origin/main HEAD src
node scripts/yggdrasil.mjs /path/to/project timeline HEAD 20
```

A review with a path includes source rows. Avoid writing this output to public logs.

## Boundaries

- The **Commits** view compares committed snapshots. See [working changes](changes.md) for staged and unstaged review. No remote fetch, checkout, repository hook, external diff or text conversion is requested. Use simple branch and tag names, commit IDs or an ancestor such as `HEAD~2`. A missing or ambiguous merge base prevents comparison.
- Changes are confined to the selected folder. Git reports tracked historical files even when the current workspace ignores or no longer contains them. Built-in exclusions and unsupported path names, including names with invalid UTF-8 bytes, are skipped. Other changes remain available. Committed architecture comparisons flag incomplete inventories when path names are unsupported. Git submodules are omitted. Only regular file revisions are eligible for a patch. Rename detection uses a 60 percent similarity threshold and limits exhaustive matching to 200 candidates.
- Each Git subprocess has a four-second timeout. The combined Git budget is 14 seconds per request. Git listings can use up to 16 MiB. A comparison shows up to 1,000 eligible files and marks incomplete lists as partial. Timeline retries large histories with fewer commits.
- Committed and staged reviews determine binary status and line counts from the selected Git blobs. A NUL byte indicates binary content. Local `diff` attributes cannot override that check. Summary reads use up to 16 MiB of batched objects. Open a file marked **On open** to request deferred counts. Inline patches read local UTF-8 blobs up to 1 MiB and show up to 1,500 rows and 4,096 characters per row. Large edits may be refused. Summary and inline counts can disagree, especially on line endings.
- Definition and import evidence is capped at 60 changes. Workspace evidence considers up to 500 direct importers and displays up to 12 likely tests. These are review aids. They cannot prove runtime behavior, API compatibility or test coverage.
