# Time machine and code heatmaps

Use **Review → Time machine** on desktop to replay the file and folder structure of a local Git worktree. A useful starting point is a folder with repeated fixes. Check how often it changed, whether the work was concentrated among a few authors, and which paths accounted for the edits.

## Replay history

1. Keep **HEAD** or enter a local branch, tag, commit or expression like `HEAD~5`. Set **Folder** to a workspace-relative directory such as `packages/cart`, without a trailing slash. A blank field includes the whole workspace. Select a window of 5 to 100 commits and choose **Load revisions**.
2. **Play** starts at the baseline if the newest snapshot is selected. Pause, step, drag the slider, use its arrow keys or select a bar under **Churn by revision**. Playback runs entirely in memory.
3. Select a tile or ranked path for its statistics. **Explore folder** drills down within the same revision window. Use the parent arrow to return. Loading an explicit folder in the form instead asks Git for recent history scoped to that directory.
4. Use **Compare revision** for the selected commit against its first parent, or **Compare from start** for the cumulative diff. Comparison opens the workspace-wide Review view. The compare icon beside a path opens the last revision that touched it. Selecting a path opens the current indexed source if available. History can include deleted paths or paths outside the current index.

The map shows the largest 24 immediate children by tracked regular file count on a logarithmic area scale. The searchable ranking includes smaller children and deleted paths with changes in the window. Changed paths are ranked by cumulative churn. Excluded entries, symlinks and submodules do not count toward the inventory. Git's tracked tree may differ from the indexed working copy. File counts and paths describe directory structure. For historical imports, choose **Compare revision** and then [Compare architecture](review.md#compare-committed-architecture).

## Read the colors

The selected metric accumulates from the starting snapshot through the cursor. Heat uses five levels above zero. The legend uses the full window to keep the scale stable during playback. Churn uses logarithmic levels so a large refactor leaves smaller changes visible.

| Metric | Interpretation |
| --- | --- |
| Churn | Added plus deleted text lines reported by Git. Binary changes and moves crossing an exclusion boundary can lack line counts. |
| Change frequency | Commits touching the file or folder, counted once per commit. |
| Ownership concentration | The largest share of those commits under a single recorded author name. A single commit produces 100%. Check the sample size and contributor list before drawing conclusions. |
| Contributors | Distinct recorded author names. Names can collide or change over time. |

A merge counts once under its author. A detected rename moves the file between folders, crediting line edits to the destination. Git uses a 60% similarity threshold and limits expensive rename detection. Other moves may appear as deletion and addition. These ownership signals do not establish formal review responsibility.

## Import a coverage report

Choose **Import coverage** and use Cobertura XML produced for the resolved head. Yggdrasil checks relative filenames against the committed inventory. If the root `coverage` element includes a `commit` attribute, it must match the full resolved head. A missing attribute leaves the revision unverified. Use [Review coverage gaps](review.md#review-coverage-gaps) to require a commit and inspect new lines. Import moves the cursor to the last snapshot. Earlier snapshots use the Git metrics only. The report stays in memory within this view. **Clear coverage** discards it.

The importer accepts up to 2 MiB and 10,000 classes. Omit DTDs, custom entity declarations and processing instructions. Use workspace-relative class filenames, even when exploring a subfolder. Absolute paths, unmatched names and classes without line information are skipped. Source roots are ignored. For example, a report for a tracked `src/cart.ts` file can contain the following data.

```xml
<coverage>
  <packages><package><classes>
    <class filename="src/cart.ts" complexity="4">
      <lines>
        <line number="8" hits="2"/>
        <line number="9" hits="0"/>
      </lines>
    </class>
  </classes></package></packages>
</coverage>
```

- **Coverage gaps** shows the percent of reported lines without hits. If classes share a source line, any hit counts as covered. Missing files contribute no data.
- **Reported complexity** shows the largest positive class complexity reported in each area. Tools vary in how they calculate complexity. A dash means no usable value.
- **Change exposure** sums missed lines times the number of commits touching each reported path. This helps prioritize frequently changed code with untested lines. It cannot predict the probability of a defect.

## Limits and checks

The app reads immutable Git objects locally. It reconstructs earlier sizes from a single file inventory and first-parent changes. It excludes initial imports and shallow boundaries from churn. It neither checks out revisions nor runs project code. Each Git subprocess has a four-second limit. Git listings can use up to 16 MiB. The shared Git budget is fourteen seconds.

If a history window exceeds the time or output limit, Time Machine retries with fewer commits from the same revision. Only complete commits contribute to churn. A shorter window can still reach the start of local history. **Earlier revisions available** appears only when Git returned an additional transition beyond the window. When the inventory is unavailable the map uses commit activity and hides file totals and coverage. Try a narrower folder or a shorter window for an oversized history.

Run `npm run test:run -- src/test/evolution.test.ts src/test/evolution-view.test.tsx` for disposable Git fixtures, playback, report parsing and heatmap checks.
