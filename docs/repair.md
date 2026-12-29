# Resolve a bug with Auri

Desktop users can let Auri try a bounded series of fixes against a reproducible bug. Auri first runs a check you provide, then asks your configured model for edits and tests each proposal in memory. Only a passing proposal reaches review. Saving always requires your approval.

## Generate and run a test locally

1. Open **Auri → Diagnose a bug** on desktop. Inspect a JS or TS file and choose **Add excerpt**. Include a named synchronous function export and any dependencies needed at runtime. You can leave the file read-only and the model unconfigured for this check.
2. Open **Resolve with Auri → Generate regression tests**. Choose the export. Auri reads the syntax of the selected excerpts locally and suggests example arguments. Adjust the JSON argument array and provide the correct result as a JSON number, string, boolean or null. For a function named `price`, try `[4]` and `16`. **Add case** offers another example, up to eight cases.
3. Choose **Generate test**, inspect the assertions, then choose **Use regression probe** or **Replace regression probe**. The generator supports simple parameter lists with up to twelve arguments and direct named exports, including arrow functions. For other synchronous APIs write the probe by hand. Inputs are examples. Confirm the expected behavior from the requirements.
4. Choose **Test original locally** to run in QuickJS against the selected files on disk. This ignores draft revisions and does not grant permission to edit. A failed assertion identifies a difference from your expectation. An error can indicate missing dependencies or unsupported syntax. You can reuse the probe when reviewing a local revision or in the model-assisted loop below.

**Node test file** previews a separate `node:test` file. Save it at the root of the checkout identified by the repository alias in the export picker. Running it outside Auri executes project code with normal user permissions. Only do so for trusted projects with the appropriate Node version and loader.

## Preserve a working example privately

**Keep a passing case private** adds a separate example in the generator. For instance, if four units cost 8 instead of 16 but an empty order already costs 0, enter `[4]` and `16` as the regression. Set private arguments to `[0]` and the private expected value to `0`. Choose **Generate test**, inspect both cases, then **Use regression probe and private check**. The Node test download contains only the public cases.

Alternatively, expand **Private check** and enter a separate synchronous probe under **Known-good behavior**. Import all modules that may change, directly or through a caller. Clear the field to remove the check. Keep the case out of the bug report, public probe and shared excerpts. Auri excludes the separate check from the provider message and the exported findings. The repair history records only its status.

**Test original locally** runs just the public probe. **Run repair loop** requires the public probe to reproduce a failure and the private check, when provided, to pass on the original before contacting the model. After a candidate passes the public probe, Auri runs the private check in fresh isolated guests against both versions. A failure or execution error stops the loop immediately. It never retries based on a private outcome. For the price example, a constant return value of 16 would satisfy the public probe and fail this check.

A successful proposal retains both fixed checks for **Run isolated check**. Only a verified proposal can reach the separate native write confirmation. Private checks apply to the repair loop. If you switch to a manual draft, review and verify that draft separately. The local check initially uses the regression probe. Edits to the local check survive proposal revisions and stay on this device. Use **Replace local check with regression probe** to discard those edits and reuse the public probe.

## Reproduce the problem

