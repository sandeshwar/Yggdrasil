# Live agent activity

In desktop **Review → Live agents**, select **Start local feed**. Yggdrasil opens an HTTP listener on a random loopback port. The activity log includes only reported events. Yggdrasil never inspects external agent processes or reads their private logs.

Ordinary tokens grant event submission only. You can also [share selected decisions and coordinate advisory plans](agent-coordination.md) with specific token holders. Plans and decisions stay outside the activity log and replay.

## Connect a local agent

1. Give the agent a unique name and choose **Issue token**. Names are compared without regard to case and consecutive spaces count as one space. Copy the displayed endpoint and one-time token into the environment of that agent's event sender. Give each agent its own token. Keep tokens out of shell history, source files and event summaries.
2. Set `YGGDRASIL_FEED` to the listening URL and `YGGDRASIL_TOKEN` to the token in a trusted terminal session. Use an environment secret manager or a hidden prompt. Pipe one JSON event per line to the included sender.

```sh
printf '%s\n' '{"action":"edit","outcome":"ok","path":"src/App.tsx","line":10,"summary":"Updated checkout controls"}' | node scripts/agent-event.mjs
```

Alternatively, POST to the exact listening URL with `Content-Type: application/json`, a byte-accurate Content-Length and `Authorization: Bearer <token>`. The sender uses a direct loopback connection and refuses redirects. Successful ingestion returns HTTP 204.

| Field   | Values                                                                                   |
| ------- | ---------------------------------------------------------------------------------------- |
| action  | `read`, `create`, `edit`, `delete`, `test`, `review`, `note`                             |
| outcome | `ok`, `failed`, `skipped`                                                                |
| summary | Plain text up to 600 characters. Omit code, credentials and personal data                |
| path    | Workspace-relative path with forward slashes, required for read, create, edit and delete |
| line    | Optional one-based line within a supplied path                                           |

The listener assigns receipt time and agent name. Unknown fields, untrusted browser origins and invalid paths are rejected. The limit is 8 KiB per request and 30 requests per second per agent. Slow down if HTTP 429 is returned. A valid token authenticates its holder. Verify the reported action against source control and test logs.

## Monitor and stop

- Select an agent or **Failures only**. Successful writes from multiple agents to a file are flagged for inspection. They can be unrelated edits. Event links open the current indexed file, which can differ from the source an agent saw.
- **Pause display** freezes the visible list while the listener continues recording. The Live button in the status bar brings **Stop feed** into focus, including when Auri is expanded or the index has no files. You can include Auri's local recording when available.
- **Replay snapshot** sends the displayed recording to [Activity](activity.md) for timeline playback, filtering and export. This replaces the previously loaded replay. Clearing the live feed leaves that separate snapshot intact. Use **Clear log** in Activity to remove it.
- **Revoke** cancels one token. **Clear feed → Stop and erase feed** closes the listener, invalidates pending approvals and clears the feed recording. **Stop feed** closes the listener and revokes all tokens. Up to 32 unique agent names can be used before clearing the feed. The listener stops automatically after four hours. A workspace switch, manual refresh, renderer restart or closing the app clears the feed. Automatic indexing preserves the feed.
- The app keeps the most recent 1,000 events or approximately 1 MiB in memory, whichever comes first. The display shows the newest 100 matching events. Save a replay for a longer record. This feature provides local monitoring without a durable audit service.
