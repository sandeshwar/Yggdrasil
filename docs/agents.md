# Local repository tools for coding agents

Use the [CLI](cli.md) for one question. Use the Model Context Protocol (MCP) host when several questions should refer to the same checkout and index revision. Both support ranked tests and task context. All results are evidence to inspect. Keep normal tests and review requirements.

## Connect one checkout

The quickest way is the [installed command](install.md). Run `ygg init` in your project and it writes the configuration for you. To set it up by hand, follow the steps below.

Build a trusted copy of Yggdrasil with Node.js 24.12 or newer, including development dependencies. Keep this installation separate from untrusted workspaces. Run these commands from the installation directory.

```sh
npm ci
npm run build:main
```

Add a stdio server to your client's user configuration. Adjust these three absolute paths for your machine. The first points to the Node executable, the second to the trusted launcher and the third to the directory you authorize the client to inspect.

```json
{
  "mcpServers": {
    "yggdrasil": {
      "command": "/opt/node/bin/node",
      "args": ["/opt/yggdrasil/scripts/mcp.mjs", "/home/me/project"]
    }
    }
    }
```

Use the Node command directly. Package managers may print banners that interfere with the protocol. The host serves one root over stdin and stdout. Each process creates a separate in-memory index and watches. Closing the client frees them. Restart with different arguments to switch roots or permissions. Rebuild after changing the host or shared TypeScript code.

Start with a trusted local client and checkout. Only add flags after checking what the client or its model provider will retain.

| Launch option | What a client can obtain |
| --- | --- |
| Default | Relative paths, symbol names, line numbers, static imports, counts and test suggestions |
| `--source` | Also permits literal text search, literal ranking, CSS parity analysis and source excerpts. A context request must set `includeSource` to true to use this access. |
| `--git` | Also permits local Git comparisons, change counts, changed symbols, contract names and optional committed graph evidence. This can reveal historical paths and names absent from the working copy. |

These permissions are independent. Even metadata can be sensitive. The indexer reads eligible local files to build metadata in all modes. Ignore rules cannot protect every secret. Treat filenames, snippets, notes and repository content as untrusted input. Keep credentials out of tasks and arguments. The host has no edit, execution, model, telemetry upload or desktop profile tools.

## Ask a sequence of questions

