# Verifying a fix in Auri

[Resolve with Auri](repair.md) can retry proposals against the same assertion and compare broader project test results in two local Docker containers.

Use a regression probe to check a specific behavior before applying a staged diagnosis. Auri tests two in-memory snapshots of the selected files. The original snapshot must fail an assertion and the proposal must pass. The run leaves the working tree untouched.

## Write a probe

Suppose a checkout app in `r0` calls a pricing library in `r1`. Include the caller, the library implementation, and any other files they import. Supporting files can stay read-only. Use the repository aliases shown in Auri.

```ts
import { total } from 'r0/order';
assert(total(4) === 17);
assert(total(0) === 1);
```

For a smaller reproduction, call the changed function directly.

```ts
import { price } from 'r1/src/price';
assert(price(4) === 16);
```

- Use synchronous JavaScript or TypeScript with ES modules. The runner rejects async functions, promises and dynamic imports in the probe and in modules it loads, even in unused functions. An immediately rejected promise can otherwise escape detection. The guest also blocks indirect access to the built-in Promise constructor and dynamic code generation through eval or function constructors. Attempting these operations invalidates the run even if the code catches the exception. The built-in `assert` expects the boolean `true`. Auri reports the first failing assertion by its execution order. If an exception is part of the bug, catch it in the probe and assert the expected outcome.
- Ordinary data such as `({ Promise: 8 }).Promise` and the string `"__auri16"` is allowed. Probe identifiers starting with `__auri` are reserved for assertion tracking. Calls such as `Promise.resolve(8)` still invalidate the run.
- Call `assert(condition)` directly. Auri cannot identify a failure through an alias, a callback such as `values.forEach(assert)`, or `assert.call(...)`. Rewrite such failures as direct assertions before verifying.
- Load every changed file in both runs, directly or through its callers. The verifier checks module loading, so design assertions that actually exercise the changed behavior. Include edge cases, and avoid clock or random values.
- Use virtual paths like `r1/src/price.ts` in the probe only. Source modules can use relative imports within a repository or a unique linked package name. Use `import type` for type-only dependencies.
- Only the selected files are available. The runner cannot install packages, find unselected files, interpret project-specific aliases, run CommonJS, or launch a test framework. No DOM, Node APIs, shell, network or filesystem bindings are exposed to the code.

### Check import targets

For a relative import such as `./fee`, Auri tries the supported file extensions before directory entries. If the index resolves that import to `fee.tsx`, select that file. Selecting only `fee/index.ts` leaves the import unavailable. A relative `.js` import can resolve to the corresponding `.ts` source. Inferred paths must agree with the workspace index. For a new relative import, name the exact selected file including its extension.

Bare package imports require the selected entry file itself. If a manifest declares an export map, its root must permit an ES module import. Resolution follows the declared order of Node 24 conditions, including `module-sync`. A subpath-only map, blocked root or missing export target prevents verification through that name.

Without an export map, Auri checks the legacy `main` and root index before considering source-only hints. A missing `main` target can fall back to `index.js` once Auri confirms the earlier candidates are absent. An excluded, unreadable or symlinked entry blocks that fallback even if navigation suggests the index file. Auri rechecks those absences before and after you approve a write.

### Check conditional cases

The proposal must reach the same direct `assert` call that first failed on the original. If that call failed on its second visit in a loop, it must run at least twice on the proposal. Skipping that visit produces an error and stops automatic repairs for review. Other assertions can run fewer times.

Auri counts visits at each call site. It cannot tell whether a loop or helper received the same inputs in the same order. For example, filtering out missing prices could shift another item into the failing position. Assert the expected number of items and check each important input explicitly.

## Read the comparison

| Original             | Proposal    | Interpretation                                                                                                |
| -------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| Failed               | Passed      | The probe reproduced the bug and passed with the proposed changes. Review the diff before confirming a write. |
| Passed               | Passed      | The probe did not reproduce the bug. Check the inputs and expected output.                                    |
| Either               | Failed      | A proposed behavior still fails. Inspect the reported assertion and revise the change.                        |
| Error on either side |             | Resolve syntax errors, missing imports, uncaught exceptions or runtime limits and repeat.                     |
| Syntax only          | Syntax only | An empty probe checks transpilation only. No code ran.                                                        |

Only the first result enables applying the diagnosis. If reindexing redirects a package entry or makes its name ambiguous, start a new diagnosis with the current package mapping. A passing probe covers its assertions. Run the project’s own type checks, integration tests and CI before merging.

## Execution boundaries

The desktop controller supplies full source snapshots for the files selected by excerpt. The local worker transpiles each file with TypeScript’s isolated transpiler, without loading project configuration. Each version runs in a fresh QuickJS WebAssembly instance with its own module map. The probe stays local. No project scripts or external commands run during verification. Guest exception text stays inside the runtime.

The engine accepts up to 12 files and 1 MiB of source per version. The diagnosis interface selects up to eight files. A probe can contain up to 8,000 characters. Each QuickJS runtime has a 16 MiB allocation limit, a 256 KiB stack limit and a 350 ms execution deadline. The desktop terminates the worker after 12 seconds including startup and transpilation. Cancellation also terminates the worker.

For development, run `npm run test:run -- src/test/verification.test.ts` for the engine and `node --test scripts/verification.test.mjs` after building the desktop main process for worker integration.
