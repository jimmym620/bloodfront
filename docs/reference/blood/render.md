<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfrender`

How things look: meshes and colours, and the frames a host draws. Source: [`engine/render`](../../../engine/render). [All packages](../README.md).

## Types

### ArchetypeStyle

```blood
pub struct ArchetypeStyle {
    pub mesh: MeshKind
    pub scale_bias: bfcore.Vec3
    /// How much of the lean is drawn: 1 lies flat on slopes, rocks and banks, 0 always stands level.
    /// Left out, it is 1, and 0 for `Locomotion.Foot`. Walking machines look best with about 0.3.
    pub lean: Option<f32> = .None
    /// Where shots and muzzle flashes are drawn to start: metres right of the unit's middle (`x`),
    /// above its feet (`y`) and ahead along its aim (`z`), so `z` is how far the barrel reaches. With
    /// an `x` they take turns on both sides, for twin guns. Left out, the unit's middle at `eye_height`,
    /// where the simulation has them start in any case.
    pub muzzle: Option<bfcore.Vec3> = .None
}
```

How one kind of unit is drawn.

### ChunkGrid

```blood
pub struct ChunkGrid {
    pub width: u64
    pub depth: u64
    pub chunks_x: u64
    pub chunks_z: u64
    pub chunks: Vec<ChunkInfo>
    /// Baseline heightfield captured at level creation so crater scorch/depth delta can be rendered.
    pub initial_heights: Vec<f32>
}
```

#### ChunkGrid.clear_dirty

```blood
pub fn bfrender.ChunkGrid.clear_dirty(mut g: ChunkGrid, chunk_index: u64)
```

#### ChunkGrid.dirty_count

```blood
pub fn bfrender.ChunkGrid.dirty_count(g: ChunkGrid) -> u64
```

#### ChunkGrid.mark_dirty_rect

```blood
pub fn bfrender.ChunkGrid.mark_dirty_rect(mut g: ChunkGrid, rect: bfground.CellRect) -> u64
```

Marks every chunk overlapping `rect` (expanded by 1 sample for seamless border normals)
as dirty and increments its version. Returns how many chunks were dirtied.

#### ChunkGrid.new

```blood
pub fn bfrender.ChunkGrid.new(terrain: bfground.Terrain) -> ChunkGrid
```

#### ChunkGrid.sync_terrain

```blood
pub fn bfrender.ChunkGrid.sync_terrain(mut g: ChunkGrid, mut terrain: bfground.Terrain) -> u64
```

Pulls the pending dirty rectangle from `terrain` and marks affected chunks.

#### ChunkGrid.write_chunk_vertices

```blood
pub fn bfrender.ChunkGrid.write_chunk_vertices(
    g: ChunkGrid,
    terrain: bfground.Terrain,
    chunk_index: u64,
    mut out: [f32],
) -> u64
```

Builds tightly packed vertex data `[px, py, pz, nx, ny, nz, gx, gz, scorch]` for chunk
`chunk_index` directly into `out`. Returns floats written, or 0 if `out` is too small.

### ChunkInfo

```blood
pub struct ChunkInfo {
    pub chunk_x: u64
    pub chunk_z: u64
    /// Inclusive sample range covered by this chunk (`min..=max`).
    pub min_x: u64
    pub min_z: u64
    pub max_x: u64
    pub max_z: u64
    pub version: u64
    pub dirty: bool
}
```

#### ChunkInfo.index_count

```blood
pub fn bfrender.ChunkInfo.index_count(c: ChunkInfo) -> u64
```

#### ChunkInfo.vertex_bytes_aligned

```blood
pub fn bfrender.ChunkInfo.vertex_bytes_aligned(c: ChunkInfo) -> u64
```

#### ChunkInfo.vertex_count

```blood
pub fn bfrender.ChunkInfo.vertex_count(c: ChunkInfo) -> u64
```

### FactionStyle

```blood
pub struct FactionStyle {
    pub primary: Rgb
    pub secondary: Rgb
    pub accent: Rgb
    /// What the HUD, the radar and faction dots show this side in, where that is not the colour of its
    /// hulls. Left out, `primary`, or `accent` where `primary` is white, grey or black and `accent` is not.
    pub hud: Option<Rgb> = .None
}
```

The colours of one side.

#### FactionStyle.hud_color

```blood
pub fn bfrender.FactionStyle.hud_color(f: FactionStyle) -> Rgb
```

The colour a faction is shown in by the HUD: see `FactionStyle.hud`.

### Lean

```blood
pub struct Lean {
    // and fields of its own
}
```

The lean drawn for a unit, and how far to raise it.

### MeshKind

```blood
pub enum MeshKind {
    /// Sloped armored chassis, turret, and direct-fire barrel.
    TrackedArmor
    /// Multi-figure tactical foot squad with directional chevron.
    SquadTrooper
    /// Armored chassis with elevated indirect-fire launcher/tube.
    ArtilleryCarrier
    /// Static or turreted emplacement with radar/skyward emitter.
    Emplacement
    /// Low-profile fast recon hull with dual sensor mast.
    ScoutVehicle
    /// Patrol boat afloat, with a deckhouse and a gun on its foredeck.
    Ship
    /// External static mesh slot (glTF/GLB) loaded by the host.
    Custom { slot: u32 }
}
```

Built-in procedural kitbash mesh families, plus `Custom` for game-supplied glTF/GLB assets.

#### MeshKind.code

```blood
pub fn bfrender.MeshKind.code(k: MeshKind) -> u32
```

### Posture

```blood
pub struct Posture {
    // and fields of its own
}
```

What a unit leans like between two calls of `RenderState.advance`. Leans are the ground part of
the hull's up vector: zero stands level, and `x: 0.1` tips it about 6 degrees towards +X.

### RenderState

```blood
pub struct RenderState {
    pub visuals: VisualRegistry
    pub chunks: ChunkGrid
    pub emitters: Vec<VfxEmitter>
    pub max_emitters: u64
    // and fields of its own
}
```

Persistent renderer-side state derived from a battle: chunked terrain dirtiness, visual
registry, and active VFX particles/beams.

#### RenderState.advance

```blood
pub fn bfrender.RenderState.advance(
    mut r: RenderState,
    mut battle: bfground.Battle,
    events: [bfground.Event],
    dt_sec: f32,
)
```

Ingests observational `bfground.Event`s emitted during the latest simulation step(s) and
advances active VFX emitter lifetimes by `dt_sec`.

#### RenderState.death_count

```blood
pub fn bfrender.RenderState.death_count(r: RenderState) -> u64
```

Deaths not yet taken: the most that `write_deaths` can write.

#### RenderState.lean_of

```blood
pub fn bfrender.RenderState.lean_of(
    r: RenderState,
    i: u64,
    style: ArchetypeStyle,
    def: bfsim.ArchetypeDef,
) -> Lean
```

How the unit in slot `i` is drawn.

#### RenderState.muzzle_offset

```blood
fn bfrender.RenderState.muzzle_offset(
    r: RenderState,
    battle: bfground.Battle,
    shooter: bfcore.EntityId,
    fired: u64,
) -> bfcore.Vec3
```

From where the simulation starts the shots of `shooter` to the end of its barrel as drawn.

#### RenderState.new

```blood
pub fn bfrender.RenderState.new(
    battle: bfground.Battle,
    move visuals: VisualRegistry,
) -> RenderState
```

#### RenderState.reset_deaths

```blood
pub fn bfrender.RenderState.reset_deaths(mut r: RenderState, world: bfsim.World)
```

Starts tracking `world` afresh, for a battle restored from a save: units missing from it did
not die.

#### RenderState.track_posture

```blood
pub fn bfrender.RenderState.track_posture(mut r: RenderState, battle: bfground.Battle, elapsed: f32)
```

Moves the lean of every unit on by `elapsed` seconds of battle; 0 settles them all where they stand.

#### RenderState.vfx_count

```blood
pub fn bfrender.RenderState.vfx_count(r: RenderState, battle: bfground.Battle) -> u64
```

The most VFX primitives `write_vfx` can emit (active shots + persistent emitters).

#### RenderState.write_deaths

```blood
pub fn bfrender.RenderState.write_deaths(
    mut r: RenderState,
    battle: bfground.Battle,
    player_faction: u32,
    mut out: [u32],
) -> u64
```

Takes the deaths since the last call, writing the `unit_slot_tag` of each one that
`player_faction` sees into `out`. Returns how many it wrote, or 0, keeping them all, if `out`
has no room for `death_count`.

#### RenderState.write_unit_instances

```blood
pub fn bfrender.RenderState.write_unit_instances(
    r: RenderState,
    battle: bfground.Battle,
    selected_slots: [u64],
    hovered_slot: u64,
    mut out: [f32],
) -> u64
```

`write_unit_instances_for_faction` for a viewer that sees everything.

#### RenderState.write_unit_instances_for_faction

```blood
pub fn bfrender.RenderState.write_unit_instances_for_faction(
    r: RenderState,
    battle: bfground.Battle,
    selected_slots: [u64],
    hovered_slot: u64,
    player_faction: u32,
    mut out: [f32],
) -> u64
```

Writes `UNIT_INSTANCE_FLOATS` floats into `out` per live unit that `player_faction` can see
through the Fog of War. Returns units written, or 0 if `out` has no room for every live one.

#### RenderState.write_vfx

```blood
pub fn bfrender.RenderState.write_vfx(
    r: RenderState,
    battle: bfground.Battle,
    mut out: [f32],
) -> u64
```

`write_vfx_for_faction` for a viewer that sees everything.

#### RenderState.write_vfx_for_faction

```blood
pub fn bfrender.RenderState.write_vfx_for_faction(
    r: RenderState,
    battle: bfground.Battle,
    player_faction: u32,
    mut out: [f32],
) -> u64
```

Writes `VFX_FLOATS` per VFX emitter and per shot in flight that `player_faction` can see
through the Fog of War into `out`. Returns primitives written, or 0 if `out` has no room for
`vfx_count`. Emitters come from the events given to `advance`: pass it those of
`Battle.events_seen_by`, or they give away what the fog hides.

### Rgb

```blood
pub struct Rgb {
    pub r: f32
    pub g: f32
    pub b: f32
}
```

A colour, each channel 0 to 1.

#### Rgb.hex

```blood
pub fn bfrender.Rgb.hex(c: Rgb) -> str
```

The colour as a page shows it, `#rrggbb`: much as it looks on a unit in daylight.

