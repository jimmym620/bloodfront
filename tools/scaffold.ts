#!/usr/bin/env bun
/**
 * `bloodfront new <target-dir> [--name <pkg-name>]`
 * Scaffolds a completely standalone external RTS/4X game repository with a vendored
 * Bloodfront Blood SDK (`vendor/bloodfront/`), starter archetype/map/orbital scenario,
 * CLI/QA/AOV runner, WebGPU WASM build script, AGENTS.md, and SKILL.md—requiring zero
 * edits to the Bloodfront engine repository.
 */

import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
let destArg = '';
let explicitName = '';
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--name' && i + 1 < args.length) {
    explicitName = args[++i]!;
  } else if (!destArg) {
    destArg = a;
  }
}

if (!destArg) {
  console.error('usage: bloodfront new <directory> [--name <package_name>]');
  process.exit(2);
}

const destDir = resolve(process.cwd(), destArg);
const rawName = explicitName || basename(destDir);
const pkgName = rawName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]/, 'g_');

if (existsSync(resolve(destDir, 'package.blood'))) {
  console.error(`bloodfront new: ${destDir} already contains a package.blood`);
  process.exit(1);
}

mkdirSync(resolve(destDir, 'scripts'), { recursive: true });
mkdirSync(resolve(destDir, 'assets'), { recursive: true });

// Vendor the lightweight Bloodfront Blood SDK into vendor/bloodfront/ so Blood 0.0.30's
// workspace rules are satisfied completely inside the external repo (zero symlinks, zero
// edits to Bloodfront, works standalone & offline).
const vendorRoot = resolve(destDir, 'vendor/bloodfront');
const sdkDirs = [
  'engine',
  'hosts/native',
  'hosts/web/abi',
  'tools/cli',
];
for (const rel of sdkDirs) {
  const src = resolve(ENGINE_ROOT, rel);
  const dst = resolve(vendorRoot, rel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true });
}
mkdirSync(resolve(vendorRoot, 'scripts'), { recursive: true });
for (const f of ['scripts/setup.sh', 'scripts/BLOOD_VERSION']) {
  if (existsSync(resolve(ENGINE_ROOT, f))) {
    copyFileSync(resolve(ENGINE_ROOT, f), resolve(vendorRoot, f));
  }
}

const members = [
  '.',
  'vendor/bloodfront/engine/core',
  'vendor/bloodfront/engine/sim',
  'vendor/bloodfront/engine/orbital',
  'vendor/bloodfront/engine/ground',
  'vendor/bloodfront/engine/render',
  'vendor/bloodfront/engine/ui',
  'vendor/bloodfront/engine/audio',
  'vendor/bloodfront/engine/qa',
  'vendor/bloodfront/hosts/native',
  'vendor/bloodfront/hosts/web/abi',
  'vendor/bloodfront/tools/cli',
];
if (existsSync(resolve(vendorRoot, 'engine/space/package.blood'))) {
  members.push('vendor/bloodfront/engine/space');
}
if (existsSync(resolve(vendorRoot, 'engine/galaxy/package.blood'))) {
  members.push('vendor/bloodfront/engine/galaxy');
}

writeFileSync(
  resolve(destDir, 'workspace.blood'),
  `Workspace {
    members: [
${members.map((m) => `        "${m}"`).join('\n')}
    ]
    toolchain: "0.0.30"
}
`,
);

const lockSrc = resolve(ENGINE_ROOT, 'package.lock');
if (existsSync(lockSrc)) {
  copyFileSync(lockSrc, resolve(destDir, 'package.lock'));
}

writeFileSync(
  resolve(destDir, 'package.blood'),
  `Package {
    name: "${pkgName}"
    entry: "${pkgName}.main"
    caps: [.Stdio, .Env, .Fs, .Scheduler]
    test_caps: []
    deps: [
        Dep { name: "bfcore", caps: [] }
        Dep { name: "bfsim", caps: [] }
        Dep { name: "bforbital", caps: [] }
        Dep { name: "bfground", caps: [] }
        Dep { name: "bfrender", caps: [] }
        Dep { name: "bfui", caps: [] }
        Dep { name: "bfqa", caps: [] }
        Dep { name: "bfcli", caps: [.Stdio, .Fs] }
        Dep { name: "bfweb", caps: [] }
    ]
    ffi: Ffi { symbols: ["bf_*"] }
}
`,
);

