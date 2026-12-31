# Desktop workspace index

The Electron worker owns a synchronous `WorkspaceIndex` and one SQLite connection per workspace. The [CLI](cli.md) uses the same index. SQLite, filesystem traversal and parser execution stay outside the renderer. The browser adapter has separate storage and limits.

## Refresh and recovery

1. Canonicalize the workspace root and verify cache ownership against its stored path. Use a private application cache on local disk. The schema uses SQLite WAL, FTS5 trigram tokenization and contentless deletes.
2. Start a write transaction. Walk the tree with nested `.gitignore` rules and compare each file's inode, size, change time and modification time with the previous scan. Reuse matching facts. Refresh always checks directory entries and metadata, so an unchanged workspace still takes time proportional to the number of entries.
3. Read and analyze changed files. Index their paths, definitions, import sites and searchable text. Remove facts for files that disappeared or became excluded. A failed language extraction leaves text searchable, contributes a warning for that scan and forces reanalysis on the next refresh.
4. Resolve imports against the indexed path set and supported manifests. Revisit all import sites when paths or manifests change. Otherwise relink the changed sources. External and unresolved specifiers remain visible in file details. Framework detection reuses the prior result when topology and relevant manifests are unchanged. Validate manifest reads against their indexed versions. A concurrent change forces another attempt on the next refresh.
5. Commit the summary together with the data. Reconciliation preserves the index generation when file facts, skipped counts and warnings stay unchanged. A new generation from another writer invalidates the local search and Overview caches on the next refresh. Cancellation, SQLite errors and uncaught failures roll back the refresh. Checkpoints between files and dependency rows let a shared cancellation flag stop the worker. One parser call or database operation can delay cancellation.

Bump `LANGUAGE_VERSION` when changing extraction, framework detection or resolution rules. A mismatch invalidates all derived facts at the next refresh. The rebuilt index advances its generation even when the clock stalls. A worker that observes another writer’s changes rejects stale queries until refresh. Note updates and their readback share one transaction. Change the schema version in `src/main/core/schema.ts` when the layout changes. The schema is disposable and rebuilt on a version mismatch. A database error should prompt checking permissions and disk capacity first. For an unrecoverable cache, stop all processes using it and move the affected database and any `-wal` and `-shm` sidecars together to a private backup directory. The next open rebuilds the index. Leave the workspace untouched.

## Files and privacy

- The scanner accepts regular, valid UTF-8 files up to 1 MiB. It skips symbolic links, NUL-containing files, selected local configuration, common generated folders, vendor trees and known binary extensions. See `src/shared/exclusions.ts` for the list. The desktop and CLI check Git’s `core.ignorecase` setting when they encounter an ignore file. If no setting is available they check whether the filesystem treats two spellings of that filename as the same file. Unreadable ignore files exclude the affected subtree. The skipped counter counts a pruned directory once.
- The scanner checks canonical paths, opens bounded file descriptors and verifies file metadata before and after reading. Linux also checks the open descriptor's target via `/proc/self/fd`. Source windows require an indexed file with a matching stamp. Refresh after an edit. A concurrent edit can cause a file to be skipped, and a filesystem preserving all four metadata fields can hide a change.
- The cache stores identifiers, paths, specifiers, searchable trigram positions and vectors of short passages for semantic search. Treat this data as sensitive even though the FTS tables omit a raw text column. It is unencrypted and can reveal source content. Ignore defaults do not guarantee secret detection. Protect the cache and CLI output as carefully as the source tree.

## Query costs

| Query | Strategy and trade-offs |
| --- | --- |
| File tree | Indexed parent paths, folders first, paged children. |
| Search | Literal trigram queries for three or more characters. Short filename and symbol fragments use a linear scan. Text search requires three characters, streams matching files and verifies lines against current disk versions. |
| Details | Up to 500 symbols, import sites and direct dependents each. A dependent with multiple import sites is shown once with its first matching line. |
| File graph | Bounded breadth-first expansion follows incoming and outgoing edges. Overview favors files with the most resolved import sites. A second query obtains directed edges among selected file paths. |
| Architecture | Collapse paths at immediate children of the requested directory. Each link counts resolved imports across these groups. Imports within a group appear at a deeper level. Imports outside the requested subtree are excluded. Rank groups by incident import count, then file count and path. |
| Impact and trace | Traverse indexed adjacency lists using separate visit and edge budgets. Check `truncated` before interpreting a negative result. |

Both graph views return at most the requested number of nodes and four times that many links. The desktop architecture query groups paths and links in SQLite before ranking them in the worker. Very flat repositories can still require memory proportional to the number of immediate children and distinct links. The index never sends a whole-repository source dump to the renderer.

## Reproduce the benchmark

```sh
npm run benchmark -- 100000 50
```

This creates a temporary fixture with 100 TypeScript files per service directory. Each file defines an interface and function, then imports the next file in a ring. The benchmark checks counts, result contents, reuse across process-local reopen and reanalysis after one edit. The two arguments control file count and repetitions per lookup. It removes the temporary fixture on completion.

### One measured run

On Linux x64 with Node 24.22.3, 100,000 generated TypeScript files produced 200,000 symbols, 100,000 resolved imports and a 242.7 MiB SQLite cache after closing the first connection. The Node process peaked at 343.55 MiB RSS. Fixture generation took 17.80 seconds separately.

