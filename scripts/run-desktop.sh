#!/usr/bin/env bash
# Builds the native simulation and hosts/web, then runs the desktop app in debug mode.
# Usage: scripts/run-desktop.sh [app args...]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
"$root/scripts/build-desktop.sh" --inputs-only
export BLOODFRONT_SIM_BIN="$root/target/bloodfront/skirmish_demo"
exec cargo run --manifest-path "$root/hosts/desktop/src-tauri/Cargo.toml" -- "$@"
