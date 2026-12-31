# Knowledge graph and execution flow

Use the [live Node debugger](debugger.md) to observe a local process. [Systems](systems.md) shows inferred HTTP, messaging and database links.

Open **More → Flow** on the current file. The demo starts at `src/App.tsx`. Its call tree links `App` to the `Header` JSX render and then to the `titleCase` call in `src/utils.ts`. Open that function, switch to **Flow**, and set **Direction** to **Callers** to see the reverse path.

- **Entry point** lists the selected file's executable definitions and module scope. A source line within a function selects its body. When several functions share a line, use the selector to disambiguate them. The current file's entry can change without another parse.
- **Flow depth** limits the displayed traversal to one through four links from the entry. Collapse a branch with its chevron. A cycle points to an ancestor in this branch. A shared node was already expanded elsewhere.
- Click a name to inspect its definition, or the relationship and line number to inspect the source that connects it. The focus button starts a tree from that node.
- **Knowledge graph** lists relationships across all files loaded for this investigation. Filter by symbol, path or relationship. The direction control changes the files loaded. The arrows in the evidence list always point from the importing file or caller to its target.
- **JSON** saves the complete local result, including symbol names, relative paths, import labels and unresolved call-site names. Review this information before sharing it.

## Compiler evidence

Open a JS or TS source file and choose **Flow → Knowledge graph**. Select **implements** in **Relationship** to find classes declaring an interface and the corresponding members. Click a name for its definition or a line number for the use site. **Show links for** follows the target in either direction within the loaded snapshot. **Show all links** resets the selection and filters. Class members display with their enclosing name, so a filter such as `Order.save` can distinguish similarly named methods.

| Relationship | Evidence |
| --- | --- |
| extends | The class or interface names a base. |
| implements | The class declares a contract, or an instance member maps to the named contract through that clause. |
| overrides | The compiler links an instance member to a property of an explicitly extended base. |
| contains | A class, interface, enumeration or type literal declares a member. |
| uses type (`types`) | A declaration refers to a type, including through an import alias. |
| references | An identifier uses another bound declaration, including a function passed as a value. |
| writes | A direct assignment, compound assignment or increment/decrement targets a bound declaration. |

These relationships are separate from the executable steps in the call tree. An implementation link names a candidate and does not prove type compatibility or identify the runtime receiver. The analysis skips ambiguous matches. It can miss computed names, destructured writes, mixins, local variables and implicit structural matches. TypeScript uses only indexed source and the index's resolved import paths. No project plugins, dependencies or compiler commands run. Type declarations can provide evidence while their execution view remains an import tree.

The desktop and CLI can reuse compiler results from the workspace SQLite index. They check source membership and stamps, read the current files and match a fingerprint covering their contents, resolved imports, compiler version and graph format before reuse. The cache keeps up to 16 snapshots of at most 1 MiB each. Cached paths, symbol names and relationship labels are sensitive local metadata. Whole source files are excluded. Protect the index like the checkout. Browser mode and `--no-cache` skip persistence. A missing or corrupt entry triggers analysis again.

For the same evidence in automation, pass `--semantic` to `knowledge`. The optional `compiler` object reports the engine, version, number of input files and cache status (`stored`, `reused` or `transient`). If semantic analysis fails, the basic call graph or import graph remains available. The structural pass visits at most 120,000 syntax nodes, collects at most 12,000 reference candidates and performs bounded declaration lookups within the graph limits. Check `truncated` and the scope before drawing conclusions. Use `--callers` to load dependents of an interface.

```sh
node scripts/yggdrasil.mjs ../vue-core knowledge packages/reactivity/src/computed.ts 47 --semantic --depth 1
YGGDRASIL_VUE=../vue-core npm run test:run -- src/test/compiler.test.ts --reporter=verbose --silent=false
```

The optional [Vue 3.5.13 check](field-test.md) verifies the explicit link from `ComputedRefImpl` to `Subscriber`, then closes and reopens a temporary index and compares the relationships.

## Inspect an observed trace

On desktop you can [receive local OTLP spans](runtime.md) and take a snapshot for the waterfall. **Longest self time** and **Next error** work on both imported and live snapshots.

Open **Flow → Recorded trace → Import trace** and choose an OpenTelemetry OTLP JSON export. A synthetic checkout example in [scripts/fixtures/checkout.otlp.json](../scripts/fixtures/checkout.otlp.json) contains six spans from two services with source locations in the demo. Its timing data is illustrative. The same recording is available in [Architecture → Systems → Requests](requests.md) for service comparisons and cross-repository source lookup.

