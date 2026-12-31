#!/usr/bin/env bash
# Builds a hot-reloadable native game logic dylib via `std.hot` (`--emit dylib`),
# and optionally rebuilds the browser WASM + notifies a running live WebSocket dev bridge.
#
# Usage: scripts/build-hot.sh [package-dir] [--notify-ws ws://127.0.0.1:7337]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

target="${1:-examples/skirmish_demo}"
shift $(( $# > 0 ? 1 : 0 ))
ws_url=""
while [ $# -gt 0 ]; do
  case "$1" in
    --notify-ws) ws_url="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

name="$(sed -n 's/^[[:space:]]*name:[[:space:]]*"\([^"]*\)".*/\1/p' "$target/package.blood" | head -n 1)"
[ -n "$name" ] || { echo "build-hot: $target/package.blood has no name" >&2; exit 2; }

ext="so"
if [ "$(uname -s)" = "Darwin" ]; then ext="dylib"; fi
out="target/hot/lib${name}.${ext}"
mkdir -p "$(dirname "$out")"

blood build "$target" --emit dylib -o "$out"
echo "hot dylib ready: $out ($(wc -c < "$out" | tr -d ' ') bytes)"

if [ -n "$ws_url" ] && command -v bun >/dev/null 2>&1; then
  bun -e '
    const ws = new WebSocket(process.argv[1]);
    ws.onopen = () => { ws.send(JSON.stringify({ type: "reload_wasm" })); setTimeout(() => { ws.close(); process.exit(0); }, 100); };
    ws.onerror = () => process.exit(0);
    setTimeout(() => process.exit(0), 1000);
  ' "$ws_url" || true
fi
