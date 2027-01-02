#!/usr/bin/env bash
# Builds the showcase and serves it: scripts/showcase.sh [--build] [vite options]
#   --build   write the finished page to examples/showcase/page/dist instead of serving it
set -euo pipefail
cd "$(dirname "$0")/.."
page="examples/showcase/page"

./scripts/build-wasm.sh examples/showcase "$page/public/bloodfront_sim.wasm"
cd hosts/web
[ -d node_modules ] || bun install --frozen-lockfile
if [ "${1:-}" = "--build" ]; then
  shift
  exec bunx vite build --config "../../$page/vite.config.ts" "$@"
fi
exec bunx vite --config "../../$page/vite.config.ts" --open "$@"