1. Select a trace if your export contains several. Each bar locates a recorded span between the earliest start and latest end. The elapsed time includes gaps, and overlapping spans can run concurrently. The bars use recorded wall-clock timestamps without correcting for clock differences between services.
2. Choose a service to narrow the list. Rows follow parentage, then start time within each group of siblings. The timeline and total error count remain scoped to the entire trace. Click a span to see its duration, offset and status. An unset status gives no guarantee of success. **Parent span** reveals the parent, clearing the filter for a cross-service jump. Unavailable parents are flagged.
3. **Open source** appears when the instrumentation provides a valid file path and positive line. This action searches the current index and requires a unique path match. With a reported Git commit, [check the deployment](runtime.md#check-a-reported-deployment) before opening the matching file. Without one, verify the revision independently.
4. **Clear trace** removes the recording from the session. Switching workspaces or manually refreshing also starts a new session. A background index update preserves the recording. Import runs in a local worker and does not send data to any service or attach the trace to model requests. The viewer keeps only service names, span names and IDs, parent links, timestamps, status codes, Git revision claims and supported source fields in memory. Names and source paths may still contain sensitive information.

Provide UTF-8 OTLP JSON `ExportTraceServiceRequest` data with `resourceSpans`, `scopeSpans` and `spans`. Newline-delimited batches are accepted. Use hex trace and span IDs and decimal strings for Unix nanosecond timestamps. Source jumps use `code.file.path` and `code.line.number`, or the earlier `code.filepath` and `code.lineno` attributes. Use the resource attribute `service.name` for service grouping. Maximums are 8 MiB, 10,000 spans, 500 traces and 256 services per import. Duplicate IDs within a trace, cyclic parentage, invalid timestamps and over-budget files are rejected. A failed replacement preserves the prior trace. Binary protobuf, archives and vendor-specific formats require conversion to OTLP JSON.

## Interpretation

A static tree describes potential links in source order. It cannot show whether a particular branch ran, how often it ran, actual callback invocation, elapsed time or request ordering. Use **Profile** with a recorded CPU profile for observed samples. An empty set of callers cannot establish that a symbol is unused.

| Language | Source of call evidence | Limits |
| --- | --- | --- |
| TypeScript and JavaScript, including TSX and JSX | The TypeScript compiler binds local functions, methods, arrows, explicit constructors, aliases, namespace members, re-exports and component renders inside a virtual filesystem populated exclusively from the selected index. | No build, type checking diagnostics, global library declarations or external dependency loading. Dynamic dispatch, inferred types, transformed code, CommonJS wrappers and callbacks can be incomplete. Inline callback bodies have separate entries. |
| Python | The Lezer Python syntax tree links direct calls, simple imported functions and module members, explicit constructors, lexical functions and simple `self` or `cls` methods. | These bindings are conservative approximations. Aliases resolved at runtime, decorators, lambdas, comprehensions, default argument evaluation, arbitrary receivers, wildcard imports, inheritance, registration and rebinding may be missing or inaccurate. |
| Go | The Lezer Go syntax tree links same-file functions, methods invoked on their own named receiver and exported calls through package imports, including aliases. Default import names come from the target package clause. | The index exposes one representative per imported package. Other package files, build tags, closures, dot imports, interfaces and dynamic receivers are outside the analysis. A matching local declaration anywhere in a function can suppress a link. |
| Other languages, declaration files and compiler fallback | The import tree shows indexed dependencies, with direct source evidence. The knowledge graph lists available definitions and imports. | Import links describe file relationships only. |

Unresolved call sites may be external, dynamic, ambiguous, omitted by the parser or beyond the loaded files. No project code, package scripts, build plugins, network services or language runtimes are invoked.

## CLI and data contract

Build with `npm run build:main` first. Each invocation refreshes the workspace index. The line argument is optional.

```sh
node scripts/yggdrasil.mjs demo-project knowledge src/App.tsx 10 --depth 2
node scripts/yggdrasil.mjs demo-project knowledge src/utils.ts 1 --callers
```

The version 1 graph is a bounded projection of the current index. `nodes` contains file and symbol entities. Each entry includes an opaque ID, relative path, one-based source location, category and label. IDs can change after edits. Only the IDs from the current snapshot may be used to join `edges` to nodes. Each edge records its origin, destination, evidence file, line and relationship. Basic kinds are `defines`, `imports`, `calls`, `constructs` and `renders`. The optional [compiler evidence](#compiler-evidence) adds type and reference relationships. `steps` records zero-based edge indices in display order, depth and optional cycle or shared markers. `unresolved` preserves call sites without manufacturing targets. `root` identifies the selected symbol or file. `mode` distinguishes a call tree from an import tree.

Each request collects up to 24 files breadth first using indexed imports or dependents. Call analysis looks one additional file hop ahead to support a re-export. Its source budget is 1 MiB across the snapshot. The parser walk visits up to 120,000 syntax nodes. The graph is capped at 1,800 entities, 2,200 call sites and 4,000 relationships. The displayed tree contains up to 200 steps. Check `truncated` before drawing conclusions from incomplete results. Even a complete snapshot is local to its selected direction, depth and available index facts. Desktop reads verify file stamps before parsing. Refresh when the checkout changes.
