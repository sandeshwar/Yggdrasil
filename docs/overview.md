# Engineering overview

Use the [shared review board](board.md) to request a review of a specific file version and follow replies.

Open a checkout in the desktop app and choose **More → Overview**. The three perspectives use the same local index, recent Git history and reported agent events. Switch between them to change which questions come first.

- **Developer** highlights paths touched by the latest index update and callers of removed files, then frequently changed code. Select a row to see its importers, likely tests and owners. Open the source, inspect impact or ask Auri to review it.
- **Maintainer** sorts the list by the number of files importing each path directly. Use **Filter by owner** to narrow the list or choose **Without owner**. This helps route review. It cannot verify account membership or access.
- **Leadership** ranks by lines added plus lines removed in the selected history window. **Copy brief** puts a short summary on the clipboard, including file paths when available. Check it for private details before sharing. Change volume cannot assess individual productivity or code quality.

Choose 10, 30 or 75 recent first-parent commits. The bars show lines added and removed, from oldest to newest. Select a bar to compare that commit with its parent in **Review**. Root snapshots are excluded. A shallow checkout, Git limits, renames or ignored paths can reduce the visible history. Historical names are matched to current indexed paths. Git history can include files that no longer exist in the worktree. Without Git the current index and agent events remain available.

## How to read the evidence

- The list contains up to 100 indexed candidates selected from the most recent index changes, former importers, frequently touched paths and dependency hubs. Up to 500 candidates are checked. Summary counts describe the full selection before the owner filter. Direct dependents are sampled up to 501. Likely tests are up to five direct importers matching test naming conventions. Verify test execution separately.
- Owner hints use the first indexed file among `.github/CODEOWNERS`, `CODEOWNERS` and `docs/CODEOWNERS` for this workspace. The last matching rule wins. Common case-sensitive path patterns, directory patterns, stars, double stars, question marks, usernames, teams and email addresses are supported. A rule like `/docs/*` matches direct children. Use `/docs/**` or `/docs/` for nested files. Escaped spaces, negation and character classes are unsupported. The view labels partial results for unsupported rules or budget limits. The maximum is 1,000 rules and 128 Ki characters. Confirm assignments against the source file.
- **Agent activity** combines Auri's local recording and the retained events from [Live agents](live-agents.md). Only instrumented clients are visible. A shared file means more than one actor reported a successful write in the retained events. It may deserve inspection even when the changes are compatible. Follow the link to inspect the feed.
- Indicators are scoped to this checkout and window. Opening an overview reads local Git history and indexed files. Sending excerpts to a model remains a separate action.