#### Rgb.new

```blood
pub fn bfrender.Rgb.new(r: f32, g: f32, b: f32) -> Rgb
```

### VfxEmitter

```blood
pub struct VfxEmitter {
    pub a: bfcore.Vec3
    pub b: bfcore.Vec3
    pub color: Rgb
    pub start_radius: f32
    pub end_radius: f32
    pub kind: f32
    pub age: f32
    pub lifetime: f32
}
```

### VisualRegistry

```blood
pub struct VisualRegistry {
    pub archetypes: Vec<ArchetypeStyle>
    pub factions: Vec<FactionStyle>
    pub custom_mesh_uris: Vec<str>
    /// Multiplies how thick shots in flight are drawn. Below 1 suits large battles of small units.
    pub shot_scale: f32 = 1.0
    /// Colour of the ripple where armour turns a shot away. With `.None` it ends in sparks, like any
    /// other hit.
    pub ricochet: Option<Rgb> = .Some(Rgb { r: 0.42, g: 0.92, b: 1.0 })
    /// Whether soldiers in cover get an amber outline and suppressed units a red one.
    pub status_glow: bool = true
}
```

What each unit type and faction looks like. Only for drawing; nothing here changes a battle.

#### VisualRegistry.add_custom_mesh

```blood
pub fn bfrender.VisualRegistry.add_custom_mesh(mut vr: VisualRegistry, uri: str) -> MeshKind
```

