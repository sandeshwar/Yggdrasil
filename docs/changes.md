# Review changes before committing

Open a local Git worktree in the desktop app and choose **Review → Changes**. The review is read-only. Use Git or your editor to stage files and resolve conflicts.

| View | Before | After |
| --- | --- | --- |
| [Commits](review.md) | Common ancestor of the selected revisions | Head revision |
| Staged | Last commit, or an empty tree before the first commit | Git index |
| Unstaged | Git index | Files saved on disk and readable through Yggdrasil’s source index |

A partially staged file appears in both local views with different patches. **Unstaged** also includes eligible untracked files. Select **Change type → Untracked** to isolate them. Choose a relative folder such as `packages/orders` to narrow the scan and select **Reload changes**. Leading and trailing spaces are part of the folder name. Leave the field empty to scan the entire workspace.

Reload after staging, unstaging or committing, since Git metadata changes can leave the source index untouched. **Reload changes** keeps your selection, filters and reviewed files when the snapshot is unchanged. Restaging different content starts a new review. Source index updates automatically refresh an open comparison.

## Follow a change

1. Start with **Review first**. It lists up to five files with the most review signals. Reasons include deletions, renames, changes to permissions, schemas or package manifests, at least 200 changed lines and at least three direct importers. Ties favor files with more direct importers in the current checkout, capped at 25. These are transparent prioritization rules. Treat each signal as a prompt for review.
2. Select a file to see **Contract changes** when available. These include explicit JavaScript and TypeScript exports, declared function parameter and return types, static HTTP routes, table and column definitions and message topics. Changing an export to or from an explicit type-only export is flagged, including individual names in a mixed export list. Follow a new line to the matching source. Check whether a removed API moved to another file. Dynamic behavior, external consumers, inferred types and wildcard re-exports may be absent.
3. Use **Workspace impact** to follow current importers. Test filenames and directly importing test files suggest what to inspect. A warning appears when the list contains non-test changes without an added or updated test file. No tests run and no coverage is inferred.
4. **Ask Auri** opens a matching local source at the first added line, falling back to the start of the file. The action does not send a patch or call a provider. Staged code that differs from the current source has no direct line links or Auri action.
5. **Mark reviewed** tracks review progress for the current comparison in memory. **Export JSON** downloads the file list and counts without source rows. File paths and derived data can be sensitive.

## Scope and limits

- Reads stay inside the selected checkout. Git supplies staged object IDs and file metadata. Unstaged text comes from the same size-limited, stamp-checked reader used for source navigation. Reopening a patch checks its identity again. Reload if the selection changed.
- Git worktree diffs can invoke clean filters, so Yggdrasil compares saved text locally. It tolerates conventional CRLF and UTF-8 BOM normalization. Custom filters, working-tree encodings and file mode settings can produce differences from your Git client. Only POSIX executable changes are considered for unstaged permissions.
- Local renames appear as separate removed and added paths. Conflicts are counted separately and omitted. Sparse and assume-unchanged entries, symlinks, submodules, excluded paths and unreadable files can reduce coverage. Tracked staged blobs can be available even if the current source is excluded by local ignore rules. Untracked paths require both Git and Yggdrasil eligibility.
- Each Git process has a four-second timeout. Listings that exceed the 16 MiB buffer are streamed to verify the full staging inventory, including conflicts. If verification fails, reload the comparison in a smaller folder. Individual source files are limited to 1 MiB.
- Each desktop review lists up to 1,000 files. A partial scan covers only the files read so far. Select a narrower folder to check the remaining paths. The unstaged scan stops after about 64 MiB of indexed text or 3.5 seconds between records. It estimates line totals for the first 20 changed files within the budget. Open remaining files for individual counts. Partial scans and unavailable counts are flagged.
- Inline patches use the [committed review limits](review.md#boundaries). Static contract analysis considers up to 524,288 characters and 512 entries per side and returns at most 60 changes. Incomplete extraction suppresses contract comparisons to avoid misleading removals.