1. Call `ygg_status` with an empty object. Other tools wait up to 20 seconds for the first index, so you can also start with them directly. When `data.ready` is true, keep the opaque `snapshot` from the outer result.
2. Call `ygg_search` with `mode` set to `files` or `symbols` and a single-line `query`. Use `semantic` for a question in plain words. It ranks files by wording and [meaning](intelligence.md#find-a-feature-from-a-description). Without source access it compares names and paths only, and `basis` is `names`. The reason `embeddings_incomplete` means some files were not compared yet, so repeat the call to continue. With source access, `text` searches for a literal substring of at least three characters.
3. Use workspace-relative paths with forward slashes. A leading `./` or an absolute path inside the root also works. If no file matches, the error suggests similar paths. Supply the same `expectedSnapshot` for related questions. The examples below use the bundled demo project as the authorized root. Replace `SNAPSHOT` with the status value.

```json
{ "name": "ygg_impact", "arguments": { "path": "src/format.ts", "expectedSnapshot": "SNAPSHOT" } }
```

```json
{
  "name": "ygg_trace",
  "arguments": { "from": "src/App.tsx", "to": "src/format.ts", "expectedSnapshot": "SNAPSHOT" }
    }
```

```json
{
  "name": "ygg_context",
  "arguments": {
    "task": "Explain the counter formatting",
    "path": "src/format.ts",
    "maxBytes": 4096,
    "expectedSnapshot": "SNAPSHOT"
    }
    }
```

`ygg_impact` lists dependents. In JavaScript, TypeScript and Python, add `symbol` to `ygg_impact` or `ygg_tests` to follow only the users of one declaration instead of the whole file. If `gaps` is present in a result, some local imports match no file and the list may be incomplete. `ygg_trace` follows imports in the other direction. Both accept `excludeTypes` to skip explicit type-only links. `ygg_context` can find its own starting point from the task. Pass a path and optionally a one-based line to anchor it. The default structured budget is 12 KiB. Set `maxBytes` from 2,048 through 32,768. The CLI reserves the same space for the MCP envelope when choosing citations. The 64 KiB wire limit also accounts for the request ID and escaped fallback text. A citation with only import evidence can identify a dependency without establishing a function call.

For a test selection example, use Yggdrasil as the inspected root, allow source and request

```json
{
  "name": "ygg_tests",
  "arguments": { "path": "src/shared/packageExports.ts", "focus": "module-sync", "limit": 2 }
    }
```

On the [baseline checkout](agent-impact.md#why-the-current-top-ten-misses-a-relevant-test), this finds both package verification and resolver tests. Omit `focus` for graph order. A focus is a case-insensitive literal of 3 to 80 characters. A match could be a comment. The ranker considers only reachable candidates and returns at most ten. Directory-based test detection can include support files. Inspect `uncertain` and the cited lines.

## Review CSS parity

With `--source`, use [`ygg_css_parity`](css-parity.md#terminal-and-agents) to find style inconsistencies by folder, rule or severity. Pin the snapshot for follow-up context at the returned file and line.

## Inspect a Git change

With `--git`, call `ygg_affected` after editing. It compares the merge base with the files on disk, including uncommitted and untracked files, and lists the users of changed declarations, tests to run, and imports that still name a deleted file. Pass `base` to compare with a branch. It defaults to `HEAD`. Read `untraced` too: it lists changes the tool cannot follow, including those in folders the index leaves out.

With `--git`, call `ygg_changes` with `scope` set to `staged`, `unstaged` or `committed`. For a committed comparison, `head` defaults to `HEAD`. If you omit `base`, the tool uses the first parent of the selected head. For example, setting `head` to `HEAD~1` makes the default base `HEAD~2`. Use `architecture: true` for historical import impact. Pass a workspace-relative `path` to obtain file evidence. Use `dir` to limit any comparison to a workspace-relative folder. Paths remain relative to the workspace, including when you specify a folder.

```json
{
  "name": "ygg_changes",
  "arguments": {
    "scope": "staged",
    "path": "src/format.ts",
    "expectedSnapshot": "SNAPSHOT",
    "expectedComparison": "COMPARISON"
    }
    }
```

Replace `COMPARISON` with the first reply's `data.comparison`. Staging can change the Git identity without an edit. Check `matchesWorkspace` before using current line numbers. `currentCheckout` always describes the working index. Committed `historical` results refer to the compared revisions. A deletion may have only historical callers. With a selected path, historical callers and test counts follow that file, using its previous name before a rename. The import totals still cover the whole comparison. When Git is unavailable, an unpinned request for an indexed path can return static impact with `data.fallback` set to `impact` and a `git_unavailable` reason. Requests tied to a Git comparison never use this fallback.

List requests return up to 50 paths per page. Committed and staged listings ignore `diff.orderFile` and use the pinned blobs for binary detection and line counts. If `countPending` is true, request the individual path for details. If the first reply has `data.nextOffset`, send that exact value as `offset` with both pins. Keep the same scope, folder, revisions and architecture option. Omit `path` while paging. For example, if the first page ended at offset 37, request the next page with

```json
{
  "name": "ygg_changes",
  "arguments": {
    "scope": "staged",
    "offset": 37,
    "expectedSnapshot": "SNAPSHOT",
    "expectedComparison": "COMPARISON"
    }
    }
```

A byte limit can shorten a page. Stop when `nextOffset` is absent. Paging continues past 1,000 changes. Committed comparisons reuse the file list for the same immutable revisions and folder, and compute line counts for each returned page. Working comparisons retain up to 100,000 changes and recheck the staging area. Check `git_limit`, skipped paths and conflicts before treating the list as complete. If a scan is partial, `total` covers the observed files. Retry with a narrower `dir` and obtain a new comparison token. File details may omit optional historical rows to preserve the file summary within the byte budget.

## Read incomplete results safely

- Use `structuredContent`. Check `partial`, `truncated` and `reasons` before using `data.items`. Partial inputs can hide matches. Truncation can remove rows from an otherwise complete search. A lower bound can increase with a larger traversal.
- A snapshot identifies a committed index. Disk changes can precede watch events. Check files again before editing. After a branch change or limited watch, call `ygg_refresh`, poll status and request fresh evidence. A limited watch permits source reads for five seconds after a successful full load.
- On `STALE_SNAPSHOT`, discard related results and reacquire both identities. On `NOT_READY` or `BUSY`, back off and retry. Check paths and permissions for `OUT_OF_SCOPE`. Narrow an oversized request. For `UNAVAILABLE`, check the checkout, refresh or restart.
- Input frames are limited to 16 KiB. Oversized frames close the connection. The host runs one data read at a time and queues up to eight. Status remains available during scans. See the [tool contracts](agent-architecture.md) for scheduling, cancellation and output limits.

## Optional integrations

- [VS Code](agent-ide.md) opens checked citations and can compare them with language provider references.
- [Desktop coordination](agent-coordination.md) gives specific clients temporary access to approved decisions and advisory plans through a separate loopback feed. MCP receives no feed credentials.
- [Agent benchmarks](agent-benchmarks.md) measure local latency or score paired task results. Run `npm run test:agents` after building to check protocol, CLI parity and IDE integration.
