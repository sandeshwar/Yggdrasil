# Auri

For stack traces, captured spans and failing CI checks, start with [Trace a failure](incident.md). Inspect ranked hypotheses, build a regression test or [save a local checkpoint](incident.md#keep-a-checkpoint) and resume later.

For a reproducible defect, [run a bounded repair loop](repair.md) with a fixed assertion and review the proposed diff.

Auri combines local checks with optional model-assisted investigation. The application never needs a model to open or explore a repository. **Auri** works on the selected file and line. From Source, use **Ask Auri at cursor**. From an eligible review patch, **Ask Auri** also makes that comparison available for selection.

For an open-ended question, use [Investigate with Auri](intelligence.md) to search by meaning, follow callers, inspect tests and collect excerpts. On desktop you can save notes for this checkout, choose excerpts for a read-only model investigation and continue into diagnosis.

## Keep an investigation open

Select **Auri** in the workspace header or press **⌘ J** on macOS or **Ctrl J** elsewhere. The dock sits beside the active view. **Expand Auri** gives answers and diffs more room. On a narrow screen the dock fills the workspace. Hide it to resume browsing. Hiding the panel preserves the draft and any running request. Use **Cancel** to stop a request.

The pin at the top identifies the file and line being analyzed. Follow a citation to inspect the source, callers or impact without changing the pin. Choose **Use selection** to switch to the workspace selection. **Ask Auri** on a symbol, call, resolved stack frame, trace location or patch pins it directly. Switching targets resets the draft, context choices and pending edit. A recorded span provides a source location only. It does not share the recording.

In the browser, type a feature or identifier in the chat box to search the local index. Try `useCounter` in the demo. Select a match to open its source. Each search runs independently. If a search fails, the last successful result stays available for navigation and export.

Auri keeps the last twelve answers for this workspace session with links to their source locations. Automatic indexing preserves the conversation and Activity recording, including replies that arrive during an update. Visible history stays local by default. On desktop, **Follow up** focuses the composer and selects **Previous answer**. This includes the previous question, file path and up to 6,000 characters of the previous answer. The **Previous answer** chip shows which question you are following up on. Remove it to send an independent question. A successful send clears this selection. Inspect the preview before switching providers or discussing sensitive code. Older answers cannot apply edits. Manually refreshing the index, applying a change or opening another workspace discards the conversation. The desktop keeps your model connection.

Use **New chat** and confirm **Start new chat** to clear the thread, draft, attachments and pending edit. The pinned location and model connection stay in place. Sharing resets to its defaults, with **Graph and checks** selected on desktop.

Model replies support formatted text, tables and code blocks. **Copy code** copies the contents of one block. **Copy response** copies the original Markdown. Links, images and HTML in model text stay inactive. Use the separate source citations to open files.

## Review changes as you work

In a desktop checkout, update the index after editing files or enable automatic updates. The number beside **Auri** indicates local checks worth reviewing. Open **Auri → Since last index** for the most recent update. Auri checks changed files and a sample of surviving importers of removed files even while the dock is closed. Unresolved relative imports, cycles, repeated code, files with many dependents and possible test gaps take priority. Findings describe the current snapshot. They can predate your edit.

- Expand a file to inspect a source line, see downstream impact or open a suggested test. A linked test name does not establish coverage.
- Choose **Investigate change** to run a local investigation from the cited file and line. Review the resulting excerpts before any optional model follow-up.
- Choose **Test or repair** to preview the affected source in diagnosis. **Add excerpt** selects the displayed lines. Editing is disabled until you allow it. [Generate a regression test](repair.md#generate-and-run-a-test-locally) to check the original behavior without sending any code.
- The change review runs locally without executing code, contacting a model or writing to the checkout. Automatic updates preserve the open editor and clear consent to share the pinned source range, since line numbers may have moved. You can keep typing while the pinned file reloads. Sending waits for the current file and selected evidence. If the file is unavailable, select a current file and choose **Use selection**. Review draft evidence before sending. Stale excerpts must be selected again.

Each new snapshot supersedes the previous background queue. After a 300 ms pause, Auri inspects one file at a time. It starts at most 12 inspections and stops starting new ones after 1.8 seconds. The index and individual checks have their own sampling limits. For larger edits, open the files that matter most to inspect them individually. The count shows flagged files in the sample, or a single reminder if files left the index without any other flags.

## Trace a feature across files

1. Expand **Investigate a feature** and search for a feature, identifier or short question. Try `Where does useCounter work?` in the demo. Press **Find** to query the local index. The ranking combines literal symbol, filename and source matches. It splits camel case and underscores and prioritizes definitions. It does not use embeddings or require a model.
2. Open a result in Source or use its arrow to preview nearby lines. Direct importers, dependencies and possible tests appear alongside the matches. Choose an import to inspect the connecting line. Follow repeated six-line blocks into both files to check for duplication.
3. **Save brief** exports a local text report with search terms, paths, line numbers, relationships and verification suggestions. It excludes raw source lines and conversation messages. Check the terms and names before sharing.
4. To ask a model on desktop, configure it first. Choose lines in a preview and click **Attach to request**. You can also inspect the current workspace selection while keeping Auri pinned to another file. Select up to four read-only excerpts of up to 17 lines and 4,000 characters each. **Draft question** replaces the draft with a suggested question about the search. It does not attach search results.
5. Check **Preview request** before sending. The app checks all attachments against one index revision. If it changes before sending or accepting an edit, review the source and ask again. While indexing is in progress, wait for it to finish. An unchanged scan allows you to retry the same edit. Attachments remain selected for follow-ups until removed, the endpoint or target changes, or the session resets. Only the pinned file’s separately enabled **Source excerpt** can be edited.
6. A model may return up to three local search suggestions and five checks. Click a suggested search to inspect additional evidence. Pressing Enter in the composer or clicking **Send to model** shares the question and selected evidence. Checklist marks are manual and reset with the answer. **Save findings** exports the response, linked findings and suggested checks. Model output can quote sensitive code.

Each query uses up to five distinct terms of 3–80 characters and at most 40 hits per term and search category. The report shows up to 12 matching files, 8 neighbors, 60 import links and 10 duplicate pairs. The duplicate scan is limited to 768 KiB total and 3,000 lines per file. Large or stale results can be partial. Likely test names do not prove coverage.

## Local checks

These run in the workspace worker in browser and desktop modes. Inspect import cycles, repeated imports, unresolved relative imports and likely tests. Repeated blocks are six consecutive lines with matching text after trimming line edges. Auri checks at most 3,000 lines in the current file and in each of up to 12 direct neighbors within a combined 512 KiB neighbor budget. It skips long or trivial windows. It reports one example per file and at most ten overall. Similarity, duplication across unrelated files and semantic equivalence need further review.

## Connect a model on desktop

Open **Auri → Set up a model** at the top of the side panel. Local checks, search and tracing remain available without a connection. If a model is already configured, open **Model connection** to change it.

1. Choose a provider. For local MLX or Ollama servers, select **Ollama / Chat Completions**. You can enter the server address, the API base (`http://127.0.0.1:11434/v1`) or the full endpoint (`http://127.0.0.1:11434/v1/chat/completions`). Auri expands a server address or `/v1` base using the selected API and shows the exact destination before sending. Check the destination before entering an API key.
2. Enter the key without a Bearer prefix, or choose **Continue with ChatGPT** for an eligible ChatGPT account. With ChatGPT, complete sign-in in the system browser and approve plan usage. This is a separate option from the OpenAI API key presets.
3. Choose **Fetch models** and select a model, or enter its exact ID manually. **Refresh models** updates the list without replacing your choice. A model marked **unlisted** might no longer be available. Use **Enter ID manually** if the server omits a model you can access. Changes save automatically. Choose **Done** to collapse the settings.

| Provider                  | How Auri connects                                                                                                                                                                                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ollama / Chat Completions | Local or compatible Chat Completions endpoint. A local server can work without a key.                                                                                                                                                                                                          |
| OpenAI                    | [Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses) or [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) with an API key. Both presets allow a compatible endpoint.                           |
| ChatGPT                   | [ChatGPT sign-in and plan usage](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) through the public Responses API. Use **Sign out** to end the local session.                                                                                               |
| Anthropic                 | [Claude Messages](https://platform.claude.com/docs/en/api/messages/create) with a developer API key, or a compatible Messages endpoint.                                                                                                                                                        |
| OpenCode and OpenCode Go  | [Separate model catalogs](https://opencode.ai/docs/console/api/models/) and [inference routes](https://opencode.ai/docs/console/api/inference/). Both allow public browsing. Enter an OpenCode API key to see workspace access and send questions. Use the model ID without a provider prefix. |
| OpenRouter                | [Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion) with an OpenRouter key.                                                                                                                                                                         |

Model discovery makes a GET request with your selected credentials and no project data. For compatible endpoints, Auri replaces the final `/chat/completions`, `/responses` or `/messages` with `/models`. Hover over the fetch button to check the URL. Auri reads up to ten pages and 2,000 IDs within 15 seconds. Some providers list models that cannot answer text questions. If discovery fails, check the endpoint and key or use manual entry.

### Ask a question

1. Choose Explain, Debug, Improve, Architecture or Review, or write your own question. For example, ask which callers would observe a behavior change and what test would catch it.
2. Open **+ Context** to choose what to send. The chips above the input show your selections. Click a context chip to remove it. For attached files, click the filename to inspect it or the × to remove it. Open **Preview request** to see the exact content. **Graph and checks** includes paths, identifiers, import text, relationships and local diagnostics. The source excerpt, previously pasted stack trace, Git diff and previous response are opt-in. The excerpt is capped at 120 lines and 24,000 characters. Review includes at most the first 100 diff rows. Change the first line and number of lines to isolate an issue. Check the exact destination, remove secrets and follow the repository's data policy.
3. Press Enter or select the **Send to model** arrow. Shift+Enter adds a line. The request always includes the system instructions, question, relative file path and pinned line, even with all optional context removed. The source excerpt has its own starting line. There is no automatic provider selection or external fallback. Cancel stops the local request. Data already sent may still be retained by the endpoint.
4. Check any citations against source. Auri checks that a linked path and line exist in the index. It cannot establish whether the model's explanation is correct. Follow a finding into source, calls, impact or the map.

### Remember or remove a connection

Auri remembers one provider, endpoint, model and API key per desktop profile. Opening a different repository, refreshing the index and restarting the app reuse that connection. Auri keeps the endpoint exactly as entered and shows the resolved request URL before sending. Restoring a connection does not contact the provider. Conversations, attachments and permission to share code stay separate from the saved connection.

- Open **Model connection** to change the model. The password field indicates when a key is saved. Type a replacement or select **Remove saved key** to keep the provider, endpoint and model without credentials.
- Changing the provider or endpoint clears the key, model and selected attachments. It also deselects the source excerpt, stack trace, previous answer and Git diff. Changing the pasted stack trace deselects it.
- **Clear settings** forgets the connection across all workspaces. The next time you open Auri, choose **Set up a model** to connect again.

With [profile protection](profile.md), the desktop encrypts the connection, including API keys and ChatGPT credentials. A restored API key stays in the desktop process. It can be used only with its saved provider and destination. If a new profile has no supported credential store, only the provider, endpoint and model persist. Auri warns you that keys and sign-in last until you quit. If an existing protected profile cannot be unlocked, Auri preserves the saved connection until you unlock the profile or explicitly clear settings.

ChatGPT sign-in resumes with a fresh local session handle. Auri saves renewed tokens in the encrypted connection. If the provider expires or revokes the session, sign in again. **Sign out** ends the local session and requests revocation. If offline, you can also disconnect the app in ChatGPT settings. A separate registration file, `chatgpt-clients.json`, keeps the host ID, issued client IDs and hashed account identifiers so a future sign-in can reuse the registration.

Use trusted installations and endpoints. A remote provider may charge for a request. Browser investigations and search run locally. Provider access requires desktop.

The desktop process sends a POST for inference. ChatGPT uses streaming and waits for a completed response before displaying text or staging a proposal. Other providers use a non-streaming request. Responses API requests set `store` to `false`. It accepts HTTPS or HTTP on localhost, 127.0.0.1 or [::1]. Credentials embedded in a URL, query parameters, fragments and redirects are rejected. A request times out after 90 seconds. An answer can contain up to 64,000 characters. The response size limit is 512 KiB for ordinary completions and 4 MiB for a ChatGPT event stream or one catalog page. Plain text is displayed as text. Structured answers can include a list of path-and-line findings and one proposed replacement. Source, stack traces and model outputs may contain misleading instructions. Auri never acts on these instructions automatically. Only an explicit verification request runs selected code in the isolated runner.

## Diagnose a bug

Choose **Diagnose a bug** after opening your own folder in the desktop app. This opens a separate investigation and expires any pending single-file suggestion. A diagnosis uses the same connection settings as regular questions. A model is optional.

1. Enter a bug report with observed and expected behavior. Use **Link repository** for related checkouts. Search with **Trace locally**. Repeat the search after a repository update to get current destinations. The search uses the first 256 characters of the report unless you supply a search phrase. [Read about package links, search limits and refresh](linked.md).
2. Inspect a match or the pinned file. Adjust the line range, reload and review it. Select **Allow edits** only on excerpts that should be eligible for changes. Choose **Add excerpt**. Include read-only dependencies needed to exercise the fix. Select one excerpt per file, up to eight files, 120 lines and 8,000 characters per excerpt.
3. For a model request, configure the connection first. Changing the endpoint clears selected excerpts and drafts. **Preview model request** shows the instructions, bug report, aliases, relative paths, selected lines and edit permissions. Select **Ask for diagnosis** to send. Review the cited lines and suggested checks. Auri filters citations to the selected line ranges. A single invalid replacement rejects the entire group of edits.
4. To work offline, expand an editable excerpt under **Evidence**, change the text and choose **Review local changes**. You can also use **Edit proposal locally** to start from model suggestions. This replaces local drafts for the proposed files. A model replacement can contain up to 16,000 characters. A full local revision can contain up to 24,000 characters including the unchanged excerpt around the replacement. After a primary or linked index update, use **Compare current lines** to review selected source. Replacing the same range preserves your revision. A different range requires you to confirm discarding the draft. A later model request uses the original excerpts. Local revisions and regression checks stay out of that request.
5. Review the complete diffs. **Save findings and diffs** exports a JSON file that can contain private source code. To verify, write a synchronous JS or TS check and choose **Run isolated check**. Only the selected files are available, including the lines outside their excerpts. Both versions must load every changed file. Read the [verification guide](verification.md) for limits and examples.
6. **Apply verified changes…** becomes available when an assertion fails on the original and the proposal passes. Confirm the affected paths in the native dialog. Use **Undo last edit** in Auri to restore the batch before changing any of those files. Unlinking a repository affected by the last edit clears that undo record.

The diagnosis workflow supports up to five file changes, one exact replacement per file. Each diff must fit the review limits. Editing through this workflow currently requires JS or TS modules that the isolated runner supports. Search and analysis work across indexed languages. Run the project’s own checks before merging.

The desktop process rechecks the original snapshots, stages all changes and recovery copies, and replaces individual files by rename. On failure it attempts to restore earlier files. If another writer intervenes and prevents safe restoration, inspect the reported recovery paths and refresh before continuing. A crash may leave a partial batch or temporary sibling files named `.auri-<uuid>.tmp`. Review both working trees with version control. File replacement has the same ownership and metadata limitations as single-file edits.

## Applying a single-file suggestion

An edit requires an explicitly shared source excerpt and an indexed, writable, non-demo file. The model supplies a reason and an exact before/after block. The application chooses the target from the open file. It rejects ambiguous matches, incomplete previews, unsupported encodings and large changes. Review the complete diff, then use **Apply edit…** and confirm in the native dialog. No shell, Git operation, package install or test is triggered by a model answer.

Before replacement, the app checks file identity, permissions and contents again. It refuses symbolic links, hard links, read-only files and changed snapshots. It writes a temporary sibling file and renames it over the original. This preserves UTF-8 BOM, ordinary permission bits and consistent LF or CRLF endings. Replacement can lose ACLs, extended attributes and other filesystem metadata. Work on a local, trusted checkout without concurrent writers. An editor with unsaved changes cannot be detected. Review the Git diff and run the project's tests after saving.

**Undo last edit** restores the previous file contents if the saved file still matches. Undo history holds a single edit in memory. A later edit replaces it. Closing the app or switching workspaces clears it. Use version control for durable recovery.

## Session recording

On desktop, [Review → Activity](activity.md) can replay a local recording of Auri outcomes. It includes relative paths, timestamps and fixed descriptions. These events stay in memory across index refreshes and edits and end on workspace change, app close or **Erase recording**. Use a separate recording for durable history.

## Verification

`npm run test:exploration` runs a disposable, local Chat Completions fixture. It tests discovery and refresh without sending evidence, checks the outgoing context, verifies that the key only reaches the authorization header, rejects a confirmation, accepts a second one, and compares the restored file byte for byte. This test verifies the protocol and review flow. The restart check also switches workspaces, reopens the same disposable profile, verifies authentication against a local Responses fixture and checks that cleared settings stay cleared. Model quality and provider-specific compatibility require separate evaluation.

`npm run test:diagnosis` exercises the desktop workflow with two temporary checkouts and a local model fixture. It checks the outgoing excerpts, revises a proposal offline, tests a weak assertion and a regression, and verifies both files after decline, apply and undo.
