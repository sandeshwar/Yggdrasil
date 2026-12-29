# Debug a local process

In the desktop app, open the checkout that your Node application uses. Open an indexed source file and select **Flow → Live debugger**. Choose a runtime. The selected file suggests an initial runtime. See [Local debug adapters](#local-debug-adapters) for Python, Go, Java and Rust. The debugger is unavailable in the built-in demo and browser workspace.

## Attach to Node.js and step through a request

1. In a terminal, start a trusted development process with a loopback inspector. Replace `app.js` with your entry point.

   ```sh
   node --inspect-brk=127.0.0.1:0 app.js
   ```

2. Paste the complete URL following “Debugger listening on” into **Node inspector URL**. Keep the URL private. Select **Attach debugger**. Yggdrasil connects to one process at a time. It never launches your application.
3. Click a line number beside the displayed source to add a breakpoint. Use **Find a script** to switch files, or enter a line number and press Enter. A breakpoint can stay pending until Node loads the module. Node can bind it to a later executable line. Check the bound line under **Breakpoints**. Select the same line number again or click the remove button to clear it.
4. For `--inspect-brk`, choose **Start waiting target**. This releases Node's startup wait and typically pauses at the first executable line. For an already running application started with `--inspect`, use **Pause** or trigger a request that reaches a breakpoint. Pausing can take until the next JavaScript execution.
5. **Step into** enters a call, **Step over** runs to the next statement and **Step out** returns to the caller. **Resume** continues execution. Stepping can enter Node internals, callbacks or libraries. A pause affects the running process and may trigger service timeouts. Use a local development instance that you can safely interrupt.
6. Select a frame to see the source. **Inspect locals** requests a bounded preview of local, block and catch variables in the selected verified frame. **Hide locals** clears the preview. The next resume or disconnect clears it too. Recent stops show the newest stop first. Select a stop to revisit its source location. History does not restore runtime state or retain local values.

**Disconnect** closes this inspector connection. **Disconnect and open source** also navigates to the selected line. Automatic indexing keeps the debugger attached while the selected file stays open. Leaving this view, changing or manually refreshing the workspace, or closing Yggdrasil disconnects the debugger. Node normally resumes a paused program when the last debugger disconnects. A target waiting at startup can remain waiting if you disconnect before selecting **Start waiting target**. Other attached clients can affect this behavior. Yggdrasil sends no termination or forced resume command on disconnect. Stop the development process from its own terminal if needed.

## Inspect the original line from a source map

Pause on a verified generated frame and choose **Import source map**. Select the matching build’s UTF-8 version 3 JSON map. Yggdrasil checks the generated filename against the selected script. When the map omits `file`, the selected map’s filename without the final `.map` supplies the expected script name.

As you step or select frames, the panel maps that script’s line and column to an original location. It previews one line from the local index. **Disconnect and open original** leaves the debugger and opens the matching source. Breakpoints remain attached to the generated script. A name match cannot verify that the build and checkout share a revision. Check this before making edits.

Only one map per connection is retained. **Remove map** and disconnect release it. A local worker reads up to 4 MiB, 4,096 source names, 2 MiB of encoded mappings and 150,000 segments and line boundaries. Indexed section maps are unsupported. The app never fetches URLs or shows embedded `sourcesContent`. A complete index search must yield one whole-path suffix match and an existing line. A conflicting path, truncated result set or unverified generated script prevents navigation.

## Node.js scope and data handling

- Only use an inspector you control. Anyone with access to an inspector can control the process. The client accepts the literal IPv4 loopback address `127.0.0.1` with a port from 1024 to 65535 and a Node inspector UUID. It makes no discovery requests, follows no redirects, refuses remote hosts and exposes no general protocol or evaluation API. A loopback address does not authenticate the process.
- Breakpoint commands send the selected file's absolute URL and line number to the local inspector. Source navigation requires an indexed workspace path and matching script content hash. When reading a Node frame or inspecting locals, Yggdrasil verifies the original script bytes, including any UTF-8 byte order mark. The source view uses the decoded text without the mark. Generated bundles, edited files, transpiled TypeScript, tagged source URLs and external modules may be hidden. Automatic source map URLs are ignored. For built software, open the generated JavaScript checkout that actually runs.
- **Inspect locals** shows primitive previews and type labels for objects. It requests own property descriptors on selected local scopes. It does not evaluate expressions, invoke getters, inspect globals or expand objects. Names matching common credential patterns are masked, but arbitrary strings can contain sensitive data. Keep your screen private. Debugger values stay in memory. There is no forwarding to Auri or an external provider.
- The client limits each message to 2 MiB and each command to six seconds. If a request exceeds limits, reconnect to a trusted process. Each connection tracks up to 16,000 candidate scripts, 32 breakpoints and 40 stops. At a stop, the debugger examines up to 64 frames and eight scripts, shows up to 24 matching frames, and previews up to 64 entries across four local scopes. Strings are clipped after 120 characters.

## Local debug adapters

Use an external, trusted Debug Adapter Protocol (DAP) server on the same computer. Configure each listener to bind exclusively to `127.0.0.1`. Anyone who can reach a debug server may be able to control the target process. Avoid shared hosts, public interfaces and tunnels. Leave existing clients disconnected while using Yggdrasil.

| Runtime | Adapter port | Other port |
| --- | --- | --- |
| Python | The debugpy listener started by your application or the example below | None |
| Go | A headless Delve server with a process already started, using the remote attach profile | None |
| Java | The DAP socket provided by a local Java debug adapter, such as Java Debug Server | A separate JDWP listener on the running JVM |
| Rust | The TCP DAP socket of a local lldb-dap server supporting `gdb-remote-port` and `gdb-remote-hostname` | A separate local GDB remote listener for that Rust process |

For Python with debugpy installed in your development environment, run the following in the checkout. Replace `app.py` with your entry point.

```sh
python -m debugpy --listen 127.0.0.1:5678 --wait-for-client app.py
```

1. Choose **Python** and enter **5678** in **Adapter port**. You can choose to set a breakpoint at the selected line before continuing. Click **Attach debugger**. This releases a waiting debugpy application once configuration completes. Use a safe development process.
2. For Go, a typical headless session starts with `dlv exec ./app --headless --listen=127.0.0.1:2345 --api-version=2`. Choose **Go** and enter **2345**. For Java or Rust, enter both ports from the table. The adapter must already support the listed attach mode, resolve local source paths and supply any necessary symbol or workspace configuration. Yggdrasil does not launch tools, accept command strings, supply binary paths or fetch dependencies.
3. Select a line in the source to change breakpoints. DAP replaces the entire breakpoint set for that file. Breakpoints disclose absolute file paths to the adapter. An unverified breakpoint may never fire. Choose **Pause** to request a stop on the first available thread. When the adapter reports that all threads stopped, choose **Thread** to inspect another stack. Stepping and **Resume** use the selected thread. If only one thread resumes, the debugger keeps controls available for a remaining paused thread.
4. Select a frame to inspect the local source. Only absolute paths to indexed files for that runtime and valid source lines are eligible. Virtual sources, ambiguous path mappings and mismatched supplied SHA-256 checksums are hidden. Most adapters do not provide checksums. Verify that the running code and checkout agree. The adapter can display thread and function names. Variable previews and source maps remain specific to Node.js.
5. **Disconnect** requests detachment without terminating the process and closes the socket. The adapter controls whether the program resumes. Changing workspaces or leaving the debugger also disconnects.

Each adapter connection accepts ports 1024 through 65535, caps messages at 2 MiB, limits traffic to 1,024 packets and 8 MiB per second and gives requests six seconds. The client refuses reverse requests, ignores output events and never evaluates expressions. The first 64 threads and 64 stack frames are considered. A reported stopped thread can replace one thread in the list. At most 24 mapped frames across eight files, 32 breakpoints and 40 stops are shown.

## Investigate a stop with Auri

For any supported runtime, select an indexed frame and choose **Disconnect and investigate with Auri**. This disconnects the debugger, pins the frame and opens [Trace a failure](incident.md) with up to eight relative paths and line numbers. Thread names, process IDs, function names, runtime values and connection details stay out of the handoff. Check the locations and add symptoms before tracing. Auri runs the trace locally and asks before sharing evidence with a configured model.

## Verification

Run `npm run test:run -- src/test/debugger.test.ts src/test/debugger-ui.test.tsx src/test/source-map.test.tsx src/test/adapter.test.ts src/test/adapter-ui.test.tsx` for the local inspector integration and UI tests. After a build, run `node scripts/debugger-smoke.mjs` in a graphical session to check the Electron workflow against a disposable Node process. Use a [test-driver package](release.md) for Playwright. The release build disables the main-process inspector used by Playwright.


### Live qualification

The standard suite exercises a Node inspector and protocol fixtures for all four DAP profiles. Use the opt-in tests below with trusted absolute tool paths to exercise real processes. Each test creates a disposable project, attaches on IPv4 loopback, sets a breakpoint, verifies the source and line at the stop, steps over a statement, removes the breakpoint, resumes and checks the result. The app itself remains attach-only.

| Target | Environment variables | Linux x64 qualification |
| --- | --- | --- |
| Python | `YGGDRASIL_TEST_PYTHON` points at a Python interpreter with debugpy | debugpy 1.8.16 |
| Go | `YGGDRASIL_TEST_GO`, `YGGDRASIL_TEST_DLV` | Go 1.24.4 with Delve 1.24.0 |
| Rust | `YGGDRASIL_TEST_RUSTC`, `YGGDRASIL_TEST_LLDB_DAP`, `YGGDRASIL_TEST_LLDB_SERVER` | Rust 1.85.1 and LLVM 19.1.7 |
| Java | `YGGDRASIL_TEST_JAVA` points at a JDK 21 java executable and `YGGDRASIL_TEST_JAVA_CP` supplies the absolute adapter classpath | OpenJDK 21, Microsoft Java Debug Core 0.53.1, JDWP |

Run `npm run test:run -- --maxWorkers=1 --reporter=verbose src/test/adapter.test.ts src/test/adapter-live.test.ts`. Verify that each target appears in the log. The Python case is registered only when configured. Go, Rust and Java show as skipped when the corresponding tool paths are absent. Install those tools separately on a development host that permits debugging its own test processes.

The LLDB and Java tests connect a single-use local TCP listener to the adapter’s standard streams. The [Java fixture](../scripts/fixtures/JavaAdapterFixture.java) provides a fixed source mapping for its own Price class, with completion, evaluation and hot replacement disabled. The classpath used for the Java test contained Microsoft Java Debug Core 0.53.1, Commons Lang 3.20.0, Gson 2.13.2, RxJava 2.2.21, Reactive Streams 1.0.4 and Commons IO 2.20.0. The test exercises the real JDWP connection and Java Debug Core protocol implementation. It does not exercise a particular IDE’s language server or source lookup. Repeat these checks on each supported OS and test source mappings with your own toolchain.