Registers a custom glTF/GLB URI (relative or absolute URL) and returns its `MeshKind`.

#### VisualRegistry.archetype_style

```blood
pub fn bfrender.VisualRegistry.archetype_style(vr: VisualRegistry, index: u32) -> ArchetypeStyle
```

#### VisualRegistry.custom_mesh_uri

```blood
pub fn bfrender.VisualRegistry.custom_mesh_uri(vr: VisualRegistry, slot: u32) -> Option<str>
```

URI behind `MeshKind.Custom { slot }`, or `.None` for a slot nobody registered.

#### VisualRegistry.default_for

```blood
pub fn bfrender.VisualRegistry.default_for(reg: bfsim.Registry) -> VisualRegistry
```

Derives sensible generic visual styles purely from archetype capabilities (locomotion,
trajectory, mobility, orbit weapon) so any caller works with zero manual styling.

#### VisualRegistry.faction_style

```blood
pub fn bfrender.VisualRegistry.faction_style(vr: VisualRegistry, index: u32) -> FactionStyle
```

#### VisualRegistry.new

```blood
pub fn bfrender.VisualRegistry.new() -> VisualRegistry
```

A registry with nothing set.

#### VisualRegistry.set_archetype

```blood
pub fn bfrender.VisualRegistry.set_archetype(
    mut vr: VisualRegistry,
    id: bfsim.ArchetypeId,
    style: ArchetypeStyle,
)
```