1. Open a local checkout. Choose **Auri → Diagnose a bug**. You can also [start with an investigation](intelligence.md) and choose **Continue in diagnosis**.
2. Describe the failure and the expected behavior. Configure a [trusted model connection](auri.md#connect-a-model-on-desktop) before choosing excerpts. Changing the endpoint clears the selected excerpts, the repair probe and the private check.
3. Use **Inspect pinned file** or **Trace locally**. Check the lines, then choose **Add excerpt**. Include dependencies needed to reproduce the problem. Allow edits only in the excerpts that may change. You can select up to eight files across [linked checkouts](linked.md) and edit up to five in one proposal.
4. Expand **Resolve with Auri**. Write a synchronous JavaScript or TypeScript [regression probe](verification.md) that loads an editable module and fails an assertion on the original code. For example, if four units should cost 16, include `price.js` from the primary project and use the following probe.

```js
import { price } from 'r0/price';
assert(price(4) === 16);
assert(price(0) === 0);
```

5. Choose one to three model requests. Two is the default. **Preview first repair request** shows the exact initial messages. Check the destination, report, paths, excerpts and probe for sensitive information. Choose **Run repair loop**.

The preflight runs locally in an isolated QuickJS worker. It uses the complete selected files on disk. No provider call occurs if the original passes, a module is missing, no editable module loads, or the program throws before completing a reproducible check. Include hidden dependencies in the selection or simplify the probe if the worker reports missing imports.

## Review attempts

The workflow has a 90-second deadline. Each request shares the bug report, approved excerpts with repository aliases and lines, edit permissions and the fixed probe. A retry adds the model's previous replacements and a status indicating a failed assertion or an execution error. Local compiler diagnostics, exception messages, project test logs and the rest of the files stay on the device. Provider fees and retention policies apply to every request received.

Each attempt starts from the same original sources. Auri validates exact replacements and read-only boundaries, runs the probe on the original and proposed files, and checks that the same assertion fails on the original. An invalid edit, a repeated proposal, a source change, a changed package mapping or an inconsistent baseline stops the loop. If a proposal skips the [failing assertion](verification.md#check-conditional-cases), review the probe before trying again. Two proposals that produce the same files count as a repeat even if the model selected different replacement ranges. **Cancel** stops outstanding work and discards pending edits. It cannot recall data already sent.

**Repair history** records the original outcome and each attempted proposal. If the budget runs out, revise the report or evidence and try again. If a proposal passes, review every diff and consider additional edge cases. A passing probe only covers its assertions. **Edit proposal locally** starts a separate draft that needs its own verification. **Save findings and diffs** exports the repair history and can include sensitive diagnostics or code.

Choose **Apply verified changes…** to confirm a write in the native dialog. Auri rechecks the selected files and package mappings before saving. **Undo last edit** works as long as the saved files still match and the session retains the undo record. If an Undo fails and Auri confirms that it restored the files, resolve the cause of the failure and retry Undo. Preserve important work in version control.

## Optional project tests

For verified proposals confined to the primary checkout, **Run project tests in Docker** compares a broader snapshot before and after the change. This is available for both manually drafted and model-assisted proposals. The model cannot choose the command, launch containers or inspect their output.

1. Use a trusted Linux or macOS machine with a local Docker daemon at `/var/run/docker.sock`. The Docker CLI must be installed at `/usr/local/bin/docker`, `/usr/bin/docker` or `/opt/homebrew/bin/docker`.
2. Choose an already installed Linux image with Node on its PATH and no declared volumes, for example `node:24` for a dependency-free project. The app pins the resolved image ID and disables pulling. For projects requiring dependencies, prepare a trusted image in advance with matching dependencies under `/opt/yggdrasil/node_modules` and npm available if needed. The test runner links this directory into the temporary workspace.
3. Select **node --test**, **npm test**, **npm run test:run** or **npm run check**. Choose **Review project checks…** and inspect the native confirmation before running code. Use only projects and images you trust. Tests and package scripts can execute arbitrary code in the container, read all included files and print sensitive information.
4. Inspect both exit codes and the test output. A zero exit code can include skipped tests. If the proposal fails or an approved check ends without a result, run a passing project check or revise the investigation before applying. Declining the confirmation leaves the previous result in effect. Project test output stays local and is excluded from the findings export.

Each run uses a fresh disposable container. The runner sends a JSON snapshot over standard input. There are no host mounts, external network, inherited host credentials or automatic dependency downloads. The process runs without root privileges or Linux capabilities on a read-only root filesystem with bounded temporary filesystems, 1 CPU, 512 MiB of memory and 96 processes. The test command has 45 seconds per version. The full action has a 135-second deadline. Only the first 32,000 bytes of output are shown. More than 4 MiB of output stops the run.

The snapshot includes up to 4,000 indexed JS, TS and JSON files and 16 MiB of source. Each original and proposed file must fit within 50,000 lines. Hidden paths, dependencies and common credential filenames are excluded. When the snapshot skips indexed files or folders, the confirmation and results show how many entries were excluded. A skipped folder counts once. Review test discovery in the output because omitted files can change coverage. Other files can still contain secrets. The snapshot normalizes line endings and omits non-code assets, ignored files, linked repositories and Git history. Refresh first if the checkout changed. An index revision during collection, approval, either run or before Apply invalidates the proposal. Choose **Revise investigation**, review the current source and verify a new proposal. Changes that have yet to reach the index can fall outside the test results. Run CI on the final commit for full coverage. Suites requiring network access, custom host services, omitted assets or more resources may fail in this environment.

## Reproduce the checks

`npm run test:run -- src/test/repair.test.ts src/test/diagnosis.test.ts` exercises the real QuickJS engine with a deterministic provider fixture. After building, run `node scripts/repair-smoke.mjs` in a graphical session to exercise the application through Electron, including a failed first attempt, successful retry, confirmation and undo. Set `YGGDRASIL_TEST_IMAGE` to an installed, trusted Linux Node image to include real local container checks in either test. No provider credentials are needed.

## Recover after an interruption

For a desktop edit or undo affecting multiple files, Auri writes a private recovery journal before replacing the first file. The journal stores absolute paths, file identities and content hashes under the application profile. Original bytes remain in temporary files beside the edited files. Protect the profile and all involved working copies. Keep the same folders mounted when restarting.

If an interruption leaves a pending journal, the next launch lists the affected files. **Restore originals** puts the pre-operation bytes back. **Keep current files** accepts the on-disk state, which can include a partially applied change. **Decide on restart** preserves the backups and postpones new multi-file edits. While recovery is pending, Auri also blocks single-file edits and Undo on the listed paths. You can still edit unrelated files individually. Review the actual diff and rerun tests after either recovery choice.

Recovery checks every file before restoring any. A different file, changed contents, missing recovery copy or unsafe path stops the operation. Preserve the journal and the remaining hidden `.auri-*.tmp` files. Compare them with your checkout and version control before manual recovery. Do not remove a journal until the affected sources are reconciled.

This is recovery from interrupted writes. Each rename is atomic on its own filesystem. The group can still be interrupted, and crashes before journal publication or during final cleanup can leave unreferenced temporary files. A failure to create a private journal or publish it with a filesystem hard link prevents the batch from starting.
