# Verified team reviews

For server-managed membership, project roles and synchronized boards, see [team service](hub.md).

Use **Overview → Review board → Verified reviews** when assignments should be tied to a known signing identity. Ordinary [folder reviews](board.md) continue to use self-reported names and a separate journal. The verified mode uses the same trusted filesystem requirements and poll interval.

## Enroll a project

1. In **Set up a team or join one**, select **Get public key**. Each teammate sends their public key to the administrator through an independently verified channel. Verify the name of each person separately.
2. The administrator downloads **New roster template** once. Keep the generated project UUID. Add one entry per person under `members` with a unique `name`, a `role` and the complete `key`. Names can start with @ and use letters, numbers, hyphens, underscores and dots. Keep at least one current reviewer.
3. Store a trusted copy of the roster on each machine, outside the shared board. Use a channel that ordinary board writers cannot change. Verify the roster before use. Anyone who can change the trusted copy can change roles or impersonate a teammate.
4. Choose **Connect with roster**, select the local JSON and check the project identifier, your name and role in the native prompt. Choose the trusted board folder. All teammates need the same project roster and shared location.
5. Assign a reviewer, enter a note and optionally add a source line. Line links open only when the indexed file matches the recorded fingerprint. Use **Reviewer workload** to filter by reviewer and inspect open, blocked and reviewed assignments. Counts describe the most recent state per file.

| Role | Permissions within the application |
| --- | --- |
| viewer | Read history, inspect files and filter assignments |
| contributor | Request reviews and post progress or blockers |
| reviewer | Contributor actions and marking an assignment to that reviewer as reviewed |

## Share a saved investigation

In the review form, choose **Add from Auri history**. The list loads on demand and includes cases with a current reference to the selected file. Check the title and follow-up note, then choose **Insert into unsent note**. This appends the text and fills an empty source line. Edit or discard the draft before posting. Only the posted text and review fields go to the board. Other references, model answers and raw incident logs remain local.

## Trust, rotation and retention

The desktop process generates a per-profile Ed25519 signing key in `review-identity.pem` under the application profile. It uses owner-only permissions on POSIX and relies on the user profile's ACL on Windows. When the operating system provides a supported credential store, the app encrypts the file and upgrades existing keys in place on next use. See [profile protection and fallback behavior](profile.md). Protect the profile with your account and disk security. Never send the private key to teammates or commit it. The renderer receives only the public key.

Each signature covers the project, previous signature, sequence, timestamp, source fingerprint, file and optional line, author, reviewer, status and note. The application checks signatures when reading new records and rejects invalid updates. This provides a chain within a project. It does not provide a central audit log, trusted time or protection against deletion of the last records. A previously loaded entry may remain cached until reconnect. Folder permissions control access to the records and backups, including for users without a roster.

To retire a key, set its member's `through` value to the last accepted sequence number and keep that entry for historical verification. Give a replacement key a distinct name. Distribute the updated roster to all members and reconnect before posting. Old local rosters can continue signing records, so revoke write permissions on the shared folder separately. For a new project or incompatible policy, archive the old folder, keep its roster with the archive and generate a new project UUID.

A roster supports 128 entries. A board holds 512 updates under `Yggdrasil reviews/<project UUID>`. Do not mix records between projects. Set filesystem retention and backup policies for the full directory. Enforce binding approvals, branch protection, SSO and organization membership at your source host.
