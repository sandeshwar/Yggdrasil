# Auri

Auri combines local checks with optional model-assisted investigation. The application never needs a model to open or explore a repository. **Auri** works on the selected file and line. From Source, use **Ask Auri at cursor**. From an eligible review patch, **Ask Auri** also makes that comparison available for selection.

## Keep an investigation open

Select **Auri** in the workspace header or press **⌘ J** on macOS or **Ctrl J** elsewhere. The dock sits beside the active view. **Expand Auri** gives answers and diffs more room. On a narrow screen the dock fills the workspace. Hide it to resume browsing. Hiding the panel preserves the draft and any running request. Use **Cancel** to stop a request.

The pin at the top identifies the file and line being analyzed. Follow a citation to inspect the source, callers or impact without changing the pin. Choose **Use selection** to switch to the workspace selection. **Ask Auri** on a symbol, call, resolved stack frame, trace location or patch pins it directly. Switching targets resets the draft, context choices and pending edit. A recorded span provides a source location only. It does not share the recording.

Auri keeps the last twelve answers for this workspace session with links to their source locations. **Follow up** opens a blank question and selects **Previous answer**. This includes the previous question, file path and up to 6,000 characters of the previous answer. Inspect the preview before switching providers or discussing sensitive code. Older answers cannot apply edits. Refreshing the index, applying a change or opening another workspace discards the conversation and connection settings.

## Local checks

These run in the workspace worker in browser and desktop modes. Inspect import cycles, repeated imports, unresolved relative imports and likely tests. Repeated blocks are six consecutive lines with matching text after trimming line edges. Auri checks at most 3,000 lines in the current file and in each of up to 12 direct neighbors within a combined 512 KiB neighbor budget. It skips long or trivial windows. It reports one example per file and at most ten overall. Similarity, duplication across unrelated files and semantic equivalence need further review.

## Connect a model on desktop

1. Open **Auri → Model connection**. Supply the full Chat Completions endpoint, including the path. Examples include `http://127.0.0.1:11434/v1/chat/completions` for a local Ollama server and `https://api.openai.com/v1/chat/completions` for a compatible hosted model. Enter the exact model identifier provided by the server. For an authenticated endpoint, enter the key without a Bearer prefix.
2. Choose Explain, Debug, Improve, Architecture or Review, or write your own question. For example, ask which callers would observe a behavior change and what test would catch it.
3. Select context and expand **Preview request**. **Graph and checks** includes paths, identifiers, import text, relationships and local diagnostics. The source excerpt, previously pasted stack trace, Git diff and previous response are opt-in. The excerpt is capped at 120 lines and 24,000 characters. Review includes at most the first 100 diff rows. Change the first line and number of lines to isolate an issue. Check the exact destination, remove secrets and follow the repository's data policy.
4. Select **Send to model**. The request always includes the system instructions, question, relative file path and line. There is no automatic provider selection or external fallback. Cancel stops the local request. Data already sent may still be retained by the endpoint.
5. Check any citations against source. Auri checks that a linked path and line exist in the index. It cannot establish whether the model's explanation is correct. Follow a finding into source, calls, impact or the map.

Connection settings and keys stay in working memory for this workspace session. Refreshing or changing workspaces resets them. Editing the endpoint clears the key and deselects the source excerpt, stack trace, previous answer and Git diff. Changing the pasted stack trace also deselects it. These values are accessible to the running renderer. Only use trusted installations and endpoints. A remote provider may charge for a request. The browser app only exposes local checks.

The desktop process makes a non-streaming POST. It accepts HTTPS or HTTP on localhost, 127.0.0.1 or [::1]. Credentials embedded in a URL, query parameters, fragments and redirects are rejected. A request times out after 90 seconds. The response limit is 512 KiB, with up to 64,000 characters in `choices[0].message.content`. Plain text is displayed as text. Structured answers can include a list of path-and-line findings and one proposed replacement. Source, stack traces and model outputs may contain misleading instructions. They are never executed by the assistant.

## Applying a suggestion

An edit requires an explicitly shared source excerpt and an indexed, writable, non-demo file. The model supplies a reason and an exact before/after block. The application chooses the target from the open file. It rejects ambiguous matches, incomplete previews, unsupported encodings and large changes. Review the complete diff, then use **Apply edit…** and confirm in the native dialog. No shell, Git operation, package install or test is triggered by a model answer.

Before replacement, the app checks file identity, permissions and contents again. It refuses symbolic links, hard links, read-only files and changed snapshots. It writes a temporary sibling file and renames it over the original. This preserves UTF-8 BOM, ordinary permission bits and consistent LF or CRLF endings. Replacement can lose ACLs, extended attributes and other filesystem metadata. Work on a local, trusted checkout without concurrent writers. An editor with unsaved changes cannot be detected. Review the Git diff and run the project's tests after saving.

**Undo last edit** restores the previous file contents if the saved file still matches. Undo history holds a single edit in memory. A later edit replaces it. Closing the app or switching workspaces clears it. Use version control for durable recovery.

## Verification

`npm run test:exploration` runs a disposable, local Chat Completions fixture. It checks the outgoing context, verifies that the key only reaches the authorization header, rejects a confirmation, accepts a second one, and compares the restored file byte for byte. This test verifies the protocol and review flow. Model quality and provider-specific compatibility require separate evaluation.