writeFileSync(
  resolve(destDir, 'scenario.blood'),
  `namespace ${pkgName}

// Starter RTS scenario scaffolded by \`bloodfront new\`.
// Customize factions, armor plates, weapons, unit archetypes, terrain, visuals, and orbital support here.

pub const NAME: str = "${pkgName}"
pub const DT: f32 = 1.0 / 30.0

pub const WIDTH: u64 = 64
pub const DEPTH: u64 = 64
pub const CELL: f32 = 2.0
pub const HALF: f32 = 63.0

pub const ALPHA: bfsim.FactionId = bfsim.FactionId { index: 0 }
pub const BETA: bfsim.FactionId = bfsim.FactionId { index: 1 }

pub const STRIKER: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 0 }
pub const INFANTRY: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 1 }

priv fn v2(x: f32, y: f32) -> bfcore.Vec2 { bfcore.Vec2 { x, y } }
priv fn v3(x: f32, y: f32, z: f32) -> bfcore.Vec3 { bfcore.Vec3 { x, y, z } }

pub fn registry() -> bfsim.Registry {
    let r = bfsim.Registry.new()
    let plate = r.add_armor("composite", bfsim.ArmorDef { front: 90.0, side: 45.0, rear: 20.0, top: 15.0 })
    let rig = r.add_armor("rig", bfsim.ArmorDef { front: 4.0, side: 3.0, rear: 3.0, top: 3.0 })
    let cannon = r.add_weapon("railgun", bfsim.WeaponDef {
        trajectory: .Direct, range: 70.0, min_range: 0.0, muzzle_speed: 220.0, cooldown_ticks: 60
        damage: 75.0, penetration: 95.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.012, orbit_damage: 0.0
    })
    let carbine = r.add_weapon("carbine", bfsim.WeaponDef {
        trajectory: .Direct, range: 42.0, min_range: 0.0, muzzle_speed: 280.0, cooldown_ticks: 20
        damage: 7.0, penetration: 5.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.02, orbit_damage: 0.0
    })
    let _ = r.add_archetype("Striker Tank", bfsim.ArchetypeDef {
        locomotion: .Vehicle, max_health: 220.0, speed: 5.5, reverse_speed: 2.5, turn_rate: 1.4, radius: 1.8
        hull_height: 1.0, eye_height: 2.3, size: v3(3.2, 2.3, 5.4), sight_range: 85.0
        armor: plate, weapon: .Some(cannon)
    })
    let _ = r.add_archetype("Trooper", bfsim.ArchetypeDef {
        locomotion: .Foot, max_health: 32.0, speed: 3.2, reverse_speed: 0.0, turn_rate: 6.0, radius: 0.5
        hull_height: 0.9, eye_height: 1.7, size: v3(0.8, 1.7, 0.8), sight_range: 60.0
        armor: rig, weapon: .Some(carbine)
    })
    let _ = r.add_faction("alpha", bfsim.FactionDef { alliance: 0 })
    let _ = r.add_faction("beta", bfsim.FactionDef { alliance: 1 })
    r
}

pub fn visuals() -> bfrender.VisualRegistry {
    let vr = bfrender.VisualRegistry.new()
    vr.set_archetype(STRIKER, bfrender.ArchetypeStyle { mesh: .TrackedArmor, scale_bias: v3(1.0, 1.0, 1.0) })
    vr.set_archetype(INFANTRY, bfrender.ArchetypeStyle { mesh: .SquadTrooper, scale_bias: v3(1.0, 1.0, 1.0) })
    vr.set_faction(ALPHA, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.18, 0.56, 0.78)
        secondary: bfrender.Rgb.new(0.32, 0.74, 0.92)
        accent: bfrender.Rgb.new(0.58, 0.96, 1.0)
    })
    vr.set_faction(BETA, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.76, 0.24, 0.18)
        secondary: bfrender.Rgb.new(0.90, 0.40, 0.26)
        accent: bfrender.Rgb.new(1.0, 0.74, 0.38)
    })
    vr
}

pub fn ability_metas() -> Vec<bfui.AbilityMeta> {
    [
        bfui.AbilityMeta { asset: 0, slot: 0, label: "ORBITAL STRIKE", hotkey: "1" }
        bfui.AbilityMeta { asset: 0, slot: 1, label: "DROP POD", hotkey: "2" }
    ]
}

priv fn bump(d: f32, half_width: f32) -> f32 {
    let q = d / half_width
    let t = std.f32.max(0.0, 1.0 - q * q)
    t * t
}

pub fn terrain() -> bfground.Terrain {
    let t = bfground.Terrain.flat(WIDTH, DEPTH, CELL, v2(0.0 - HALF, 0.0 - HALF), 0.0)
    for iz in 0..DEPTH {
        for ix in 0..WIDTH {
            let x = t.world_x(ix)
            t.set_height(ix, iz, 9.0 * bump(x.abs() - 28.0, 18.0))
        }
    }
    t.max_climb = 2.6
    t.add_obstacle(bfcore.Aabb { min: v3(-4.0, 0.0, -4.0), max: v3(4.0, 3.6, 4.0) })
    let _ = t.take_dirty()
    t
}

pub fn theater() -> bforbital.OrbitalTheater {
    let t = bforbital.OrbitalTheater.new()
    let strike = t.add_support(bforbital.SupportDef {
        payload: .Strike { damage: 350.0, penetration: 280.0, blast_radius: 8.5, crater_radius: 6.0, crater_depth: 3.5, altitude: 360.0, fall_speed: 220.0 }
        delay_ticks: 45, cooldown_ticks: 360, min_dominance: 0.5
    })
    let pod = t.add_support(bforbital.SupportDef {
        payload: .DropPod { archetype: INFANTRY.index, count: 4, altitude: 300.0, fall_speed: 90.0 }
        delay_ticks: 25, cooldown_ticks: 260, min_dominance: 0.0
    })
    let _ = t.add_asset(ALPHA.index, 500.0, 2.0, [strike, pod])
    let _ = t.add_asset(BETA.index, 400.0, 1.0, [strike, pod])
    t
}

pub fn build(seed: u64) -> bfground.Battle {
    let b = bfground.Battle.new(registry(), terrain(), theater(), seed, DT, bfground.Config.default())
    let east = std.f32.PI * 0.5
    let west = 0.0 - std.f32.PI * 0.5
    let a0 = b.spawn(STRIKER, ALPHA, v2(-30.0, -14.0), east, bfsim.NO_SQUAD)
    let a1 = b.spawn(STRIKER, ALPHA, v2(-30.0, 14.0), east, bfsim.NO_SQUAD)
    let b0 = b.spawn(STRIKER, BETA, v2(34.0, -12.0), west, bfsim.NO_SQUAD)
    let b1 = b.spawn(STRIKER, BETA, v2(34.0, 12.0), west, bfsim.NO_SQUAD)
    b.command(15, .AttackMove { unit: a0, to: v2(-8.0, -10.0) })
    b.command(15, .AttackMove { unit: a1, to: v2(-8.0, 10.0) })
    b.command(20, .AttackMove { unit: b0, to: v2(8.0, -10.0) })
    b.command(20, .AttackMove { unit: b1, to: v2(8.0, 10.0) })
    b.command(60, .CallSupport { faction: ALPHA.index, asset: 0, slot: 1, at: v2(-10.0, 0.0) })
    b
}

/// This game's own commands and per-tick rules (see \`bfground.GameRules\`). None yet.
pub fn rules() -> bfground.GameRules { bfground.GameRules.none() }
`,
);

