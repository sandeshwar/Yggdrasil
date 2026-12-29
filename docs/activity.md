# Review agent activity

For incoming events from local coding agents, see [Live agents](live-agents.md).

In the desktop app, open **Review → Activity**. The replay shows what a log reports, including failures and overlapping edits. It cannot establish who controlled an agent, whether a reported test ran or which events are missing. Use Git review and the actual test results to confirm a change.

The local Auri session keeps up to 200 recent outcomes in memory. It uses fixed descriptions for model responses, failures and file decisions. It omits prompts, responses, credentials and endpoint names. File paths may still identify sensitive projects.

- **Open recording** takes a snapshot of available local activity. **Reload recording** takes another snapshot. Recording new events never replaces an imported log or jumps the playhead. **Erase recording** clears the local recording and dismisses any open snapshot that includes it, even when mixed with feed events. Imported logs and snapshots containing only feed events stay open.
- **Import log** accepts a version 1 JSON file. Try the [synthetic counter session](../scripts/fixtures/activity.json) with the bundled demo. Imported events stay in this workspace session. **Clear log** dismisses the active replay. Switching workspaces or refreshing also clears the replay.
- **Export log** downloads the matching events as `activity.json`. This includes paths, actor names and summaries, which can contain confidential information. Review the file before sharing it. Export retains timestamps, so a filtered log starts at the first remaining event when imported again.
- **Play** advances one event every 1.5 seconds. Use the slider, arrow buttons, event list or **Next failure** to inspect individual steps. Playback never executes recorded actions. Elapsed seconds are relative to the original first event. The time filters include both endpoints.
- Each lane represents one actor. The diagram groups the filtered sequence into at most 48 columns by event order, with failures taking priority over changes, then other events. The outline marks the active column. Select a lane to focus on that actor. Use the actor menu to reach actors beyond the first six. In imported names, each consecutive space in a run of two or more appears as `␠`. Filtering and export use the original name.
- Counts reflect matching events. Files changed counts distinct paths with a successful create, edit or delete. Files touched by multiple writers deserve review, even when the edits were sequential. The test ratio counts successful test events out of all reported test events, including retries and skips. It does not measure coverage.
- **Open source**, **Check impact** and **Ask Auri** check the exact indexed path and line on demand. If a location no longer exists, inspect the historical revision separately. Auri opens with the file and line only. Log summaries and actor names stay out of model requests.

## Write a compatible log

Use a UTF-8 JSON object up to 2 MiB. Include `version` equal to 1, a nonempty `title` of up to 160 characters and an `events` array of 1 to 5,000 entries. Up to 128 distinct actors are supported. Events are ordered by timestamp, preserving input order for ties. Invalid input leaves the previous replay intact.

```json
{
  "version": 1,
  "title": "Counter change review",
  "events": [
    {
      "at": "2026-01-05T09:00:00Z",
      "actor": "Builder",
      "action": "read",
      "path": "src/App.tsx",
      "line": 10,
      "outcome": "ok",
      "summary": "Located the counter."
    }
  ]
}
```

| Event field | Accepted values                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `at`        | UTC timestamp with seconds, optionally three millisecond digits, ending in `Z`                                            |
| `actor`     | Display name up to 80 characters                                                                                          |
| `action`    | `read`, `create`, `edit`, `delete`, `test`, `review` or `note`                                                            |
| `outcome`   | `ok`, `failed` or `skipped`                                                                                               |
| `summary`   | Single line up to 600 characters                                                                                          |
| `path`      | Relative path up to 4,096 characters with forward slashes and no dot segments. Required for read, create, edit and delete |
| `line`      | Optional integer from 1 to 2,000,000. Requires a path. Defaults to line 1 for jumps                                       |

Use nonempty strings without leading or trailing whitespace, control characters or directional overrides. Unknown properties are discarded. Convert tool-specific logs to this schema locally and omit prompts, credentials and source content.
