#!/usr/bin/env bash
# Builds engine/sim to hosts/web/public/bloodfront_sim.wasm and smoke-tests its exports.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

out="hosts/web/public/bloodfront_sim.wasm"
mkdir -p "$(dirname "$out")"
rm -f "$out"
blood build engine/sim --target wasm32-unknown-unknown --emit cdylib -o "$out"
[ -s "$out" ] || { echo "build produced no $out" >&2; exit 1; }
echo "$out: $(wc -c < "$out" | tr -d ' ') bytes raw, $(gzip -9 -c "$out" | wc -c | tr -d ' ') bytes gzipped"

js="$(command -v node || command -v bun)" || { echo "node or bun is required for the smoke test" >&2; exit 1; }
"$js" - "$out" <<'JS'
const fs = require("node:fs");
const assert = require("node:assert/strict");

(async () => {
  const path = process.argv.at(-1);
  const module = await WebAssembly.compile(fs.readFileSync(path));
  assert.deepEqual(WebAssembly.Module.imports(module), [], "the sim must not import anything");
  const { exports: w } = await WebAssembly.instantiate(module, {});
  w.__wasm_call_ctors?.();

  const alloc = (floats) => {
    const ptr = w.blood_alloc(floats * 4, 16) >>> 0;
    assert.notEqual(ptr, 0, "blood_alloc failed");
    return ptr;
  };
  const floats = (ptr, n) => new Float32Array(w.memory.buffer, ptr, n);

  const a = w.bf_create(42n);
  const b = w.bf_create(42n);
  assert.ok(a !== 0n && b !== 0n && a !== b);
  assert.equal(w.bf_grid_size(), 64);
  assert.equal(w.bf_cell_size(), 2);
  const units = w.bf_unit_count(a);
  assert.equal(units, 24);

  const hPtr = alloc(4096);
  const iPtr = alloc(units * 8);
  assert.equal(w.bf_write_heights(a, hPtr, 4096), 4096);
  const heights = floats(hPtr, 4096);
  assert.ok(heights.every((h) => h >= 0 && h < 13));
  assert.ok(Math.max(...heights) > 10);

  assert.equal(w.bf_write_instances(a, iPtr, units * 8), units);
  const before = floats(iPtr, units * 8).slice();
  const hashA = w.bf_step(a, 300);
  assert.notEqual(hashA, 0n);
  assert.equal(w.bf_step(b, 300), hashA, "same seed must replay");
  assert.equal(w.bf_state_hash(a), hashA);
  assert.equal(w.bf_tick(a), 300n);
  assert.equal(w.bf_write_instances(a, iPtr, units * 8), units);
  const after = floats(iPtr, units * 8);
  assert.ok(after.every(Number.isFinite));
  assert.ok(after.some((v, i) => v !== before[i]), "units must move");

  assert.equal(w.bf_destroy(a), 1);
  assert.equal(w.bf_destroy(a), 0);
  assert.equal(w.bf_destroy(b), 1);
  assert.equal(w.bf_step(a, 1), 0n);
  w.blood_free(hPtr, 4096 * 4);
  w.blood_free(iPtr, units * 8 * 4);
  console.log(`wasm smoke ok: seed 42, 300 ticks, hash ${BigInt.asUintN(64, hashA).toString(16)}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
JS
