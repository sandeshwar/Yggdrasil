# Investigate across repositories

In the desktop app, open a local workspace and choose **Diagnose a bug** in Auri. Link up to three additional folders with the native folder picker. Choose separate checkouts. A parent directory, a nested repository, and a symlink to an already linked checkout all count as overlaps.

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

Each additional checkout uses a separate in-memory index and worker. Unlinking closes its worker. Opening a different workspace or closing the window drops the linked set. A new link receives a fresh alias so an old excerpt cannot silently point to a different checkout.

Refresh the workspace after external edits. The desktop app refreshes additional indexes one at a time, retaining their aliases. If a refresh fails, the previous index may still show old results. Source previews check the indexed version and reject files that have changed or disappeared. Retry the refresh or unlink the unavailable folder and select it again.
