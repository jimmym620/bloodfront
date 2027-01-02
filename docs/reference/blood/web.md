<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfweb`

The session a browser build keeps, for `bf_create` and exports of your own. Source: [`hosts/web/abi`](../../../hosts/web/abi). [All packages](../README.md).

## Types

### HostSession

```blood
pub struct HostSession {
    pub battle: bfground.Battle
    pub render: bfrender.RenderState
    pub selection: bfui.SelectionState
    pub ability_metas: Vec<bfui.AbilityMeta>
    pub audio: bfaudio.AudioMixer
    /// The fleet battle overhead. No ships are registered until `ensure_space`.
    pub space: bfspace.SpaceBattle
    /// The strategic map and its treaties. No factions until `ensure_galaxy`.
    pub galaxy: bfgalaxy.Galaxy
    pub diplomacy: bfgalaxy.DiplomacyMatrix
    /// Accumulated per-packet work counters across the most recent `play` / `step_fast_parallel`.
    pub last_profile: bfground.TickProfile
    // and fields of its own
}
```

#### HostSession.spawn_stress_wave

```blood
pub fn bfweb.HostSession.spawn_stress_wave(mut s: HostSession, count_per_side: u32) -> u32
```

Spawns `count_per_side` mixed units for each of factions 0 and 1 on facing west and east bands
of the map and sends both at each other. Returns how many were placed. The arithmetic is
`SimHost.spawnStressWave` of `hosts/web/src/sim_worker.ts`, in `f64` as there, so that the
browser and a native host place the same wave: change both together.

#### HostSession.step_fast_parallel

```blood
pub fn bfweb.HostSession.step_fast_parallel(
    mut s: HostSession,
    steps: u64,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64 needs { std.tasks.Tasks }
```

`step_fast` on every thread of `std.tasks.Tasks`: the same battle, sooner. Returns the new tick.

#### HostSession.step_parallel

```blood
pub fn bfweb.HostSession.step_parallel(
    mut s: HostSession,
    steps: u64,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64 needs { std.tasks.Tasks }
```

`step` on every thread of `std.tasks.Tasks`. Returns the same state hash `step` would.

## Functions

### add_obstacle

```blood
pub fn bfweb.add_obstacle(handle: u64, cx: f32, cz: f32, sx: f32, sy: f32, sz: f32) -> u32
```

Stands a rigid `sx` x `sy` x `sz` box on the ground at `(cx, cz)`. Returns the number of
terrain obstacles there are now, or 0 for a point off the field or a size that is not positive.

### adopt

```blood
pub fn bfweb.adopt(move battle: bfground.Battle) -> u64
```

Hands a battle to the host with automatically derived visual defaults.

### adopt_styled

```blood
pub fn bfweb.adopt_styled(
    move battle: bfground.Battle,
    move visuals: bfrender.VisualRegistry,
    move ability_metas: Vec<bfui.AbilityMeta>,
    player_faction: u32,
) -> u64
```

Hands a battle with custom visual styles, ability metadata, and starting player faction.

### audio_cue_count

```blood
pub fn bfweb.audio_cue_count(handle: u64) -> u32
```

### audio_sample_rate

```blood
pub fn bfweb.audio_sample_rate() -> u32
```

### audio_sfx_count

```blood
pub fn bfweb.audio_sfx_count() -> u32
```

### audio_sfx_len

```blood
pub fn bfweb.audio_sfx_len(handle: u64, kind: u32) -> u32
```

Returns the number of interleaved stereo `f32` samples for procedural clip `kind`.

### call_support

```blood
pub fn bfweb.call_support(handle: u64, asset: u32, slot: u32, x: f32, z: f32) -> u32
```

Calls an orbital support slot for the active player faction (or faction 0 in spectator mode).
Validates availability immediately so the HUD never reports a false dispatch.

### call_support_for

```blood
pub fn bfweb.call_support_for(
    handle: u64,
    faction: u32,
    asset: u32,
    slot: u32,
    x: f32,
    z: f32,
) -> u32
```

### cell_size

```blood
pub fn bfweb.cell_size(handle: u64) -> f32
```

### chunk_count

```blood
pub fn bfweb.chunk_count(handle: u64) -> u32
```

### chunk_info

```blood
pub fn bfweb.chunk_info(handle: u64, chunk: u32, mut out: [u32]) -> u32
```

Writes 7 `u32` fields for `chunk`:
`[min_x, min_z, max_x, max_z, dirty (0|1), vertex_count, index_count]`.

### control_group

```blood
pub fn bfweb.control_group(handle: u64, group: u32, assign: u32, additive: u32) -> u32
```

Assigns (`assign != 0`) or recalls (`assign == 0`) control group `group` (`0..9`).

### custom_mesh_count

```blood
pub fn bfweb.custom_mesh_count(handle: u64) -> u32
```

### custom_mesh_uri

```blood
pub fn bfweb.custom_mesh_uri(handle: u64, index: u32) -> str
```

The URI of custom mesh `index`, or "" for an unknown index.

### death_count

```blood
pub fn bfweb.death_count(handle: u64) -> u32
```

Deaths waiting to be drained: the room `drain_deaths` needs.

### destroy

```blood
pub fn bfweb.destroy(handle: u64) -> u32
```

### drain_audio_cues

```blood
pub fn bfweb.drain_audio_cues(handle: u64, mut out: [f32]) -> u32
```

### drain_deaths

```blood
pub fn bfweb.drain_deaths(handle: u64, mut out: [u32]) -> u32
```

Takes the units that died since the last call, as the slot tag (bits 8 to 23 of the render
flags) of each one the player saw die. A unit merely hidden by the Fog of War is not among them.

### galaxy_json_len

```blood
pub fn bfweb.galaxy_json_len(handle: u64) -> u32
```

Refreshes the cached JSON of the galaxy and returns its byte length.

### galaxy_launch_invasion

```blood
pub fn bfweb.galaxy_launch_invasion(handle: u64, faction: u32, fleet: u32, planet: u32) -> u32
```

Lands the troops of `faction`'s fleet on the hostile planet it orbits, as a
`PlanetaryInvasion` trigger. Returns 0 when refused or when that invasion is already waiting.

### galaxy_move_fleet

```blood
pub fn bfweb.galaxy_move_fleet(handle: u64, faction: u32, fleet: u32, to_planet: u32) -> u32
```

Sends `faction`'s fleet along the star lanes to `to_planet`. Returns 0 when refused.

### galaxy_queue_build

```blood
pub fn bfweb.galaxy_queue_build(
    handle: u64,
    faction: u32,
    planet: u32,
    kind_tag: u32,
    def_id: u32,
) -> u32
```

Queues a build at `faction`'s planet for its catalog price. `kind_tag` is 0 for a ship, 1 for
a ground unit (`def_id` is its archetype) and 2 for an orbital station. Returns 0 when it is
not in the catalog, unaffordable, or the planet is someone else's.

### galaxy_step

```blood
pub fn bfweb.galaxy_step(handle: u64, steps: u32) -> u64
```

Plays `steps` strategic ticks and returns the galaxy's tick.

### game_command_for

```blood
pub fn bfweb.game_command_for(
    handle: u64,
    faction: u32,
    units: [u64],
    kind: u32,
    arg: u64,
    x: f32,
    z: f32,
) -> u32
```

Files the game's own command `kind` from `faction` (`bfui.SPECTATOR`: whoever gives orders
here) once for each of `units` it owns, or once for no unit when `units` is empty. Returns how
many were filed; the `bfground.GameRules` given to `step` carry them out or refuse them.

### game_word_count

```blood
pub fn bfweb.game_word_count(handle: u64) -> u32
```

How many words of its own the game keeps in `Battle.game`.

### grid_depth

```blood
pub fn bfweb.grid_depth(handle: u64) -> u32
```

### grid_width

```blood
pub fn bfweb.grid_width(handle: u64) -> u32
```

### hover_unit

```blood
pub fn bfweb.hover_unit(handle: u64, ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32) -> u64
```

Updates the hovered entity along a world ray; returns hovered entity raw ID (or 0).

### hud_json_len

```blood
pub fn bfweb.hud_json_len(handle: u64) -> u32
```

Refreshes the cached HUD JSON snapshot and returns its byte length.

### layer_floats

```blood
pub fn bfweb.layer_floats(handle: u64) -> u32
```

Floats `write_layers` writes.

### load_map

```blood
pub fn bfweb.load_map(handle: u64, text: [u8]) -> u32
```

Replaces the battle with the map in `text`, at tick 0 (see `bfground.load_map_json`). Returns 1, or
0 leaving the battle alone, with why in `write_map_json`.

### load_snapshot

```blood
pub fn bfweb.load_snapshot(handle: u64, bytes: [u8]) -> u32
```

Restores a binary snapshot into the running session. Returns 1 on success, 0 on error.
The save holds the ground battle and the health of the fleet in its theater, but not the
fleet battle itself: a save from the other side of the first `space_step` resets that.

### map_bytes_len

```blood
pub fn bfweb.map_bytes_len(handle: u64) -> u32
```

Byte length of what `write_map_json` would write now.

### map_json_len

```blood
pub fn bfweb.map_json_len(handle: u64, name: [u8]) -> u32
```

Writes the battle into the session as a map file named `name` and returns its byte length.

### obstacle_count

```blood
pub fn bfweb.obstacle_count(handle: u64) -> u32
```

Boxes `write_obstacles` will write: terrain obstacles, then the structures the player sees.
Changes during play as structures are built, destroyed, or lost in the Fog of War.

### order_facing

```blood
pub fn bfweb.order_facing(handle: u64, yaw: f32) -> u32
```

### order_facing_units

```blood
pub fn bfweb.order_facing_units(handle: u64, units: [u64], yaw: f32) -> u32
```

### order_facing_units_for

```blood
pub fn bfweb.order_facing_units_for(handle: u64, faction: u32, units: [u64], yaw: f32) -> u32
```

`order_facing_units` for only those of `units` that `faction` owns.

### order_focus

```blood
pub fn bfweb.order_focus(handle: u64, target_raw: u64) -> u32
```

### order_focus_units

```blood
pub fn bfweb.order_focus_units(handle: u64, units: [u64], target_raw: u64) -> u32
```

### order_focus_units_for

```blood
pub fn bfweb.order_focus_units_for(handle: u64, faction: u32, units: [u64], target_raw: u64) -> u32
```

`order_focus_units` for only those of `units` that `faction` owns.

### order_line_count

```blood
pub fn bfweb.order_line_count(handle: u64) -> u32
```

### order_move

```blood
pub fn bfweb.order_move(
    handle: u64,
    x: f32,
    z: f32,
    attack: u32,
    has_facing: u32,
    yaw: f32,
    level: u32 = 0,
) -> u32
```

Issues `Move` or `AttackMove` commands for the current selection. Returns commands filed.
`level` is that of the bridge or tunnel meant, 0 for the ground.

### order_move_units

```blood
pub fn bfweb.order_move_units(
    handle: u64,
    units: [u64],
    x: f32,
    z: f32,
    attack: u32,
    has_facing: u32,
    yaw: f32,
    level: u32 = 0,
) -> u32
```

`order_move` for the units with raw handles `units`. Dead handles and repeats are skipped.

### order_move_units_for

```blood
pub fn bfweb.order_move_units_for(
    handle: u64,
    faction: u32,
    units: [u64],
    x: f32,
    z: f32,
    attack: u32,
    has_facing: u32,
    yaw: f32,
    level: u32 = 0,
) -> u32
```

`order_move_units` for only those of `units` that `faction` owns. Returns orders filed.

### order_stop

```blood
pub fn bfweb.order_stop(handle: u64) -> u32
```

### order_stop_units

```blood
pub fn bfweb.order_stop_units(handle: u64, units: [u64]) -> u32
```

### order_stop_units_for

```blood
pub fn bfweb.order_stop_units_for(handle: u64, faction: u32, units: [u64]) -> u32
```

`order_stop_units` for only those of `units` that `faction` owns.

### origin_x

```blood
pub fn bfweb.origin_x(handle: u64) -> f32
```

### origin_z

```blood
pub fn bfweb.origin_z(handle: u64) -> f32
```

### pick_unit

```blood
pub fn bfweb.pick_unit(
    handle: u64,
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    toggle: u32,
    same_type: u32,
) -> u64
```

Ray-picks a unit along `(origin, dir)`. Updates selection and returns the picked entity raw ID (or 0).

### place_structure

```blood
pub fn bfweb.place_structure(handle: u64, def_id: u32, x: f32, z: f32) -> u32
```

Orders structure `def_id` built at a ground point for the player's faction. Returns 0
without filing anything when it is unaffordable, locked, or no such definition.

### place_structure_for

```blood
pub fn bfweb.place_structure_for(handle: u64, faction: u32, def_id: u32, x: f32, z: f32) -> u32
```

### queue_train

```blood
pub fn bfweb.queue_train(handle: u64, structure: u32, recipe: u32) -> u32
```

Queues recipe `recipe` at structure `structure` (its HUD `index`). Returns 0 when refused.

### queue_train_for

```blood
pub fn bfweb.queue_train_for(handle: u64, faction: u32, structure: u32, recipe: u32) -> u32
```

### save_snapshot_len

```blood
pub fn bfweb.save_snapshot_len(handle: u64) -> u32
```

Saves the battle into the session and returns the save's byte length.

### sculpt_terrain

```blood
pub fn bfweb.sculpt_terrain(
    handle: u64,
    x: f32,
    z: f32,
    radius: f32,
    delta_h: f32,
    mode: u32,
) -> u32
```

Shapes the ground within `radius` of `(x, z)`, fading smoothly to nothing at the rim.
`mode` 0 raises it by `delta_h` (lowers it when negative); `mode` 1 levels it toward the
height at `(x, z)` and ignores `delta_h`. Units stay on the ground. Returns samples changed.

### select_box

```blood
pub fn bfweb.select_box(
    handle: u64,
    vp: [f32],
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
    additive: u32,
) -> u32
```

Box-selects units using a 16-float column-major `viewProj` matrix and NDC bounds.

### select_units

```blood
pub fn bfweb.select_units(handle: u64, units: [u64], additive: u32) -> u32
```

Selects the named units, for a game's own code. Only units the player commands are taken.
Returns how many are then selected.

### selected_count

```blood
pub fn bfweb.selected_count(handle: u64) -> u32
```

Number of units selected.

### selection_center

```blood
pub fn bfweb.selection_center(handle: u64, mut out: [f32]) -> u32
```

Writes `[x, y, z]` of the current selection's world centroid into `out`. Returns 1 if non-empty.

### set_costs

```blood
pub fn bfweb.set_costs(handle: u64, x0: u32, z0: u32, x1: u32, z1: u32, values: [u8]) -> u32
```

Sets the movement costs of the same rectangle of grid points as `set_heights` takes, row by row.
Cells under obstacles stay closed. Returns the points given, or 0 for a rectangle off the grid or
values that do not fill it.

### set_fog_of_war

```blood
pub fn bfweb.set_fog_of_war(handle: u64, enabled: u32) -> u32
```

Turns Fog of War on (`enabled != 0`) or off. This is battle configuration, not a command:
it is not in the replay log, so lockstep peers must all make the same call on the same tick.

### set_heights

```blood
pub fn bfweb.set_heights(handle: u64, x0: u32, z0: u32, x1: u32, z1: u32, values: [f32]) -> u32
```

Sets the heights of the grid points from `(x0, z0)` up to but not including `(x1, z1)`, row by row.
Like `sculpt_terrain`, units stay on the ground; obstacles standing on it move with it. Returns the
points changed; nothing changes unless every value is a finite number and the rectangle is on the grid.

### set_param

```blood
pub fn bfweb.set_param(handle: u64, kv_utf8: [u8]) -> u32
```

Applies a UTF-8 `"key=value"` typed parameter override live in the running session.
Returns 1 on success, 0 on unknown key or parse error.

### set_player_faction

```blood
pub fn bfweb.set_player_faction(handle: u64, faction: u32) -> u32
```

### set_stance

```blood
pub fn bfweb.set_stance(handle: u64, stance: u32) -> u32
```

Sets the stance of every selected unit the player commands: 0 aggressive, 1 defensive,
2 hold fire. Returns units ordered.

### set_stance_units

```blood
pub fn bfweb.set_stance_units(handle: u64, units: [u64], stance: u32) -> u32
```

### set_stance_units_for

```blood
pub fn bfweb.set_stance_units_for(handle: u64, faction: u32, units: [u64], stance: u32) -> u32
```

`set_stance_units` for only those of `units` that `faction` owns.

### space_json_len

```blood
pub fn bfweb.space_json_len(handle: u64) -> u32
```

Refreshes the cached JSON of the fleet battle and returns its byte length.

### space_order_attack

```blood
pub fn bfweb.space_order_attack(handle: u64, ship_raw: u64, target_raw: u64) -> u32
```

Sends a ship after a hostile one. Returns 0 when either is dead or they are not hostile.

### space_order_move

```blood
pub fn bfweb.space_order_move(handle: u64, ship_raw: u64, x: f32, z: f32) -> u32
```

Sends a ship to `(x, z)` at its present altitude. Returns 0 for a dead ship or a bad point.

### space_step

```blood
pub fn bfweb.space_step(handle: u64, steps: u32) -> u64
```

Plays `steps` ticks of the fleet battle, trading damage and dominance with the ground
battle's orbital theater after each. The first call puts the fleets in that theater, which
changes the ground battle: lockstep peers must all make the same calls on the same tick.
Returns the fleet battle's tick.

### spawn_stress_wave

```blood
pub fn bfweb.spawn_stress_wave(handle: u64, count_per_side: u32) -> u32
```

`HostSession.spawn_stress_wave` for native hosts that hold a handle.

### spawn_unit

```blood
pub fn bfweb.spawn_unit(handle: u64, archetype: u32, faction: u32, x: f32, z: f32, yaw: f32) -> u64
```

Spawns a unit at the open ground nearest `(x, z)` and returns its raw handle, or 0 for an
unknown archetype or faction or when there is no open ground near. (0 is also the handle of
the very first unit of an empty battle.)

### start_research

```blood
pub fn bfweb.start_research(handle: u64, tech: u32) -> u32
```

Starts researching `tech` for the player's faction. Returns 0 when refused.

### start_research_for

```blood
pub fn bfweb.start_research_for(handle: u64, faction: u32, tech: u32) -> u32
```

### state_hash

```blood
pub fn bfweb.state_hash(handle: u64) -> u64
```

### step

```blood
pub fn bfweb.step(
    handle: u64,
    steps: u32,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64
```

Advances `steps` ticks, pipes combat events into VFX & procedural audio, prunes dead
selections, and returns the canonical simulation state hash.

### step_fast

```blood
pub fn bfweb.step_fast(
    handle: u64,
    steps: u32,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64
```

`step` for the browser's frame loop: the same ticks, but returns the new tick number
instead of hashing the whole battle.

### step_fast_parallel

```blood
pub fn bfweb.step_fast_parallel(
    handle: u64,
    steps: u32,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64 needs { std.tasks.Tasks }
```

`HostSession.step_fast_parallel` for native hosts that hold a handle.

### step_parallel

```blood
pub fn bfweb.step_parallel(
    handle: u64,
    steps: u32,
    rules: bfground.GameRules = bfground.GameRules.none(),
) -> u64 needs { std.tasks.Tasks }
```

`HostSession.step_parallel` for native hosts that hold a handle.

### step_vfx

```blood
pub fn bfweb.step_vfx(handle: u64, dt_sec: f32) -> u32
```

Advances render VFX emitter lifetimes without advancing simulation ticks.

### terrain_version

```blood
pub fn bfweb.terrain_version(handle: u64) -> u64
```

### tick

```blood
pub fn bfweb.tick(handle: u64) -> u64
```

### unit_count

```blood
pub fn bfweb.unit_count(handle: u64) -> u32
```

### vfx_count

```blood
pub fn bfweb.vfx_count(handle: u64) -> u32
```

The most effects `write_vfx` can write: it leaves out shots the fog hides from the player.

### write_audio_sfx

```blood
pub fn bfweb.write_audio_sfx(handle: u64, kind: u32, mut out: [f32]) -> u32
```

Writes interleaved stereo `f32` PCM samples for procedural clip `kind` into `out`.

### write_chunk_vertices

```blood
pub fn bfweb.write_chunk_vertices(handle: u64, chunk: u32, mut out: [f32]) -> u32
```

Writes 9-float chunk vertices (`[px, py, pz, nx, ny, nz, gx, gz, scorch]`) and marks chunk clean.

### write_custom_mesh_uri

```blood
pub fn bfweb.write_custom_mesh_uri(handle: u64, index: u32, mut out: [u8]) -> u32
```

Writes the UTF-8 URI of custom mesh `index` (mesh kind `16 + index`). Returns its byte
length, or 0 for an unknown index or a buffer that is too small.

### write_galaxy_json

```blood
pub fn bfweb.write_galaxy_json(handle: u64, mut out: [u8]) -> u32
```

Copies the JSON of the last `galaxy_json_len` into `out`.

### write_game_words

```blood
pub fn bfweb.write_game_words(handle: u64, mut out: [u64]) -> u32
```

Copies `Battle.game`, so a game's page can show what its rules keep there. Returns how many
words, or 0 when `out` is too small for all of them.

### write_heights

```blood
pub fn bfweb.write_heights(handle: u64, mut out: [f32]) -> u32
```

Writes the full heightmap row-major (`z * width + x`).

### write_hud_json

```blood
pub fn bfweb.write_hud_json(handle: u64, mut out: [u8]) -> u32
```

Copies the cached HUD JSON bytes into `out`.

### write_instances

```blood
pub fn bfweb.write_instances(handle: u64, mut out: [f32]) -> u32
```

Legacy 8-float instance writer kept for backwards compatibility with Phase 1 tests.

### write_layers

```blood
pub fn bfweb.write_layers(handle: u64, mut out: [f32]) -> u32
```

Writes the map's water, bridges and tunnels in the layout of `bfrender.write_layers`. It changes only together with
`terrain_version`. Returns floats written, or 0 when `out` is too short.

### write_los_overlay

```blood
pub fn bfweb.write_los_overlay(handle: u64, mut out: [u8]) -> u32
```

Writes `width * depth` LOS/defilade overlay bytes for the primary selected unit (or first live unit).

### write_map_json

```blood
pub fn bfweb.write_map_json(handle: u64, mut out: [u8]) -> u32
```

Copies the text of the last `map_json_len`, or of why the last `load_map` was refused (a JSON array of
the place and the reason), into `out`. Returns its length; 0, writing nothing, if `out` is too small.

### write_obstacles

```blood
pub fn bfweb.write_obstacles(handle: u64, mut out: [f32]) -> u32
```

### write_order_lines

```blood
pub fn bfweb.write_order_lines(handle: u64, mut out: [f32]) -> u32
```

### write_render_units

```blood
pub fn bfweb.write_render_units(handle: u64, mut out: [f32]) -> u32
```

Writes `RENDER_UNIT_STRIDE` floats per unit the player sees (hostiles hidden by the Fog of
War are left out, so this can be fewer than `unit_count`). `out` needs room for every unit.

### write_selected_ids

```blood
pub fn bfweb.write_selected_ids(handle: u64, mut out: [u64]) -> u32
```

Writes the raw handles of the selected units, for the `*_units` orders below. Returns how
many, or 0 when `out` is too small for all of them.

### write_snapshot

```blood
pub fn bfweb.write_snapshot(handle: u64, mut out: [u8]) -> u32
```

Copies the bytes of the last `save_snapshot_len` into `out`.

### write_space_json

```blood
pub fn bfweb.write_space_json(handle: u64, mut out: [u8]) -> u32
```

Copies the JSON of the last `space_json_len` into `out`.

### write_tick_profile

```blood
pub fn bfweb.write_tick_profile(handle: u64, mut out: [u32]) -> u32
```

Writes `TICK_PROFILE_U32S` (`8`) work counters for the most recent step packet:
`[flow_rebuilds, flow_stale, craters, nav_bumps, shots_in_flight, kills, live_units, unit_capacity]`.

### write_vfx

```blood
pub fn bfweb.write_vfx(handle: u64, mut out: [f32]) -> u32
```

### write_vision_overlay

```blood
pub fn bfweb.write_vision_overlay(handle: u64, mut out: [u8]) -> u32
```

Writes `width * depth` Fog of War bytes for the player's alliance: `0` unexplored, `128`
explored, `255` visible. All `255` when Fog of War is off or the player is a spectator.

## Constants

### AUDIO_CUE_STRIDE

```blood
pub const AUDIO_CUE_STRIDE: u64 = bfaudio.AUDIO_CUE_FLOATS
```

Floats per cue written by `drain_audio_cues`.

### INSTANCE_STRIDE

```blood
pub const INSTANCE_STRIDE: u64 = 8
```

Legacy 8-float unit stride written by `write_instances`.

### RENDER_UNIT_STRIDE

```blood
pub const RENDER_UNIT_STRIDE: u64 = bfrender.UNIT_INSTANCE_FLOATS
```

Floats per unit written by `write_render_units`.

### TICK_PROFILE_U32S

```blood
pub const TICK_PROFILE_U32S: u64 = bfground.TICK_PROFILE_U32S
```

`u32` counters written by `write_tick_profile`.
