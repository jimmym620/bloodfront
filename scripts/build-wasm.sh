#!/usr/bin/env bash
# Builds a scenario to hosts/web/public/bloodfront_sim.wasm and smoke-tests its exports.
# Usage: scripts/build-wasm.sh [package-dir]   (default: examples/skirmish_demo)
# The package must export the bf_* ABI; see examples/skirmish_demo/web.blood.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

target="${1:-examples/skirmish_demo}"
out="hosts/web/public/bloodfront_sim.wasm"
mkdir -p "$(dirname "$out")"
rm -f "$out"
blood build "$target" --target wasm32-unknown-unknown --emit cdylib -o "$out"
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
  const width = w.bf_grid_width(a);
  const depth = w.bf_grid_depth(a);
  const cell = w.bf_cell_size(a);
  assert.ok(width >= 2 && depth >= 2 && cell > 0, "the scenario needs a heightfield");
  assert.ok(Number.isFinite(w.bf_origin_x(a)) && Number.isFinite(w.bf_origin_z(a)));
  const units = w.bf_unit_count(a);
  assert.ok(units > 0, "the scenario needs units");

  const samples = width * depth;
  const hPtr = alloc(samples);
  // Room for units that arrive mid-battle (drop pods).
  const capacity = units * 4;
  const iPtr = alloc(capacity * 8);
  assert.equal(w.bf_write_heights(a, hPtr, samples), samples);
  assert.equal(w.bf_write_heights(a, hPtr, samples - 1), 0, "a short buffer must be refused");
  const heightsBefore = floats(hPtr, samples).slice();
  assert.ok(heightsBefore.every(Number.isFinite));

  assert.equal(w.bf_write_instances(a, iPtr, capacity * 8), units);
  const before = floats(iPtr, units * 8).slice();
  const versionBefore = w.bf_terrain_version(a);
  const ticks = 1200;
  const hashA = w.bf_step(a, ticks);
  assert.notEqual(hashA, 0n);
  assert.equal(w.bf_step(b, ticks), hashA, "same seed must replay");
  assert.equal(w.bf_state_hash(a), hashA);
  assert.equal(w.bf_tick(a), BigInt(ticks));
  const after = w.bf_unit_count(a);
  assert.ok(after <= capacity);
  assert.equal(w.bf_write_instances(a, iPtr, capacity * 8), after);
  const moved = floats(iPtr, after * 8);
  assert.ok(moved.every(Number.isFinite));
  assert.ok(after !== units || moved.some((v, i) => v !== before[i]), "the battle must change something");
  if (w.bf_terrain_version(a) !== versionBefore) {
    assert.equal(w.bf_write_heights(a, hPtr, samples), samples);
    const heights = floats(hPtr, samples);
    assert.ok(heights.every(Number.isFinite));
    assert.ok(heights.some((h, i) => h !== heightsBefore[i]), "a new terrain version must change heights");
  }

  // Phase 2 ABI smoke checks: chunked terrain, rich render units, HUD JSON, procedural audio.
  const chunks = w.bf_chunk_count(a);
  assert.ok(chunks >= 1, "chunked terrain must expose at least one chunk");
  const infoPtr = w.blood_alloc(7 * 4, 4) >>> 0;
  assert.equal(w.bf_chunk_info(a, 0, infoPtr, 7), 7);
  const cinfo = new Uint32Array(w.memory.buffer, infoPtr, 7);
  const vFloats = cinfo[5] * 9;
  const vPtr = alloc(vFloats);
  assert.equal(w.bf_write_chunk_vertices(a, 0, vPtr, vFloats), vFloats);
  w.blood_free(infoPtr, 7 * 4);
  w.blood_free(vPtr, vFloats * 4);

  const hudLen = w.bf_hud_json_len(a);
  assert.ok(hudLen > 20, "HUD JSON must be non-empty");
  const hudPtr = w.blood_alloc(hudLen, 4) >>> 0;
  assert.equal(w.bf_write_hud_json(a, hudPtr, hudLen), hudLen);
  const hudJson = new TextDecoder().decode(new Uint8Array(w.memory.buffer, hudPtr, hudLen));
  const parsed = JSON.parse(hudJson);
  assert.equal(parsed.tick, ticks);
  w.blood_free(hudPtr, hudLen);

  assert.ok(w.bf_audio_sample_rate() >= 16000 && w.bf_audio_sfx_count() >= 1);
  const sfxLen = w.bf_audio_sfx_len(a, 9);
  assert.ok(sfxLen > 500, "procedural audio clip must synthesize samples");

  assert.equal(w.bf_destroy(a), 1);
  assert.equal(w.bf_destroy(a), 0);
  assert.equal(w.bf_destroy(b), 1);
  assert.equal(w.bf_step(a, 1), 0n);
  assert.equal(w.bf_grid_width(a), 0);
  w.blood_free(hPtr, samples * 4);
  w.blood_free(iPtr, capacity * 8 * 4);
  const hex = BigInt.asUintN(64, hashA).toString(16).padStart(16, "0");
  console.log(`wasm smoke ok: ${width}x${depth} field, ${units} -> ${after} units, seed 42, ${ticks} ticks, hash ${hex}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
JS
