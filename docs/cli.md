# Headless workspace queries

For policy enforcement, use the [offline architecture boundaries check](boundaries.md#ci) with its dedicated exit statuses.

The [catalog command](catalog.md) exports package metadata and a definition sample for desktop team search. Use a unique ID per repository.

Build the Node entry point once with `npm run build:main` after installation. Run it again after changes to the main or shared TypeScript sources. Use Node 24.12 or newer with SQLite FTS5.

```sh
npm run build:main
npm run --silent cli -- demo-project summary
npm run --silent cli -- demo-project architecture
npm run --silent cli -- demo-project trace src/App.tsx components/Button.tsx
```

For automation, invoke `node scripts/yggdrasil.mjs <workspace> <command> [arguments]` directly. Each invocation prints one JSON value to stdout. Commands refresh the local index except for `review-architecture`, which reads committed objects directly without opening a cache. Diagnostics go to stderr. A nonzero exit means the command failed. Missing search hits and disconnected paths are valid results.

The [installed command](install.md) `ygg` takes the same commands without the workspace argument. It uses the current folder, or `--root DIR`.

Use a directory for the workspace and exact workspace-relative paths with forward slashes for filenames. Quote paths and search strings containing spaces. Use `--` before positional arguments starting with a dash. Run `node scripts/yggdrasil.mjs --help` for syntax.

| Command | JSON result |
| --- | --- |
| `knowledge <file> [line]` | [Versioned symbol and relationship graph](knowledge.md), including a static flow. Use `--depth 1` through `--depth 4`, `--callers` for incoming links and `--semantic` for [JS and TS compiler evidence](knowledge.md#compiler-evidence). |
| `tests <file>` | Rank reachable test candidates in import order. Use `--limit 1` through `--limit 10` (default 10). With `--source --focus TERM`, prefer literal matches. |
| `context <task> [file]` | Gather cited task evidence. Use `--source` for excerpts, optionally `--focus TERM` for a literal and `--max-bytes N` for a 2,048 to 32,768 byte budget (default 12,288). |
| `css-parity [directory]` | Audit indexed styles and components for [CSS parity](css-parity.md). Returns JSON with findings, warnings and suggested replacements. Always uses an in-memory index. |
| `inspect <file>` | Local Auri checks, limited duplicate block matches, import cycles, reachability and test candidates. No model request. |
| `review [base] [head] [file]` | Local Git merge-base comparison with changed paths and optional patch. Defaults to `HEAD~1` and `HEAD`. |
| `review-architecture [base] [head] [directory]` | [Committed import changes and affected callers](review.md#compare-committed-architecture) from the merge base, optionally scoped to a folder. Check `partial` before interpreting counts. |
| `timeline [head] [limit]` | First-parent Git history, 1–100 commits. Defaults to `HEAD` and 40. |
| `summary` | Indexed files, framework evidence, language counts, symbol and resolved import counts, skipped entries, reuse, warnings, update time in epoch milliseconds |
| `list [directory] [offset]` | One directory page, folders first. Offset starts at zero. |
| `detail <file>` | File metadata, definitions, imports, direct dependents, truncation flag |
| `source <file> [line]` | An array of source lines, starting at line 1 by default |
| `search files <query>` | File paths containing a literal string |
| `search symbols <query>` | Matching symbol definitions and their source lines |
| `search semantic <question>` | Files ranked for a question in plain words, by [wording and meaning](intelligence.md#find-a-feature-from-a-description). `partial` is true while some files have not been compared by meaning. |
| `search text <query>` | Matching lines with short excerpts. Supply at least three characters. |
| `architecture [directory]` | Immediate child groups, file counts and weighted links across groups |
| `graph [file]` | Overview of active files or the selected file's incoming and outgoing neighborhood |
| `report <file>` | Review findings from trusted report extensions with file and line evidence |
| `impact <file>` | Transitive dependents with distance in edges and a cycle through the selected file if found. In JavaScript, TypeScript and Python, add `--symbol NAME` to follow only the users of one declaration. |
| `affected [base]` | Everything your branch and uncommitted edits reach: changed declarations, files that use them, tests to run and imports that still name a deleted file. `untraced` lists changes it cannot follow, including those in folders the index leaves out. Compares the merge base with the files on disk. Defaults to `HEAD`. Use `--format markdown` for a pull request comment or `--format tests` for one test path per line. |
| `trace <from> <to>` | Shortest directed import route, including both endpoints, or an empty path |

For `tests` and `context`, read `data.items`, `partial`, `truncated` and `reasons`. A literal focus needs 3 to 80 characters. A match may be a comment. Use the [MCP host](agents.md) for a monitored index and a snapshot across several reads.

Use `--limit 40` to change the maximum entries, lines, search results or graph nodes from 80 to 40. Valid limits are 1 through 500. Use `--depth 3` for a three-hop file graph. Depth ranges from 1 through 4 and defaults to 2. The architecture command groups one level at a time.

For `impact` and `trace`, add `--exclude-types` to leave out explicit TypeScript type-only imports and exports. For example, run `node scripts/yggdrasil.mjs ./core impact packages/reactivity/src/ref.ts --exclude-types`. Mixed declarations and ordinary imports remain, even if a compiler would remove them. The default includes all detected links. The `detail` result marks type-only occurrences with `typeOnly: true`.

The `gaps` field of `impact` and `affected` counts local imports that match no indexed file. `gaps.possible` lists those that could refer to a file in the answer. While it is present, the list of dependents may be incomplete.

Inspect `truncated` on graphs, details, impact and trace before treating a result as complete. A truncated trace with an empty path means the search budget ran out before it found a route. Reachability uses resolved static imports. A negative result cannot rule out dynamic references. See the [index design](index.md) and [language support](languages.md).

## Local state and verification

The CLI creates a private `yggdrasil-cli` directory under `YGGDRASIL_CACHE_DIR`, `XDG_CACHE_HOME` or `~/.cache`, in that order. Use an absolute location outside the scanned repository. Each database is keyed by the canonical workspace path and contains sensitive derived data. The desktop app uses a separate cache.

Use `--no-cache` for an in-memory index on ephemeral CI hosts, when scanning the home directory or when a private cache is unavailable. Every such run parses the repository again. Source and search commands can print sensitive content. Keep their output out of public logs.

```sh
node scripts/yggdrasil.mjs . trace src/main/worker.ts src/main/languages/index.ts --no-cache
npm run test:cli
```

The integration tests run separate CLI processes, verify persistent reuse, edit an imported file, check graph, impact and route results, and confirm that an attempted source escape or in-repository cache is rejected.

## Feature investigations

```sh
node scripts/yggdrasil.mjs demo-project investigate "Where does useCounter work?" --no-cache
```

Returns ranked matches, nearby dependencies and tests, import evidence, repeated blocks and a partial flag. The worker applies the same [search and sample limits](auri.md#trace-a-feature-across-files) as the Auri panel. The command runs locally and never starts a model.
