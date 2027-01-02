<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfsim`

The registry of units, weapons, armor and factions, the unit world, commands, and the RTS economy. Source: [`engine/sim`](../../../engine/sim). [All packages](../README.md).

## Types

### ArchetypeDef

```blood
pub struct ArchetypeDef {
    pub locomotion: Locomotion
    pub max_health: f32
    /// Metres per second forward, and in reverse (vehicles only).
    pub speed: f32
    pub reverse_speed: f32
    /// Radians per second.
    pub turn_rate: f32
    /// Collision and hit radius in metres.
    pub radius: f32
    /// Height of the hull's aim point above the ground.
    pub hull_height: f32
    /// Height of the turret, eyes and muzzle above the ground: what sees and what shows
    /// over a crest when hull-down.
    pub eye_height: f32
    /// Bounding size for hosts to draw: width, height, length.
    pub size: bfcore.Vec3
    pub sight_range: f32
    pub armor: ArmorId
    pub weapon: Option<WeaponId>
    /// Hover / cruise altitude above terrain in metres (used by `Locomotion.Air`; 0 for ground).
    pub cruise_altitude: f32 = 0.0
    /// Metres per second gained each second; it brakes twice as hard. 0 reaches full speed, and
    /// stops, at once.
    pub acceleration: f32 = 0.0
    /// How hard it is to push aside, compared with the others. Only the proportions matter: of two
    /// units in each other's way, one that is ten times as heavy gives a tenth of the ground.
    pub mass: f32 = 1.0
    /// How much slower it drives uphill: 1 halves its speed where the ground rises a metre per metre
    /// and takes a sixth where it rises 20 centimetres. 0 drives up at full speed.
    pub slope_slowdown: f32 = 0.0
    /// Deepest water, in metres, that `Foot` and `Vehicle` units cross. Only counts on maps with
    /// `Terrain.water`.
    pub wade_depth: f32 = WADE_DEPTH
    /// How deep a `Ship` or `Amphibious` unit sits in the water, in metres. A ship's position and heights,
    /// and its model's ground level, are at the waterline; those of an `Amphibious` unit stay at its
    /// wheels or tracks.
    pub draught: f32 = 1.0
    /// What goes off when it is destroyed, where it stands or where its wreck comes down: the blast, crater
    /// and knockback of this weapon, for friend and foe alike. With `.None` it just falls apart.
    pub death_weapon: Option<WeaponId> = .None
    /// How hard its wreck hits what it runs or falls into: damage per unit of energy, which is half its
    /// `mass` times its speed squared. Armor does not help. A wreck goes on as the unit went, one in the
    /// air falls. 0 leaves no wreck that could hit anyone.
    pub crash_damage: f32 = 0.0
    /// Above 0 an `Air` unit flies like a fixed-wing aircraft, never slower than this, in metres per second.
    /// It cannot stop or turn on the spot: it turns at `turn_rate` in an arc, passes over the point it was
    /// ordered to and comes round again, and circles when it has nothing to do. See `docs/sync-guide.md`.
    pub min_speed: f32 = 0.0
}
```

A kind of unit: how it moves, what it takes to destroy it, what it sees and what it carries.

### ArchetypeId

```blood
pub struct ArchetypeId { pub index: u32 }
```

### ArmorDef

```blood
pub struct ArmorDef {
    pub front: f32
    pub side: f32
    pub rear: f32
    pub top: f32
}
```

Armor thickness per arc, in the same unit as `WeaponDef.penetration`.

### ArmorId

```blood
pub struct ArmorId { pub index: u32 }
```

### BadReplay

```blood
pub struct BadReplay { pub at: u64 }
```

### CapturePoint

```blood
pub struct CapturePoint {
    pub pos: bfcore.Vec2
    pub radius: f32
    pub owner: Option<u32>
    /// Capture progress toward `capturing_faction` in `[0, 1]`.
    pub progress: f32
    pub capturing_faction: Option<u32>
    pub capture_rate_per_sec: f32
    pub resource: u32
    pub income_per_sec: f32
    pub vp_per_sec: f32
}
```

A strategic territory zone on the map that flips ownership when uncontested units hold it,
awarding periodic resource income and/or victory points.

### Command

```blood
pub enum Command {
    /// Go to a ground point and hold there.
    Move { unit: bfcore.EntityId, to: bfcore.Vec2, level: u32 = 0 }
    /// Go to a ground point, stopping to fight whatever comes into view on the way.
    AttackMove { unit: bfcore.EntityId, to: bfcore.Vec2, level: u32 = 0 }
    /// Engage one target for as long as it lives.
    FocusTarget { unit: bfcore.EntityId, target: bfcore.EntityId }
    /// Hold position and turn to face `yaw`.
    SetFacing { unit: bfcore.EntityId, yaw: f32 }
    /// Drop the current order.
    Stop { unit: bfcore.EntityId }
    /// Trigger support slot `slot` of off-map asset `asset` at a ground point. The game
    /// decides what the asset and slot are (an orbital strike, a drop pod, ...).
    CallSupport { faction: u32, asset: u32, slot: u32, at: bfcore.Vec2 }
    /// Move (or attack-move) to a ground point and turn to face `yaw` upon arrival.
    MoveFacing { unit: bfcore.EntityId, to: bfcore.Vec2, yaw: f32, attack: bool, level: u32 = 0 }
    /// Start building structure definition `def_id` at a ground point.
    PlaceStructure { faction: u32, def_id: u32, at: bfcore.Vec2 }
    /// Queue training recipe `recipe` on the structure at index `structure`.
    QueueTrain { faction: u32, structure: u32, recipe: u32 }
    /// Start researching technology `tech`.
    StartResearch { faction: u32, tech: u32 }
    /// Set where units trained by a structure gather.
    SetRally { faction: u32, structure: u32, to: bfcore.Vec2 }
    /// Change how a unit engages enemies on its own.
    SetStance { unit: bfcore.EntityId, stance: Stance }
    /// A command of the game's own; the engine only carries it.
    Game { call: GameCommand }
}
```

One input to the simulation. Players, AI and agents all act only through these. A `level` says
whether a point is on the ground (0) or on a bridge or in a tunnel (see `World.level`).

### CommandLog

```blood
pub struct CommandLog {
    pub entries: Vec<Stamped>
    // and fields of its own
}
```

Tick-ordered command stream. Together with the seed it is the whole replay.

#### CommandLog.decode

```blood
pub fn bfsim.CommandLog.decode(bytes: [u8]) -> CommandLog fails { BadReplay }
```

Reads back what `encode` wrote. Fails on truncated input, unknown tags, trailing bytes or
ticks out of order.

#### CommandLog.encode

```blood
pub fn bfsim.CommandLog.encode(log: CommandLog) -> Vec<u8>
```

Canonical bytes: `u64` count, then per entry `u64` tick, `u8` tag and fixed-width
little-endian fields. Equal logs always encode to equal bytes.

#### CommandLog.hash_pending

```blood
pub fn bfsim.CommandLog.hash_pending(log: CommandLog, seed: u64) -> u64
```

Folds all pending (not yet consumed) commands into `seed` so `Battle.state_hash`
captures future-deciding queued inputs.

#### CommandLog.new

```blood
pub fn bfsim.CommandLog.new() -> CommandLog
```

#### CommandLog.next_due

```blood
pub fn bfsim.CommandLog.next_due(mut log: CommandLog, tick: u64) -> Option<Command>
```

Hands out the next command due at or before `tick`, once each.

#### CommandLog.push

```blood
pub fn bfsim.CommandLog.push(mut log: CommandLog, tick: u64, command: Command)
```

Files `command` for `tick`. Commands for the same tick run in the order they were pushed.
A command stamped earlier than ones already handed out is filed right after them, so
nothing runs twice; stamp live input with the current tick to keep the log in tick order.

#### CommandLog.rewind

```blood
pub fn bfsim.CommandLog.rewind(mut log: CommandLog)
```

Starts handing commands out from the beginning again.

### FactionDef

```blood
pub struct FactionDef {
    /// Factions with different alliances are hostile to each other.
    pub alliance: u32
}
```

A side in the battle.

### FactionEconomy

```blood
pub struct FactionEconomy {
    pub resources: Vec<f32>
    pub supply_used: u32
    pub supply_cap: u32
    pub victory_points: f32
    pub techs_done: Vec<bool>
    pub active_tech: Option<u32>
    pub tech_remaining: u32
}
```

Per-faction economy, supply, victory points, and research state.

### FactionId

```blood
pub struct FactionId { pub index: u32 }
```

### GameCommand

```blood
pub struct GameCommand {
    pub faction: u32
    pub kind: u32
    /// The unit it is for, or `EntityId.none()`.
    pub unit: bfcore.EntityId
    pub arg: u64
    pub at: bfcore.Vec2
}
```

What a game's own command says. The game gives `kind`, `arg` and `at` their meaning.

### LoadError

```blood
pub struct LoadError {
    pub path: str
    pub reason: str
}
```

Where in the document loading stopped (`weapons[2].range`), and why.

### Locomotion

```blood
pub enum Locomotion { Foot, Vehicle, Air, Ship, Amphibious }
```

How a unit moves: `Foot` turns freely on the spot, `Vehicle` steers along a turn radius
and can reverse, `Air` flies at `cruise_altitude` above terrain ignoring ground obstacles.
`Ship` steers like a vehicle, only where the water is at least `draught` deep. `Amphibious` is a
vehicle on land that swims where the water is deeper than its `draught`.

### Order

```blood
pub enum Order {
    Idle
    /// `level` is that of `to`, like `World.level`.
    Move { to: bfcore.Vec2, level: u32 = 0 }
    AttackMove { to: bfcore.Vec2, level: u32 = 0 }
    Focus { target: bfcore.EntityId }
    Face { yaw: f32 }
}
```

What a unit is currently trying to do.

### ProductionItem

```blood
pub struct ProductionItem {
    pub recipe_idx: u32
    pub remaining_ticks: u32
}
```

### Reader

```blood
pub struct Reader {
    pub at: u64
}
```

Bounds-checked little-endian reader shared by the command log and the RTS state codec.

#### Reader.f32

```blood
pub fn bfsim.Reader.f32(mut r: Reader, bytes: [u8]) -> f32 fails { BadReplay }
```

#### Reader.id

```blood
pub fn bfsim.Reader.id(mut r: Reader, bytes: [u8]) -> bfcore.EntityId fails { BadReplay }
```

#### Reader.point

```blood
pub fn bfsim.Reader.point(mut r: Reader, bytes: [u8]) -> bfcore.Vec2 fails { BadReplay }
```

#### Reader.u32

```blood
pub fn bfsim.Reader.u32(mut r: Reader, bytes: [u8]) -> u32 fails { BadReplay }
```

#### Reader.u64

```blood
pub fn bfsim.Reader.u64(mut r: Reader, bytes: [u8]) -> u64 fails { BadReplay }
```

#### Reader.u8

```blood
pub fn bfsim.Reader.u8(mut r: Reader, bytes: [u8]) -> u8 fails { BadReplay }
```

### Registry

```blood
pub struct Registry {
    pub archetypes: Vec<ArchetypeDef>
    pub archetype_names: Vec<str>
    pub weapons: Vec<WeaponDef>
    pub weapon_names: Vec<str>
    pub armors: Vec<ArmorDef>
    pub armor_names: Vec<str>
    pub factions: Vec<FactionDef>
    pub faction_names: Vec<str>
}
```

Everything a battle is made of, registered by the game. An id is the position something was added at.

#### Registry.add_archetype

```blood
pub fn bfsim.Registry.add_archetype(mut r: Registry, name: str, def: ArchetypeDef) -> ArchetypeId
```

Registers a kind of unit, to spawn with `Battle.spawn`.

#### Registry.add_armor

```blood
pub fn bfsim.Registry.add_armor(mut r: Registry, name: str, def: ArmorDef) -> ArmorId
```

Registers armor for `ArchetypeDef.armor`.

#### Registry.add_faction

```blood
pub fn bfsim.Registry.add_faction(mut r: Registry, name: str, def: FactionDef) -> FactionId
```

Registers a side. Register all of them before the battle is made.

#### Registry.add_weapon

```blood
pub fn bfsim.Registry.add_weapon(mut r: Registry, name: str, def: WeaponDef) -> WeaponId
```

Registers a weapon for `ArchetypeDef.weapon`. The name is what `--set weapon.<name>.<field>` uses.

#### Registry.archetype

```blood
pub fn bfsim.Registry.archetype(r: Registry, id: u32) -> ArchetypeDef
```

#### Registry.armor

```blood
pub fn bfsim.Registry.armor(r: Registry, id: ArmorId) -> ArmorDef
```

#### Registry.hostile

```blood
pub fn bfsim.Registry.hostile(r: Registry, a: u32, b: u32) -> bool
```

True when the two faction indices belong to different alliances.

#### Registry.new

```blood
pub fn bfsim.Registry.new() -> Registry
```

An empty registry.

#### Registry.problems

```blood
pub fn bfsim.Registry.problems(r: Registry) -> Vec<str>
```

Lists what is wrong with the registered data; empty when every definition is usable.

#### Registry.weapon

```blood
pub fn bfsim.Registry.weapon(r: Registry, id: WeaponId) -> WeaponDef
```

### ResourceCost

```blood
pub struct ResourceCost {
    pub resource: u32
    pub amount: f32
}
```

An amount of one resource, by the index `add_resource` gave it.

### ResourceDef

```blood
pub struct ResourceDef {
    pub name: str
    pub starting: f32
    /// Storage cap; 0 or negative means unlimited.
    pub max_storage: f32
}
```

One caller-defined resource type (e.g. gold, wood, minerals, energy, manpower).

### ResourceId

```blood
pub struct ResourceId { pub index: u32 }
```

### ResourceNode

```blood
pub struct ResourceNode {
    pub pos: bfcore.Vec2
    pub radius: f32
    pub resource: u32
    pub remaining: f32
    pub harvest_per_sec: f32
}
```

A harvestable resource deposit (gold mine, mineral field, timber grove, etc.).

### RtsState

```blood
pub struct RtsState {
    pub resource_defs: Vec<ResourceDef>
    pub structure_defs: Vec<StructureDef>
    pub tech_defs: Vec<TechDef>
    pub economies: Vec<FactionEconomy>
    pub structures: Vec<Structure>
    pub capture_points: Vec<CapturePoint>
    pub resource_nodes: Vec<ResourceNode>
    /// Optional victory point target (0 = disabled).
    pub vp_target: f32
    pub base_supply_cap: u32
}
```

Complete general-purpose RTS economy, building, territory, and tech-tree state.

#### RtsState.add_capture_point

```blood
pub fn bfsim.RtsState.add_capture_point(mut r: RtsState, cp: CapturePoint) -> u32
```

Adds a zone that a faction takes by standing in it alone. Returns its index.

#### RtsState.add_resource

```blood
pub fn bfsim.RtsState.add_resource(
    mut r: RtsState,
    name: str,
    starting: f32,
    max_storage: f32,
) -> ResourceId
```

Adds a resource. Every faction starts with `starting` of it; `max_storage` of 0 means no limit.

#### RtsState.add_resource_node

```blood
pub fn bfsim.RtsState.add_resource_node(mut r: RtsState, node: ResourceNode) -> u32
```

Adds a deposit that units standing by it harvest until it is empty. Returns its index.

#### RtsState.add_structure_def

```blood
pub fn bfsim.RtsState.add_structure_def(mut r: RtsState, move def: StructureDef) -> StructureDefId
```

Adds a kind of building, with what it trains.

#### RtsState.add_tech

```blood
pub fn bfsim.RtsState.add_tech(mut r: RtsState, move def: TechDef) -> TechId
```

Adds a technology a faction can research.

#### RtsState.balance

```blood
pub fn bfsim.RtsState.balance(r: RtsState, faction: u32, resource: u32) -> f32
```

How much of `resource` the faction has; 0 for one that does not exist.

#### RtsState.can_afford

```blood
pub fn bfsim.RtsState.can_afford(r: RtsState, faction: u32, costs: [ResourceCost]) -> bool
```

Whether the faction has every amount in `costs`.

#### RtsState.damage_structure

```blood
pub fn bfsim.RtsState.damage_structure(mut r: RtsState, idx: u64, damage: f32) -> bool
```

Damages structure `idx`. Returns true when this hit destroys it: its queue is lost, the
supply reserved by queued units is given back, and the faction's supply cap drops.

#### RtsState.decode_state

```blood
pub fn bfsim.RtsState.decode_state(mut r: RtsState, bytes: [u8]) -> bool
```

Restores what `encode_state` wrote into a state holding the same definitions and faction
count. Returns false and changes nothing when the bytes are damaged or do not fit.

#### RtsState.encode_state

```blood
pub fn bfsim.RtsState.encode_state(r: RtsState) -> Vec<u8>
```

Canonical bytes of everything that changes during a match: economies, research, structures
with their queues, capture points and resource nodes. Definitions are not included: decode
into a state built from the same ones.

#### RtsState.grant

```blood
pub fn bfsim.RtsState.grant(mut r: RtsState, faction: u32, resource: u32, amount: f32)
```

Gives the faction some of a resource, up to its storage limit.

#### RtsState.has_tech

```blood
pub fn bfsim.RtsState.has_tech(r: RtsState, faction: u32, tech: TechId) -> bool
```

#### RtsState.hash

```blood
pub fn bfsim.RtsState.hash(r: RtsState, seed: u64) -> u64
```

Folds all mutable RTS economy, structure, tech, capture-point, and node state into `seed`.

#### RtsState.modifiers

```blood
pub fn bfsim.RtsState.modifiers(r: RtsState, faction: u32) -> TechModifiers
```

Computes stacked deterministic stat multipliers for `faction` from all completed techs.

#### RtsState.new

```blood
pub fn bfsim.RtsState.new(faction_count: u64) -> RtsState
```

An economy with nothing in it. `faction_count` must be the number of factions in the registry.

#### RtsState.place_structure

```blood
pub fn bfsim.RtsState.place_structure(
    mut r: RtsState,
    faction: u32,
    def_id: StructureDefId,
    pos: bfcore.Vec2,
    instant_complete: bool,
) -> Option<u32>
```

Places a new structure for `faction` at `pos` (deducting costs and checking prerequisites).
Set `instant_complete` for initial map bases; normal gameplay builds over `build_ticks`.
Knows nothing of the ground or its neighbours: `Battle` checks for room before it gets here.

#### RtsState.queue_train

```blood
pub fn bfsim.RtsState.queue_train(
    mut r: RtsState,
    faction: u32,
    structure_idx: u32,
    recipe_idx: u32,
) -> bool
```

Queues recipe `recipe_idx` on `structure_idx` if complete, owned by `faction`, tech met,
supply available, and affordable.

#### RtsState.reclaim_supply

```blood
pub fn bfsim.RtsState.reclaim_supply(mut r: RtsState, faction: u32, amount: u32)
```

Gives back supply held by units that died. Never drops below zero.

#### RtsState.recompute_supply_caps

```blood
pub fn bfsim.RtsState.recompute_supply_caps(mut r: RtsState)
```

#### RtsState.set_rally

```blood
pub fn bfsim.RtsState.set_rally(
    mut r: RtsState,
    faction: u32,
    structure_idx: u32,
    rally: bfcore.Vec2,
) -> bool
```

Sets where units trained by a live structure of `faction` gather.

#### RtsState.start_research

```blood
pub fn bfsim.RtsState.start_research(mut r: RtsState, faction: u32, tech: TechId) -> bool
```

Starts researching `tech` for `faction` if affordable, prerequisite is met, and no other
research is currently running.

#### RtsState.step_production

```blood
pub fn bfsim.RtsState.step_production(mut r: RtsState) -> Vec<TrainedSpawn>
```

Advances structure construction, unit production queues, and research by one tick.
Returns any newly trained units to spawn on the battlefield.

#### RtsState.step_territory_and_harvest

```blood
pub fn bfsim.RtsState.step_territory_and_harvest(mut r: RtsState, world: World, dt: f32)
```

`step_territory_and_harvest_with` over every slot of `world`, for callers with no spatial index.

#### RtsState.step_territory_and_harvest_with

```blood
pub fn bfsim.RtsState.step_territory_and_harvest_with(
    mut r: RtsState,
    world: World,
    dt: f32,
    query: (bfcore.Vec2, f32) -> Vec<u64>,
)
```

Steps capture points and resource harvesting using live unit positions from `world`.
`query(centre, radius)` returns the slots that may stand within `radius` of `centre`, each
once and in any order. It may return some further off, but must not miss one that counts.

#### RtsState.vp_winner

```blood
pub fn bfsim.RtsState.vp_winner(r: RtsState) -> Option<u32>
```

Returns winning faction index if `vp_target > 0` has been reached.

### Spawn

```blood
pub struct Spawn {
    pub archetype: ArchetypeId
    pub faction: FactionId
    /// World position; `y` is the ground height under the unit.
    pub pos: bfcore.Vec3
    pub yaw: f32
    /// `NO_SQUAD`, or an id from `World.new_squad`.
    pub squad: u32
    /// See `World.level`.
    pub level: u32 = 0
}
```

### Stamped

```blood
pub struct Stamped {
    pub tick: u64
    pub command: Command
}
```

### Stance

```blood
pub enum Stance {
    /// Engages any enemy in sight/range (default).
    Aggressive
    /// Fires at enemies in range without chasing far from position.
    Defensive
    /// Never fires unless explicitly given a `FocusTarget` order.
    HoldFire
}
```

Unit combat stance controlling autonomous engagement behavior.

#### Stance.from_tag

```blood
pub fn bfsim.Stance.from_tag(tag: u8) -> Option<Stance>
```

#### Stance.tag

```blood
pub fn bfsim.Stance.tag(s: Stance) -> u8
```

Stable number of a stance in replays, snapshots and hashes.

### Structure

```blood
pub struct Structure {
    pub def: u32
    pub faction: u32
    pub pos: bfcore.Vec2
    pub health: f32
    pub build_remaining: u32
    pub rally: bfcore.Vec2
    pub queue: Vec<ProductionItem>
    pub alive: bool
}
```

A live structure placed on the battlefield.

### StructureDef

```blood
pub struct StructureDef {
    pub name: str
    pub max_health: f32
    pub build_ticks: u32
    pub radius: f32
    /// Population/supply capacity added while this structure is complete and alive.
    pub supply_grant: u32
    pub costs: Vec<ResourceCost>
    pub recipes: Vec<TrainRecipe>
    pub prereq_tech: Option<TechId>
}
```

Caller-defined building/structure blueprint.

### StructureDefId

```blood
pub struct StructureDefId { pub index: u32 }
```

### TechDef

```blood
pub struct TechDef {
    pub name: str
    pub costs: Vec<ResourceCost>
    pub research_ticks: u32
    pub prereq: Option<TechId>
    /// Multiplicative bonuses stacked when completed (e.g. 1.15 = +15%).
    pub damage_mult: f32
    pub armor_mult: f32
    pub speed_mult: f32
    pub income_mult: f32
}
```

Caller-defined researchable technology and its deterministic stat multipliers.

### TechId

```blood
pub struct TechId { pub index: u32 }
```

### TechModifiers

```blood
pub struct TechModifiers {
    pub damage_mult: f32
    pub armor_mult: f32
    pub speed_mult: f32
    pub income_mult: f32
}
```

#### TechModifiers.identity

```blood
pub fn bfsim.TechModifiers.identity() -> TechModifiers
```

### TrainRecipe

```blood
pub struct TrainRecipe {
    pub archetype: ArchetypeId
    pub costs: Vec<ResourceCost>
    pub train_ticks: u32
    pub supply_cost: u32
    pub prereq_tech: Option<TechId>
}
```

One unit production recipe offered by a structure.

### TrainedSpawn

```blood
pub struct TrainedSpawn {
    pub faction: u32
    pub archetype: ArchetypeId
    pub at: bfcore.Vec2
    pub rally: bfcore.Vec2
    /// Supply the unit holds until it dies; pass it to `reclaim_supply` then.
    pub supply_cost: u32
}
```

Completed unit spawn emitted by a structure's production queue.

### Trajectory

```blood
pub enum Trajectory { Direct, Arcing }
```

`Direct` shells fly the flat solution and need a sightline; `Arcing` shells lob over cover.

### WeaponDef

```blood
pub struct WeaponDef {
    pub trajectory: Trajectory
    /// Longest and shortest ground distance to a target, in metres.
    pub range: f32
    pub min_range: f32
    /// Metres per second at the muzzle. `Arcing` shells take the high of the two arcs that reach the
    /// target, so a faster one climbs for longer: 1.1 to 1.3 times `sqrt(gravity * range)` lands soon
    /// enough to hit. Slower than 1.0 times falls short of `range`.
    pub muzzle_speed: f32
    pub cooldown_ticks: u32
    pub damage: f32
    pub penetration: f32
    /// Metres around the impact that take blast damage; 0 for a solid shot.
    pub blast_radius: f32
    /// Crater dug at a ground impact; 0 radius leaves the ground untouched.
    pub crater_radius: f32
    pub crater_depth: f32
    /// Largest aim error in radians, drawn uniformly per shot.
    pub dispersion: f32
    /// Damage per shot to an orbiting asset; 0 means the weapon cannot engage orbit.
    pub orbit_damage: f32
    /// How hard a hit shoves: metres per second given to a unit of mass 1, a heavier one getting
    /// less in proportion. A blast shoves outwards, fading to its edge; a direct hit along the shot.
    pub knockback: f32 = 0.0
    /// Whether it may be aimed at what stands or drives, structures included, and at units that fly
    /// (`Locomotion.Air`). Only aiming: its blast hurts whoever is in it.
    pub targets_ground: bool = true
    pub targets_air: bool = true
    /// A `Direct` weapon aims where a moving target will be when the shell gets there.
    pub lead: bool = false
    /// Its shell goes off, in the air and without a crater, when it passes this near to an enemy that
    /// flies: flak. 0 has no such fuse. At most `blast_radius`, which does the harm.
    pub fuse_radius: f32 = 0.0
}
```

A weapon. One shot leaves every `cooldown_ticks` at a hostile it can reach.

### WeaponId

```blood
pub struct WeaponId { pub index: u32 }
```

### World

```blood
pub struct World {
    pub tick: u64
    /// Seconds per tick.
    pub dt: f32
    pub rng: bfcore.Rng
    pub slots: bfcore.Slots
    pub archetype: Vec<u32>
    pub faction: Vec<u32>
    pub pos_x: Vec<f32>
    /// Ground height under the unit.
    pub pos_y: Vec<f32>
    pub pos_z: Vec<f32>
    /// What the unit stands on: 0 for the ground (also in the air and on water), or else one more than
    /// the index of a bridge or tunnel.
    pub level: Vec<u32>
    /// Radians about +Y; 0 faces +Z.
    pub yaw: Vec<f32>
    /// Metres per second along its facing, backwards if negative. Only kept for archetypes with an
    /// `acceleration` or a `min_speed`; 0 for all others, however fast they go.
    pub speed: Vec<f32>
    /// Metres per second at which a blast has it sliding over the ground, whatever it drives.
    pub slide_x: Vec<f32>
    pub slide_z: Vec<f32>
    /// Metres per second the unit moved over the ground in the last tick, however it moved. Kept only while
    /// a weapon of the registry leads its target, else 0.
    pub vel_x: Vec<f32>
    pub vel_z: Vec<f32>
    /// Independent turret / weapon azimuth in radians; tracks aimed target separately from hull.
    pub turret_yaw: Vec<f32>
    /// Visual/kinematic barrel recoil in `[0, 1]`, bumped on fire and decaying each tick.
    pub recoil: Vec<f32>
    pub health: Vec<f32>
    /// Ticks until the weapon may fire again.
    pub cooldown: Vec<u32>
    pub order: Vec<Order>
    /// Optional facing to turn toward upon arriving at a `Move`/`AttackMove` destination.
    pub arrive_facing: Vec<Option<f32>>
    /// Autonomous combat engagement stance.
    pub stance: Vec<Stance>
    /// Combat experience points driving deterministic veterancy ranks (0..3).
    pub xp: Vec<u32>
    /// Suppression buildup in `[0, 1]` from incoming fire (slows foot units, reduced in cover).
    pub suppression: Vec<f32>
    pub squad: Vec<u32>
    /// Position of the unit within its squad's formation.
    pub squad_slot: Vec<u32>
    /// Supply the unit holds in its faction's economy, given back when it dies.
    pub supply_cost: Vec<u32>
    /// Ground point a unit on a leash returns to; its spawn point until something moves it.
    pub leash_anchor: Vec<bfcore.Vec2>
    pub leash_level: Vec<u32>
    // and fields of its own
}
```

Entity state as parallel columns, one entry per slot. Slots keep their index for life, so
systems walk `0..capacity()` and skip slots that are not live.

#### World.apply

```blood
pub fn bfsim.World.apply(mut w: World, command: Command) -> bool
```

Applies a single-unit command to that unit. Returns false when the unit is gone, the values
are not finite, or the command is not one the world can carry out (support calls, economy and game commands).

#### World.capacity

```blood
pub fn bfsim.World.capacity(w: World) -> u64
```

Number of unit slots. Loop `0..capacity()` and skip those that are not `is_live_at`.

#### World.despawn

```blood
pub fn bfsim.World.despawn(mut w: World, id: bfcore.EntityId) -> bool
```

#### World.ground_position

```blood
pub fn bfsim.World.ground_position(w: World, index: u64) -> bfcore.Vec2
```

Where the unit in a slot is on the map, without its height.

#### World.hash

```blood
pub fn bfsim.World.hash(w: World, seed: u64) -> u64
```

Folds the tick, RNG position and every live entity into `seed`, in slot order.

#### World.id_at

```blood
pub fn bfsim.World.id_at(w: World, index: u64) -> bfcore.EntityId
```

The id of the unit in a slot. Keep this, not the slot: slots are used again.

#### World.index_of

```blood
pub fn bfsim.World.index_of(w: World, id: bfcore.EntityId) -> Option<u64>
```

Slot index of a live entity, or `.None` for a stale or empty handle.

#### World.is_live_at

```blood
pub fn bfsim.World.is_live_at(w: World, index: u64) -> bool
```

Whether the slot holds a living unit.

#### World.live_count

```blood
pub fn bfsim.World.live_count(w: World) -> u64
```

#### World.new

```blood
pub fn bfsim.World.new(seed: u64, dt: f32) -> World
```

#### World.new_squad

```blood
pub fn bfsim.World.new_squad(mut w: World) -> u32
```

A new squad number. Units of one squad move together in formation.

#### World.next_squad_id

```blood
pub fn bfsim.World.next_squad_id(w: World) -> u32
```

The id the next `new_squad` hands out; saved so a restored world keeps numbering.

#### World.position

```blood
pub fn bfsim.World.position(w: World, index: u64) -> bfcore.Vec3
```

#### World.replace_slots

```blood
pub fn bfsim.World.replace_slots(mut w: World, move slots: bfcore.Slots)
```

Swaps in a restored slot allocator. Columns grow to cover its capacity when they are shorter.

#### World.set_next_squad_id

```blood
pub fn bfsim.World.set_next_squad_id(mut w: World, v: u32)
```

#### World.spawn

```blood
pub fn bfsim.World.spawn(mut w: World, registry: Registry, s: Spawn) -> bfcore.EntityId
```

#### World.squad_members

```blood
pub fn bfsim.World.squad_members(w: World, squad: u32) -> Vec<u64>
```

Slots in the squad that are still live, in slot order.

#### World.veterancy_level

```blood
pub fn bfsim.World.veterancy_level(w: World, index: u64) -> u8
```

Deterministic veterancy rank (`0..=3`) derived from accumulated combat XP.

## Functions

### count

```blood
pub fn bfsim.count(n: std.json.DocNode, key: str, path: str) -> u32 fails { LoadError }
```

### count_or

```blood
pub fn bfsim.count_or(
    n: std.json.DocNode,
    key: str,
    path: str,
    fallback: u32,
) -> u32 fails { LoadError }
```

### flag_or

```blood
pub fn bfsim.flag_or(
    n: std.json.DocNode,
    key: str,
    path: str,
    fallback: bool,
) -> bool fails { LoadError }
```

### load_registry_json

```blood
pub fn bfsim.load_registry_json(text: str) -> Registry fails { LoadError }
```

Builds a registry from the `armors`, `weapons`, `archetypes` and `factions` sections; an
absent section is empty. Ids follow the order in the document. Fails on malformed JSON,
missing or unknown fields, unknown or repeated names, and anything `Registry.problems` finds.

### load_rts_defs_json

```blood
pub fn bfsim.load_rts_defs_json(mut rts: RtsState, text: str) -> () fails { LoadError }
```

Adds the `resources`, `techs` and `structures` sections to `rts`, after whatever it already
defines; entries may refer to those too. A tech's `prereq` must come before it. A recipe
names an archetype from the same document's `archetypes`, or gives an `ArchetypeId` index.
On failure `rts` is unchanged.

### mix_level

```blood
fn bfsim.mix_level(h: u64, level: u32) -> u64
```

### number

```blood
pub fn bfsim.number(n: std.json.DocNode, key: str, path: str) -> f32 fails { LoadError }
```

### number_or

```blood
pub fn bfsim.number_or(
    n: std.json.DocNode,
    key: str,
    path: str,
    fallback: f32,
) -> f32 fails { LoadError }
```

### parse_object

```blood
pub fn bfsim.parse_object(text: str) -> std.json.Doc fails { LoadError }
```

### position_of

```blood
pub fn bfsim.position_of(names: Vec<str>, name: str) -> Option<u32>
```

### read_registry

```blood
pub fn bfsim.read_registry(root: std.json.DocNode) -> Registry fails { LoadError }
```

`load_registry_json` of a document already parsed.

### read_rts_defs

```blood
pub fn bfsim.read_rts_defs(mut rts: RtsState, root: std.json.DocNode) -> () fails { LoadError }
```

`load_rts_defs_json` of a document already parsed.

### required

```blood
pub fn bfsim.required(
    n: std.json.DocNode,
    key: str,
    path: str,
) -> std.json.DocNode from { n } fails { LoadError }
```

### section

```blood
pub fn bfsim.section(
    n: std.json.DocNode,
    key: str,
    path: str,
) -> Option<std.json.DocNode> from { n } fails { LoadError }
```

The array under `key`, or `.None` when the key is absent.

### text_of

```blood
pub fn bfsim.text_of(n: std.json.DocNode, key: str, path: str) -> str fails { LoadError }
```

### to_count

```blood
pub fn bfsim.to_count(v: std.json.DocNode, path: str) -> u32 fails { LoadError }
```

### to_number

```blood
pub fn bfsim.to_number(v: std.json.DocNode, path: str) -> f32 fails { LoadError }
```

### to_text

```blood
pub fn bfsim.to_text(v: std.json.DocNode, path: str) -> str fails { LoadError }
```

## Constants

### NO_SQUAD

```blood
pub const NO_SQUAD: u32 = std.u32.MAX
```

Squad id of a unit that belongs to no squad.

### STATE_MAGIC

```blood
const STATE_MAGIC: u32 = 0x3153_5452
```

First bytes of `encode_state` output; bump it when the layout changes.

### WADE_DEPTH

```blood
pub const WADE_DEPTH: f32 = 0.5
```

How deep a unit on land wades, in metres, unless its archetype says otherwise.
