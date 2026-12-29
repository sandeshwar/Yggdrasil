# Browser workspace

Run `npm run dev:renderer` and open the Vite application in a recent browser supporting module workers and directory inputs. The browser opens the bundled demo in memory. Open the workspace menu and select **Open folder** to read your own repository. Browsers may describe folder selection as an upload. Yggdrasil passes selected files directly to a local worker and does not send their contents to a server. Use a trusted build and origin because scripts in the page can access selected files.

## How it works

- The [browser adapter](../src/renderer/browser/index.ts) implements the same query interface as Electron. The demo uses the real contents of `demo-project/` bundled at build time.
- A dedicated worker builds an in-memory index with the shared [language plugins](languages.md), [framework discovery](frameworks.md), graph, architecture, impact and route logic. Browser search scans the current snapshot for literal case-insensitive matches. Source search needs at least three characters.
- Opening or refreshing builds a new worker. On success the old one is terminated. Cancelling an import or failing to index a new workspace leaves the previous snapshot available.
- Refreshing a local folder requires selecting the directory again. The page has no background filesystem access or persistent index. Reloading discards the current snapshot and returns to the demo.
- Git history and recent folders require desktop. The browser has no direct Git integration. Use desktop for larger workspaces, incremental indexing and persistent full-text search.

## Limits and exclusions

| Resource | Browser limit |
| --- | --- |
| Selected directory entries before filtering | 100,000 files |
| Candidate files after filename and size exclusions | 20,000 |
| Files after ignore rules, before decoding | 10,000 |
| Total candidate data after ignore rules, including read ignore files | 32 MiB |
| Individual file | 1 MiB |
| Extracted symbols and imports combined | 250,000 |
| Pending worker requests | 128 |
| Build timeout | 180 seconds |
| Query timeout | 30 seconds |

The picker filters common generated directories, dependency directories and sensitive filenames using [shared exclusions](../src/shared/exclusions.ts). Secrets embedded in ordinary source files can still be indexed. Nested `.gitignore` rules apply when those files are supplied by the browser. The browser matches the exact case of the selected paths because folder selection provides no Git or filesystem case settings. A missing dotfile cannot be interpreted. Unreadable ignore files stop the import. Binary data, non-UTF-8 text and unreadable source files are skipped. Folder selection cannot convey shell configuration, Git's global ignore rules or a compiler's view of the project.

If a project exceeds browser limits, open a smaller source directory or use the desktop application. Selecting a subtree can hide configuration and imports outside that subtree.
