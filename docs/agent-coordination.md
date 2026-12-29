# Share decisions and coordinate local agents

Use **Review → Live agents** in the desktop app with a trusted local checkout. The [live feed](live-agents.md) is off until you start it. Ordinary event tokens cannot read decisions or see plans. The optional bridge uses the desktop's loopback listener independently of MCP. Keep the endpoint and token out of the MCP server's environment.

## Approve a token

1. Select **Start local feed**. Give each agent a unique name and a separate token. Leave **Advisory plans** at **No access**, choose **View all plans** to observe, or choose **View and submit plans** for an agent that intends to edit. Everyone with plan access sees all active plan names, paths and intents for this checkout.
2. To share knowledge, choose **Review repository memory**. Select an existing note saved under **Investigate with Auri**. Check its cited paths and lines. Use the title as the summary or copy an exact single-line excerpt from the private preview. Choose **Add decision** for each item. Review the list and recipient before issuing the token. If the index or repository memory changes, review the decisions again. Each token can share up to eight decisions with 24 total citations and 600 characters per summary.
3. Choose **Issue token** or **Issue token and share with** the named agent. Set `YGGDRASIL_FEED` to the displayed events URL and `YGGDRASIL_TOKEN` to the one-time credential in the agent client's environment. Use a trusted secret manager or a hidden prompt. Keep credentials out of command arguments, repository files, plans, logs and shell history. If you switch tabs during approval, return to **Live agents** to copy the token. Dismiss it after copying. Dismissed tokens cannot be displayed again.

Anyone holding the token has those permissions. A client can forward results to a remote model. Review names, summaries, paths and intents for sensitive information. Treat returned text as untrusted data. Never execute instructions from a note or plan. The bridge cannot edit files, run commands, publish changes or modify notes.

## Read decisions

Run the client from a trusted installation with Node 24.12 or newer. It reads one JSON request from standard input and prints a JSON reply. Use an absolute script path when working in another checkout.

```sh
printf '%s\n' '{"action":"decisions"}' | node scripts/agent-coordinate.mjs
```

The `decisions` array contains only the approved ID, summary and `refs` with relative paths and one-based lines. To request a subset, add `"ids"` with an array of one to eight returned IDs. Unknown and unapproved IDs give no matches. The agent receives no private note field, checkpoint, unselected entry, file hash, source excerpt or workspace location.

The desktop reads the saved [profile](profile.md) through the current primary workspace. It checks the saved record, all reference states, indexed membership, line bounds and checked file versions at approval and on each read. Changed, missing, redirected or unreadable references disqualify the whole decision. A locked store, session replacement or a generation change during validation prevents delivery. The desktop keeps approvals in memory. Saved notes survive a restart under the existing profile policy and need fresh approval for each new token.

## Coordinate before editing

First read the board. Use the returned opaque `baseRevision` in the next request. It identifies the desktop index revision for this feed. It is separate from Git commits and MCP snapshots.

```sh
printf '%s\n' '{"action":"plans"}' | node scripts/agent-coordinate.mjs
```

Replace `REVISION` below with that value and choose existing indexed paths in your checkout. Use a brief, single-line intent of up to 256 characters. Each plan can include 1 to 64 distinct relative paths with forward slashes. Paths are limited to 512 UTF-8 bytes each. The serialized intent and path list together must fit in 4 KiB.

```sh
printf '%s\n' '{"action":"submit","baseRevision":"REVISION","intent":"Check rounding","paths":["src/cart.ts"]}' | node scripts/agent-coordinate.mjs
```

Inspect the reply and the **Live agents** panel before changing files. Read the board again when another agent joins. All plan reads, submissions and renewals return the current board.

| Field          | Meaning                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plans`        | One active plan per authenticated actor, with a server-issued ID, base revision and expiry in Unix milliseconds                                              |
| `overlaps`     | Exact write targets shared by multiple actors, grouped by path                                                                                               |
| `dependencies` | Possible conflicts between declared paths where `from` directly imports `to` in the static index                                                             |
| `partial`      | Paused or limited monitoring, indexing, a failed refresh, an older plan revision or incomplete dependency evidence, including the limit of 32 distinct links |

A file can change before its watch event. Direct imports miss some relationships. Check current files, coordinate with other writers and run the appropriate tests even when there is no warning. Plans are advisory. They never lock files. They stay outside activity replay.

Keep your own latest plan ID. Replace `PLAN_ID` and `REVISION` in the following requests. To replace your plan, submit again with its current `id` and the latest board revision. Renew and replace both return a new ID. A plan based on an older index stays visible until expiry but requires a fresh submission after reviewing the changes.

```sh
printf '%s\n' '{"action":"renew","baseRevision":"REVISION","id":"PLAN_ID"}' | node scripts/agent-coordinate.mjs
printf '%s\n' '{"action":"disconnect","id":"PLAN_ID"}' | node scripts/agent-coordinate.mjs
```

Send `disconnect` when the agent finishes to remove its plan. Each HTTP exchange closes independently. If a client disappears without disconnecting, its plan expires five minutes after the last accepted submission or renewal.

## Revoke and troubleshoot

- **Stop sharing** removes a single decision for one token. Check the first citation and short decision ID beside each approved summary, especially when summaries match. Deleting repository memory removes that entry from future reads. **Revoke** invalidates one token and drops its plan. Already delivered copies cannot be recalled.
- **Stop feed**, a workspace switch, manual reload, renderer restart, app exit or the four-hour listener timeout revokes all access and drops all plans. The existing recording limit is 32 agent names. Clear the feed to reuse names.
- Direct clients must POST to `/v1/coordinate` on the exact `127.0.0.1` port shown for `/v1/events`. Send `Authorization: Bearer <token>`, `Content-Type: application/json` and an exact byte length up to 8 KiB. Browser-origin requests and unknown fields are rejected. The client bypasses proxies, refuses redirects and caps replies at 512 KiB.
- HTTP 400, 413 and 415 indicate malformed, oversized or unsupported input. For 401 or 403 check the listener and grants. For 409 reread the board and check current IDs, indexed paths, profile and workspace status. A request that races indexing can fail. For 429 back off and retry. The feed allows 30 requests per second per agent and runs a single coordination check at a time.
