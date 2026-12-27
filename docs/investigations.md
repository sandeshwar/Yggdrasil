# Saved investigations and guided tours

Select the bookmark icon in the top bar to open **Investigations**. Each workspace has one ordered notebook. To explain a feature, start at an architecture overview, add a step with a short name and an optional note, then add the relevant definition, its flow and an impact view as separate steps.

- **Add step** records the current view. Select the pencil to change a name or note. Use the arrows to reorder steps. Removing an entry requires confirmation.
- **Start tour** opens the first step. Reopen Investigations and select **Next step** to continue. After the last step the control changes to **Restart tour**. Selecting any step by name also moves the tour cursor. The smaller file link opens its source.
- **Export steps** downloads `investigations.json`. **Import steps** validates the entire file and appends previously unseen step IDs. Existing IDs keep their current notes and order. Import never opens a view or executes code.

## What gets restored

Steps use relative file paths, line numbers, map scope, supported filters, the 2D or 3D setting and applicable semantic zoom or review navigation. Opening a step checks its file against the active index. Missing files and out-of-range source positions are flagged. Refresh after edits. A line number that still exists may now point to different code.

The notebook does not freeze the repository, camera, runtime data or full graph. A traced route opens as a file map. Profile steps open the selected source anchor. Steps saved with Auri open capture the underlying view. Temporary panel state, including unsaved queries and in-panel selections, stays out of the export. Verify findings against the current indexed checkout.

## Local storage and privacy

Desktop steps live in the application's local storage, keyed by the workspace identifier. This identifier derives from the canonical folder location. Moving a checkout or using another clone changes the identifier. Browser notes stay in memory for the current open workspace. Export them before refreshing, switching folders or closing the tab. Browser imports check the selected folder name and validate each file on open. Same-named folders can contain different code.

Each notebook supports up to 64 steps and 256 KiB of JSON. Names allow 100 characters and notes allow 2,000. A malformed file, unsafe path, invalid revision, duplicate ID within an import or mismatched workspace prevents the import. A local storage failure leaves existing data in place and shows a session-only notice.

Names, paths, filters, revision names, and your notes may be sensitive. Keep secrets and source excerpts out of free text and review the JSON before sharing it. No credentials, conversation text, source content or traces are automatically added. The notebook uses no network service.
