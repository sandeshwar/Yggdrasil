# Investigate across repositories

In the desktop app, open a local workspace and choose **Architecture → Systems → Repositories** or **Diagnose a bug** in Auri. Link up to three additional folders with the native folder picker. Choose separate checkouts. A parent directory, a nested repository, and a symlink to an already linked checkout all count as overlaps.

To compare package versions and search across a larger set of independently indexed snapshots, use the [package catalog](catalog.md).

## Browse or search linked folders

Choose **Link repository** in Systems, then select **Repositories**. Choose a repository on the left to browse its folders. Directory pages include up to 100 entries. Use the arrows to move between pages or return to the parent folder.

Search all open repositories at once by symbol, filename or literal source text. Text searches require at least three characters. Results are grouped by repository and capped at 80 per checkout. Narrow the query or use the repository filter when names overlap. Select a result to inspect its source. In the main workspace, choose **Open source** or **Ask Auri**. Linked sources support paging and **Inspect with Auri** when the primary workspace has an indexed entry file. Auri opens a read-only diagnosis preview. Review any selected excerpts before sending a model request.

**Save linked folders** stores an optional list of absolute folder paths in the application profile for this main workspace. The native confirmation shows every path. The list survives unlinking, workspace changes and app restarts. **Forget saved links** removes the saved list and leaves currently open folders alone.

When the primary folder has no linked repositories, **Reopen saved links** asks you to review each path again. Reopening builds each linked index in memory and publishes all links together. Missing folders, redirected paths, overlaps and inaccessible checkouts can prevent the whole list from reopening. Link the desired folders manually and choose **Replace saved links** if their paths have changed. Never reopen untrusted paths. A path could now contain different files.

Use [Requests](requests.md) to follow recorded calls between checkouts.

## Follow an import into another project

Suppose checkout fails in the storefront and the billing team owns the library that calculates the balance.

1. Open the storefront as the main workspace (`r0`). Link the billing checkout (`r1`). The aliases distinguish repositories even when their folder names match.
2. Search for a distinctive identifier like `chargeBalance`. Auri searches every linked index and groups matches, related files and tests by repository. This step runs locally.
3. If the billing checkout declares `"name": "@org/ledger"` in its root `package.json`, Auri can also find an import such as `import { settle } from '@org/ledger'` in the storefront. Inspect the cited import line and the linked entry file before assuming that this checkout supplies the deployed implementation.
4. Preview the relevant source lines. Check the selected excerpts and bug report for sensitive data before using a model. Linking a folder, searching, and previewing source do not send any data to a model.

## Reading the evidence

Search works across indexed languages. Cross-repository import links currently use JavaScript and TypeScript imports and a unique package name. Duplicate names suppress the link. A subpath import like `@org/ledger/types` identifies the repository without assuming that it uses the main entry point. Local imports resolved within a checkout stay local.

Auri checks indexed root manifests up to 128 KiB and 500 lines. It looks for indexed files named in `source`, simple root `exports`, `module` and `main`, then common JavaScript and TypeScript index files. Treat entry paths as candidates. Package versions, nested monorepo manifests, custom loaders, conditional resolution and dependency installation can change what runs.

Search is bounded. For each package containing matches, Auri also checks up to ten files from a literal package-name search in each other checkout. It reports up to 64 cross-repository import sites. A missing link does not rule out a dependency.

## Lifetime and refresh

Each additional checkout uses a separate worker and defaults to an in-memory index. See [Reuse indexes on disk](#reuse-indexes-on-disk) for the opt-in cache. Unlinking closes its worker. Opening a different workspace or closing the window drops the linked set. A new link receives a fresh alias so an old excerpt cannot silently point to a different checkout.

[Automatic indexing](continuous.md) follows edits in all open checkouts. **Watching** in the status bar pauses or resumes them together. Search results, source previews, package entry points and file counts update as each worker finishes. Auri preserves any excerpts already selected for diagnosis. Use **Compare current lines** to check a selection against the new source.

For recovery, use **Refresh index**. This rebuilds additional indexes one at a time, retaining their aliases. If a refresh fails, the previous index may still show old results. Cancelling during linked refresh stops the current linked scan and skips the remaining ones. The primary index and any completed linked scans stay active. Open **Scan warnings** to check for incomplete refreshes. Source previews check the indexed version and reject files that have changed or disappeared. Retry the refresh or unlink the unavailable folder and select it again.

## Reuse indexes on disk

After saving the folder list and unlinking the current set, choose **Reopen with disk cache**. Review the native prompt. Each saved checkout gets a separate SQLite database in a private folder under this workspace's application profile. Reopening checks file stamps, reconciles changes and removals, then displays the number of reused files. The default **Reopen** action continues to build memory-only indexes.

Cached databases contain paths, symbols, import records and searchable data derived from source. Treat them as sensitive and unencrypted. Each primary workspace can keep up to 12 linked databases, with up to three linked at once. **Forget saved links** removes the saved path list. It does not remove the indexes. Unlink cached repositories and use **Clear linked indexes** to delete the linked databases for this workspace, including their SQLite sidecars. The main index and source files remain untouched.

## Follow cross-checkout impact

In **Repositories**, select a file and choose **Impact across repositories**. Yggdrasil follows reverse dependencies within the selected checkout. When that traversal reaches a package entry point, the app checks other indexes for unresolved literal JavaScript or TypeScript imports of its exact root package name. The walk continues across further matching package entry points. Duplicate names, built-in modules, subpath imports and unindexed entries do not create inferred links.

Select a row to inspect the import line. **Likely tests** narrows the list by filename. The original selection stays available through **Back to original file**. Each local traversal visits up to 256 importing files and examines at most 4,000 import records. Results retain one explanation per affected file and at most 256 files per checkout. Partial results can miss paths. Check package versions and runtime configuration separately.
