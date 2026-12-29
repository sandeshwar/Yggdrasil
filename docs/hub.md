# Self-hosted team search and reviews

A team service combines CI indexes and review updates for selected projects. Use it when several people need the same symbol search or assignments without a shared filesystem. Local analysis, [folder imports](catalog.md) and [signed folder reviews](teams.md) stay available offline. Joining the service is optional. Browser mode cannot connect.

## Run a private evaluation

Build the checkout with Node 24 and `npm ci` followed by `npm run build`. Choose a new directory outside every workspace, on a private encrypted volume. Use a dedicated account. On Windows, restrict the directory ACL to that account. The following commands use Unix paths.

```sh
node scripts/hub.mjs init "$HOME/.ygg-team" payments
node scripts/hub.mjs serve "$HOME/.ygg-team"
```

This creates a SQLite database and an access policy. The setup command generates distinct random credentials for a reviewer and an index publisher. Treat the two JSON connection files as secrets. Never put them inside a source checkout or into CI logs. For a team, create a separate identity per person. The initial credentials are for testing.

In another terminal publish a trusted Git checkout. Review the project's ignore rules and export policy first. Use a clean, isolated checkout pinned to one revision. The worker reads indexed files from disk. The recorded Git ID identifies HEAD and cannot prove a clean tree.

```sh
node scripts/hub.mjs publish "$HOME/.ygg-team/publisher.json" /path/to/payments
node scripts/hub.mjs search "$HOME/.ygg-team/reviewer.json" calculate
node scripts/hub.mjs audit "$HOME/.ygg-team/reviewer.json"
```

1. Open a local project on desktop. Choose **Architecture → Systems → Catalog → Team search**. Select **Connect team search**, pick the reviewer file and verify the destination in the native dialog. The initial list includes all published projects this identity can read. Enter a symbol prefix, optionally choose a repository and submit. Closing this view ends the search session.
2. Choose **Overview → Review board → Connect team board**. Pick the same file and check the project ID. The file selects a single board. Confirm that your local checkout belongs to the selected project. An account with several grants can search across repositories but can post only to the connected board through that session.
3. Select a local file, assign a reviewer and post a note. Other readers see the update at their next three-second poll. Posting includes the path, file fingerprint, optional source line, note, reviewer and state. The desktop rechecks the source before posting. The server derives permission from the authenticated account. Stale submissions are rejected. Refresh the draft before retrying. Reviewers can load the latest 100 project actions from the CLI.
4. Disconnect the board after review. If your role changes to viewer, you can still read or discard an unsent draft before disconnecting. A connection expires with the workspace or window. Renew short-lived credentials by reconnecting with a fresh file.

Team search keeps your query and connection through automatic index updates. If the selected publication expires, the next results refresh resets the filter to **All repositories**. Submit the search again to include the remaining repositories.

The board keeps [unsent drafts](board.md) in memory during navigation. If your role or the reviewer list changes, check the reviewer and status before posting. If the board cannot reconnect, use **Disconnect** to replace the connection. **Disconnect and discard drafts** also clears unsent notes.

**Board upgrades.** Use matching Hub and desktop versions. Back up the stopped Hub before upgrading. On first startup the new server assigns persistent event IDs to existing reviews, preserving their content and sequence numbers. Desktop uses these IDs and a board revision to detect changes after a restore. Older servers lack these fields, and older desktops cannot update existing assignments on the new server. Reconnect after upgrading and review any stale drafts before posting.

## Deployment and identity

Bind one service process to loopback on a dedicated host. The default port is 7643. Set `YGGDRASIL_HUB_PORT` when generating the connection files and starting the service to override it. For remote use, terminate HTTPS on an authenticated organizational proxy on that host. Restrict incoming traffic, request size, request rate and idle time. Preserve bearer authorization. Exclude credentials, bodies and query strings from logs. Avoid caching responses. Use an HTTPS origin without a path, trailing slash or embedded credentials in the connection file. Plain HTTP is accepted only at 127.0.0.1. Redirects are rejected. The service does not accept browser origins. The desktop uses the operating system account's private files and requests native confirmation. The file contains a bearer token in plaintext. Keep it short-lived, on an encrypted volume, with owner-only permissions or equivalent ACLs.

```json
{
  "endpoint": "https://team.example.org",
  "project": "payments",
  "token": "<short-lived access token>"
}
```

Edit the server's `access.json` through a trusted administrator channel. Replace it atomically. The server reads policy on each request and before each cleanup. If the policy is invalid or unreadable, the server rejects requests and skips cleanup until the policy is available again. Never share the policy editor with ordinary users.

