# Coordinate a review

Open a desktop checkout. In **Overview**, select a file and choose **Assign review**, or open **Review board** and search for any indexed filename. Connect a folder outside your source checkouts and application profile. Choose a dedicated trusted folder for each project.

For role enforcement, identity verification and line annotations, see [Verified team reviews](teams.md). The instructions below describe standard folder reviews.

## Working with teammates

1. Each teammate opens their own checkout and connects the same folder. Use a shared filesystem that supports hard links, immediate consistency and appropriate permissions. A local folder works for personal tracking. Offline file synchronization tools can lose concurrent updates.
2. Enter your display name and choose a reviewer. The first matching CODEOWNERS suggestion from the overview is prefilled when available. Edit it if another person should review the change.
3. Write a short note and choose **Request review**. The board checks the current indexed file before publishing. A reviewer can open the source, inspect the file with Auri, or post a new note with the status **In review**, **Blocked** or **Reviewed**.
4. The board checks for updates every three seconds while visible. If someone posts first, read the latest activity and choose **Keep note and reload assignment** to keep your text and adopt the current reviewer and status. Review those fields before posting.
5. A different source fingerprint requires a new review request. An earlier review stays visible in the history. A matching fingerprint only covers the indexed UTF-8 file contents, including line endings. It says nothing about other files, branch state or whether tests ran.

Unsent drafts stay in memory while the same board is connected. You can visit Overview or Source and return to **Unsent drafts**, including after automatic indexing. If the file changed, check your note and select a new source line before posting. Posting or discarding removes that file's draft. Disconnecting, manually refreshing the workspace, opening another checkout or closing the window clears the session.

## Data, access and recovery

The app reads and creates records under a fixed **Yggdrasil reviews** subdirectory. Each record contains the relative path, a SHA-256 fingerprint of the indexed text, names, note, status, time and sequence. Each numbered file is published only after the completed temporary file has been flushed. Two concurrent writers cannot replace one another on a compatible filesystem.

The app does not include source text automatically. Notes may still contain sensitive information. Anyone with folder access can potentially see that information. Permissions come from the filesystem, including the account's file creation mask. Verify access with your team. Names are self-reported and a user with write access can modify files outside the app. Treat reviews as coordination hints. Enforce required approvals in the code host.

Each board holds up to 512 updates. Notes allow up to 1,500 characters. Only posted updates persist. A manual refresh or workspace change disconnects the board. **Disconnect** leaves the shared records in place. Preserve the directory as a unit for backup. If a share stops responding or a record is damaged, reconnect to a verified backup before continuing. Do not delete individual numbered files or merge independent copies.