Sets how units of type `id` are drawn.

#### VisualRegistry.set_faction

```blood
pub fn bfrender.VisualRegistry.set_faction(
    mut vr: VisualRegistry,
    id: bfsim.FactionId,
    style: FactionStyle,
)
```

Sets the colours of faction `id`.

## Functions

### default_faction_palette

```blood
pub fn bfrender.default_faction_palette(index: u32) -> FactionStyle
```

Deterministic high-contrast tactical palette indexed by faction number when a caller
has not registered custom faction colors.

### layer_floats

```blood
pub fn bfrender.layer_floats(terrain: bfground.Terrain) -> u64
```

Floats `write_layers` needs for `terrain`.

### order_line_count

```blood
pub fn bfrender.order_line_count(battle: bfground.Battle) -> u64
```

Counts how many order debug lines `write_order_lines` will emit.

### slot_mask

```blood
pub fn bfrender.slot_mask(slots: [u64], capacity: u64) -> Vec<bool>
```

One flag per slot in `0..capacity`, set for each of `slots`: constant-time membership for
loops over every unit.

### structure_count

```blood
pub fn bfrender.structure_count(battle: bfground.Battle, player_faction: u32) -> u64
```

Structures `write_structures` will emit for `player_faction`.

### tipped

```blood
fn bfrender.tipped(v: bfcore.Vec3, up: bfcore.Vec2) -> bfcore.Vec3
```

`v` after the shortest turn that takes straight up to the up vector with the ground part `up`, as
`tip_over` in the shader does it.

### unit_slot_tag

```blood
pub fn bfrender.unit_slot_tag(slot: u64) -> u32
```

Tag of the unit in world slot `slot`: `1..65535`, unique among the first 65535 slots. 0 is never
used, so hosts can tell frames from builds that had no tags.

### write_layers

```blood
pub fn bfrender.write_layers(terrain: bfground.Terrain, mut out: [f32]) -> u64
```

Writes the map's layers. Returns how many floats, or 0 when `out` is too short. They change only
together with `Terrain.version`.

### write_los_overlay

```blood
pub fn bfrender.write_los_overlay(battle: bfground.Battle, viewer_slot: u64, mut out: [u8]) -> u64
```

Computes a per-cell LOS / defilade visibility map from the eye of unit at `viewer_slot`
into `out` (`width * depth` bytes):
- `0` = out of sight range or `Hidden`
- `128` = `HullDown` (defilade cover: turret/eye visible, hull shielded)
- `255` = `Exposed` (hull in full view)
Uses a reference target hull height of `1.0m` and eye height of `2.2m` (generic vehicle profile).

### write_obstacles

```blood
pub fn bfrender.write_obstacles(terrain: bfground.Terrain, mut out: [f32]) -> u64
```

Writes `OBSTACLE_FLOATS` per rigid obstacle box in `battle.terrain.obstacles`, fallen ones with a
size of 0, so that a box's place in the list is its index.

### write_order_lines

```blood
pub fn bfrender.write_order_lines(battle: bfground.Battle, mut out: [f32]) -> u64
```

`write_order_lines_for_faction` for a viewer that sees everything.

### write_order_lines_for_faction

```blood
pub fn bfrender.write_order_lines_for_faction(
    battle: bfground.Battle,
    player_faction: u32,
    mut out: [f32],
) -> u64
```

Writes `OVERLAY_LINE_FLOATS` per active unit order line (`Move`, `AttackMove`, `Focus`, `Face`),
leaving out hostile units, whose plans are their own, units hidden from `player_faction` by the Fog of
War, and focus lines onto hidden ones.
Returns lines written: at most `order_line_count`, which counts the units left out too.

### write_structures

```blood
pub fn bfrender.write_structures(
    battle: bfground.Battle,
    player_faction: u32,
    mut out: [f32],
) -> u64
```

Writes each live structure `player_faction` can see as an `OBSTACLE_FLOATS` box, laid out
like `write_obstacles`, but with `-1 - def` in the last slot so a host can tell which boxes it
draws its own mesh for. One still under construction rises out of the ground as it is built.