| Operation | Elapsed |
| --- | ---: |
| Build a new index | 31.29 s |
| Reopen, walk and validate 100,000 unchanged files | 1.36 s |
| Edit one file, refresh and confirm its symbol | 1.31 s |
| Overview of 80 files | 161.32 ms |
| Architecture of 1,000 folders, capped at 80 nodes | 133.49 ms |
| Architecture of one service's 100 files, capped at 80 nodes | 1.70 ms |

| Warm query, 50 repetitions each | Median | 95th percentile |
| --- | ---: | ---: |
| Full file path | 1.20 ms | 1.86 ms |
| Function name | 0.53 ms | 0.93 ms |
| Distinct source text | 1.20 ms | 4.83 ms |
| Common source text, first 80 matching lines | 3.30 ms | 4.59 ms |
| File details | 0.17 ms | 0.27 ms |
| Two-hop file graph | 0.31 ms | 0.67 ms |

The numbers measure the Node index in one cloud environment and exclude Electron startup, IPC and rendering. A new index starts with an empty database and recently written files, so the operating system may already have file data cached. These are short, uniform files with one outgoing edge each. Large source files, high fan-out, many manifests, other languages, cold storage or simultaneous work can produce very different timings and disk usage. Provision spare space for the write-ahead log during a build. Validate against a representative repository before choosing operational targets.

### Mixed-language fan-out workload

```sh
npm run build:main
node scripts/benchmark-polyglot.mjs 800 50
```

This fixture has five layers (gateway, services, policy, store and foundation). Each layer has 800 modules in each of TypeScript, Python, Go, Java and C++. Every non-foundation module imports 16 modules of the same language in the next layer. Each layer contains shared targets with 800 incoming imports. Three manifests exercise project detection and Go resolution.

The script checks per-language coverage, framework evidence, search hits, import counts, architecture weights, shortest paths and the truncation flag on a hub exceeding the 500-neighbor traversal limit. It then rewrites all 800 TypeScript service files to import directly from the store layer. The shorter import route and the changed architecture weights must agree after refresh.

One Linux x64 run on Node 24.22.3 indexed 20,000 modules plus three manifests, 1,040,005 lines (33.34 MiB), 124,000 symbols and 256,000 resolved imports. Cache size was 165.78 MiB after closing the first connection and peak process RSS was 260.54 MiB.

| Operation | Elapsed |
| --- | ---: |
| Build a new index, excluding 4.88 s fixture creation | 13.63 s |
| Reopen and validate | 289.47 ms |
| Root architecture | 258.15 ms |
| Refresh after rewriting 800 files, reusing 19,203 unchanged files | 3.55 s |

| Warm query, 50 repetitions each | Median | 95th percentile |
| --- | ---: | ---: |
| Symbol search | 1.10 ms | 1.81 ms |
| Unique text marker | 1.44 ms | 2.42 ms |
| Four-hop route | 2.41 ms | 3.85 ms |
| Bounded impact of a shared hub | 5.17 ms | 8.38 ms |

This is a synthetic parser and index benchmark. It does not compile or execute generated code, exercise cross-language runtime calls, or measure UI latency. The generated directory structure, regular import patterns and repeated function bodies differ from real monorepos. The hub timing is for a deliberately truncated traversal.

### Electron end-to-end scale check

Build with `npm run build`, then run `node scripts/desktop-scale.mjs` from the repository root on a graphical desktop. Linux needs a working display and Chromium sandbox. The script uses the existing build. Avoid cleaning or rebuilding while it runs.

The default creates 100,000 small TypeScript modules across ten areas with 100 teams per area and 100 files per team. Each file imports the next in a ring. A numeric argument changes the file count per team, so `node scripts/desktop-scale.mjs 2` runs a 2,000-file smoke check. A separate profile starts without an index. Playwright supplies the generated directory to the native picker, then exercises the normal Electron UI, IPC, worker, SQLite and renderer. The test removes its temporary files and closes the app it started.

The test checks the displayed file, symbol and dependency totals, opens the architecture map, drills into an area, verifies the 80-node cap, switches to 3D and opens a symbol at line 2. It renames that function on disk and clicks Refresh. It requires the changed line to render, the expected reuse count to appear, the old symbol to disappear and the new symbol to resolve to exactly the edited file and line.

One 100,000-module Linux x64 run passed in Electron 45.8.2 with Node 24.24.0 on a virtual X display. The app showed 100,000 files, 100,000 symbols and 100,000 links. Refresh reused 99,999 files. No renderer errors were observed.

| Operation | Elapsed |
| --- | ---: |
| Generate files on disk | 3.58 s |
| Launch Electron through the built-in demo | 1.45 s |
| Select the generated folder through the first file map | 25.67 s |
| Switch to the ten-area architecture view | 287 ms |
| Drill into one area | 152 ms |
| Switch the resulting 80-node map to 3D | 479 ms |
| Open search, choose Symbols, enter an exact name and open the active source line | 1.08 s |
| Click Refresh through the updated source line | 2.51 s |

The renderer received 226 progress events while opening and 12 while refreshing. A 50 ms renderer timer recorded 512 samples during open (95th-percentile gap 54.6 ms, longest gap 105.4 ms) and 50 during refresh (95th-percentile gap 62.7 ms, longest gap 73.2 ms). This measures event-loop activity during loading. It does not establish frame rate or interaction latency under continuous use.

Each UI measurement includes Playwright interactions, app processing, a visible result and two animation frame callbacks. The desktop fixture uses shorter modules than the standalone Node benchmark above. These single-run desktop timings include automation overhead and recently written filesystem data. They do not represent a native distribution on user hardware, a cold disk, arbitrary large repositories or repeated team workloads.
