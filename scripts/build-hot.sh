#!/usr/bin/env bash
# Builds a hot-reloadable native game logic dylib via `std.hot` (`--emit dylib`),
# and when `--wasm` or `--notify-ws` is passed, rebuilds `hosts/web/public/bloodfront_sim.wasm`
# and notifies a running authenticated WebSocket dev bridge to hot-reload connected browser tabs.
#
# Usage: scripts/build-hot.sh [package-dir] [--wasm] [--notify-ws ws://127.0.0.1:7337] [--token TOKEN]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

target="${1:-examples/skirmish_demo}"
shift $(( $# > 0 ? 1 : 0 ))
ws_url=""
ws_token="${BLOODFRONT_WS_TOKEN:-}"
build_wasm=0
while [ $# -gt 0 ]; do
  case "$1" in
    --wasm) build_wasm=1; shift 1 ;;
    --notify-ws) ws_url="$2"; build_wasm=1; shift 2 ;;
    --token) ws_token="$2"; shift 2 ;;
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

if [ "$build_wasm" -eq 1 ]; then
  "$root/scripts/build-wasm.sh" "$target"
fi

if [ -n "$ws_url" ] && command -v bun >/dev/null 2>&1; then
  connect_url="$ws_url"
  if [ -n "$ws_token" ] && [[ "$connect_url" != *"token="* ]]; then
    if [[ "$connect_url" == *"?"* ]]; then
      connect_url="${connect_url}&token=${ws_token}"
    else
      connect_url="${connect_url}?token=${ws_token}"
    fi
  fi
  bun -e '
    const ws = new WebSocket(process.argv[1]);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "reload_wasm" }));
      setTimeout(() => { ws.close(); process.exit(0); }, 150);
    };
    ws.onerror = (e) => {
      console.error("build-hot: ws notify failed", e?.message ?? "");
      process.exit(0);
    };
    setTimeout(() => process.exit(0), 1500);
  ' "$connect_url" || true
fi
