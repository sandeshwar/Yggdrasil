# Continuous indexing

Open a checkout in the desktop app. **Watching** in the status bar covers the primary checkout and every open [linked repository](linked.md). Hover to see the combined directory count and the number of repositories. Click to pause all checkouts and click **Paused** to resume. A folder linked while paused is indexed once and stays paused. Resuming requests a full reconciliation, including edits made while paused. Pausing leaves a scan already in progress free to finish. Opening another checkout starts a new session with monitoring enabled.

After a save in the primary checkout, selected source, explorer entries, search results, dependency queries and the [overview](overview.md) refresh in place. Auri reviews a bounded sample of the most recent changes locally. Click **Auri → Since last index** to see evidence, open the source or investigate. Auri does not share code, execute a project test or write edits as a result of a filesystem notification.

When a linked checkout changes, **Systems** refreshes the current search, source preview, linked contracts and any requested file or route matches. Imported traces and service mappings stay in place. Auri refreshes the open linked preview and flags selected excerpts from a changed checkout for comparison. Existing drafts retain their original text. The primary checkout’s change review stays separate.

## Scope and recovery

- The desktop app watches discovered directories, including empty directories, without following symlinks. The demo, browser and CLI do not subscribe. Use the toolbar refresh after switching Git branches or if a change seems absent.
- Automatic indexing keeps Auri history, imported activity replays and session-only notebook steps. Review marks stay with the same commit comparison or working snapshot.
- A save does not stop an active agent feed. A manual refresh reloads the workspace and stops that feed. A source preview can be unavailable while an external edit is being indexed.
- Automatic indexing keeps [boundary rules](boundaries.md) and [refactoring plans](simulation.md) and recalculates their results against the updated index. **Refresh index** and **Open folder** start a new session and clear both. Export any rules or plans you want to keep first.
- Events are hints. Ordinary writes to indexed files use a short transaction. Adds, removals, unreadable paths, manifest changes and ignore rule changes trigger a full pass. That pass reuses unchanged facts but can queue queries until it finishes. Changes in ignored paths can also trigger a scan. No file becomes eligible from a notification alone.
- Notifications are coalesced for 450 ms, with a 2.5 second limit on continuous bursts. The fast path handles at most 256 distinct files and 8 MiB of source. Each published change list has the exact change count, a sample of up to 256 paths and up to 64 former importers of deleted files. A reported removal can mean the path is now excluded.
- Each checkout uses at most 16,000 directory watches. The operating system can impose a lower shared limit. **Partial watch** means the system could not watch all discovered directories. Periodic reconciliation runs after one minute in that case and after five minutes with normal monitoring. Network filesystems and operating system queues can delay or lose notifications.
- Failed transactions roll back. **Index error** means to check permissions and use **Refresh index**. If the worker is offline, reopen the folder. Unlink a folder to stop its monitor or close the workspace to stop them all. No file history is kept by the monitor.

## Reproduce the load test

Run `npm run benchmark:continuous -- 1000000` on a disposable host with at least one million free inodes and several gigabytes of temporary storage. The default run uses 10,000 files. The script generates short TypeScript modules, each with one exported constant and an import of the next module in a ring. It opens an actual SQLite index through the session worker, verifies an inbound and outbound link and a symbol lookup, edits a module, and checks the new symbol, changed import and reuse count. The script cleans up the temporary tree after the run.

One Linux x64 run with Node 24 on 1,000,000 files took 56.17 seconds to generate the fixture and 290.42 seconds to open the index. The edit took 718 ms through notification, reindexing and verification with 999,999 files reused. The benchmark process peaked at 444 MiB RSS, including the worker. The SQLite database was 793 MiB. This is one synthetic run during development. Results depend on file size, filesystem and graph density. It does not measure renderer latency, full-repository semantic analysis, or prolonged load. Run `npm run test:scale` separately for the desktop UI.
