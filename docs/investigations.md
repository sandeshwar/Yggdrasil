# Saved investigations and guided tours

Select the bookmark icon in the top bar to open **Investigations**. Each workspace has one ordered notebook. To explain a feature, start at an architecture overview, add a step with a short name and an optional note, then add the relevant definition, its flow and an impact view as separate steps.

- **Add step** records the current view. Select the pencil to change a name or note. Use the arrows to reorder steps. Removing an entry requires confirmation and removes its discussion locally.
- **Start tour** opens the first step. Reopen Investigations and select **Next step** to continue. After the last step the control changes to **Restart tour**. Selecting any step by name also moves the tour cursor. The smaller file link opens its source.
- **Ask Auri** checks the indexed location and pins the file and line in Auri. It leaves the tour cursor in place. It does not add notes or comments to a prompt or send a request.

## Discuss a step

1. Choose **Discuss** on a saved step. Enter a display name, write your question and choose **Start thread**. The name applies throughout the open panel. Closing the panel discards unsent drafts and resets the name field. Published entries retain their names.
2. Select the open and resolved counts to see existing discussions. Choose **Reply** to continue a particular thread or write another question in the new thread field. Use **Resolve** or **Reopen** to record a decision with your display name.
3. Use **Share copy** to download `investigations-share.json`. Check the entire notebook for sensitive information before giving it to a teammate. This is an offline file exchange. The app does not deliver the file or synchronize edits.
4. On the other checkout, choose **Import steps**, check the displayed paths and select **Import copy**. The app verifies the primary file and line of every incoming step against the local index before merging anything. Matching paths and line numbers do not guarantee the same source revision.
5. A teammate can add replies and use **Share copy** to send an updated notebook back through your team's preferred channel. Importing the same file twice does not duplicate entries.

Names and timestamps are self-reported. Anyone with a copy can add entries under any name or modify a file. Verify important decisions with the team. There are no signed approvals or authenticated identities.

## Import and merge rules

**Export steps** saves a workspace-specific backup as `investigations.json`. **Import steps** accepts backups from the same workspace, including version 1 files. New exports use `investigations-v2`. A portable **Share copy** omits the machine-specific workspace identifier and requires confirmation before import. Neither kind of import opens a view, runs code or includes a model request.

New steps append in received order. Existing steps keep their local names, notes and positions. Entries merge by stable IDs. A conflicting anchor, changed entry with a reused ID, invalid link between replies or oversized combined notebook cancels the entire import. Deletion stays local. Importing an older copy can restore a removed step.

Each event links to the latest entries its author saw in that thread. A thread is resolved only when every active branch ends in a resolution. For example, if one reviewer closes a question while another independently posts a reply, their merged notebook shows the question as open. Resolving it again acknowledges both branches. Dates only affect display order among entries at the same depth.

## What gets restored

Steps use relative file paths, line numbers, map scope, supported filters, the 2D or 3D setting and applicable semantic zoom or review navigation. Opening a step checks its file against the active index. Missing files and out-of-range source positions are flagged. Refresh after edits. A line number that still exists may now point to different code.

The notebook does not freeze the repository, camera, runtime data or full graph. A traced route opens as a file map. Profile steps open the selected source anchor. Steps saved with Auri open capture the underlying view. An Activity step opens that view without attaching an activity log. Temporary panel state, including unsaved queries and in-panel selections, stays out of the export.

## Local storage and privacy

Desktop steps live in application local storage, keyed by the workspace identifier derived from the canonical folder location. Moving a checkout or using another clone changes the identifier. Browser notes stay in memory for the current open workspace. Export them before refreshing, switching folders or closing the tab. Browser backups check the folder name. Same-named folders can contain different code.

Each notebook supports up to 64 steps and 256 KiB of JSON. Each step supports up to 128 comments and status changes together. Step names allow 100 characters, display names 60, and individual notes or comments 2,000. A local storage failure leaves the existing data in place and shows a session-only notice.

Names, paths, filters, revision names, dates and free text may be sensitive. Keep secrets and source excerpts out of free text and review the JSON before sharing it. No credentials, Auri conversations, source content or traces are automatically added. The notebook uses no network service.
