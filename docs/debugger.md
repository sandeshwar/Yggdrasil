# Debug a local Node process

In the desktop app, open the checkout that your Node application uses. Open an indexed JavaScript file and select **Flow → Live debugger**. The debugger is unavailable in the built-in demo and browser workspace.

## Attach and step through a request

1. In a terminal, start a trusted development process with a loopback inspector. Replace `app.js` with your entry point.

   ```sh
   node --inspect-brk=127.0.0.1:0 app.js
   ```

2. Paste the complete URL following “Debugger listening on” into **Node inspector URL**. Keep the URL private. Select **Attach debugger**. Yggdrasil connects to one process at a time. It never launches your application.
3. Click a line number beside the displayed source to add a breakpoint. Use **Find a script** to switch files, or enter a line number and press Enter. A breakpoint can stay pending until Node loads the module. Node can bind it to a later executable line. Check the bound line under **Breakpoints**. Select the same line number again or click the remove button to clear it.
4. For `--inspect-brk`, choose **Start waiting target**. This releases Node's startup wait and typically pauses at the first executable line. For an already running application started with `--inspect`, use **Pause** or trigger a request that reaches a breakpoint. Pausing can take until the next JavaScript execution.
5. **Step into** enters a call, **Step over** runs to the next statement and **Step out** returns to the caller. **Resume** continues execution. Stepping can enter Node internals, callbacks or libraries. A pause affects the running process and may trigger service timeouts. Use a local development instance that you can safely interrupt.
6. Select a frame to see the source. **Inspect locals** requests a bounded preview of local, block and catch variables in the selected verified frame. **Hide locals** clears the preview. The next resume or disconnect clears it too. Recent stops show the newest stop first. Select a stop to revisit its source location. History does not restore runtime state or retain local values.

**Disconnect** closes this inspector connection. **Disconnect and open source** also navigates to the selected line. Leaving this view, changing or refreshing the workspace, or closing Yggdrasil disconnects the debugger. Node normally resumes a paused program when the last debugger disconnects. A target waiting at startup can remain waiting if you disconnect before selecting **Start waiting target**. Other attached clients can affect this behavior. Yggdrasil sends no termination or forced resume command on disconnect. Stop the development process from its own terminal if needed.

## Inspect the original line from a source map

Pause on a verified generated frame and choose **Import source map**. Select the matching build’s UTF-8 version 3 JSON map. Yggdrasil checks the generated filename against the selected script. When the map omits `file`, the selected map’s filename without the final `.map` supplies the expected script name.

As you step or select frames, the panel maps that script’s line and column to an original location. It previews one line from the local index. **Disconnect and open original** leaves the debugger and opens the matching source. Breakpoints remain attached to the generated script. A name match cannot verify that the build and checkout share a revision. Check this before making edits.

Only one map per connection is retained. **Remove map** and disconnect release it. A local worker reads up to 4 MiB, 4,096 source names, 2 MiB of encoded mappings and 150,000 segments and line boundaries. Indexed section maps are unsupported. The app never fetches URLs or shows embedded `sourcesContent`. A complete index search must yield one whole-path suffix match and an existing line. A conflicting path, truncated result set or unverified generated script prevents navigation.

## Scope and data handling

- Only use an inspector you control. Anyone with access to an inspector can control the process. The client accepts the literal IPv4 loopback address `127.0.0.1` with a port from 1024 to 65535 and a Node inspector UUID. It makes no discovery requests, follows no redirects, refuses remote hosts and exposes no general protocol or evaluation API. A loopback address does not authenticate the process.
- Breakpoint commands send the selected file's absolute URL and line number to the local inspector. Source navigation requires an indexed workspace path and matching script content hash. Generated bundles, edited files, transpiled TypeScript, tagged source URLs and external modules may be hidden. Automatic source map URLs are ignored. For built software, open the generated JavaScript checkout that actually runs.
- **Inspect locals** shows primitive previews and type labels for objects. It requests own property descriptors on selected local scopes. It does not evaluate expressions, invoke getters, inspect globals or expand objects. Names matching common credential patterns are masked, but arbitrary strings can contain sensitive data. Keep your screen private. Debugger values stay in memory. There is no forwarding to Auri or an external provider.
- The client limits each message to 2 MiB and each command to six seconds. If a request exceeds limits, reconnect to a trusted process. Each connection tracks up to 16,000 candidate scripts, 32 breakpoints and 40 stops. At a stop, the debugger examines up to 64 frames and eight scripts, shows up to 24 matching frames, and previews up to 64 entries across four local scopes. Strings are clipped after 120 characters.

## Verification

Run `npm run test:run -- src/test/debugger.test.ts src/test/debugger-ui.test.tsx src/test/source-map.test.tsx` for the local inspector integration and UI tests. After a build, run `node scripts/debugger-smoke.mjs` in a graphical session to check the Electron workflow against a disposable Node process. Use a [test-driver package](release.md) for Playwright. The release build disables the main-process inspector used by Playwright.