writeFileSync(
  resolve(destDir, 'main.blood'),
  `namespace ${pkgName}

pub fn main() -> u8 needs { std.sys.Env, std.sys.Stdio, std.sys.Fs } {
    provide { std.tasks.PoolTasks } {
        bfcli.run(std.os.args(), NAME, { seed => build(seed) }, rules())
    }
}
`,
);

writeFileSync(
  resolve(destDir, 'web.blood'),
  `namespace ${pkgName}

@export("bf_create")
pub fn bf_create(seed: u64) -> u64 { bfweb.adopt_styled(build(seed), visuals(), ability_metas(), ALPHA.index) }

@export("bf_destroy")
pub fn bf_destroy(handle: u64) -> u32 { bfweb.destroy(handle) }
@export("bf_step")
pub fn bf_step(handle: u64, steps: u32) -> u64 { bfweb.step(handle, steps, rules()) }
@export("bf_step_vfx")
pub fn bf_step_vfx(handle: u64, dt_sec: f32) -> u32 { bfweb.step_vfx(handle, dt_sec) }
@export("bf_tick")
pub fn bf_tick(handle: u64) -> u64 { bfweb.tick(handle) }
@export("bf_state_hash")
pub fn bf_state_hash(handle: u64) -> u64 { bfweb.state_hash(handle) }
@export("bf_grid_width")
pub fn bf_grid_width(handle: u64) -> u32 { bfweb.grid_width(handle) }
@export("bf_grid_depth")
pub fn bf_grid_depth(handle: u64) -> u32 { bfweb.grid_depth(handle) }
@export("bf_cell_size")
pub fn bf_cell_size(handle: u64) -> f32 { bfweb.cell_size(handle) }
@export("bf_origin_x")
pub fn bf_origin_x(handle: u64) -> f32 { bfweb.origin_x(handle) }
@export("bf_origin_z")
pub fn bf_origin_z(handle: u64) -> f32 { bfweb.origin_z(handle) }
@export("bf_terrain_version")
pub fn bf_terrain_version(handle: u64) -> u64 { bfweb.terrain_version(handle) }
@export("bf_unit_count")
pub fn bf_unit_count(handle: u64) -> u32 { bfweb.unit_count(handle) }
@export("bf_write_heights")
pub fn bf_write_heights(handle: u64, mut out: [f32]) -> u32 { bfweb.write_heights(handle, mut out) }
@export("bf_write_instances")
pub fn bf_write_instances(handle: u64, mut out: [f32]) -> u32 { bfweb.write_instances(handle, mut out) }
@export("bf_chunk_count")
pub fn bf_chunk_count(handle: u64) -> u32 { bfweb.chunk_count(handle) }
@export("bf_chunk_info")
pub fn bf_chunk_info(handle: u64, chunk: u32, mut out: [u32]) -> u32 { bfweb.chunk_info(handle, chunk, mut out) }
@export("bf_write_chunk_vertices")
pub fn bf_write_chunk_vertices(handle: u64, chunk: u32, mut out: [f32]) -> u32 { bfweb.write_chunk_vertices(handle, chunk, mut out) }
@export("bf_obstacle_count")
pub fn bf_obstacle_count(handle: u64) -> u32 { bfweb.obstacle_count(handle) }
@export("bf_write_obstacles")
pub fn bf_write_obstacles(handle: u64, mut out: [f32]) -> u32 { bfweb.write_obstacles(handle, mut out) }
@export("bf_write_render_units")
pub fn bf_write_render_units(handle: u64, mut out: [f32]) -> u32 { bfweb.write_render_units(handle, mut out) }
@export("bf_vfx_count")
pub fn bf_vfx_count(handle: u64) -> u32 { bfweb.vfx_count(handle) }
@export("bf_write_vfx")
pub fn bf_write_vfx(handle: u64, mut out: [f32]) -> u32 { bfweb.write_vfx(handle, mut out) }
@export("bf_order_line_count")
pub fn bf_order_line_count(handle: u64) -> u32 { bfweb.order_line_count(handle) }
@export("bf_write_order_lines")
pub fn bf_write_order_lines(handle: u64, mut out: [f32]) -> u32 { bfweb.write_order_lines(handle, mut out) }
@export("bf_write_los_overlay")
pub fn bf_write_los_overlay(handle: u64, mut out: [u8]) -> u32 { bfweb.write_los_overlay(handle, mut out) }
@export("bf_set_player_faction")
pub fn bf_set_player_faction(handle: u64, faction: u32) -> u32 { bfweb.set_player_faction(handle, faction) }
@export("bf_pick_unit")
pub fn bf_pick_unit(handle: u64, ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32, toggle: u32, same_type: u32) -> u64 {
    bfweb.pick_unit(handle, ox, oy, oz, dx, dy, dz, toggle, same_type)
}
@export("bf_hover_unit")
pub fn bf_hover_unit(handle: u64, ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32) -> u64 {
    bfweb.hover_unit(handle, ox, oy, oz, dx, dy, dz)
}
@export("bf_select_box")
pub fn bf_select_box(handle: u64, vp: [f32], min_x: f32, min_y: f32, max_x: f32, max_y: f32, additive: u32) -> u32 {
    bfweb.select_box(handle, vp, min_x, min_y, max_x, max_y, additive)
}
@export("bf_control_group")
pub fn bf_control_group(handle: u64, group: u32, assign: u32, additive: u32) -> u32 {
    bfweb.control_group(handle, group, assign, additive)
}
@export("bf_selection_center")
pub fn bf_selection_center(handle: u64, mut out: [f32]) -> u32 { bfweb.selection_center(handle, mut out) }
@export("bf_order_move")
pub fn bf_order_move(handle: u64, x: f32, z: f32, attack: u32, has_facing: u32, yaw: f32) -> u32 {
    bfweb.order_move(handle, x, z, attack, has_facing, yaw)
}
@export("bf_order_focus")
pub fn bf_order_focus(handle: u64, target_raw: u64) -> u32 { bfweb.order_focus(handle, target_raw) }
@export("bf_order_facing")
pub fn bf_order_facing(handle: u64, yaw: f32) -> u32 { bfweb.order_facing(handle, yaw) }
@export("bf_order_stop")
pub fn bf_order_stop(handle: u64) -> u32 { bfweb.order_stop(handle) }
@export("bf_call_support")
pub fn bf_call_support(handle: u64, asset: u32, slot: u32, x: f32, z: f32) -> u32 {
    bfweb.call_support(handle, asset, slot, x, z)
}
@export("bf_hud_json_len")
pub fn bf_hud_json_len(handle: u64) -> u32 { bfweb.hud_json_len(handle) }
@export("bf_write_hud_json")
pub fn bf_write_hud_json(handle: u64, mut out: [u8]) -> u32 { bfweb.write_hud_json(handle, mut out) }
@export("bf_audio_sample_rate")
pub fn bf_audio_sample_rate() -> u32 { bfweb.audio_sample_rate() }
@export("bf_audio_sfx_count")
pub fn bf_audio_sfx_count() -> u32 { bfweb.audio_sfx_count() }
@export("bf_audio_sfx_len")
pub fn bf_audio_sfx_len(handle: u64, kind: u32) -> u32 { bfweb.audio_sfx_len(handle, kind) }
@export("bf_write_audio_sfx")
pub fn bf_write_audio_sfx(handle: u64, kind: u32, mut out: [f32]) -> u32 { bfweb.write_audio_sfx(handle, kind, mut out) }
@export("bf_death_count")
pub fn bf_death_count(handle: u64) -> u32 { bfweb.death_count(handle) }

@export("bf_drain_deaths")
pub fn bf_drain_deaths(handle: u64, mut out: [u32]) -> u32 { bfweb.drain_deaths(handle, mut out) }

@export("bf_audio_cue_count")
pub fn bf_audio_cue_count(handle: u64) -> u32 { bfweb.audio_cue_count(handle) }
@export("bf_drain_audio_cues")
pub fn bf_drain_audio_cues(handle: u64, mut out: [f32]) -> u32 { bfweb.drain_audio_cues(handle, mut out) }
@export("bf_set_param")
pub fn bf_set_param(handle: u64, kv_utf8: [u8]) -> u32 { bfweb.set_param(handle, kv_utf8) }
@export("bf_step_fast")
pub fn bf_step_fast(handle: u64, steps: u32) -> u64 { bfweb.step_fast(handle, steps, rules()) }
@export("bf_write_vision_overlay")
pub fn bf_write_vision_overlay(handle: u64, mut out: [u8]) -> u32 { bfweb.write_vision_overlay(handle, mut out) }
@export("bf_set_fog_of_war")
pub fn bf_set_fog_of_war(handle: u64, enabled: u32) -> u32 { bfweb.set_fog_of_war(handle, enabled) }
@export("bf_custom_mesh_count")
pub fn bf_custom_mesh_count(handle: u64) -> u32 { bfweb.custom_mesh_count(handle) }
@export("bf_write_custom_mesh_uri")
pub fn bf_write_custom_mesh_uri(handle: u64, index: u32, mut out: [u8]) -> u32 { bfweb.write_custom_mesh_uri(handle, index, mut out) }
@export("bf_place_structure")
pub fn bf_place_structure(handle: u64, def_id: u32, x: f32, z: f32) -> u32 { bfweb.place_structure(handle, def_id, x, z) }
@export("bf_queue_train")
pub fn bf_queue_train(handle: u64, structure: u32, recipe: u32) -> u32 { bfweb.queue_train(handle, structure, recipe) }
@export("bf_start_research")
pub fn bf_start_research(handle: u64, tech: u32) -> u32 { bfweb.start_research(handle, tech) }
@export("bf_set_stance")
pub fn bf_set_stance(handle: u64, stance: u32) -> u32 { bfweb.set_stance(handle, stance) }
@export("bf_save_snapshot_len")
pub fn bf_save_snapshot_len(handle: u64) -> u32 { bfweb.save_snapshot_len(handle) }
@export("bf_write_snapshot")
pub fn bf_write_snapshot(handle: u64, mut out: [u8]) -> u32 { bfweb.write_snapshot(handle, mut out) }
@export("bf_load_snapshot")
pub fn bf_load_snapshot(handle: u64, bytes: [u8]) -> u32 { bfweb.load_snapshot(handle, bytes) }
@export("bf_selected_count")
pub fn bf_selected_count(handle: u64) -> u32 { bfweb.selected_count(handle) }
@export("bf_write_selected_ids")
pub fn bf_write_selected_ids(handle: u64, mut out: [u64]) -> u32 { bfweb.write_selected_ids(handle, mut out) }

@export("bf_game_word_count")
pub fn bf_game_word_count(handle: u64) -> u32 { bfweb.game_word_count(handle) }

@export("bf_write_game_words")
pub fn bf_write_game_words(handle: u64, mut out: [u64]) -> u32 { bfweb.write_game_words(handle, mut out) }
@export("bf_order_move_units")
pub fn bf_order_move_units(handle: u64, units: [u64], x: f32, z: f32, attack: u32, has_facing: u32, yaw: f32) -> u32 {
    bfweb.order_move_units(handle, units, x, z, attack, has_facing, yaw)
}
@export("bf_order_focus_units")
pub fn bf_order_focus_units(handle: u64, units: [u64], target_raw: u64) -> u32 {
    bfweb.order_focus_units(handle, units, target_raw)
}
@export("bf_order_facing_units")
pub fn bf_order_facing_units(handle: u64, units: [u64], yaw: f32) -> u32 { bfweb.order_facing_units(handle, units, yaw) }
@export("bf_order_stop_units")
pub fn bf_order_stop_units(handle: u64, units: [u64]) -> u32 { bfweb.order_stop_units(handle, units) }
@export("bf_set_stance_units")
pub fn bf_set_stance_units(handle: u64, units: [u64], stance: u32) -> u32 { bfweb.set_stance_units(handle, units, stance) }
@export("bf_call_support_for")
pub fn bf_call_support_for(handle: u64, faction: u32, asset: u32, slot: u32, x: f32, z: f32) -> u32 {
    bfweb.call_support_for(handle, faction, asset, slot, x, z)
}
@export("bf_place_structure_for")
pub fn bf_place_structure_for(handle: u64, faction: u32, def_id: u32, x: f32, z: f32) -> u32 {
    bfweb.place_structure_for(handle, faction, def_id, x, z)
}
@export("bf_queue_train_for")
pub fn bf_queue_train_for(handle: u64, faction: u32, structure: u32, recipe: u32) -> u32 {
    bfweb.queue_train_for(handle, faction, structure, recipe)
}
@export("bf_start_research_for")
pub fn bf_start_research_for(handle: u64, faction: u32, tech: u32) -> u32 { bfweb.start_research_for(handle, faction, tech) }
@export("bf_game_command_for")
pub fn bf_game_command_for(handle: u64, faction: u32, units: [u64], kind: u32, arg: u64, x: f32, z: f32) -> u32 {
    bfweb.game_command_for(handle, faction, units, kind, arg, x, z)
}
@export("bf_order_move_units_for")
pub fn bf_order_move_units_for(handle: u64, faction: u32, units: [u64], x: f32, z: f32, attack: u32, has_facing: u32, yaw: f32) -> u32 {
    bfweb.order_move_units_for(handle, faction, units, x, z, attack, has_facing, yaw)
}
@export("bf_order_focus_units_for")
pub fn bf_order_focus_units_for(handle: u64, faction: u32, units: [u64], target_raw: u64) -> u32 {
    bfweb.order_focus_units_for(handle, faction, units, target_raw)
}

@export("bf_order_facing_units_for")
pub fn bf_order_facing_units_for(handle: u64, faction: u32, units: [u64], yaw: f32) -> u32 {
    bfweb.order_facing_units_for(handle, faction, units, yaw)
}

@export("bf_order_stop_units_for")
pub fn bf_order_stop_units_for(handle: u64, faction: u32, units: [u64]) -> u32 {
    bfweb.order_stop_units_for(handle, faction, units)
}
@export("bf_set_stance_units_for")
pub fn bf_set_stance_units_for(handle: u64, faction: u32, units: [u64], stance: u32) -> u32 {
    bfweb.set_stance_units_for(handle, faction, units, stance)
}
@export("bf_sculpt_terrain")
pub fn bf_sculpt_terrain(handle: u64, x: f32, z: f32, radius: f32, delta_h: f32, mode: u32) -> u32 {
    bfweb.sculpt_terrain(handle, x, z, radius, delta_h, mode)
}
@export("bf_add_obstacle")
pub fn bf_add_obstacle(handle: u64, cx: f32, cz: f32, sx: f32, sy: f32, sz: f32) -> u32 {
    bfweb.add_obstacle(handle, cx, cz, sx, sy, sz)
}
@export("bf_spawn_unit")
pub fn bf_spawn_unit(handle: u64, archetype: u32, faction: u32, x: f32, z: f32, yaw: f32) -> u64 {
    bfweb.spawn_unit(handle, archetype, faction, x, z, yaw)
}
@export("bf_space_step")
pub fn bf_space_step(handle: u64, steps: u32) -> u64 { bfweb.space_step(handle, steps) }
@export("bf_space_json_len")
pub fn bf_space_json_len(handle: u64) -> u32 { bfweb.space_json_len(handle) }
@export("bf_write_space_json")
pub fn bf_write_space_json(handle: u64, mut out: [u8]) -> u32 { bfweb.write_space_json(handle, mut out) }
@export("bf_space_order_move")
pub fn bf_space_order_move(handle: u64, ship_raw: u64, x: f32, z: f32) -> u32 { bfweb.space_order_move(handle, ship_raw, x, z) }
@export("bf_space_order_attack")
pub fn bf_space_order_attack(handle: u64, ship_raw: u64, target_raw: u64) -> u32 {
    bfweb.space_order_attack(handle, ship_raw, target_raw)
}
@export("bf_galaxy_step")
pub fn bf_galaxy_step(handle: u64, steps: u32) -> u64 { bfweb.galaxy_step(handle, steps) }
@export("bf_galaxy_json_len")
pub fn bf_galaxy_json_len(handle: u64) -> u32 { bfweb.galaxy_json_len(handle) }
@export("bf_write_galaxy_json")
pub fn bf_write_galaxy_json(handle: u64, mut out: [u8]) -> u32 { bfweb.write_galaxy_json(handle, mut out) }
@export("bf_galaxy_move_fleet")
pub fn bf_galaxy_move_fleet(handle: u64, faction: u32, fleet: u32, to_planet: u32) -> u32 {
    bfweb.galaxy_move_fleet(handle, faction, fleet, to_planet)
}
@export("bf_galaxy_queue_build")
pub fn bf_galaxy_queue_build(handle: u64, faction: u32, planet: u32, kind_tag: u32, def_id: u32) -> u32 {
    bfweb.galaxy_queue_build(handle, faction, planet, kind_tag, def_id)
}
@export("bf_galaxy_launch_invasion")
pub fn bf_galaxy_launch_invasion(handle: u64, faction: u32, fleet: u32, planet: u32) -> u32 {
    bfweb.galaxy_launch_invasion(handle, faction, fleet, planet)
}
`,
);

