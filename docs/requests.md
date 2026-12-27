# Trace requests between services

For a running local service, [start the live receiver](runtime.md) and inspect a snapshot here.

In **Architecture → Systems → Requests**, choose **Import trace** and select [the sample checkout trace](../scripts/fixtures/checkout.otlp.json) or your own OpenTelemetry OTLP JSON export. You can also use a trace opened in **Flow → Recorded trace**. Both views use the same local recording. See the [trace format and limits](knowledge.md).

## Follow an incident

1. Choose a service pair. The list prioritizes errors, then higher p95 durations. Filter by service name or **Error spans only**. Pair totals and p95 always cover every crossing in the recording for that pair. Error filtering narrows the selectable calls.
2. Use the arrows to visit individual calls, slowest child first. The path above the caller and receiver shows up to eight service visits, including repeated visits after an intervening service. **Open waterfall** selects that crossing’s child span in Flow when a primary entry file is available. For a recording with two or more traces, **Compare traces** opens the same selection alongside a [baseline](runtime.md#compare-a-failed-execution-with-a-baseline).
3. Choose the caller or receiver. **Match recorded file** searches indexed filenames using the recorded name and compares path suffixes locally. An ambiguous or incomplete result requires explicit selection. If services use identical filenames, [link the relevant checkouts](linked.md) and select a repository for that service. These choices stay in memory for the current recording.
4. For a receiver span named like `GET /api/orders/21`, choose **Find HTTP handlers**. This compares its method and path against [static route definitions](systems.md). Choose a possible handler to read the current source. A handler match is an inference. It does not establish that this handler ran. The scanner lists at most 30 candidate locations.
5. **Ask Auri** pins a primary location. **Inspect with Auri** opens a linked location for diagnosis. Both actions use current workspace source coordinates. Neither action sends a trace, calls a model, or stages a change.

## Interpret the results

A crossing requires an explicit parent ID in the same trace and distinct named services. Missing parents, unnamed endpoints and same-service pairs are excluded. Multiple crossings can belong to one user request. Services with the same name are grouped even if they run in different environments. This report describes recorded samples only.

Duration is the child span’s reported elapsed time. This includes work inside that span and cannot isolate transport overhead. P95 is the nearest-rank 95th percentile in nanoseconds, formatted for display. Only a child status marked Error contributes to the error count. Unset status gives no guarantee of success. Clock skew can distort relative start times.

The current index can differ from the deployed revision. When a [Git revision is reported](runtime.md#check-a-reported-deployment), choose **Check revision** after selecting a location. The source preview always describes the current checkout. Open and Auri actions recheck the selected file before navigation. This also works in linked checkouts. Checking a candidate handler verifies the file, but the handler match remains an inference. Trace fields can contain internal paths, identifiers and service names. **Clear trace** in either view discards the recording. It also clears on manual refresh, workspace change or app restart. Background updates preserve the recording and service mappings. Yggdrasil repeats any file match or route scan you requested when the primary or a linked index changes.
