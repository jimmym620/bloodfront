#!/usr/bin/env bash
# Fails when big battles take far longer per tick than they should: 4,000 units packed onto the
# demo map, and 20,000 spread over a large generated field. The limits are loose, since CI
# machines vary: they catch an accidental O(n^2), not a few percent.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

# check <limit in ms per tick> <bench arguments...>
check() {
  local limit="$1" line ms
  shift
  line="$(./bloodfront bench examples/skirmish_demo "$@")"
  echo "$line"
  ms="$(printf '%s' "$line" | sed -n 's/.*"ms_per_tick":\([0-9.]*\).*/\1/p')"
  [ -n "$ms" ] || { echo "no ms_per_tick in the benchmark output" >&2; exit 1; }
  awk -v ms="$ms" -v limit="$limit" 'BEGIN { exit !(ms <= limit) }' || { echo "$ms ms per tick is over the limit of $limit" >&2; exit 1; }
}

check "${1:-12}" --units 4000 --ticks 60
# About six times what an Apple M6 takes.
check "${2:-28}" --field --units 20000 --ticks 40