writeFileSync(
  resolve(destDir, 'game_tests.blood'),
  `namespace ${pkgName}

test "starter scenario is deterministic with zero invariant problems" {
    let v = bfqa.verify(NAME, 1, 400, 50, build, rules())
    assert v.ok && v.failures.len() == 0
    let b = build(1)
    b.run(400, rules())
    let m = bfqa.metrics(NAME, 1, b)
    assert m.problems.len() == 0 && m.shots > 0 && m.drop_pods >= 1
}
`,
);

const buildWebScript = `#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/vendor/bloodfront/scripts/setup.sh"
cd "$root"
mkdir -p target/web
out="target/web/bloodfront_sim.wasm"
blood build . --target wasm32-unknown-unknown --emit cdylib -o "$out"
echo "Built $out ($(wc -c < "$out" | tr -d ' ') bytes)"
if [ -n "\${BLOODFRONT_HOST_DIR:-}" ] && [ -d "\${BLOODFRONT_HOST_DIR}" ]; then
  cp "$out" "\${BLOODFRONT_HOST_DIR}/public/bloodfront_sim.wasm"
  (cd "\${BLOODFRONT_HOST_DIR}" && bun run build)
fi
`;
writeFileSync(resolve(destDir, 'scripts/build-web.sh'), buildWebScript);
chmodSync(resolve(destDir, 'scripts/build-web.sh'), 0o755);

