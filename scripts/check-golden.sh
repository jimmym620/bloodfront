#!/usr/bin/env bash
# Replays each example natively and compares its state hash with scripts/golden-hashes.json,
# which scripts/build-wasm.sh holds the WebAssembly build to as well.
# After an intended change to the simulation: scripts/check-golden.sh --update
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
golden="scripts/golden-hashes.json"
# The same seed and length as the smoke test in build-wasm.sh.
seed=42
ticks=1200

failed=0
hashes=()
for name in defilade_fixture skirmish_demo crossing_fixture; do
  hash="$(./bloodfront sim "examples/$name" --seed "$seed" --ticks "$ticks" --metrics json | sed -n 's/.*"state_hash":"\([0-9a-f]*\)".*/\1/p')"
  [ -n "$hash" ] || { echo "$name: no state hash in the metrics" >&2; exit 1; }
  hashes+=("  \"$name\": \"$hash\"")
  expected="$(sed -n "s/.*\"$name\": \"\([0-9a-f]*\)\".*/\1/p" "$golden" 2>/dev/null || true)"
  if [ "${1:-}" != "--update" ] && [ "$hash" != "$expected" ]; then
    echo "$name: replay hash $hash, expected ${expected:-none}" >&2
    failed=1
  else
    echo "$name: $hash"
  fi
done

if [ "${1:-}" = "--update" ]; then
  { echo '{'; printf '%s,\n' "${hashes[@]}" | sed '$ s/,$//'; echo '}'; } > "$golden"
fi
exit "$failed"
