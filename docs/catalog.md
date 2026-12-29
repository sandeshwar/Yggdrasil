# Index a portfolio of repositories

For server-side prefix search across the full eligible symbol set, use the [team service](hub.md). The folder workflow below imports a bounded sample.

**Architecture → Systems → Catalog** shows named npm packages from the current desktop checkout, including nested packages. Select a package to inspect the available versions and its consumers, or search **Symbols** for a definition. Local entries open in Source. Imported entries identify the repository, relative path and line to look up in the original checkout. **Repositories** lists the size and creation time of each snapshot.

Symbol search checks every included repository before showing the first page. Exact names come first, with likely test files below other definitions of the same name. Prefixes, other name matches and matching paths follow. Test detection uses filename conventions. Check the path when names repeat.

## Collect independent indexes

Each CI job can index a different checkout in parallel. Build Yggdrasil once with Node 24 and run the following from its own directory on each worker. Give each project a unique ID. Use letters, numbers, underscores, hyphens or dots. Reserve `local` for the current desktop checkout.

```sh
node scripts/yggdrasil.mjs /path/to/billing catalog billing > /private/staging/billing.ygg.json
```

Use the [CLI cache](cli.md) on trusted persistent workers to reuse unchanged index entries. Add `--no-cache` for a memory-only run. On successful exit, publish each completed file to a separate, access-controlled artifact directory using your organization's deployment process. Replace the previous snapshot for that ID. Empty or partial files prevent an import. Avoid writing into a directory that a worker is indexing.

Open the consumer checkout on desktop, choose **Import folder** and select the assembled directory. **Replace imports** reads a new set. Invalid input leaves the previous selection intact. **Clear imports** releases the imported snapshots from the view. Closing the view also clears them. Local indexes continue to refresh on monitored edits. Remote changes require a new export and import.

## Interpret package matches

The catalog groups npm dependency declarations by exact package name, including optional, peer and development dependencies. When the same package appears in both `dependencies` and `optionalDependencies`, the optional range takes precedence as in npm. Semantic version ranges may include prereleases such as `^2.0.0-beta.1`. Build metadata and registry URLs are omitted from requested ranges. A compatible declaration requires a unique package and a matching semantic version. Workspace dependencies must come from the same snapshot. Explicit ranges such as `workspace:^1.0.0` also require a matching version. Shorthand such as `workspace:*` only checks snapshot membership. Unsupported specifiers and missing versions are marked unknown. Duplicates are ambiguous. No package manager runs and no registry or deployment is contacted.

Potential impact follows compatible declarations to downstream packages, reporting a shortest explanation per package. Verify the actual lockfile and deployed revision separately. For indexed import lines and likely tests, use [linked checkouts](linked.md). Snapshot metadata cannot verify which source is installed on a different machine.

## Scope and data handling

Exports contain the repository ID, creation time, file and symbol totals, manifest paths, package names and versions, declared dependencies, and a bounded sample of symbol names, relative paths and line numbers. Registry URLs and arbitrary dependency strings are omitted. Names and paths can be confidential. Inspect artifacts before sharing. Restrict access, retain only the latest needed artifacts and use a trusted channel. Index warnings mark a snapshot as partial. The importer validates structure and limits. Snapshot provenance is supplied by the operator.

Each project can export up to 1,000 manifests, 10,000 requirements and the first 4,000 definitions in index order, subject to a size budget. Only eligible indexed manifests of up to 128 KiB each and 8 MiB in total are parsed. The interface flags incomplete manifest scans and shows the definition sample size.

A folder can have up to 5,000 entries, including at most 500 ordinary single-link files ending in `.ygg.json`. The combined import limit is 32 MiB, 10,000 packages, 60,000 requirements and 120,000 definitions. The desktop app validates these files in a separate worker. A traversal stops after 500 downstream packages. The detail view shows the first 80 results per list. Split larger portfolios by team or product.

## Reproduce the portfolio check

Run `npm run benchmark:catalog -- 30`. This imports 500 synthetic repository summaries with 100,000 sampled definitions, checks that transitive impact reaches the expected 499 consumers, then opens a separate 5,000-file workspace in the desktop index worker. Each round saves one file ten times in a burst. The script checks that the last symbol wins, earlier saves disappear and the other 4,999 files are reused. It records median and 95th-percentile times from the first save through search verification.
