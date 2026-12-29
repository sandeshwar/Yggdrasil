#!/usr/bin/env bash
# Rust 1.88.0 with the wasm32-unknown-unknown target installed.
set -euo pipefail
cd "$(dirname "$0")"
target=wasm32-unknown-unknown
cargo +1.88.0 rustc --locked --offline --lib --release --target "$target" --target-dir target -- \
  -C strip=symbols -C link-arg=--max-memory=268435456 -C linker="$PWD/wasm-linker.sh"
dest=../../src/shared/cssParity
mkdir -p "$dest"
install -m 644 "target/$target/release/css_parity.wasm" "$dest/engine.wasm"
