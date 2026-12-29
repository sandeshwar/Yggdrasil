#!/usr/bin/env bash
# rustc exports two linker globals by default. Keep only the public ABI and
# fail at link time on unresolved symbols instead of importing host functions.
set -euo pipefail
args=()
for arg in "$@"; do
  case "$arg" in
    --export=__heap_base|--export=__data_end|--allow-undefined) ;;
    *) args+=("$arg") ;;
  esac
done
exec rust-lld "${args[@]}"
