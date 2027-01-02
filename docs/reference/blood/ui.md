<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfui`

Picking, selection, control groups and the HUD snapshot. Source: [`engine/ui`](../../../engine/ui). [All packages](../README.md).

## Types

### AbilityMeta

```blood
pub struct AbilityMeta {
    pub asset: u32
    pub slot: u32
    pub label: str
    pub hotkey: str
}
```

### AbilitySlotHud

```blood
pub struct AbilitySlotHud {
    pub asset: u32
    pub slot: u32
    pub label: str
    pub hotkey: str
    pub payload_kind: str
    pub ready: bool
    pub cooldown_remaining: u64
    pub cooldown_total: u32
    pub min_dominance: f64
    pub dominance_ok: bool
    pub asset_status: str
    pub asset_health: f64
    pub asset_max_health: f64
}
```

### CapturePointHud

```blood
pub struct CapturePointHud {
    pub index: u32
    pub nx: f64
    pub nz: f64
    pub radius: f64
    pub owner: Option<u32>
    pub capturing_faction: Option<u32>
    pub progress: f64
}
```

### CostHud

```blood
pub struct CostHud {
    pub resource: u32
    pub amount: f64
}
```

### FactionHud

```blood
pub struct FactionHud {
    pub index: u32
    pub name: str
    pub alive: u64
    pub orbital_dominance: f64
    /// What the HUD shows it in, `#rrggbb`: that of its units unless its style says otherwise
    /// (`bfrender.FactionStyle.hud`). The host that draws them fills it in.
    pub color: str
    /// Where `color` is not that of its units: their primary and accent colours, six numbers, by which
    /// the radar knows which units to show in `color`. Empty otherwise.
    pub paint: Vec<f32>
}
```

### HudSnapshot

```blood
pub struct HudSnapshot {
    pub tick: u64
    pub player_faction: u32
    pub selected_count: u64
    pub primary: Option<SelectedUnitCard>
    pub factions: Vec<FactionHud>
    pub abilities: Vec<AbilitySlotHud>
    /// At most `MAX_HUD_BLIPS`; larger armies are sampled, selected units first.
    pub blips: Vec<MinimapBlip>
    pub control_groups: Vec<u32>
    pub rts: RtsHud
}
```

### MinimapBlip

```blood
pub struct MinimapBlip {
    pub nx: f64
    pub nz: f64
    pub faction: u32
    pub selected: bool
    pub on_foot: bool
}
```

### RecipeHud

```blood
pub struct RecipeHud {
    /// What `QueueTrain` calls this recipe.
    pub index: u32
    pub archetype: u32
    /// Name of the trained archetype.
    pub name: str
    pub supply_cost: u32
    pub train_ticks: u32
    pub costs: Vec<CostHud>
}
```

### ResourceHud

```blood
pub struct ResourceHud {
    pub index: u32
    pub name: str
    pub amount: f64
    /// 0 when storage is unlimited.
    pub max_storage: f64
}
```

### RtsHud

```blood
pub struct RtsHud {
    pub resources: Vec<ResourceHud>
    pub supply_used: u32
    pub supply_cap: u32
    pub victory_points: f64
    /// 0 when victory points do not decide the match.
    pub vp_target: f64
    pub structures: Vec<StructureHud>
    pub structure_defs: Vec<StructureDefHud>
    pub capture_points: Vec<CapturePointHud>
    pub techs: Vec<TechHud>
    pub fog_of_war: bool
}
```

Economy, territory and tech as the player's faction (faction 0 for a spectator) knows them.

### SelectMode

```blood
pub enum SelectMode { Replace, Toggle }
```

How a single-unit click modifies the active selection.

### SelectedUnitCard

```blood
pub struct SelectedUnitCard {
    pub entity_raw: u64
    pub archetype: str
    pub faction: str
    pub faction_index: u32
    pub health: f64
    pub max_health: f64
    pub armor_front: f64
    pub armor_side: f64
    pub armor_rear: f64
    pub armor_top: f64
    pub weapon: str
    pub cooldown_remaining: u32
    pub cooldown_total: u32
    pub order: str
    /// "Aggressive", "Defensive" or "HoldFire".
    pub stance: str
    pub cover_pct: u32
    pub on_foot: bool
}
```

### SelectionState

```blood
pub struct SelectionState {
    pub player_faction: u32
    pub selected: Vec<bfcore.EntityId>
    pub hovered: bfcore.EntityId
    pub groups: Vec<Vec<bfcore.EntityId>>
}
```

#### SelectionState.assign_group

```blood
pub fn bfui.SelectionState.assign_group(mut s: SelectionState, group: u64)
```

Assigns the current selection to control group `group` (`0..9`).

#### SelectionState.build_facing_commands

```blood
pub fn bfui.SelectionState.build_facing_commands(
    s: SelectionState,
    battle: bfground.Battle,
    yaw: f32,
) -> Vec<bfsim.Command>
```

#### SelectionState.build_focus_commands

```blood
pub fn bfui.SelectionState.build_focus_commands(
    s: SelectionState,
    battle: bfground.Battle,
    target: bfcore.EntityId,
) -> Vec<bfsim.Command>
```

#### SelectionState.build_move_commands

```blood
pub fn bfui.SelectionState.build_move_commands(
    s: SelectionState,
    battle: bfground.Battle,
    to: bfcore.Vec2,
    attack: bool,
    facing_override: Option<f32>,
    level: u32 = 0,
) -> Vec<bfsim.Command>
```

Builds `Move` or `AttackMove` commands for all commandable units in the current selection.
Squads emit a single order (the engine places members in squad formation); multiple solo
units spread into a line/box formation facing `facing_override` (or travel direction).

#### SelectionState.build_stop_commands

```blood
pub fn bfui.SelectionState.build_stop_commands(
    s: SelectionState,
    battle: bfground.Battle,
) -> Vec<bfsim.Command>
```

#### SelectionState.centroid

```blood
pub fn bfui.SelectionState.centroid(s: SelectionState, world: bfsim.World) -> Option<bfcore.Vec3>
```

World-space centroid of the current selection, or `.None` if empty.

#### SelectionState.clear

```blood
pub fn bfui.SelectionState.clear(mut s: SelectionState)
```

#### SelectionState.hovered_slot

```blood
pub fn bfui.SelectionState.hovered_slot(s: SelectionState, world: bfsim.World) -> u64
```

#### SelectionState.new

```blood
pub fn bfui.SelectionState.new(player_faction: u32) -> SelectionState
```

#### SelectionState.prune

```blood
pub fn bfui.SelectionState.prune(mut s: SelectionState, world: bfsim.World)
```

Drops dead or stale entity handles from selection, hover, and every control group.

#### SelectionState.recall_group

```blood
pub fn bfui.SelectionState.recall_group(
    mut s: SelectionState,
    world: bfsim.World,
    group: u64,
    additive: bool,
) -> u64
```

Recalls control group `group` into the active selection. Returns number selected.

#### SelectionState.select_ids

```blood
pub fn bfui.SelectionState.select_ids(
    mut s: SelectionState,
    world: bfsim.World,
    ids: [bfcore.EntityId],
    additive: bool,
) -> u64
```

Selects exactly these units, as a game names them from its own code: the live ones the player
may command, without pulling in the rest of their squads. `additive` keeps what is selected.
Returns how many are then selected.

#### SelectionState.select_same_archetype

```blood
pub fn bfui.SelectionState.select_same_archetype(
    mut s: SelectionState,
    world: bfsim.World,
    id: bfcore.EntityId,
)
```

Selects all live units of the same archetype and faction as `id` (double-click behavior).

#### SelectionState.select_screen_box

```blood
pub fn bfui.SelectionState.select_screen_box(
    mut s: SelectionState,
    battle: bfground.Battle,
    view_proj: bfcore.Mat4,
    min_x: f32,
    min_y: f32,
    max_x: f32,
    max_y: f32,
    additive: bool,
) -> u64
```

Selects units whose projected screen NDC coordinates fall inside `[min_x..max_x] x [min_y..max_y]`.
Prefers `player_faction` units when any fall inside the box; falls back to all units if none match.
Hostiles hidden from the player by the Fog of War are never selected.

#### SelectionState.select_unit

```blood
pub fn bfui.SelectionState.select_unit(
    mut s: SelectionState,
    world: bfsim.World,
    id: bfcore.EntityId,
    mode: SelectMode,
    include_squad: bool,
)
```

Selects a single entity (or its whole squad when `include_squad` is true).

#### SelectionState.selected_slots

```blood
pub fn bfui.SelectionState.selected_slots(s: SelectionState, world: bfsim.World) -> Vec<u64>
```

Slot indices of currently selected live units (for `bfrender.write_unit_instances`).

### StructureDefHud

```blood
pub struct StructureDefHud {
    /// What `PlaceStructure` and `StructureHud.def` call this blueprint.
    pub index: u32
    pub name: str
    pub supply_grant: u32
    pub build_ticks: u32
    pub costs: Vec<CostHud>
    pub recipes: Vec<RecipeHud>
}
```

One entry of the build palette, with everything it can train once built.

### StructureHud

```blood
pub struct StructureHud {
    /// What `QueueTrain` and `SetRally` commands call this structure.
    pub index: u32
    pub def: u32
    pub name: str
    pub faction: u32
    /// Normalized map position, like `MinimapBlip`.
    pub nx: f64
    pub nz: f64
    pub health: f64
    pub max_health: f64
    pub build_remaining: u32
    pub build_total: u32
    /// Units queued, and ticks left on the first; 0 for structures that are not the player's.
    pub queue_len: u64
    pub train_remaining: u32
}
```

### TechHud

```blood
pub struct TechHud {
    pub index: u32
    pub name: str
    pub done: bool
    pub active: bool
    /// The player could start it right now.
    pub available: bool
    pub remaining_ticks: u32
    pub research_ticks: u32
}
```

## Functions

### build_hud_snapshot

```blood
pub fn bfui.build_hud_snapshot(
    battle: bfground.Battle,
    selection: SelectionState,
    ability_metas: [AbilityMeta],
) -> HudSnapshot
```

Builds a complete tactical HUD snapshot for the current battle & selection state.

### hud_snapshot_json

```blood
pub fn bfui.hud_snapshot_json(
    battle: bfground.Battle,
    selection: SelectionState,
    ability_metas: [AbilityMeta],
) -> str
```

### pick_unit_ray

```blood
pub fn bfui.pick_unit_ray(
    battle: bfground.Battle,
    origin: bfcore.Vec3,
    dir: bfcore.Vec3,
    max_dist: f32,
) -> Option<bfcore.EntityId>
```

Picks the closest live unit hit by a world ray `(origin, dir)` within `max_dist`,
using a generous hit cylinder (`radius + pad`, `eye_height + 0.4`) for comfortable RTS clicking.
For a viewer that sees everything; a player's click goes through `pick_unit_ray_for_faction`.

### pick_unit_ray_for_faction

```blood
pub fn bfui.pick_unit_ray_for_faction(
    battle: bfground.Battle,
    origin: bfcore.Vec3,
    dir: bfcore.Vec3,
    max_dist: f32,
    player_faction: u32,
) -> Option<bfcore.EntityId>
```

`pick_unit_ray` for `player_faction`: hostiles hidden from it by the Fog of War are skipped,
so a click neither selects them nor gives them away.

## Constants

### CONTROL_GROUPS

```blood
pub const CONTROL_GROUPS: u64 = 10
```

### MAX_HUD_BLIPS

```blood
pub const MAX_HUD_BLIPS: u64 = 512
```

Most blips a snapshot lists. Hosts draw larger armies from the binary unit buffer instead, and
10,000 blips of JSON would cost more than the tick they describe.

### SPECTATOR

```blood
pub const SPECTATOR: u32 = std.u32.MAX
```

Player faction value meaning spectator / unrestricted selection of any faction.