const syncScript = `#!/usr/bin/env bash
# Re-syncs vendor/bloodfront from a local Bloodfront engine checkout.
# Usage: ./scripts/sync-engine.sh /path/to/bloodfront
set -euo pipefail
src="\${1:-\${BLOODFRONT_ENGINE_DIR:-}}"
if [ -z "$src" ] || [ ! -d "$src/engine" ]; then
  echo "usage: $0 /path/to/bloodfront  (or set BLOODFRONT_ENGINE_DIR)" >&2
  exit 2
fi
root="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)"
for rel in engine hosts/native hosts/web/abi tools/cli; do
  rm -rf "$root/vendor/bloodfront/$rel"
  mkdir -p "$(dirname "$root/vendor/bloodfront/$rel")"
  cp -R "$src/$rel" "$root/vendor/bloodfront/$rel"
done
cp "$src/scripts/setup.sh" "$src/scripts/BLOOD_VERSION" "$root/vendor/bloodfront/scripts/"
cp "$src/package.lock" "$root/package.lock"
echo "Synced vendor/bloodfront from $src"
`;
writeFileSync(resolve(destDir, 'scripts/sync-engine.sh'), syncScript);
chmodSync(resolve(destDir, 'scripts/sync-engine.sh'), 0o755);

writeFileSync(
  resolve(destDir, 'AGENTS.md'),
  `# AGENTS.md — ${pkgName}

This standalone RTS/4X game runs on the **Bloodfront** engine (vendored in \`vendor/bloodfront/\`).
Do not edit \`vendor/bloodfront/\` to add game content—register all units, factions, maps, visuals, and orbital abilities in \`scenario.blood\`, and the game's own commands in its \`rules()\`.

## Verification Commands
- \`blood check && blood test .\`
- \`blood run ${pkgName}.main -- sim --ticks 1200 --metrics json\`
- \`blood run ${pkgName}.main -- verify --ticks 1200 --json\`
- \`blood run ${pkgName}.main -- capture --tick 120 --cam overview --out /tmp/${pkgName}-aov --json\`
- \`./scripts/build-web.sh\`
`,
);

const skillSrc = resolve(ENGINE_ROOT, 'skills/bloodfront/SKILL.md');
if (existsSync(skillSrc)) {
  copyFileSync(skillSrc, resolve(destDir, 'SKILL.md'));
}

writeFileSync(resolve(destDir, '.gitignore'), 'target/\n.blood/\n*.wasm\n');

console.log(`Scaffolded standalone Bloodfront game '${pkgName}' at ${destDir}`);
console.log(`Next steps:`);
console.log(`  cd ${destDir}`);
console.log(`  blood check && blood test .`);
console.log(`  ./scripts/build-web.sh`);
