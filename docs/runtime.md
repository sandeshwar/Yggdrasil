# Follow a local request

Open a checkout in the desktop app. In **Flow → Recorded trace** or **Architecture → Systems → Requests**, choose **Live traces**. The receiver is off by default. The demo and browser support [file imports](knowledge.md) only.

## Receive spans

1. Select **Start receiver**. Yggdrasil displays a temporary HTTP endpoint on the IPv4 loopback interface.
2. Select **Reveal token**. Configure a trusted local exporter to POST one uncompressed OTLP JSON `ExportTraceServiceRequest` per request to the displayed endpoint. Set the `Authorization` header to the full displayed value, including the bearer prefix. Set `Content-Type` to `application/json`. This receiver accepts OTLP/HTTP JSON only. Binary protobuf, gRPC, archives and newline-delimited batches are unsupported over HTTP.
3. Select **Hide token** before sharing your screen. Closing the panel hides the credential. **Rotate token** issues a replacement and invalidates the previous credential, including for in-flight uploads. Update the exporter before sending another batch.
4. Inspect recent traces by the root span, trace ID suffix, span count, errors and elapsed time. An incomplete trace can acquire its missing parent in a later batch. **Errors only** filters the list.
5. Choose a trace or **Inspect all**. This replaces the open recording with a fixed snapshot. Subsequent arrivals do not change your selection. Reopen **Live traces** to inspect newer spans. **Inspect all** always includes the entire current buffer.
6. **Stop receiver** or the status bar’s **Stop traces** action closes the listening socket and invalidates the token. Stopping retains the buffer for local inspection. **Clear trace** removes the open snapshot only. **Clear buffer → Confirm clear** also stops the receiver and discards any live snapshot. A separately imported file stays open.

### Try it with the included example

From the project root, run the following with Node 24 in a Bash terminal. Paste the displayed loopback endpoint and the full authorization value at the prompts. This sends a synthetic example to the local app. The credential stays out of command history and process arguments.

```bash
(
  read -r -p 'POST endpoint ' TRACE_ENDPOINT
  read -r -s -p 'Authorization ' TRACE_HEADER
  printf '\n'
  export TRACE_ENDPOINT TRACE_HEADER
  node --input-type=module <<'NODE'
import { readFile } from 'node:fs/promises'
const { TRACE_ENDPOINT: endpoint, TRACE_HEADER: authorization } = process.env
if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/traces$/.test(endpoint)) throw Error('Check the local endpoint')
const { resourceSpans } = JSON.parse(await readFile('scripts/fixtures/checkout.otlp.json', 'utf8'))
for (const group of resourceSpans.reverse()) {
  const result = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ resourceSpans: [group] })
  })
  console.log(result.status)
}
NODE
)
```

Expect two HTTP 200 responses and one trace with six spans across storefront and payments. The example deliberately submits the downstream service first. Use **Inspect all** and open [Requests](requests.md) to explore the crossing.

## Interpret the waterfall

In **Flow → Recorded trace**, **Longest self time** selects the span with the most elapsed time outside its recorded direct children. Parallel child calls count once where they overlap. Child intervals outside the parent are clipped and flagged. This estimate can include waits and uninstrumented work. Use the [CPU profiler](profiles.md) to assess CPU use. **Next error** cycles through spans marked Error. Both controls respect the service filter.

Choose a span with recorded file and line attributes to open source or ask Auri about that location. For service-to-repository mapping and inferred handlers use [Requests](requests.md). Check the deployed revision before relying on a local source match. Receiving spans never starts a model call or attaches a debugger.

## Compare a failed execution with a baseline

Import an OTLP export containing several traces or use **Inspect all** on the live buffer. Select the execution under investigation and choose **Compare traces**. The initial baseline favors a matching root service and span name, complete parentage and a successful root with no recorded errors. Use **Baseline trace** to pick a different execution. The root status can be unset, and even a trace without recorded errors may be incomplete.

- The summary compares overall wall time, error counts and operation paths across the full traces. The service filter below applies to the waterfall only.
- A path includes the operation’s service, exact span name and complete recorded parent chain. The comparison groups retries at the same path. Different parentage, dynamic span names, missing parents and anonymous spans can produce unmatched rows. Verify the instrumentation and deployment before interpreting differences.
- The rows show baseline → current call and error counts, then the change in summed estimated self time. An increase in errors comes first, followed by larger increases in self time. Overlapping durations can count more than once, so summing rows does not measure the request’s total delay.
- **Call or error count changed** hides rows that only differ in duration. Select a row to reveal the first recorded error for that path or its first call. A missing operation has no current span to select.
- For a single matched call on each side, **Investigate span** also passes baseline status and timing changes to Auri’s local failure investigation. Repeated calls never produce an arbitrary one-to-one match.

## Check a reported deployment

Configure instrumentation to include the complete Git commit in `vcs.ref.head.revision`, `vcs.repository.ref.revision` or `vcs.revision` on a resource or span. Use a 40- or 64-digit hexadecimal string. Short IDs, non-commit strings, zero IDs and conflicting values prevent navigation and Auri handoff. A package version or `service.version` alone does not establish a source revision.

Choose **Check revision** on a span with a recorded location. The desktop app resolves the file in the open checkout and uses local Git objects only. It verifies the selected indexed path against a regular file at that commit, comparing UTF-8 text including whitespace except for CRLF normalization and checking the selected line. A different local HEAD is allowed when the file still matches. A missing object in a shallow clone, a stale index or a changed file prevents handoff. Reopen a matching checkout or refresh after saving. The **Requests** view can check a linked checkout instead.

Opening source or investigating repeats the check whenever a revision was supplied. The browser and built-in demo cannot verify a supplied commit. Without a revision, ordinary indexed path matching remains available. A match confirms agreement with the reported commit at check time. It cannot authenticate the exporter, prove a particular build ran, verify a whole deployment or map transformed runtime code.

## Limits and privacy

- Bind only to `127.0.0.1` on a system-assigned port. The endpoint accepts POST at `/v1/traces` with the exact local host and port. Browser-origin requests are rejected. Do not forward this port or share credentials with an untrusted exporter.
- The session expires after one hour. Manual refresh, switching workspaces, reloading the app or closing the window discards live data. Automatic index updates retain the session.
- Limit each request to 512 KiB and the exporter to 12 requests and 2 MiB per second. The listener accepts at most 12 connections and has five-second request and header timeouts. A 429 response requests a one-second backoff.
- The buffer retains at most 128 traces, 2,048 spans and an estimated 2 MiB of projected data. Older traces are evicted first. A single oversized batch, cyclic parentage or conflicting span IDs reject the entire batch. Identical span retries across batches are counted once while retained. Duplicate IDs inside one batch are rejected. See [trace format](knowledge.md) for timestamp, identifier and attribute requirements.
- Only service names, span names, trace and span identifiers, parent links, timestamps, status codes, supported source locations and Git revision claims remain in memory. These can still contain sensitive information. The app discards raw payloads, arbitrary attributes and status messages after processing. No forwarding, remote collection, disk archive or automatic code execution occurs.
- HTTP 400 indicates invalid or unmergeable data. Check the token on 401, the endpoint on 403, request size on 413, and the JSON media type and compression settings on 415.

Run `npm run test:run -- src/test/telemetry.test.ts src/test/trace-view.test.tsx src/test/trace-deployment.test.ts` for focused checks. After building, run `node scripts/runtime-smoke.mjs` from a graphical desktop to verify the Electron workflow in a temporary checkout.