- Each member has a unique short `name`, a `projects` object mapping IDs to roles, and exactly one of `tokenHash` and `subject`. Project identifiers are case-sensitive. Member names use letters, digits, underscores, hyphens and dots with an optional leading @. Names must be unique ignoring case. Use stable identifiers and avoid reassigning retired names.
- A **viewer** can search and read reviews. A **contributor** can also submit notes and requests. A **reviewer** can mark a review assigned to that identity as reviewed and read the project audit. A **publisher** can replace index generations, without permission to read the board or search that project. Use separate CI accounts and restrict each one to its own checkout.
- For static credentials use at least 32 random bytes encoded as base64url and store the hexadecimal SHA-256 digest of the encoded token as `tokenHash` on the server. Rotate by distributing a fresh credential privately and replacing the old digest. To revoke a member, remove its entry or grant. Treat previously downloaded reports as separate copies.
- For federated accounts use a trusted identity provider that issues signed JWT **access tokens**. Set the top-level `oidc` object with exact HTTPS `issuer`, service-specific `audience` and a pinned public `jwks` key set. Use public RSA or EC keys only. The server verifies RS256 or ES256, type `at+jwt`, issuer, audience, expiration and issuance within the previous hour. A static member's `subject` must equal the token's `sub`. Obtain tokens outside the app through the organization's approved sign-in flow. Replace the local public key set during rotation. Login UI, SAML assertions and automatic token refresh are outside this service.

### Optional SCIM lifecycle

With an issuer configured, set `scim.tokenHash` to the digest of a dedicated provisioning credential, distinct from all users. Set `scim.projects` to the grants for newly provisioned users. The service permits viewer or contributor grants here. Assign publishing and review privileges separately through trusted policy. Keep at least one static administrator-managed member. A provisioning account cannot grant itself reviewer or publisher access through the user API.

Point a trusted provisioning client at `/scim/v2/Users` with bearer authorization and `application/scim+json`. The supported subset is user creation, individual and paginated list reads, equality filters on userName or externalId, replacing active status via PATCH or PUT and deactivation via DELETE. A user needs a short, unique `userName` and an immutable `externalId` matching the identity provider subject. Use a stable short name in place of an email address. A PATCH accepts one replace operation for `active`. A PUT preserves both identifiers. Setting active false prevents subsequent requests with an otherwise valid token. DELETE retires both identifiers. Permanent retirement prevents account recycling. Group sync, discovery and general attribute updates are unsupported. Test compatibility before connecting a live directory. Protect this endpoint separately at the proxy.

## Data boundaries and operations

- Publisher processes reuse the [private CLI cache](cli.md) and run independently per repository. Each streams names, relative paths and line numbers in batches. Publication includes totals, declared Git revision and an index digest. Source text and file bodies stay on the worker. Names and paths can still disclose sensitive information. Metadata with unsafe paths or oversized names is omitted and flagged. Standard indexing limits still apply. Up to five million eligible symbols can be submitted per repository. An unchanged index from the same publisher renews the existing generation without re-uploading definitions.
- Each project accepts one upload at a time. Each batch renews a 15-minute lease. The previous committed generation stays readable throughout the replacement lease, even past the retention cutoff. If the upload is aborted or its lease expires, the next cleanup applies the usual cutoff. An interrupted publisher can retry after expiration. Old definitions are reclaimed in bounded batches. Search returns at most 80 prefix matches, with an explicit truncation flag. Results are revision references. No remote source or model is invoked.
- Access is checked on every operation. The single-process SQLite service serializes transactions. It limits requests to 1 MiB and 32 in flight. The policy accepts 500 active principals and up to 500 project grants per principal. Deploy separate instances for distinct trust domains. Use private local storage, disk quotas, backups and a tested restore procedure. This implementation has one writer and no automatic failover.
- Boards show the latest 512 records per project. The service authenticates accounts centrally and stores their activity. For a verifiable signature on each review, use [signed folder reviews](teams.md). Audit rows include actor, project, operation and timestamp for reviews and index publications. They omit review bodies. This is an operational history. Use your source host for binding merge controls.
- The server stores its database unencrypted. The `retentionDays` setting accepts 1–3650 days and defaults to 30 in generated policy. Periodic cleanup expires publications, reviews and audit entries. Directory identities and retired user identifiers remain until administrative data removal. Database pages, copies, local caches and backups need their own disk security and retention controls. Stop the process before copying the database, WAL, sidecars and policy together. Rehearse restores in an isolated environment before reconnecting clients.

Run `npm run benchmark:hub -- /path/to/repo-a /path/to/repo-b` for an isolated rehearsal with two worker processes, two publication rounds and 100 loopback queries. It uses a disposable cache, test credentials and an ephemeral listener. It accepts up to four distinct trusted local checkouts.