### write_vision_overlay

```blood
pub fn bfrender.write_vision_overlay(
    battle: bfground.Battle,
    player_faction: u32,
    mut out: [u8],
) -> u64
```

Writes a Fog of War byte per terrain point into `out` (`width * depth`), as `player_faction`'s
alliance knows it: `0` unexplored, `128` explored, `255` visible. All `255` without Fog of War
and for a viewer that is no faction. Returns bytes written, or 0 if `out` is too small.

## Constants

### ALL_SEEING

```blood
pub const ALL_SEEING: u32 = std.u32.MAX
```

Viewer that is no faction: sees everything, whatever the Fog of War.

### ANIM_PHASE_MASK

```blood
pub const ANIM_PHASE_MASK: u32 = 3u32
```

### ANIM_PHASE_SHIFT

```blood
pub const ANIM_PHASE_SHIFT: u32 = 6u32
```

Bits 6 and 7 hold the unit's animation phase bucket (`0..3`). It comes from the unit's slot, so
it never changes while the unit lives, whoever else dies.

### BANK_SEC

```blood
const BANK_SEC: f32 = 0.35
```

### CHUNK_CELLS

```blood
pub const CHUNK_CELLS: u64 = 16
```

Quads per chunk along each axis (up to `CHUNK_CELLS + 1` vertices per side).

### DECK_FLOATS

```blood
pub const DECK_FLOATS: u64 = 19
```

Floats per deck, in the order of their levels: `from` (3), `to` (3), width, thickness, headroom (0 for
a bridge), the host's mesh, 1 if it stands, which ends open on the ground (1 `from`, 2 `to`), and its
`bfground.Piers`: rows, first, spacing, columns, reach, width, depth.

### FLAG_FIRING

```blood
pub const FLAG_FIRING: u32 = 16u32
```

### FLAG_HOVERED

```blood
pub const FLAG_HOVERED: u32 = 2u32
```

### FLAG_HULL_DOWN

```blood
pub const FLAG_HULL_DOWN: u32 = 4u32
```

### FLAG_MOVING

```blood
pub const FLAG_MOVING: u32 = 32u32
```

### FLAG_ON_FOOT

```blood
pub const FLAG_ON_FOOT: u32 = 8u32
```

### FLAG_SELECTED

```blood
pub const FLAG_SELECTED: u32 = 1u32
```

Unit instance flag bits packed into float slot 15.

### GREY_SATURATION

```blood
const GREY_SATURATION: f32 = 0.15
```

### HUGE_CROWD

```blood
const HUGE_CROWD: u64 = 20000
```

Units above which each looks at its ground only every fourth time instead of every other: with so
many the camera is far up, and the lean settles in over several frames anyway.

### LAYER_HEAD_FLOATS

```blood
pub const LAYER_HEAD_FLOATS: u64 = 3
```

Floats `write_layers` begins with: 1 if the map has water (else 0), the height of its surface, and how
many decks follow.

### LEVEL

```blood
const LEVEL: bfcore.Vec2 = bfcore.Vec2 { x: 0.0, y: 0.0 }
```

### MAX_BANK

```blood
const MAX_BANK: f32 = 0.5
```

Steepest bank of a flyer.

### MAX_GAP_SEC

```blood
const MAX_GAP_SEC: f32 = 0.5
```

### MAX_LEAN

```blood
const MAX_LEAN: f32 = 0.7
```

### MAX_PENDING_DEATHS

```blood
const MAX_PENDING_DEATHS: u64 = 4096
```

Most deaths held for a host that never takes them with `write_deaths`.

### MAX_ROCK

```blood
const MAX_ROCK: f32 = 0.14
```

Steepest a hull swings out of its rest, and the steepest anything leans at all.

### MOVING_SPEED_SQ

```blood
const MOVING_SPEED_SQ: f32 = 0.06
```

Squared horizontal speed (m^2/s^2) above which a unit counts as moving.

### MUZZLE_BLEND_SEC

```blood
const MUZZLE_BLEND_SEC: f32 = 0.3
```

Seconds a shot takes from where the barrel is drawn to its true path.

### NOT_SAMPLED

```blood
const NOT_SAMPLED: u64 = std.u64.MAX
```

Stands for a terrain version where the unit has moved on since its slope was worked out.

