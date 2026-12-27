# Refactoring simulator

Use [Import boundaries](boundaries.md) to check the current dependency graph against a reusable policy in the app or CI.

Use **Architecture → Refactoring simulator** in desktop or browser mode. The worker compares two local dependency graphs, one from the index and one projected from your plan. Start with a recent refresh. Simulations never write files.

## Explore a change

In the demo, choose **Move or rename file**. Enter `src/format.ts` and `src/text/format.ts`. Choose **Add to plan**. Open the original imports and suggested tests. Try **Forbid imports** from `src` to `src/text` to see which projected links violate that rule. Remove the rule and reset the plan when finished.

- Enter up to 24 changes. Refer to files by their original workspace-relative paths, including during a move. File and folder moves are simultaneous. A path can move or be deleted only once. The simulator rejects duplicate paths and file/directory collisions within the analyzed sample.
- **Add dependency** and **Remove dependency** change the directed link from the original file to the imported file. To redirect an import, remove its old link and add the new one. Multiple imports between the same files count once. Review individual affected lines in the findings. Proposed links open the original file at its first line.
- **Forbid imports** checks directed file or folder boundaries against both graphs. A folder rule includes its descendants. **Exclude type-only imports** drops explicit type-only imports from both graphs.
- **Dependency ranking** shows up to 30 files by direct importer count. A large count indicates a place to check compatibility. **Cyclic groups** are strongly connected components. A group with different membership counts as new, even if it replaces an older group.
- The impact estimate follows reverse imports in both graphs starting from changed files. Tests are inferred by filename. The estimate includes the changed files themselves. A rule alone changes no code.
- **Ask Auri** opens a cited source line. The plan stays in this workspace session. **Export JSON** contains relative paths, counts, the full plan and bounded findings. Review before sharing.

## Limits

The model assumes callers follow moved code and missing targets are removed from the projected graph. It flags affected import sites for manual review. It cannot resolve the proposed imports, rewrite code, validate a build, simulate package-system behavior or account for unindexed assets. Runtime imports, generated files and aliases can affect the actual result.

The worker samples up to 100,000 paths, 12 million path characters and 250,000 resolved import occurrences. A partial graph can miss impacts, collisions and cycles. Narrow the workspace when that happens. Detail lists show up to 200 import findings, 50 moved paths, 50 tests and 32 groups of up to 24 members each. Totals include findings beyond those display limits.

Run `npm run benchmark:simulation` to check an in-memory graph of 100,000 generated files with a long dependency chain and a shared hub. The benchmark closes a cycle, moves a folder and checks a forbidden boundary. It excludes file parsing, disk access and rendering.
