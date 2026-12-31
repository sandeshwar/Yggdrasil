# CPU profiles

Open the workspace that matches the recorded revision. In **More → Profile**, choose **Import profile** or drop a V8 `.cpuprofile` file or a sampled Speedscope JSON file. For Node.js, you can capture a profile by adding `--cpu-prof` to a trusted application's normal Node command. Exit normally to let Node write the recording. Yggdrasil only reads captures you select.

1. Sort **Hotspots** by **Self** to find functions where samples ended, or by **Total** to find expensive call paths. Filter by function name or source filename.
2. Select a hotspot to inspect its heaviest caller context. The same function may appear in multiple places. Choose a specific segment in the flame graph to inspect just that stack.
3. Use **Focus stack** or double-click a frame to zoom. Width represents aggregate weight. Left-to-right position does not represent elapsed time.
4. Choose **Open source** when the capture contains a filename. Yggdrasil looks for a unique match in the current workspace. Verify that the recording and source revision correspond. A compiled bundle, generated source, remote script or native runtime frame may have no matching source. The parser treats script URLs as text. It never fetches scripts, downloads source maps or runs a command from a recording.

## Interpreting the numbers

**Self** adds a sample's weight to its innermost function. **Total** credits that weight to each distinct function on the stack. Recursive calls count once per sample for a hotspot's total, while the flame graph preserves the repeated frames at different depths. Totals for different hotspots overlap, so adding their percentages can exceed 100%.

The parser identifies a function by name, file and line. Functions sharing all three fields merge into one row. Columns are ignored. V8 lines are converted from zero-based to one-based positions. Speedscope lines are copied as supplied. Zero means unknown. The recorded location usually identifies the function definition and may differ from the instruction being executed.

The percentages are estimates from sampling. Compare recordings made under similar loads and collection settings. A large **Total** with a small **Self** often means time was spent in the function's callees. Runtime frames such as idle, compilation and garbage collection contribute to the denominator when present.

| Format | Weight and recording selection |
| --- | --- |
| V8 CPU profile | Pairs each sample with its recorded time delta and converts microseconds to milliseconds. Without deltas each sample counts once. With no sampled node list, positive node hit counts can supply sample counts. |
| Speedscope sampled | Uses the active sampled recording when possible, otherwise the first sampled one. Durations are converted to milliseconds. Byte and unitless weights retain their meaning. Without weights the parser counts samples. Empty stacks contribute to a separate `(no stack)` entry. |

A count or byte profile does not establish elapsed CPU time. The importer does not combine separate Speedscope recordings, process evented recordings, read general Chrome trace-event exports or decode compressed input.

## Limits and privacy

A dedicated worker parses the recording locally in memory. Capture metadata may include sensitive paths and function names. Avoid sharing recordings without reviewing that information. Clear the profile after use.

| Resource | Limit |
| --- | --- |
| Input | 16 MiB of UTF-8 JSON |
| JSON structure | Depth 64, 750,000 containers, 3 million comma separators outside strings |
| Frame name, file or recording name | 4,096 UTF-16 code units each |
| V8 nodes or shared Speedscope frames | 100,000 |
| Samples or V8 fallback hit count | 500,000 |
| Speedscope recordings | 256 |
| Stack depth | 512 frames |
| Frame visits during aggregation | 2 million |
| Distinct call-tree prefixes | 200,000 |
| Worker analysis | 30 seconds |

The importer rejects invalid references, cycles in the V8 node tree, negative or nonfinite weights, mismatched array lengths and recordings without positive weight. For oversized or highly complex input, capture a shorter interval or isolate one workload.

The hottest 2,000 rows and the 4,000 highest-weight distinct terminal stacks are retained, with a separate 250,000-frame budget for each output. The UI warns when data is clipped. Hotspot values and overall weight still come from the full accepted recording. The graph can hide further narrow, deep or crowded segments. Zoom in to inspect smaller callees.

The [parser](../src/shared/profiles.ts) is independent of the UI. Run `npm run test:run -- src/test/profiles.test.ts` to verify units, recursion, topology checks, caller selection and output limits.