### OBSTACLE_FLOATS

```blood
pub const OBSTACLE_FLOATS: u64 = 8
```

Floats per rigid obstacle box (32 bytes = 2 x vec4&lt;f32>):
`[cx, cy, cz, sx, sy, sz, 0, 0]`

### OVERLAY_LINE_FLOATS

```blood
pub const OVERLAY_LINE_FLOATS: u64 = 10
```

Floats per tactical overlay line segment (40 bytes):
`[ax, ay, az, bx, by, bz, r, g, b, alpha]`

### ROCK_DAMPING

```blood
const ROCK_DAMPING: f32 = 0.38
```

Share of critical damping: low enough to swing back once or twice.

### ROCK_KICK

```blood
const ROCK_KICK: f32 = 0.09
```

How far a hull swings per m/s it suddenly gains or loses, in radians per second.

### ROCK_STEP_SEC

```blood
const ROCK_STEP_SEC: f32 = 0.04
```

Longest step of the swing, and the longest pause it is worked out across.

### SETTLE_SEC

```blood
const SETTLE_SEC: f32 = 0.1
```

Seconds a hull takes to settle on new ground, and a flyer to bank.

### SHORTEST_TRACER

```blood
const SHORTEST_TRACER: f32 = 0.2
```

Length of a tracer that has just left its gun, in metres.

### STILL_SQ

```blood
const STILL_SQ: f32 = 0.0000005
```

Square of the lean and swing that nobody sees.

### TERRAIN_VERTEX_BYTES

```blood
pub const TERRAIN_VERTEX_BYTES: u64 = TERRAIN_VERTEX_FLOATS * 4
```

### TERRAIN_VERTEX_FLOATS

```blood
pub const TERRAIN_VERTEX_FLOATS: u64 = 9
```

Floats per terrain vertex: `[px, py, pz, nx, ny, nz, gx, gz, scorch]`.

### UNIT_INSTANCE_FLOATS

```blood
pub const UNIT_INSTANCE_FLOATS: u64 = 22
```

Floats per unit instance (88 bytes):
`[x, y, z, yaw, sx, sy, sz, hp_frac, r, g, b, mesh_kind, acc_r, acc_g, acc_b, flags,
  turret_yaw, recoil, vet_level, suppression, lean_x, lean_z]`
`turret_yaw` is a world azimuth like `yaw`, not an offset from the hull. `lean_x` and `lean_z` are
the world X and Z of the hull's up vector: both 0 for a unit that stands level.

### UNIT_SLOT_MASK

```blood
pub const UNIT_SLOT_MASK: u32 = 0xFFFFu32
```

### UNIT_SLOT_SHIFT

```blood
pub const UNIT_SLOT_SHIFT: u32 = 8u32
```

Bits 8 to 23 hold `unit_slot_tag`, so a host can follow a unit from one frame to the next. With
them the flags use 24 bits, which is as many as an `f32` holds exactly.

### VFX_DROP_TRAIL

```blood
pub const VFX_DROP_TRAIL: f32 = 5.0
```

### VFX_EXPLOSION

```blood
pub const VFX_EXPLOSION: f32 = 2.0
```

### VFX_FLOATS

```blood
pub const VFX_FLOATS: u64 = 12
```

Floats per VFX primitive (48 bytes = 3 x vec4&lt;f32>):
`[ax, ay, az, bx, by, bz, r, g, b, alpha, radius, kind]`

### VFX_MUZZLE

```blood
pub const VFX_MUZZLE: f32 = 1.0
```

### VFX_SHIELD_RIPPLE

```blood
pub const VFX_SHIELD_RIPPLE: f32 = 4.0
```

### VFX_SHOCK_RING

```blood
pub const VFX_SHOCK_RING: f32 = 3.0
```

### VFX_SKY_BEAM

```blood
pub const VFX_SKY_BEAM: f32 = 6.0
```

### VFX_TRACER

```blood
pub const VFX_TRACER: f32 = 0.0
```

VFX primitive kinds rendered by `tactical.wgsl`.
The kinds of a shot and a pod carry how far it moved in the last tick as their fraction, in units of
`VFX_TRAVEL_UNIT` metres, so that a host can slide it along between ticks. Round a kind before comparing.

### VFX_TRAVEL_UNIT

```blood
pub const VFX_TRAVEL_UNIT: f32 = 1000.0
```
