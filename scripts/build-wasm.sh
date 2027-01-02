#!/usr/bin/env bash
# Builds a scenario to hosts/web/public/bloodfront_sim.wasm (or `out-file`) and smoke-tests its exports.
# Usage: scripts/build-wasm.sh [package-dir] [out-file]   (default: examples/skirmish_demo)
# The package must export the bf_* ABI; see examples/skirmish_demo/web.blood.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

target="${1:-examples/skirmish_demo}"
out="${2:-hosts/web/public/bloodfront_sim.wasm}"
mkdir -p "$(dirname "$out")"
rm -f "$out"
blood build "$target" --release --opt 3 --lto thin --target wasm32-unknown-unknown --emit cdylib -o "$out"
[ -s "$out" ] || { echo "build produced no $out" >&2; exit 1; }
echo "$out: $(wc -c < "$out" | tr -d ' ') bytes raw, $(gzip -9 -c "$out" | wc -c | tr -d ' ') bytes gzipped"

js="$(command -v node || command -v bun)" || { echo "node or bun is required for the smoke test" >&2; exit 1; }
"$js" - "$(basename "$target")" "$out" <<'JS'
const fs = require("node:fs");
const assert = require("node:assert/strict");

(async () => {
  const [target, path] = process.argv.slice(-2);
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

  // Wave 3 ABI. The skirmish demo must export all of it; other packages are tested on what they have.
  const wave3 = [
    "bf_step_fast", "bf_write_vision_overlay", "bf_set_fog_of_war",
    "bf_custom_mesh_count", "bf_write_custom_mesh_uri",
    "bf_place_structure", "bf_queue_train", "bf_start_research", "bf_set_stance",
    "bf_save_snapshot_len", "bf_write_snapshot", "bf_load_snapshot",
    "bf_selected_count", "bf_write_selected_ids", "bf_select_units",
    "bf_game_word_count", "bf_write_game_words",
    "bf_order_move_units", "bf_order_focus_units", "bf_order_facing_units", "bf_order_stop_units", "bf_order_focus_units_for", "bf_order_facing_units_for",
    "bf_set_stance_units", "bf_call_support_for", "bf_place_structure_for", "bf_queue_train_for",
    "bf_start_research_for", "bf_game_command_for",
  ];
  const missing = wave3.filter((name) => typeof w[name] !== "function");
  if (target === "skirmish_demo") assert.deepEqual(missing, [], "missing Wave 3 exports");
  const has = (...names) => names.every((name) => !missing.includes(name));
  const tested = [];

  if (has("bf_step_fast")) {
    assert.equal(w.bf_step_fast(a, 30), BigInt(ticks + 30), "bf_step_fast returns the new tick");
    assert.equal(w.bf_state_hash(a), w.bf_step(b, 30), "bf_step_fast must simulate like bf_step");
    tested.push("step_fast");
  }

  if (has("bf_game_command_for")) {
    assert.equal(w.bf_game_command_for(a, 0, 0, 0, 1, 0n, 0, 0), 1, "a game command for no unit is filed once");
    assert.equal(w.bf_game_command_for(a, 0, 0, 0, 1, 0n, NaN, 0), 0, "a game command needs a real point");
    tested.push("game_command");
  }

  if (has("bf_set_fog_of_war", "bf_write_vision_overlay")) {
    const vision = w.blood_alloc(samples, 4) >>> 0;
    assert.notEqual(vision, 0, "blood_alloc failed");
    w.bf_set_player_faction(a, 0);
    const overlay = (fog) => {
      assert.equal(w.bf_set_fog_of_war(a, fog), 1);
      assert.equal(w.bf_write_vision_overlay(a, vision, samples), samples);
      return new Uint8Array(w.memory.buffer, vision, samples).slice();
    };
    const clear = overlay(0);
    const fogged = overlay(1);
    assert.equal(w.bf_write_vision_overlay(a, vision, samples - 1), 0, "a short buffer must be refused");
    assert.ok(clear.every((v) => v === clear[0]), "without fog the whole map is visible");
    assert.ok(fogged.some((v) => v !== clear[0]), "fog must hide part of the map");
    assert.equal(w.bf_set_fog_of_war(a, 0), 1);
    w.blood_free(vision, samples);
    tested.push("fog");
  }

  if (has("bf_save_snapshot_len", "bf_write_snapshot", "bf_load_snapshot")) {
    const saved = w.bf_state_hash(a);
    const savedTick = w.bf_tick(a);
    const len = w.bf_save_snapshot_len(a);
    assert.ok(len > 4, "the snapshot must not be empty");
    const snap = w.blood_alloc(len, 4) >>> 0;
    assert.notEqual(snap, 0, "blood_alloc failed");
    assert.equal(w.bf_write_snapshot(a, snap, len - 1), 0, "a short buffer must be refused");
    assert.equal(w.bf_write_snapshot(a, snap, len), len);
    const ahead = w.bf_step(a, 60);
    assert.notEqual(ahead, saved);
    // Back in the session that saved it, and into a fresh one, as a late lockstep joiner does.
    const late = w.bf_create(42n);
    for (const handle of [a, late]) {
      assert.equal(w.bf_load_snapshot(handle, snap, len), 1);
      assert.equal(w.bf_state_hash(handle), saved, "a reloaded snapshot must hash the same");
      assert.equal(w.bf_tick(handle), savedTick);
      assert.equal(w.bf_step(handle, 60), ahead, "a reloaded battle must play on identically");
    }
    assert.equal(w.bf_load_snapshot(late, snap, len - 1), 0, "a truncated snapshot must be refused");
    assert.equal(w.bf_state_hash(late), ahead, "a refused snapshot must leave the battle alone");
    assert.equal(w.bf_destroy(late), 1);
    w.blood_free(snap, len);
    tested.push(`snapshot (${len} bytes)`);
  }

  if (has("bf_order_move_units", "bf_selected_count", "bf_write_selected_ids")) {
    // A fresh battle, so there are live units to order. An all-zero matrix puts every unit at
    // the centre of the screen, which box-selects all of them.
    const c = w.bf_create(42n);
    const idle = w.bf_create(42n);
    w.bf_set_player_faction(c, 0);
    const vp = alloc(16);
    floats(vp, 16).fill(0);
    floats(vp, 16)[15] = 1;
    assert.ok(w.bf_select_box(c, vp, 16, -1, -1, 1, 1, 0) > 0, "the player needs units to select");
    const n = w.bf_selected_count(c);
    const ids = w.blood_alloc(n * 8, 8) >>> 0;
    assert.notEqual(ids, 0, "blood_alloc failed");
    assert.equal(w.bf_write_selected_ids(c, ids, n), n);
    const x = w.bf_origin_x(c) + ((width - 1) * cell) / 2;
    const z = w.bf_origin_z(c) + ((depth - 1) * cell) / 2;
    assert.equal(w.bf_order_move_units(c, ids, 0, x, z, 0, 0, 0), 0, "no units, no orders");
    assert.ok(w.bf_order_move_units(c, ids, n, x, z, 0, 0, 0) > 0, "the move must file orders");
    assert.notEqual(w.bf_step(c, 30), w.bf_step(idle, 30), "the move order must change the battle");
    assert.equal(w.bf_destroy(c), 1);
    assert.equal(w.bf_destroy(idle), 1);
    w.blood_free(ids, n * 8);
    w.blood_free(vp, 16 * 4);
    tested.push(`order_move_units (${n} units)`);
  }

  assert.equal(w.bf_destroy(a), 1);
  assert.equal(w.bf_destroy(a), 0);
  assert.equal(w.bf_destroy(b), 1);
  assert.equal(w.bf_step(a, 1), 0n);
  assert.equal(w.bf_grid_width(a), 0);
  w.blood_free(hPtr, samples * 4);
  w.blood_free(iPtr, capacity * 8 * 4);
  const hex = BigInt.asUintN(64, hashA).toString(16).padStart(16, "0");
  // The native build is held to the same hashes by scripts/check-golden.sh.
  const golden = JSON.parse(fs.readFileSync("scripts/golden-hashes.json", "utf8"))[target];
  if (golden !== undefined) assert.equal(hex, golden, "WASM replay hash differs from scripts/golden-hashes.json");
  console.log(`wasm smoke ok: ${width}x${depth} field, ${units} -> ${after} units, seed 42, ${ticks} ticks, hash ${hex}`);
  console.log(`wave 3 smoke ok: ${tested.join(", ") || "no Wave 3 exports"}`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
JS
