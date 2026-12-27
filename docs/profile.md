# Protect a desktop profile

The desktop uses Electron safeStorage to protect a random 256-bit profile key when an operating system credential store is available. On Linux it accepts libsecret and KWallet backends. The basic text backend does not qualify. Protect the user account, keychain and volume together.

## What is protected

- The [Auri model connection](auri.md#remember-or-remove-a-connection) is shared across workspaces. An enrolled profile encrypts the provider, endpoint, model and credentials together in `auri-connection.json`. On new profiles without a supported credential store, Auri saves only the provider, endpoint and model. API keys and ChatGPT tokens stay in memory in that case.
- On an enrolled desktop profile, opening a workspace upgrades both saved Auri tables together. AES-256-GCM protects the title, note and references for each investigation and repository memory. A fresh nonce is used for every saved item. The workspace, table, record ID and creation time bind that record to its context.
- The signed folder review key is protected on creation or migrated when it is next used. The public key and existing signed records stay valid. The credential-store envelope is kept in `notes-key.os` beside the desktop profile data.
- If no supported key store is available on a new profile, local storage remains available with an explicit warning. Check this status before saving notes or generating a signing identity. On an already enrolled profile, failure to open the envelope locks protected writes. The note database also checks an encrypted marker before opening either table. A missing, different or corrupt key cannot be used to delete protected notes.

The app does not encrypt the entire SQLite database. Record IDs and timestamps remain visible. Recent folders, derived indexes, search data, compiler facts, shared folder records, exports and recovery files require filesystem protection. Existing backups and SQLite sidecars may retain old values. Use disk encryption and a retention policy. Removing the OS key, envelope or profile can make protected material unrecoverable. Preserve the matching OS account and credential store when backing up or migrating an installation. Do a restore drill before deployment.

## Support diagnostics

Open **Help and shortcuts → Preview diagnostics**. Inspect the JSON and choose **Save report** to export a local file. It contains the OS platform and architecture, app and Electron versions, packaging status, renderer process exits, process memory, counts and directory monitoring state. The worker tracks up to 256 recent observations separately for refreshes and interactive requests. Durations include queue time. No source paths, raw exceptions, user IDs, model messages, network addresses or tokens are included. Counts can still be commercially sensitive. Share the report through an approved support channel.

The application disconnects active sessions on renderer failure and offers a manual reopen. Unsaved drafts can be lost. Check changes on disk and follow the [recovery procedure](repair.md#recover-after-an-interruption) before retrying a write.
