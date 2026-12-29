# Repository evidence in VS Code

The [VS Code extension](../extensions/vscode) uses the local [MCP host](agent-architecture.md#mcp-contract) for one trusted folder. It shows saved citations and candidate tests in a Quick Pick. Optional language evidence stays in the editor. The extension has no index, test runner, model connection or write commands.

## Start a development instance

Use a trusted, built Yggdrasil installation outside the project you plan to inspect. The host needs Node.js 24.12 or newer, the host dependencies and the compiled main output. The extension is plain CommonJS with no package install or build step of its own.

1. Open **Preferences → Open User Settings (JSON)**. Set the canonical absolute paths to your Node executable and Yggdrasil installation directory. Resolve symlinks first. Use the real executable instead of a shell wrapper or version manager shim.
2. Start VS Code with the extension development path below. Open a single saved local folder you trust. To inspect Yggdrasil itself, keep a separate trusted installation.
3. Open a saved source file, put the cursor on an identifier and run **Yggdrasil: Inspect Context and Tests** from the Command Palette. Confirm or replace the task. The first query waits for indexing. Cancel the wait to leave the session indexing in the background.

Example user settings with optional access disabled

```json
{
  "yggdrasil.nodePath": "/opt/node/bin/node",
  "yggdrasil.installationPath": "/opt/yggdrasil",
  "yggdrasil.allowSource": false,
  "yggdrasil.allowGit": false,
  "yggdrasil.languageEvidence": false
}
```

Example development launch

```sh
code --extensionDevelopmentPath=/opt/yggdrasil/extensions/vscode /home/me/project
```

Only user values of the machine settings are read. Workspace and folder settings cannot choose the executable, installation or permissions. Restricted Mode, remote and virtual folders, multiple roots and symlinked roots are unsupported. Check the installation and the providers you enable. Language tooling may run project code or send data elsewhere.

## Inspect a change

- **Inspect Context and Tests** sends the task, saved relative path and one-based cursor line to `ygg_context`, then requests `ygg_tests` for the same snapshot. With `allowSource`, it requests excerpts and uses a cursor identifier of 3 to 80 characters as a literal focus. A literal hit can be a comment. Review candidate tests and keep normal CI requirements.
- **Search the Index** calls `ygg_search` for symbols or files. Source permission adds literal text search with a minimum of three characters. Choose a result to open the saved file, then inspect its context.
- **Review Changed Files** requires `allowGit`. Choose unstaged, staged or committed evidence from `ygg_changes`. Use **Next page** and **Previous page** to browse longer lists under the same snapshot and comparison. Results link to current indexed working files. They do not display staged bytes or historical source. Deleted, binary and unindexed paths have no jump. A changed Git comparison invalidates the selection independently of the index snapshot.
- **Refresh the Index** waits for any current scan to finish, requests a new full scan with `ygg_refresh` and polls `ygg_status` until ready. Use it after saves, branch switches or watch limitations. Rerun the original command to get new citations. If you save during the new scan, refresh again before using that file.

The picker shows the scan time and a short snapshot identifier. Each section reports counts and omissions. Partial results may lack inputs. Truncation means a limit cut the result. An empty partial result cannot establish absence. Unverifiable rows also count as omissions. Paths without a cited line open at the start of the file.

## Compare language references

Enable `languageEvidence` only for trusted projects and providers. Open and save the relevant files first. On a symbol declaration run **Yggdrasil: Inspect with Language References**. Only this command asks VS Code for `vscode.executeReferenceProvider`. No server executable, project command or language server configuration is loaded by Yggdrasil. VS Code can activate extensions that supply providers.

The language section reports verified references, locations additional to the returned static citations, omissions and conflicts. For example, open a TypeScript declaration, an importing caller and a test. With source permission, compare static call lines from the [knowledge graph](knowledge.md) in context against the provider locations. A new location may be a value use or a consequence of static selection limits. It does not prove a missing graph edge, an assertion or runtime execution. The extension never changes test ranking or sends provider ranges or document bodies to MCP. It can query a relative file name to confirm membership.

- VS Code merges provider responses and converts positions to zero-based UTF-16. Provenance identifies the VS Code reference API, language and checked document version. The API does not identify the individual server or expose its internal document version.
- Only local files already open at the start of the request have verifiable editor versions. The URI, document object, version, clean state, UTF-8 disk contents, whole identifier and both range endpoints must agree. Results use one-based repository lines. The extension keeps the checked UTF-16 column for navigation even if a provider later changes its range. Closed documents, aliases with different spellings, unsupported ranges and nonmembers are omitted. Exact duplicate positions and the selected occurrence are excluded.
- At most 40 returned locations and 16 KiB of projected paths and positions are examined. Up to six additional paths can be checked by exact match in a snapshot-pinned file search. The provider wait is 1.5 seconds with a two-second processing budget checked between locations and after membership lookups. A lookup can finish after that budget. The extension omits the late location and marks the section limited. VS Code cannot cancel that command or cap its raw response before delivery. A pending provider blocks further provider requests until it settles. A failed or missing provider leaves static evidence available.

## Freshness and process lifetime

The extension launches the configured Node executable directly with `scripts/mcp.mjs` from the trusted installation and the canonical workspace root as separate arguments. Only user approval adds `--source` or `--git`. The client uses one local stdio session, no shell and no network transport. It serializes requests, bounds frames and allows five seconds per protocol request. Reconfiguration, folder changes and extension disposal close the client and invalidate outstanding prompts. The next trust check also closes the client if the folder or installation is no longer authorized.

A slow data request can reach the five-second deadline before the host replies. The extension cancels that request, ignores its late reply and keeps the session available for a retry. An invalid tool argument also affects just that request. Context and test replies must identify the requested file, and search replies must match the chosen mode. A mismatch requires fresh evidence.

If the index is unavailable, run **Refresh the Index**. If the index remains unavailable after that scan, the extension closes the session. The next command starts a fresh host and obtains a new snapshot.

The host snapshot identifies a committed index. A save can precede a watcher event. The extension conservatively rejects files modified since startup or the last requested full scan until you refresh. It checks canonical paths, regular files, disk identity and bytes locally even in metadata mode. This costs up to 1 MiB per file and a 4 MiB budget for distinct citations. It retains document references and fingerprints for the current picker only. A changed, dirty, closed or replaced document can invalidate a citation even if the path stayed the same.

Selecting a citation rechecks trust, snapshot, origin and target before opening the document and again before jumping. A failure requires a new inspection. No source edit or save is performed.

## Regression checks

Run the focused fake editor and transport tests from the repository root.

```sh
node --test --test-concurrency=1 extensions/vscode/test/*.test.cjs
```

With the host already built, run the separate stdio smoke test against a disposable TypeScript workspace.

```sh
node --test --test-concurrency=1 extensions/vscode/test/host.cjs
```

For a manual check, compare a saved reference after an emoji with the editor's native references, then repeat with the target dirty. Verify that the saved location opens at the identifier, the dirty reference is omitted and independently current static rows remain available.
