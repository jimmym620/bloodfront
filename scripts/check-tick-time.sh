#!/usr/bin/env bash
# Fails when 4,000 units take far longer per tick than they should. The limit is loose, since CI
# machines vary: it catches an accidental O(n^2), not a few percent.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
limit_ms="${1:-12}"
line="$(./bloodfront bench examples/skirmish_demo --units 4000 --ticks 60)"
echo "$line"
ms="$(printf '%s' "$line" | sed -n 's/.*"ms_per_tick":\([0-9.]*\).*/\1/p')"
[ -n "$ms" ] || { echo "no ms_per_tick in the benchmark output" >&2; exit 1; }
awk -v ms="$ms" -v limit="$limit_ms" 'BEGIN { exit !(ms <= limit) }' || { echo "$ms ms per tick is over the limit of $limit_ms" >&2; exit 1; }
