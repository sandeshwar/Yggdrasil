# CSS Parity 0.3.0

The native CLI and Yggdrasil's WebAssembly engine share the parser, token
inventory, 13 rules and agent JSON formatter. See [CHANGES.md](CHANGES.md)
for CLI behavior and source suppression examples.

## Rebuild the engine

Use Rust 1.88.0 with the `wasm32-unknown-unknown` target. From this directory run

```sh
CARGO_BUILD_JOBS=1 cargo +1.88.0 test --locked -- --test-threads=1
./build-wasm.sh
```

The script builds offline and replaces `src/shared/cssParity/engine.wasm` in
the repository. It strips symbols and sets a 256 MiB maximum linear memory.
The linker wrapper removes Rust's two default global exports.

## Host contract

Instantiate once per audit. Write the UTF-8 JSON request to the address
returned by `alloc(nbytes)`, then call `audit(ptr, nbytes)`. Read
`result_len()` bytes at the returned address. Reacquire `memory.buffer`
after calls that can grow memory. A null allocation means the request exceeds
32 MiB. Parsing or configuration errors return a JSON object with an `error`
string.

Supply `files` with root-relative `path`, raw `text` and the nearest package
directory in `package` (empty for root). The host selects supported files.
Optional `config` is raw JSON. Supply a `tokens` object mapping exact configured
paths to raw JSON strings. The engine has no imports and performs no I/O.

Reports omit source context and agent instructions. Patch offsets count UTF-8
bytes. The optional `ruleId` and `severity` fields select locations before
the 500 finding limit. With either filter, `summary.matchedFindings` gives the
matching count before the limit and `summary.truncated` describes the selection.
Severity, rule and total counts always cover the full audit.
The host and engine limit scans to 2,000 files, 512 KiB per file and 4 MiB
of source. A separate budget limits expanded selectors and cross-file indexes.
Check warnings for partial scans, shortened fields, omitted oversized patches
and shortened token inventories. Reports over 4 MiB return an error.
