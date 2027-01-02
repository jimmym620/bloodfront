<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfground`

The battle: terrain, water and bridges, sight, movement, ballistics, Fog of War, rules of your own, saves. Source: [`engine/ground`](../../../engine/ground). [All packages](../README.md).

## Types

### BadSnapshot

```blood
pub struct BadSnapshot { pub at: u64 }
```

### Battle

```blood
pub struct Battle {
    pub registry: bfsim.Registry
    pub world: bfsim.World
    pub terrain: Terrain
    pub theater: bforbital.OrbitalTheater
    pub rts: bfsim.RtsState
    pub vision: VisionMap
    pub spatial: SpatialGrid
    pub log: bfsim.CommandLog
    pub config: Config
    pub shots: Vec<Shot>
    /// Wrecks that still move or are about to go off. What lies still is no longer here.
    pub wrecks: Vec<Wreck>
    pub stats: Stats
    /// Observational per-tick work counters for host profilers (never affects determinism).
    pub last_profile: TickProfile
    /// When true, `step` appends observational `Event` records to `events` for VFX/audio hosts.
    pub record_events: bool
    pub events: Vec<Event>
    /// Whatever the game's `GameRules` need to remember, in a layout of the game's choosing. Saved
    /// and hashed. Empty in a new battle, and in one loaded from a save older than this field.
    pub game: Vec<u64>
    // and fields of its own
}
```

A ground battle: caller-supplied definitions, the entity world, the terrain it is fought
on and the orbital theater above it. `step` is the only thing that advances it.

#### Battle.alive

```blood
pub fn bfground.Battle.alive(b: Battle, faction: u32) -> u64
```

Live units of one faction.

#### Battle.anchor_here

```blood
fn bfground.Battle.anchor_here(mut b: Battle, i: u64)
```

Makes the unit's current position the one its `Defensive` leash is measured from.

#### Battle.apply

```blood
pub fn bfground.Battle.apply(mut b: Battle, command: bfsim.Command) -> bool
```

Carries `command` out now, without logging it. Only for `GameRules`, whose orders a replay
gives again by itself; everyone else uses `Battle.command`. Returns false when refused, as
`Command.Game` always is: call the game's own function instead.

#### Battle.can_place_structure

```blood
pub fn bfground.Battle.can_place_structure(
    b: Battle,
    faction: u32,
    def_id: u32,
    at: bfcore.Vec2,
) -> bool
```

Whether a `PlaceStructure` command would be accepted as things stand.

#### Battle.can_research

```blood
pub fn bfground.Battle.can_research(b: Battle, faction: u32, tech: u32) -> bool
```

Whether a `StartResearch` command would be accepted as things stand.

#### Battle.can_train

```blood
pub fn bfground.Battle.can_train(b: Battle, faction: u32, structure: u32, recipe: u32) -> bool
```

Whether a `QueueTrain` command would be accepted as things stand.

#### Battle.class_at

```blood
fn bfground.Battle.class_at(b: Battle, i: u64) -> u32
```

Movement class of the unit in slot `i`.

#### Battle.command

```blood
pub fn bfground.Battle.command(mut b: Battle, tick: u64, command: bfsim.Command)
```

Files a command to run at `tick`. A tick already played means "now": the command is
stamped with the current tick, so the log stays a faithful replay.

#### Battle.damage_deck

```blood
pub fn bfground.Battle.damage_deck(mut b: Battle, level: u32, damage: f32) -> bool
```

Damages the bridge or tunnel of `level`; true when this brings it down. Shells and blasts do so to
bridges by themselves, whoever fired them. One without `max_health` takes no damage. What happens to
those on it: see `Config.fall_damage`.

#### Battle.damage_obstacle

```blood
pub fn bfground.Battle.damage_obstacle(mut b: Battle, index: u64, damage: f32) -> bool
```

Damages obstacle `index`, all of it counting as on a structure. Returns true when this hit brings
it down: it no longer blocks anything, its ground turns to rubble and those beside it take the
`Rubble.collapse_damage`. Shells and blasts do so by themselves, whoever fired them. Nothing
happens to one without `max_health`, or to one already down.

#### Battle.damage_structure

```blood
pub fn bfground.Battle.damage_structure(mut b: Battle, si: u64, damage: f32) -> bool
```

Damages structure `si`, all of it counting, as structures have no armor arcs. Returns true when this
hit destroys it. Game rules should call this rather than `RtsState.damage_structure`, which tells
nobody: without the event there is no explosion, and its building does not fall down.

#### Battle.drop_flows

```blood
fn bfground.Battle.drop_flows(mut b: Battle)
```

Forgets every route.

#### Battle.emit

```blood
fn bfground.Battle.emit(mut b: Battle, event: Event)
```

#### Battle.events_seen_by

```blood
pub fn bfground.Battle.events_seen_by(b: Battle, viewer: u32, events: [Event]) -> Vec<Event>
```

What `viewer` gets to know of each of `events`, for its effects and sounds: what they see of
the other side, and everything their own side does. Where their own shells land out of sight
they learn no more than that: not whether something was hit.

#### Battle.exposure

```blood
pub fn bfground.Battle.exposure(
    b: Battle,
    viewer: bfcore.EntityId,
    target: bfcore.EntityId,
) -> Option<Exposure>
```

How much of `target` the unit `viewer` can see from its eye height.

#### Battle.flies

```blood
fn bfground.Battle.flies(b: Battle, i: u64) -> bool
```

#### Battle.flow_count

```blood
pub fn bfground.Battle.flow_count(b: Battle) -> u64
```

Number of cached flow fields currently held by the battle (for performance assertions).

#### Battle.flow_key

```blood
fn bfground.Battle.flow_key(b: Battle, cell: u64, class: u32) -> u64
```

Names the flow field for movement class `class` leading to `cell`, or to one of `Terrain.deck_goal`.

#### Battle.flow_named

```blood
fn bfground.Battle.flow_named(b: Battle, key: u64) -> (u64, u32)
```

The goal cell and the movement class of the field named `key`.

#### Battle.fly_wing

```blood
fn bfground.Battle.fly_wing(mut b: Battle, i: u64, def: bfsim.ArchetypeDef)
```

Flies aircraft `i` on for a tick. A `Move` or `AttackMove` stands until another order replaces it,
the aircraft passing over its point time after time; so does `Focus`, over the target.

#### Battle.footing

```blood
pub fn bfground.Battle.footing(b: Battle, i: u64) -> bfcore.Vec3
```

Where the unit in slot `i` stands: on its bridge, in its tunnel, or as `unit_footing` has it.

#### Battle.keep_flow

```blood
fn bfground.Battle.keep_flow(mut b: Battle, move field: FlowField)
```

Keeps `field` for reuse, in place of a stale one for the same goal, or of the oldest when
the cache is full.

#### Battle.land_pod

```blood
fn bfground.Battle.land_pod(
    mut b: Battle,
    faction: u32,
    archetype: u32,
    count: u32,
    at: bfcore.Vec2,
    level: u32 = 0,
)
```

#### Battle.led

```blood
fn bfground.Battle.led(
    b: Battle,
    j: u64,
    at: bfcore.Vec3,
    muzzle: bfcore.Vec3,
    weapon: bfsim.WeaponDef,
) -> bfcore.Vec3
```

`at`, moved on by as far as unit `j` gets while a shell of `weapon` flies there from `muzzle`.

#### Battle.level_now

```blood
fn bfground.Battle.level_now(b: Battle, level: u32) -> u32
```

Level `level` as it is now: that of a deck since destroyed is the ground.

#### Battle.load_snapshot

```blood
pub fn bfground.Battle.load_snapshot(
    bytes: [u8],
    move registry: bfsim.Registry,
    move theater: bforbital.OrbitalTheater,
) -> Battle fails { BadSnapshot }
```

`Battle.load_snapshot_with_rts` for a battle without RTS definitions. Fails, rather than
dropping the economy, when the saved battle had any.

#### Battle.load_snapshot_with_rts

```blood
pub fn bfground.Battle.load_snapshot_with_rts(
    bytes: [u8],
    move registry: bfsim.Registry,
    move theater: bforbital.OrbitalTheater,
    move rts_template: bfsim.RtsState,
) -> Battle fails { BadSnapshot }
```

Restores a `Battle` saved by `Battle.save_snapshot`, preserving exact `state_hash()`
and deterministic continuation. `theater` must hold the same assets and `rts_template` the
same resource, structure and tech definitions as the saved battle; whatever changes during
play in them is replaced. Host-side event recording is off in the result.

#### Battle.map_json

```blood
pub fn bfground.Battle.map_json(b: Battle, name: str) -> str
```

The battle as a map file, for the editor: its definitions, ground, water, bridges and tunnels still
standing, obstacles, live units, standing structures, capture points and resource nodes, as `load_map_json`
reads them, with movement costs and cover. What is going on (orders, damage, economy, a capture under
way) is not part of a map.

#### Battle.may_enter

```blood
fn bfground.Battle.may_enter(b: Battle, i: u64, from: bfcore.Vec2, to: bfcore.Vec2) -> bool
```

Whether unit `i` may be at `to`, coming from `from`: in a cell open to it, or anywhere while it is
in a closed one, so that it can get out.

#### Battle.move_class

```blood
pub fn bfground.Battle.move_class(b: Battle, archetype: bfsim.ArchetypeId) -> u32
```

Movement class of an archetype, for `Terrain.nearest_open` and the like. It can change when the
registry or the map's water does.

#### Battle.nearest_flyer

```blood
fn bfground.Battle.nearest_flyer(
    b: Battle,
    shot: Shot,
    to: bfcore.Vec3,
    fuse: f32,
    limit: f32,
) -> Option<(f32, u64)>
```

The first hostile flyer a shell passes within `fuse` metres of on its way to `to`, before fraction
`limit` of it, and where it is nearest. One it is still closing in on is left for the next tick.

#### Battle.new

```blood
pub fn bfground.Battle.new(
    move registry: bfsim.Registry,
    move terrain: Terrain,
    move theater: bforbital.OrbitalTheater,
    seed: u64,
    dt: f32,
    config: Config,
) -> Battle
```

A battle with no units yet. `dt` is the length of a tick in seconds.

#### Battle.note_motion

```blood
fn bfground.Battle.note_motion(mut b: Battle)
```

Sets `World.vel_x` and `vel_z` to what this tick's movement came to.

#### Battle.note_places

```blood
fn bfground.Battle.note_places(mut b: Battle)
```

Notes where everyone stands before moving, for `note_motion`.

#### Battle.note_tunnels

```blood
fn bfground.Battle.note_tunnels(mut b: Battle)
```

Notes which factions, or their allies, have units in which tunnel. Worked out from the world, so it
is not saved.

#### Battle.put

```blood
fn bfground.Battle.put(mut b: Battle, i: u64, at: bfcore.Vec2)
```

Puts unit `i` at `at`, where `reach` said it can go, and on the level that leads to. Whoever flies over a
bridge does not get on it.

#### Battle.reach

```blood
fn bfground.Battle.reach(b: Battle, i: u64, to: bfcore.Vec2) -> Footstep
```

Where unit `i` can get to on its way from where it is to `to`. Units in the air go anywhere.

#### Battle.refresh_vision

```blood
pub fn bfground.Battle.refresh_vision(mut b: Battle)
```

Recomputes Fog of War now instead of at the next `VISION_INTERVAL` tick.

#### Battle.remove_dead

```blood
fn bfground.Battle.remove_dead(mut b: Battle, j: u64, shooter: bfcore.EntityId)
```

Takes unit `j`, which has no health left, off the field. `shooter` gets the credit.

#### Battle.restore_deck

```blood
pub fn bfground.Battle.restore_deck(mut b: Battle, level: u32)
```

Makes the destroyed or damaged bridge or tunnel of `level` whole again. Units it would bury are put
beside it.

#### Battle.run

```blood
pub fn bfground.Battle.run(mut b: Battle, ticks: u64, rules: GameRules = GameRules.none())
```

`step` as many times as `ticks`.

#### Battle.save_snapshot

```blood
pub fn bfground.Battle.save_snapshot(b: Battle) -> Vec<u8>
```

Serializes the complete live simulation state of `b` into a binary snapshot. Load it with
the same registry, orbital assets and RTS definitions.

#### Battle.sees

```blood
pub fn bfground.Battle.sees(b: Battle, viewer: u32, owner: u32, at: bfcore.Vec2) -> bool
```

Whether `viewer` knows of something of faction `owner` standing at `at`. Always true
without Fog of War, for the viewer's own alliance, and for a `viewer` that is no faction
(a spectator).

#### Battle.sees_at

```blood
pub fn bfground.Battle.sees_at(b: Battle, viewer: u32, owner: u32, at: bfcore.Vec3) -> bool
```

`Battle.sees` for a place at a height: nobody sees into a tunnel but those with a unit in it, and the
owner of what is there.

#### Battle.sees_unit

```blood
pub fn bfground.Battle.sees_unit(b: Battle, viewer: u32, i: u64) -> bool
```

Whether `viewer` knows of the live unit in slot `i`: `Battle.sees` with tunnels taken into account.

#### Battle.shove

```blood
pub fn bfground.Battle.shove(mut b: Battle, j: u64, way: bfcore.Vec3, knockback: f32)
```

Sends the unit in slot `j` sliding along `way`, at `knockback` m/s if its mass is 1. Units that
cannot move by themselves stay put.

#### Battle.spawn

```blood
pub fn bfground.Battle.spawn(
    mut b: Battle,
    archetype: bfsim.ArchetypeId,
    faction: bfsim.FactionId,
    at: bfcore.Vec2,
    yaw: f32,
    squad: u32,
    level: u32 = 0,
) -> bfcore.EntityId
```

Places a unit on the field at `at` (on the ground, or at `cruise_altitude` for `Locomotion.Air`).
Where water, or the lack of it, closes `at` to the unit, it starts on the nearest spot open to it.
`level` puts it on a bridge or in a tunnel instead of on the ground.

#### Battle.spawn_with_supply

```blood
pub fn bfground.Battle.spawn_with_supply(
    mut b: Battle,
    archetype: bfsim.ArchetypeId,
    faction: bfsim.FactionId,
    at: bfcore.Vec2,
    yaw: f32,
    squad: u32,
    supply_cost: u32,
) -> bfcore.EntityId
```

Spawns a unit and charges `supply_cost` against its faction's `rts.economies[f].supply_used`
(reclaimed automatically when the unit dies). Useful for starting armies in RTS scenarios.

#### Battle.state_hash

```blood
pub fn bfground.Battle.state_hash(b: Battle) -> u64
```

Canonical hash of everything that decides the battle's future: entities, RNG, theater,
terrain, RTS economy/tech/territory, fog of war, config, and every field of shots in flight.
Two runs with equal hashes at every tick are the same run.

#### Battle.step

```blood
pub fn bfground.Battle.step(mut b: Battle, rules: GameRules = GameRules.none())
```

Advances the battle by one fixed tick: due commands, RTS production/economy, vision,
orbital releases, fire control, movement, spatial separation, then everything in flight.
Units end every tick standing on the ground.

#### Battle.step_n_parallel

```blood
pub fn bfground.Battle.step_n_parallel(
    mut b: Battle,
    steps: u64,
    rules: GameRules = GameRules.none(),
) needs { std.tasks.Tasks }
```

`step_parallel` repeated `steps` times.

#### Battle.step_parallel

```blood
pub fn bfground.Battle.step_parallel(
    mut b: Battle,
    rules: GameRules = GameRules.none(),
) needs { std.tasks.Tasks }
```

`step` with its read-only phases (fog of war, target acquisition, marches, separation, shots in flight) spread over
the threads of `std.tasks.Tasks`. Leaves exactly the state `step` would, for any number of
threads. Small battles and single-threaded hosts take the serial path.

#### Battle.sync_classes

```blood
fn bfground.Battle.sync_classes(mut b: Battle)
```

Works out the movement classes anew from the registry and the map, and brings their grids up to
date. Routes are dropped when the classes changed, since they are kept by class.

#### Battle.sync_supply_used

```blood
pub fn bfground.Battle.sync_supply_used(mut b: Battle, default_cost: u32)
```

Recomputes each faction's `supply_used` from live units, assigning `default_cost` to any live
unit whose `supply_cost` is still 0 (for example starting armies placed via `Battle.spawn`).

#### Battle.take_events

```blood
pub fn bfground.Battle.take_events(mut b: Battle) -> Vec<Event>
```

Drains recorded observational events into a new `Vec`.

#### Battle.underground

```blood
fn bfground.Battle.underground(b: Battle, i: u64) -> bool
```

Whether unit `i` is in a tunnel.

### BuiltCell

```blood
struct BuiltCell {
    cell: u64
    cost: u8
}
```

A cell closed by a structure standing on it, and the cost it goes back to.

### Cargo

```blood
pub enum Cargo {
    /// Does damage where it lands.
    Shell
    /// A shell that also goes off within `fuse` metres of a hostile flyer. See `WeaponDef.fuse_radius`.
    Flak { fuse: f32 }
    /// Lands `count` units of `archetype` where it comes down.
    Pod { archetype: u16, count: u16 }
}
```

### CellRect

```blood
pub struct CellRect {
    pub min_x: u64
    pub min_z: u64
    pub max_x: u64
    pub max_z: u64
}
```

Inclusive range of grid cells.

### Config

```blood
pub struct Config {
    /// Metres per second squared.
    pub gravity: f32
    /// Metres between neighbours in a squad formation.
    pub formation_spacing: f32
    /// Ticks a unit that found nothing to shoot waits before looking again.
    /// From `WATCH_THRESHOLD` live units on it looks every fourth tick at the latest.
    pub acquire_ticks: u32
    /// A vehicle backs up to a goal behind it when the goal is no further than this.
    pub reverse_range: f32
    /// Within this distance of its goal a unit heads straight for it when the line is
    /// walkable, instead of following the flow field from cell to cell.
    pub direct_range: f32
    /// A shell still in flight after this many ticks (65535 at most) is dropped.
    pub max_shot_ticks: u32
    /// Flow fields kept for reuse; the oldest is replaced first.
    pub flow_cache: u64
    /// Maximum stale flow fields refreshed per tick after a `nav_version` bump (`0` = unlimited).
    pub flow_refresh_budget: u64 = 2
    /// Lateral aspect bias for `AttackMove` squad formations (`1.0` = square, `2.5` = wide front).
    pub formation_width_bias: f32 = 1.0
    /// When true, enforces per-alliance Fog of War & spotter vision for indirect fire.
    pub fog_of_war: bool
    /// What a unit on a bridge suffers when the bridge is destroyed: this share of its full health for
    /// every metre it falls, whatever its armor. Where it cannot stand when it lands (on deep water, say), and in a
    /// tunnel that comes down, it dies. With 0 nobody is harmed: units are set down on the nearest
    /// ground open to them. For rules of its own a game sets 0 and acts on `Event.DeckChanged`, or
    /// does what it likes before it calls `Battle.damage_deck`.
    pub fall_damage: f32 = 0.1
    /// Share of the earth a shell digs out of a crater that is thrown up into a rim around it, see
    /// `Terrain.crater`. 0 digs the bowl alone.
    pub crater_rim: f32 = 0.0
    /// Percent of cover a blast of 100 damage takes from the cell at its centre, fading to nothing at
    /// its radius, so that woods thin out under shelling. 0 leaves cover alone.
    pub cover_strip: f32 = 0.0
}
```

Tuning that belongs to the battle rather than to any unit.

#### Config.default

```blood
pub fn bfground.Config.default() -> Config
```

The usual settings, with Fog of War off. Change fields of the result.

### Contact

```blood
struct Contact {
    at: f32
    level: u32
}
```

What a segment runs into, and where. `level` is that of a bridge it hit, 0 for anything else.

### Deck

```blood
pub struct Deck {
    /// The middle of each end, at the height units walk at.
    pub from: bfcore.Vec3
    pub to: bfcore.Vec3
    pub width: f32
    /// How thick the slab of a bridge is, down from where units walk.
    pub thickness: f32 = 0.6
    /// Height from a tunnel's floor to its ceiling. 0 for a bridge.
    pub headroom: f32 = 0.0
    /// What it takes to bring it down; 0 for one that nothing can.
    pub max_health: f32 = 0.0
    pub health: f32 = 0.0
    /// Free for the host to choose what it draws; the simulation ignores it. 0 is the engine's own.
    pub mesh: u32 = 0
    /// Whether units can step between the ground and each end. `Terrain.add_deck` finds out.
    pub open_from: bool = false
    pub open_to: bool = false
}
```

A bridge, or with `headroom` a tunnel. Make one with `Deck.bridge` or `Deck.tunnel` and put it on the
map with `Terrain.add_deck`.

#### Deck.bridge

```blood
pub fn bfground.Deck.bridge(
    from: bfcore.Vec3,
    to: bfcore.Vec3,
    width: f32,
    max_health: f32 = 0.0,
) -> Deck
```

A bridge from `from` to `to`, both the middle of an end of the roadway.

#### Deck.clamp

```blood
fn bfground.Deck.clamp(d: Deck, p: bfcore.Vec2, radius: f32) -> bfcore.Vec2
```

The nearest place to `p` that a unit of `radius` can stand on the deck.

#### Deck.distance

```blood
fn bfground.Deck.distance(d: Deck, p: bfcore.Vec3) -> f32
```

Distance from `p` to the nearest point of a bridge's slab.

#### Deck.file_spot

```blood
fn bfground.Deck.file_spot(
    d: Deck,
    goal: bfcore.Vec2,
    centre: bfcore.Vec2,
    slot: u32,
    spacing: f32,
    radius: f32,
) -> bfcore.Vec2
```

Where squad member `slot` goes when its squad, now around `centre`, is sent to `goal` on the deck: in
files as wide as the deck allows, one behind the other back toward where they come from.

#### Deck.height_at

```blood
pub fn bfground.Deck.height_at(d: Deck, p: bfcore.Vec2) -> f32
```

Height of the roadway or the tunnel's floor at `p`; past an end, that of the end.

#### Deck.is_tunnel

```blood
pub fn bfground.Deck.is_tunnel(d: Deck) -> bool
```

#### Deck.length

```blood
pub fn bfground.Deck.length(d: Deck) -> f32
```

Length on the map.

#### Deck.piers

```blood
pub fn bfground.Deck.piers(d: Deck) -> Piers
```

The piers of `d`: a pair of rows at its ends, and from 25 m on more between them, 15 to 30 m apart.

#### Deck.place

```blood
fn bfground.Deck.place(d: Deck, s: DeckSpot) -> bfcore.Vec2
```

#### Deck.spot

```blood
fn bfground.Deck.spot(d: Deck, p: bfcore.Vec2) -> DeckSpot
```

#### Deck.standing

```blood
pub fn bfground.Deck.standing(d: Deck) -> bool
```

False once it has been destroyed.

#### Deck.tunnel

```blood
pub fn bfground.Deck.tunnel(
    from: bfcore.Vec3,
    to: bfcore.Vec3,
    width: f32,
    headroom: f32,
) -> Deck requires headroom > 0.0
```

A tunnel, `from` and `to` being the middle of its floor at either end.

### DeckLink

```blood
struct DeckLink {
    a: u64
    b: u64
    cost: u32
}
```

A way between two nodes of the route network, either way round: cells come first, then two for each
deck, its ends. `a` is always an end.

#### DeckLink.onward

```blood
fn bfground.DeckLink.onward(l: DeckLink, open: [u8], node: u64) -> Option<(u64, u32)>
```

What a link costs to follow from `node`, and where it leads; `.None` if it does not start there, or
leads to a cell closed in `open`.

### DeckSpot

```blood
struct DeckSpot { along: f32, across: f32 }
```

Metres along the deck from `from`, and to one side of its middle.

### Event

```blood
pub enum Event {
    Fired { from: bfcore.Vec3, dir: bfcore.Vec3, faction: u32, arcing: bool, heavy: bool, shooter: bfcore.EntityId = NO_SHOOTER }
    Impact { at: bfcore.Vec3, normal: bfcore.Vec3, faction: u32, blast_radius: f32, hit_unit: bool, deflected: bool }
    Crater { at: bfcore.Vec3, radius: f32, depth: f32 }
    Killed { at: bfcore.Vec3, faction: u32, vehicle: bool }
    OrbitalStrike { at: bfcore.Vec3, faction: u32, altitude: f32 }
    DropPod { at: bfcore.Vec3, faction: u32, altitude: f32 }
    PodLanded { at: bfcore.Vec3, faction: u32, count: u32 }
    OrbitFire { from: bfcore.Vec3, faction: u32, hit: bool }
    /// The bridge or tunnel of `level` was destroyed, or stands again. `at` is its middle.
    DeckChanged { level: u32, at: bfcore.Vec3, standing: bool }
    /// The obstacle of `Terrain.obstacles[index]` fell. `at` is the middle of its foot.
    ObstacleDestroyed { index: u32, at: bfcore.Vec3, size: bfcore.Vec3 }
}
```

Observational event emitted during `Battle.step()` when `record_events` is enabled.
Drives VFX emitters and procedural audio without affecting simulation state or hashes.

### Exposure

```blood
pub enum Exposure {
    /// Nothing shows: no sightline even to the top of the target.
    Hidden
    /// Hull-down (defilade): the turret or head shows over cover, the hull does not.
    HullDown
    /// The hull is in plain view.
    Exposed
}
```

How much of a target a viewer can see.

### Facing

```blood
pub enum Facing { Front, Side, Rear, Top }
```

Which armor arc a hit lands on.

### FlowField

```blood
pub struct FlowField {
    /// A cell, or past those a place on a deck (`Terrain.deck_goal`).
    pub goal: u64
    /// `Terrain.nav_version` the field was built for.
    pub nav_version: u64
    /// By cell, and after those the ends of decks.
    pub cost: Vec<u32>
    /// Movement class the field is for.
    pub class: u32 = 0
    // and fields of its own
}
```

Cheapest travel cost from every cell to one goal cell. Any number of units heading for
the same goal share one field and just walk downhill in cost.

#### FlowField.along_deck

```blood
fn bfground.FlowField.along_deck(
    f: FlowField,
    t: Terrain,
    level: u32,
    from: bfcore.Vec2,
) -> Option<bfcore.Vec2>
```

The way for a unit at `from` on the deck of `level`, off it and on toward the field's goal.

#### FlowField.boarding

```blood
fn bfground.FlowField.boarding(
    f: FlowField,
    t: Terrain,
    cell: u64,
    from: bfcore.Vec2,
) -> Option<bfcore.Vec2>
```

The way for a unit at `from`, in a cell in front of a deck, if the cheapest route gets on it.

#### FlowField.build

```blood
pub fn bfground.FlowField.build(t: Terrain, goal: bfcore.Vec2, class: u32 = 0) -> FlowField
```

Dijkstra outward from the goal cell over the 8-connected grid. Costs are the cheapest there
are, so the same terrain always yields the same field.
A closed goal cell leaves the field unreachable (`Battle` snaps movement goals to
`Terrain.nearest_open` before requesting a field).

#### FlowField.build_to

```blood
fn bfground.FlowField.build_to(t: Terrain, goal_cell: u64, class: u32) -> FlowField
```

`build` for the goal a field names.

#### FlowField.direction

```blood
pub fn bfground.FlowField.direction(
    f: FlowField,
    t: Terrain,
    from: bfcore.Vec2,
) -> Option<bfcore.Vec2>
```

Unit ground direction to travel from `from`, or `.None` at the goal cell or where no
route exists.

#### FlowField.next_cell

```blood
pub fn bfground.FlowField.next_cell(f: FlowField, t: Terrain, cell: u64) -> Option<u64>
```

The neighbouring cell to walk to next from `cell`, or `.None` at the goal or where no
route exists.

#### FlowField.reachable

```blood
pub fn bfground.FlowField.reachable(f: FlowField, t: Terrain, from: bfcore.Vec2) -> bool
```

#### FlowField.refresh

```blood
pub fn bfground.FlowField.refresh(mut f: FlowField, t: Terrain)
```

Brings a field up to date with the ground. The costs come out as `FlowField.build` finds
them, but where little changed only the cells whose way led through it are worked out again.

#### FlowField.repair

```blood
fn bfground.FlowField.repair(mut f: FlowField, t: Terrain) -> bool
```

`refresh` from the changes of the ground. False, with the costs in disorder, when they are
not known or reach too far for this to be quicker.

### Footprint

```blood
pub struct Footprint {
    pub center: bfcore.Vec2
    pub radius: f32
}
```

Round patch of ground a structure stands on.

### Footstep

```blood
struct Footstep {
    at: bfcore.Vec2
    level: u32
}
```

Where a unit is, and on which level.

### GameRules

```blood
pub struct GameRules {
    /// Carries out one `bfsim.Command.Game`. Its unit is live or `EntityId.none()` and its point
    /// is finite and on the map; the rest is as the sender gave it. Returns false to refuse it.
    pub on_command: fn(mut Battle, bfsim.GameCommand) -> bool
    /// Runs at the start of every tick, before that tick's commands.
    pub on_tick: fn(mut Battle)
}
```

A game's own commands and rules, run inside the tick so they replay, save and stay in lockstep
like the engine's. They may change anything in the battle, but must draw randomness only from
`world.rng`, keep what they remember in `Battle.game`, and give orders with `Battle.apply`.
Whatever steps a battle takes them as an argument; pass the same ones everywhere.

#### GameRules.none

```blood
pub fn bfground.GameRules.none() -> GameRules
```

For a game with no rules of its own: refuses every `bfsim.Command.Game`.

### Marks

```blood
struct Marks {
    x: Vec<f32>
    z: Vec<f32>
    radius: Vec<f32>
    slot: Vec<u32>
    mass: Vec<f32>
    /// How high up a unit is, as `Battle.layer_at` has it. Units only push those within `SAME_LEVEL`.
    layer: Vec<f32>
    /// Whether any two units may differ in `mass`, or in `layer`. Without them their columns are
    /// left alone, which makes a crowd a tenth faster.
    weighed: bool
    layered: bool
}
```

`Mark`s with one array per field, so that four load at once. Every array carries at least
`MARK_LANES - 1` meaningless entries past the last unit, so a load may start at any unit.

#### Marks.make_room

```blood
fn bfground.Marks.make_room(mut m: Marks, count: u64)
```

Makes room for `count` units, all still to be `put`. Keeps the buffers, and whatever older
entries lie past `count`.

#### Marks.push

```blood
fn bfground.Marks.push(m: Marks, from: u64, end: u64, u: Pushed, total: bfcore.Vec2) -> bfcore.Vec2
```

Adds to `total` the pushes of the units `from..end` on unit `u`. Lane for lane this is `shove`, added up in the same order, so the sum has the very
bits a unit-by-unit loop would give it.

#### Marks.push_four

```blood
fn bfground.Marks.push_four(
    m: Marks,
    at: u64,
    end: u64,
    u: Pushed,
    total: bfcore.Vec2,
) -> bfcore.Vec2
```

`push` for the units `at..at + 4` short of `end`.

#### Marks.put

```blood
fn bfground.Marks.put(mut m: Marks, at: u64, mark: Mark, mass: f32, layer: f32)
```

### Motion

```blood
pub struct Motion {
    pub pos: bfcore.Vec2
    pub yaw: f32
    pub speed: f32 = 0.0
}
```

Where a unit ends a tick, and how fast it is going then (`World.speed`).

### MoveClass

```blood
pub struct MoveClass {
    /// Metres of water over the ground, at least and at most. Dry ground has endlessly little.
    pub min_depth: f32
    pub max_depth: f32
    /// Metres of room it needs under a bridge. Only told apart where there are decks.
    pub height: f32 = 0.0
    /// How deep its feet are in the water when it floats, endlessly deep if it does not.
    pub afloat: f32 = std.f32.INFINITY
    /// Whether it can go onto bridges and into tunnels.
    pub boards: bool = true
}
```

What a kind of unit needs of a cell, besides that it is not closed to everyone.

### NavGrid

```blood
struct NavGrid {
    class: MoveClass
    cost: Vec<u8>
}
```

The costs as one class finds them.

### Obstacle

```blood
pub struct Obstacle {
    pub bounds: bfcore.Aabb
    /// 0 for one that nothing can destroy.
    pub max_health: f32 = 0.0
    pub health: f32 = 0.0
    /// What is left where it stood once it falls.
    pub rubble: Rubble = Rubble { cover: 30, cost: 2, collapse_damage: 0.0 }
}
```

Rigid box on the map (a bunker, a wall, a wreck): blocks sight, shots and movement. With a
`max_health` it can be shot down, see `Battle.damage_obstacle`; once down it blocks nothing, but
stays in `Terrain.obstacles`, so that the others keep their indices.

#### Obstacle.distance

```blood
pub fn bfground.Obstacle.distance(o: Obstacle, p: bfcore.Vec3) -> f32
```

Metres from `p` to the nearest point of the box.

#### Obstacle.standing

```blood
pub fn bfground.Obstacle.standing(o: Obstacle) -> bool
```

False once it has been destroyed.

### Pass

```blood
struct Pass {
    actions: u64
    idle: Vec<bfcore.EntityId>
    enemy: Option<bfcore.Vec2>
}
```

What one decision pass has worked out so far; the tree's leaves share it.

### Piers

```blood
pub struct Piers {
    /// Rows along the bridge, 0 for a tunnel. The first stands `first` metres from `from`, and each next
    /// one `spacing` further.
    pub rows: u32
    pub first: f32
    pub spacing: f32
    /// Columns in a row, the outer two `reach` metres to either side of the middle.
    pub columns: u32
    pub reach: f32
    /// A column's size across the bridge, and along it.
    pub width: f32
    pub depth: f32
}
```

Where the piers of a bridge stand: rows of columns across it, which ships, swimmers and whoever else
goes under it go around, and which the host draws in the same places.

#### Piers.across

```blood
fn bfground.Piers.across(p: Piers, k: u32) -> f32
```

How far to the side of the middle column `k` of a row stands.

### Pushed

```blood
struct Pushed {
    slot: u64
    at: bfcore.Vec2
    radius: f32
    mass: f32
    layer: f32
}
```

What the searching unit is like.

### Rubble

```blood
pub struct Rubble {
    /// Cover of the cells it stood on, as `Terrain.set_cover` takes it.
    pub cover: u8 = 30
    /// Movement cost of those cells; 0 leaves them closed.
    pub cost: u8 = 2
    /// Hit points every unit on the ground within or right beside it loses as it falls, whatever its
    /// armor and side.
    pub collapse_damage: f32 = 0.0
}
```

What a destructible obstacle leaves behind.

#### Rubble.default

```blood
pub fn bfground.Rubble.default() -> Rubble
```

Half cover and rough going, and nobody hurt.

### Shot

```blood
pub struct Shot {
    pub pos: bfcore.Vec3
    pub vel: bfcore.Vec3
    pub faction: u32
    pub damage: f32
    pub penetration: f32
    pub blast_radius: f32
    pub crater_radius: f32
    pub crater_depth: f32
    pub cargo: Cargo
    /// Ticks in flight.
    pub age: u16
    /// Unit that fired it and earns the experience; `NO_SHOOTER` for off-map support.
    pub shooter: bfcore.EntityId = NO_SHOOTER
    /// `WeaponDef.knockback`.
    pub knockback: f32 = 0.0
}
```

Something in flight. Copied every tick, so it is kept to 64 bytes.

### SkirmishAi

```blood
pub struct SkirmishAi {
    pub config: SkirmishAiConfig
    pub last_think_tick: u64
    pub home: bfcore.Vec2
    /// `AI_OPENING`, `AI_CONTESTING` or `AI_ASSAULTING`. Attack waves launch only while assaulting.
    pub phase: bfcore.StateMachine
    // and fields of its own
}
```

A computer player for one faction: it researches, trains, retreats, captures and attacks.
Call `think` between steps. Not from `GameRules`: its orders are logged, so a replay would give them twice.

#### SkirmishAi.new

```blood
pub fn bfground.SkirmishAi.new(config: SkirmishAiConfig, home: bfcore.Vec2) -> SkirmishAi
```

#### SkirmishAi.think

```blood
pub fn bfground.SkirmishAi.think(mut ai: SkirmishAi, mut battle: Battle) -> u64
```

Runs one deterministic AI decision pass if `think_interval` ticks have elapsed.
Call it once per simulation tick.
Acts only by filing commands, so the battle's log replays the AI's choices too. Commands
run on the next step; one that no longer fits by then (money already spent) is rejected.
Returns number of actions issued.

### SkirmishAiConfig

```blood
pub struct SkirmishAiConfig {
    pub faction: u32
    /// Ticks between AI decision passes.
    pub think_interval: u64
    /// Minimum idle combat units to assemble before launching an attack wave.
    pub wave_size: u64
    /// Health fraction below which a damaged unit retreats toward its home base.
    pub retreat_health_frac: f32
}
```

#### SkirmishAiConfig.default

```blood
pub fn bfground.SkirmishAiConfig.default(faction: u32) -> SkirmishAiConfig
```

### SpatialGrid

```blood
pub struct SpatialGrid {
    pub origin: bfcore.Vec2
    pub cell_size: f32
    pub cols: u64
    pub rows: u64
    /// Starting offset into `entries` for each cell (`cols * rows + 1` elements).
    pub offsets: Vec<u64>
    /// Flat list of live entity slot indices grouped by cell.
    pub entries: Vec<u64>
    // and fields of its own
}
```

#### SpatialGrid.new

```blood
pub fn bfground.SpatialGrid.new(terrain: Terrain, cell_size: f32) -> SpatialGrid
```

#### SpatialGrid.query_box

```blood
pub fn bfground.SpatialGrid.query_box(
    g: SpatialGrid,
    center: bfcore.Vec2,
    radius: f32,
    mut out: Vec<u64>,
)
```

Appends every live entity slot index whose spatial cell overlaps the square
`[center.x - radius, center.x + radius] x [center.y - radius, center.y + radius]`.

#### SpatialGrid.query_segment

```blood
pub fn bfground.SpatialGrid.query_segment(
    g: SpatialGrid,
    a: bfcore.Vec2,
    b: bfcore.Vec2,
    pad: f32,
    mut out: Vec<u64>,
)
```

Collects every live slot whose cell comes within `pad` metres of the segment `a -> b`.
Walks the rows the segment crosses and, in each, only the columns it covers there, so a
long diagonal costs its length rather than its bounding box. No slot is reported twice.

#### SpatialGrid.rebuild

```blood
pub fn bfground.SpatialGrid.rebuild(mut g: SpatialGrid, world: bfsim.World)
```

Rebuilds the grid in O(N) counting-sort passes over all live entities in `world`.

### Stats

```blood
pub struct Stats {
    pub shots: u64
    /// Shells that struck a unit directly.
    pub hits: u64
    pub hits_front: u64
    pub hits_side: u64
    pub hits_rear: u64
    pub hits_top: u64
    pub kills: u64
    pub craters: u64
    pub strikes: u64
    pub pods: u64
    pub pod_units: u64
    /// Ground-to-orbit shots, and how many of them found an asset on station.
    pub orbit_shots: u64
    pub orbit_hits: u64
    pub commands: u64
    /// Commands that named a dead unit, a bad value or an unavailable support.
    pub rejected: u64
}
```

Running totals since the battle began.

### Terrain

```blood
pub struct Terrain {
    pub width: u64
    pub depth: u64
    /// Metres between neighbouring samples.
    pub cell: f32
    /// World `(x, z)` of sample `(0, 0)`.
    pub origin: bfcore.Vec2
    pub heights: Vec<f32>
    /// Percent (0 to 100) of incoming damage the cell absorbs for units on foot.
    pub cover: Vec<u8>
    /// Movement cost multiplier of the cell; 0 means nothing can enter it.
    pub cost: Vec<u8>
    pub obstacles: Vec<Obstacle>
    /// Whether the battle has changed any `cover` (rubble, stripped woods), which `hash` then folds in.
    pub cover_changed: bool
    /// Height of the water's surface: ground below it is under water. `.None` on a dry map. Change it
    /// with `set_water`.
    pub water: Option<f32>
    /// Bridges and tunnels, the one of level `k` at `k - 1`. Add to them with `add_deck`, and change them
    /// with `Battle.damage_deck` and `Battle.restore_deck`.
    pub decks: Vec<Deck>
    /// Largest height difference between neighbouring samples that units can cross.
    pub max_climb: f32
    /// Bumped whenever a height changes, or the water, or a deck comes, goes or is restored.
    pub version: u64
    /// Bumped whenever a change can alter a route: flow fields older than this are stale.
    pub nav_version: u64
    // and fields of its own
}
```

Uniform heightfield. Sample `(ix, iz)` sits at world
`(origin.x + ix * cell, origin.y + iz * cell)` and is stored row-major at
`iz * width + ix`. Each sample also owns the cell around it: its cover and movement cost.

#### Terrain.add_deck

```blood
pub fn bfground.Terrain.add_deck(
    mut t: Terrain,
    deck: Deck,
) -> u32 requires deck.width > 0.0 && (deck.from.x != deck.to.x || deck.from.z != deck.to.z)
```

Puts a bridge or tunnel on the map and returns its level. An end within `DECK_SNAP` of another deck's
end, or else of the ground, is moved onto it; any other end leads nowhere. Ends only join ends: to
branch off the middle of a bridge, make it of two. Start a bridge at the edge of the high ground it
leaves from, as the ground right under its roadway is closed.

#### Terrain.add_obstacle

```blood
pub fn bfground.Terrain.add_obstacle(
    mut t: Terrain,
    bounds: bfcore.Aabb,
    max_health: f32 = 0.0,
    rubble: Rubble = Rubble.default(),
)
```

Adds a rigid box and closes every cell whose sample lies inside its footprint. With a `max_health`
above 0 it can be destroyed, and leaves `rubble`.

#### Terrain.beside

```blood
fn bfground.Terrain.beside(t: Terrain, x: u64, z: u64, n: u64) -> Option<Beside>
```

Neighbour `n` of the cell at column `x`, row `z`, if the grid has one there.

#### Terrain.boards

```blood
fn bfground.Terrain.boards(t: Terrain, class: u32) -> bool
```

Whether class `class` can go onto bridges and into tunnels.

#### Terrain.box_cells

```blood
fn bfground.Terrain.box_cells(t: Terrain, bounds: bfcore.Aabb) -> Vec<u64>
```

The cells whose sample lies inside the footprint of `bounds`.

#### Terrain.bridge_hit

```blood
fn bfground.Terrain.bridge_hit(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<Contact>
```

The bridge a segment first meets, if any.

#### Terrain.bridge_on

```blood
pub fn bfground.Terrain.bridge_on(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<f32>
```

How far along the segment from `a` to `b` it first meets a bridge, 0 at `a` and 1 at `b`.

#### Terrain.cell_at

```blood
pub fn bfground.Terrain.cell_at(t: Terrain, p: bfcore.Vec2) -> (u64, u64)
```

Grid coordinates of the sample nearest to `p`; points off the field snap to its edge.

#### Terrain.cell_center

```blood
pub fn bfground.Terrain.cell_center(t: Terrain, index: u64) -> bfcore.Vec2
```

#### Terrain.changed

```blood
fn bfground.Terrain.changed(mut t: Terrain, r: CellRect, reroute: bool)
```

Records that the height or cost of cells in `r` changed. `reroute` tells whether that can
alter a route.

#### Terrain.clamp

```blood
pub fn bfground.Terrain.clamp(t: Terrain, p: bfcore.Vec2) -> bfcore.Vec2
```

The nearest point on the field.

#### Terrain.class_for

```blood
fn bfground.Terrain.class_for(t: Terrain, def: bfsim.ArchetypeDef) -> MoveClass
```

What a unit of `def` needs on this map. `ANYWHERE` unless the map tells it apart.

#### Terrain.contact_by_decks

```blood
fn bfground.Terrain.contact_by_decks(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<Contact>
```

`first_contact` where there are decks: bridges are solid, and a line passes under the ground only
inside a tunnel, in and out by its ends.

#### Terrain.contains

```blood
pub fn bfground.Terrain.contains(t: Terrain, p: bfcore.Vec2) -> bool
```

#### Terrain.costs

```blood
fn bfground.Terrain.costs(t: Terrain, class: u32) -> [u8] from { t }
```

The costs for movement class `class`: 0 where it cannot go.

#### Terrain.cover_at

```blood
pub fn bfground.Terrain.cover_at(t: Terrain, p: bfcore.Vec2) -> f32
```

#### Terrain.crater

```blood
pub fn bfground.Terrain.crater(
    mut t: Terrain,
    center: bfcore.Vec2,
    radius: f32,
    depth: f32,
    rim: f32 = 0.0,
) -> u64
```

Digs a bowl into the ground: `depth` metres at `center`, fading smoothly to nothing at
`radius`. With a `rim` above 0, that share of the dug earth (1 for all of it) is thrown up into a
ring around the bowl, out to `RIM_REACH` radii. Returns how many samples moved. Routes are
re-planned only if the dig made a step too steep to cross (or opened one), or went below the water.

#### Terrain.deck

```blood
pub fn bfground.Terrain.deck(t: Terrain, level: u32) -> Option<Deck>
```

The deck of `level`, unless that is the ground, or destroyed.

#### Terrain.deck_closes

```blood
fn bfground.Terrain.deck_closes(t: Terrain, cell: u64, feet: f32, height: f32) -> bool
```

Whether the ground in `cell`, where a unit stands at `feet`, is closed to one `height` tall by a deck:
too low a bridge over it, the roadway itself, one of its piers, or a tunnel too near under it.

#### Terrain.deck_goal

```blood
fn bfground.Terrain.deck_goal(t: Terrain, level: u32, p: bfcore.Vec2) -> u64
```

The goal of a flow field that leads to `p` on `level`, which stands.

#### Terrain.decks_changed

```blood
fn bfground.Terrain.decks_changed(mut t: Terrain)
```

Call after any change to `decks`: works out anew where they lead and what ground they close.

#### Terrain.depth_over

```blood
fn bfground.Terrain.depth_over(t: Terrain, height: f32) -> f32
```

Metres of water over ground of `height`.

#### Terrain.edit_count

```blood
fn bfground.Terrain.edit_count(t: Terrain) -> u64
```

Changes of the ground so far.

#### Terrain.exposure

```blood
pub fn bfground.Terrain.exposure(
    t: Terrain,
    eye: bfcore.Vec3,
    target: bfcore.Vec3,
    hull_height: f32,
    eye_height: f32,
) -> Exposure
```

Classifies a target standing at `target`, seen from `eye`. The hull aim
point is `hull_height` above the ground and the top of the target `eye_height` above it.

#### Terrain.far_corner

```blood
pub fn bfground.Terrain.far_corner(t: Terrain) -> bfcore.Vec2
```

Far corner of the field: world `(x, z)` of the last sample.

#### Terrain.first_contact

```blood
fn bfground.Terrain.first_contact(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<Contact>
```

`first_hit`, and whether it is a bridge that is hit.

#### Terrain.first_hit

```blood
pub fn bfground.Terrain.first_hit(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<f32>
```

Where the segment first meets the ground, a rigid obstacle, a bridge or, coming from above, the water.

#### Terrain.flat

```blood
pub fn bfground.Terrain.flat(
    width: u64,
    depth: u64,
    cell: f32,
    origin: bfcore.Vec2,
    height: f32,
) -> Terrain requires width >= 2 && depth >= 2 && cell > 0.0
```

A level field of `width` x `depth` samples (each at least 2).

#### Terrain.footprint_cells

```blood
fn bfground.Terrain.footprint_cells(t: Terrain, f: Footprint) -> Vec<u64>
```

The cells `f` covers: every sample inside it, and always the one nearest its center.

#### Terrain.footprint_dry

```blood
fn bfground.Terrain.footprint_dry(t: Terrain, f: Footprint) -> bool
```

Whether every cell under `f` is shallow enough to build in, and clear of decks.

#### Terrain.footprint_open

```blood
pub fn bfground.Terrain.footprint_open(t: Terrain, f: Footprint) -> bool
```

Whether every cell under `f` is open.

#### Terrain.footstep

```blood
fn bfground.Terrain.footstep(
    t: Terrain,
    level: u32,
    class: u32,
    radius: f32,
    from: bfcore.Vec2,
    to: bfcore.Vec2,
) -> Footstep
```

Takes a unit from `from` on `level` as far toward `to` as it can go in one tick, and onto or off a deck
if that is where the step leads. A closed cell stops it, unless it is in one already; on a deck it
keeps between the sides.

#### Terrain.goal_count

```blood
fn bfground.Terrain.goal_count(t: Terrain) -> u64
```

Number of places a flow field can lead to: every cell, and `DECK_STOPS` along each deck.

#### Terrain.goal_ends

```blood
fn bfground.Terrain.goal_ends(t: Terrain, goal: u64) -> [(u64, u32); 2]
```

The ends of the deck that `goal`, one of `deck_goal`'s, is on, each with what it costs to get there.

#### Terrain.ground_hit

```blood
pub fn bfground.Terrain.ground_hit(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<f32>
```

Where the segment `a -> b` first goes under the heightfield, as a fraction in `[0, 1]`.
Walks the grid lines the segment crosses (2D DDA) and compares the ray height against
the ground at each crossing, then bisects to place the hit.

#### Terrain.hash

```blood
pub fn bfground.Terrain.hash(t: Terrain, seed: u64) -> u64
```

Folds everything a battle can change, plus the grid shape, into `seed`.

#### Terrain.hash_decks

```blood
fn bfground.Terrain.hash_decks(t: Terrain, seed: u64) -> u64
```

Folds the decks into `seed`.

#### Terrain.height_at

```blood
pub fn bfground.Terrain.height_at(t: Terrain, x: f32, z: f32) -> f32
```

Bilinear ground height at world `(x, z)`; positions off the field read its edge.

#### Terrain.hull_showing

```blood
fn bfground.Terrain.hull_showing(t: Terrain, def: bfsim.ArchetypeDef, at: bfcore.Vec3) -> f32
```

How far above its feet the hull of a unit at `at` can be seen and hit: the part under water cannot.

#### Terrain.index

```blood
pub fn bfground.Terrain.index(t: Terrain, ix: u64, iz: u64) -> u64
```

#### Terrain.index_at

```blood
pub fn bfground.Terrain.index_at(t: Terrain, p: bfcore.Vec2) -> u64
```

#### Terrain.is_underground

```blood
fn bfground.Terrain.is_underground(t: Terrain, level: u32) -> bool
```

Whether `level` is that of a tunnel.

#### Terrain.near_decks

```blood
fn bfground.Terrain.near_decks(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> bool
```

False only when the segment certainly stays clear of every deck.

#### Terrain.nearest_open

```blood
pub fn bfground.Terrain.nearest_open(
    t: Terrain,
    p: bfcore.Vec2,
    class: u32 = 0,
) -> Option<bfcore.Vec2>
```

Returns `p` clamped to the field if its cell is walkable, or the center of the nearest
walkable cell (within a 12-cell search radius). Returns `.None` only if no open cell exists nearby.
`class` is a movement class, from `Battle.move_class`; 0 goes wherever anything does.

#### Terrain.node_count

```blood
fn bfground.Terrain.node_count(t: Terrain) -> u64
```

Number of costs in a flow field: one for every cell and for every end of a deck.

#### Terrain.on_ground

```blood
pub fn bfground.Terrain.on_ground(t: Terrain, p: bfcore.Vec2) -> bfcore.Vec3
```

The point on the ground under `p`.

#### Terrain.on_surface

```blood
pub fn bfground.Terrain.on_surface(t: Terrain, p: bfcore.Vec2) -> bfcore.Vec3
```

The point under `p` on the ground, or on the water where the ground lies under it.

#### Terrain.pier_closes

```blood
fn bfground.Terrain.pier_closes(t: Terrain, d: Deck, cell: u64, feet: f32) -> bool
```

Whether a column of `d` fills `cell` for whoever would stand there at `feet`: the cell nearest its
middle, and on a fine grid every cell inside it. A cell is often far wider than a column, so the middle
of the way between two rows stays open however coarse the grid is.

#### Terrain.plain_hit

```blood
fn bfground.Terrain.plain_hit(t: Terrain, a: bfcore.Vec3, b: bfcore.Vec3) -> Option<f32>
```

`first_hit` on a map without decks.

#### Terrain.regrid

```blood
fn bfground.Terrain.regrid(mut t: Terrain, r: CellRect)
```

Brings the grids up to date with cells in `r`.

#### Terrain.regrid_all

```blood
fn bfground.Terrain.regrid_all(mut t: Terrain)
```

#### Terrain.roofed

```blood
fn bfground.Terrain.roofed(t: Terrain, p: bfcore.Vec3) -> bool
```

Whether a deck lies over `p`, so that nothing can fall on it or be lobbed from it.

#### Terrain.set_classes

```blood
fn bfground.Terrain.set_classes(mut t: Terrain, classes: Vec<MoveClass>)
```

Keeps a grid for each of `classes`, the movement classes from 1 on.

#### Terrain.set_cost

```blood
pub fn bfground.Terrain.set_cost(mut t: Terrain, ix: u64, iz: u64, cost: u8)
```

Sets the movement cost multiplier of a cell; 0 closes it.

#### Terrain.set_costs

```blood
pub fn bfground.Terrain.set_costs(
    mut t: Terrain,
    r: CellRect,
    values: [u8],
) requires r.min_x <= r.max_x && r.min_z <= r.max_z && r.max_x < t.width && r.max_z < t.depth requires values.len() == (r.max_x - r.min_x + 1) * (r.max_z - r.min_z + 1)
```

`set_cost` for all of `r` at once, `values` row by row. Cells under obstacles stay closed, as on a
map that is loaded.

#### Terrain.set_cover

```blood
pub fn bfground.Terrain.set_cover(mut t: Terrain, ix: u64, iz: u64, percent: u8)
```

Sets how many percent of the damage a unit on foot shrugs off in a cell.

#### Terrain.set_footprints

```blood
pub fn bfground.Terrain.set_footprints(mut t: Terrain, footprints: Vec<Footprint>)
```

Closes the ground under `footprints` and gives back what the previous call closed.

#### Terrain.set_height

```blood
pub fn bfground.Terrain.set_height(mut t: Terrain, ix: u64, iz: u64, height: f32)
```

Sets the ground height at grid point `(ix, iz)`.

#### Terrain.set_water

```blood
pub fn bfground.Terrain.set_water(mut t: Terrain, level: Option<f32>)
```

Sets the height of the water's surface for the whole map, or drains it with `.None`. Counts as a
change of the ground in `version`.

#### Terrain.shielded

```blood
fn bfground.Terrain.shielded(t: Terrain, at: bfcore.Vec3, to: bfcore.Vec3) -> bool
```

Whether a deck, or the earth over a tunnel, keeps a blast at `at` from reaching `to`.

#### Terrain.sight_clear

```blood
pub fn bfground.Terrain.sight_clear(t: Terrain, from: bfcore.Vec3, to: bfcore.Vec3) -> bool
```

True when nothing stands between the two points.

#### Terrain.step_cost

```blood
pub fn bfground.Terrain.step_cost(t: Terrain, from: u64, to: u64, class: u32 = 0) -> Option<u32>
```

Cost of stepping from cell `from` into neighbouring cell `to` (8-connected), or `.None`
when the step is closed to movement class `class`: `to` is shut, the climb is too steep, or a
diagonal would cut the corner of a closed cell.

#### Terrain.step_over

```blood
fn bfground.Terrain.step_over(
    t: Terrain,
    open: [u8],
    from: u64,
    to: u64,
    diagonal: bool,
    side_a: u64,
    side_b: u64,
) -> Option<u32>
```

`step_cost` for a caller that already knows how the cells lie: a diagonal step passes
between `side_a` (the row of `from`) and `side_b` (the row of `to`). `open` are the `costs` of the
class that steps.

#### Terrain.strew_rubble

```blood
fn bfground.Terrain.strew_rubble(mut t: Terrain, k: u64)
```

Turns the ground under obstacle `k`, which no longer stands, into its rubble. Cells another
standing obstacle covers stay closed.

#### Terrain.strip_cover

```blood
fn bfground.Terrain.strip_cover(mut t: Terrain, at: bfcore.Vec2, radius: f32, amount: f32)
```

Takes up to `amount` percent of cover from the cells within `radius` of `at`, less the further off
they are.

#### Terrain.take_dirty

```blood
pub fn bfground.Terrain.take_dirty(mut t: Terrain) -> Option<CellRect>
```

Cells whose heights changed since the last call, for hosts that rebuild terrain meshes.

#### Terrain.tunnel_at

```blood
pub fn bfground.Terrain.tunnel_at(t: Terrain, p: bfcore.Vec3) -> u32
```

The level of the tunnel `p` is in, 0 if it is in none.

#### Terrain.walkable_line

```blood
pub fn bfground.Terrain.walkable_line(
    t: Terrain,
    from: bfcore.Vec2,
    to: bfcore.Vec2,
    class: u32 = 0,
) -> bool
```

True when a unit of movement class `class` can walk the straight line between two points: every cell the line
passes through is open and no step along it is too steep.

#### Terrain.water_depth

```blood
pub fn bfground.Terrain.water_depth(t: Terrain, p: bfcore.Vec2) -> f32
```

Metres of water at `p`, 0 on dry ground.

#### Terrain.world_x

```blood
pub fn bfground.Terrain.world_x(t: Terrain, ix: u64) -> f32
```

#### Terrain.world_z

```blood
pub fn bfground.Terrain.world_z(t: Terrain, iz: u64) -> f32
```

### TickProfile

```blood
pub struct TickProfile {
    pub flow_rebuilds: u32
    pub flow_stale: u32
    pub craters: u32
    pub nav_bumps: u32
    pub shots_in_flight: u32
    pub kills: u32
    pub live_units: u32
    pub unit_capacity: u32
}
```

Per-tick simulation work counters for host profilers (observational; never hashed).

#### TickProfile.zero

```blood
pub fn bfground.TickProfile.zero() -> TickProfile
```

### VisionMap

```blood
pub struct VisionMap {
    pub width: u64
    pub depth: u64
    pub alliances: u64
    /// `alliances * width * depth` bytes storing `VIS_UNEXPLORED`, `VIS_EXPLORED`, or `VIS_VISIBLE`.
    pub cells: Vec<u8>
    // and fields of its own
}
```

Per-alliance visibility grids matching the terrain dimensions (`width * depth`).

#### VisionMap.hash

```blood
pub fn bfground.VisionMap.hash(v: VisionMap, seed: u64) -> u64
```

Folds explored & visible Fog of War state into `seed`.

#### VisionMap.is_visible

```blood
pub fn bfground.VisionMap.is_visible(
    v: VisionMap,
    terrain: Terrain,
    alliance: u32,
    p: bfcore.Vec2,
) -> bool
```

#### VisionMap.new

```blood
pub fn bfground.VisionMap.new(terrain: Terrain, registry: bfsim.Registry) -> VisionMap
```

#### VisionMap.refresh

```blood
pub fn bfground.VisionMap.refresh(
    mut v: VisionMap,
    terrain: Terrain,
    registry: bfsim.Registry,
    world: bfsim.World,
    rts: bfsim.RtsState,
)
```

Downgrades all `VIS_VISIBLE` cells to `VIS_EXPLORED` and stamps fresh shared sight circles
for every live unit (and completed structure) belonging to each alliance.

#### VisionMap.refresh_parallel

```blood
pub fn bfground.VisionMap.refresh_parallel(
    mut v: VisionMap,
    terrain: Terrain,
    registry: bfsim.Registry,
    world: bfsim.World,
    rts: bfsim.RtsState,
) needs { std.tasks.Tasks }
```

`refresh` on every thread of `std.tasks.Tasks`. Each thread owns a band of whole rows and
stamps only the part of each circle inside it, so no cell has two writers and the result
is the same however the rows are split.

#### VisionMap.state_at

```blood
pub fn bfground.VisionMap.state_at(
    v: VisionMap,
    terrain: Terrain,
    alliance: u32,
    p: bfcore.Vec2,
) -> u8
```

Returns visibility state of world point `p` for `alliance`.

#### VisionMap.state_at_cell

```blood
pub fn bfground.VisionMap.state_at_cell(v: VisionMap, alliance: u32, ix: u64, iz: u64) -> u8
```

Returns visibility state (`VIS_UNEXPLORED`, `VIS_EXPLORED`, or `VIS_VISIBLE`) of cell `(ix, iz)`.

### Wreck

```blood
pub struct Wreck {
    pub pos: bfcore.Vec3
    pub vel: bfcore.Vec3
    pub archetype: u32
    pub faction: u32
    /// The bridge or tunnel it is on, 0 for none.
    pub level: u32
    /// In the air, and will hit what it falls on.
    pub falling: bool
    /// Its `ArchetypeDef.death_weapon` has yet to go off.
    pub live: bool
}
```

What is left of a destroyed unit for as long as it can still hurt someone. See `ArchetypeDef.crash_damage`.

## Functions

### blend

```blood
fn bfground.blend(a: f32, b: f32, t: f32) -> f32
```

`std.f32.lerp` bit for bit for `t` in `[0, 1]`, without the call: sightlines and footing
sample the ground often enough for that to show.

### cylinder_hit

```blood
pub fn bfground.cylinder_hit(
    a: bfcore.Vec3,
    b: bfcore.Vec3,
    base: bfcore.Vec3,
    radius: f32,
    height: f32,
) -> Option<f32>
```

Where the segment `a -> b` first enters an upright cylinder standing on `base` (its
bottom centre), as a fraction in `[0, 1]`.

### deflect

```blood
pub fn bfground.deflect(v: bfcore.Vec3, yaw_error: f32, pitch_error: f32) -> bfcore.Vec3
```

Turns a velocity by small yaw and pitch errors (radians), keeping its speed.

### facing_hit

```blood
pub fn bfground.facing_hit(target_yaw: f32, travel: bfcore.Vec3) -> Facing
```

Resolves the arc from the target's hull yaw and the shell's direction of travel. A shell
descending steeper than 45 degrees strikes the top; otherwise the 90-degree arcs ahead
and astern are front and rear, and the rest is side.

### fixed_wing

```blood
fn bfground.fixed_wing(def: bfsim.ArchetypeDef) -> bool
```

### fly

```blood
pub fn bfground.fly(
    pos: bfcore.Vec3,
    vel: bfcore.Vec3,
    gravity: f32,
    dt: f32,
) -> (bfcore.Vec3, bfcore.Vec3)
```

One tick of free flight: gravity changes the velocity first, then the shell moves.
Returns the new position and velocity.

### formation_offset

```blood
pub fn bfground.formation_offset(slot: u32, count: u32, spacing: f32) -> bfcore.Vec2
```

Local offset (`x` right, `y` forward) of formation position `slot` in a squad of `count`:
rows as wide as the squad is deep, centred on the squad's goal, front row first.

### gain_speed

```blood
pub fn bfground.gain_speed(speed: f32, want: f32, acceleration: f32, dt: f32) -> f32
```

`speed` a tick later on its way to `want`. Without an `acceleration` it is there at once.

### launch_velocity

```blood
pub fn bfground.launch_velocity(
    from: bfcore.Vec3,
    to: bfcore.Vec3,
    speed: f32,
    gravity: f32,
    high: bool,
) -> Option<bfcore.Vec3>
```

Launch velocity that carries a shell from `from` to `to` at `speed` under `gravity`.
`high` picks the lobbed (arcing) solution over the flat one. `.None` when the target is
beyond what the speed can reach.

### load_map_json

```blood
pub fn bfground.load_map_json(
    text: str,
    running: Battle,
    rng: u64,
    move theater: bforbital.OrbitalTheater,
) -> Battle fails { bfsim.LoadError }
```

A new battle from a map file, at tick 0. The file gives the definitions (registry, resources,
techs, structures), the ground, water, movement costs, cover, bridges, tunnels, obstacles, units and
structures. `running`
gives what a file does not hold: `Config`, the tick length, the steepest climb, the victory point
target, the base supply cap and, if the file has no `heights`, the ground itself. `rng` is the
random state to start from and `theater` the orbital theater overhead. Units stand exactly where the
file says, on the ground; structures stand finished and cost nothing. The same arguments always
give a battle with the same `state_hash`. Nothing changes when it fails.

### near_box

```blood
fn bfground.near_box(s: bfcore.Aabb, o: bfcore.Aabb) -> bool
```

False only when the two boxes are certainly apart.

### penetrating_damage

```blood
pub fn bfground.penetrating_damage(damage: f32, penetration: f32, plate: f32) -> f32
```

Damage that gets through: all of it when penetration matches the plate, none at half
the plate or less, and a straight ramp in between.

### shove

```blood
fn bfground.shove(i: u64, j: u64, apart: bfcore.Vec2, room: f32, yields: f32) -> bfcore.Vec2
```

The push on unit `i` from unit `j`, which is `apart` away from it while the two need `room`.
`yields` is 1 for two of the same mass, and nears 2 or 0 when one is much the heavier.

### step_air

```blood
pub fn bfground.step_air(
    pos: bfcore.Vec2,
    yaw: f32,
    dir: bfcore.Vec2,
    goal_distance: f32,
    speed: f32,
    def: bfsim.ArchetypeDef,
    dt: f32,
) -> Motion
```

Air/flyer steering: turns smoothly along `turn_rate` while maintaining forward airspeed
through banks (at least 35% cruise speed during tight turns, never reversing).

### step_foot

```blood
pub fn bfground.step_foot(
    pos: bfcore.Vec2,
    yaw: f32,
    dir: bfcore.Vec2,
    goal_distance: f32,
    speed: f32,
    def: bfsim.ArchetypeDef,
    dt: f32,
) -> Motion
```

Foot steering: walks straight along `dir` at full speed while turning to face it.

### step_vehicle

```blood
pub fn bfground.step_vehicle(
    pos: bfcore.Vec2,
    yaw: f32,
    dir: bfcore.Vec2,
    goal_distance: f32,
    reverse_range: f32,
    speed: f32,
    def: bfsim.ArchetypeDef,
    dt: f32,
) -> Motion
```

Vehicle steering: the hull turns at `turn_rate` and only drives along its own axis, so
it follows a turn radius of about `speed / turn_rate`. It slows to pivot while the goal
is off the nose. A goal close behind (within `reverse_range`) is reached in reverse,
keeping the front armor where it was pointing. `speed` is `World.speed`, for an archetype
with an `acceleration`.

### structure_height

```blood
pub fn bfground.structure_height(radius: f32) -> f32
```

Height of the solid part of a structure, derived from its footprint. Shells strike this
volume and renderers draw it.

### thickness

```blood
pub fn bfground.thickness(armor: bfsim.ArmorDef, facing: Facing) -> f32
```

### unit_footing

```blood
pub fn bfground.unit_footing(
    terrain: Terrain,
    def: bfsim.ArchetypeDef,
    at: bfcore.Vec2,
) -> bfcore.Vec3
```

World-space footing for a unit of `def` at horizontal spot `at`: on terrain for ground
units, `cruise_altitude` metres above terrain or water for `Locomotion.Air`, on the water for a
ship, and its `draught` below it for a swimming `Locomotion.Amphibious`.

### wide_formation_offset

```blood
pub fn bfground.wide_formation_offset(
    slot: u32,
    count: u32,
    spacing: f32,
    width_bias: f32,
) -> bfcore.Vec2
```

Wide tactical battle-line formation (`width_bias > 1.0` spreads units laterally across
ridges/cover with staggered firing lanes on odd ranks instead of funneling into a deep column).

## Constants

### ACQUIRE_TRIES

```blood
const ACQUIRE_TRIES: u64 = 32
```

Sightlines tried per look for a target, nearest valid-range candidate first.

### AI_ASSAULTING

```blood
pub const AI_ASSAULTING: u32 = 2
```

### AI_CONTESTING

```blood
pub const AI_CONTESTING: u32 = 1
```

### AI_OPENING

```blood
pub const AI_OPENING: u32 = 0
```

What the AI is about: building up, taking ground, or attacking. States of `SkirmishAi.phase`.

### ANYWHERE

```blood
const ANYWHERE: MoveClass = MoveClass { min_depth: -std.f32.INFINITY, max_depth: std.f32.INFINITY }
```

Class 0: goes wherever anything does.

### BRAKING

```blood
const BRAKING: f32 = 2.0
```

How much harder units brake than they speed up.

### CORNER_RADII

```blood
const CORNER_RADII: f32 = 2.0
```

Turn radii from both edges it keeps in a corner.

### DECK_SNAP

```blood
pub const DECK_SNAP: f32 = 1.0
```

An end this close to the ground, or to another deck's end, is moved onto it.

### DECK_STOPS

```blood
const DECK_STOPS: u64 = 4
```

Places along a deck that routes to a spot on it lead to.

### DEFENSIVE_LEASH

```blood
pub const DEFENSIVE_LEASH: f32 = 16.0
```

How far a unit in `Defensive` stance strays from its anchor before it turns back.

### DO_ATTACK

```blood
const DO_ATTACK: u32 = 5
```

### DO_CAPTURE

```blood
const DO_CAPTURE: u32 = 3
```

### DO_MUSTER

```blood
const DO_MUSTER: u32 = 4
```

### DO_NOTHING

```blood
const DO_NOTHING: u32 = 6
```

### DO_RESEARCH

```blood
const DO_RESEARCH: u32 = 0
```

Leaf actions of `SkirmishAi.tree`.

### DO_RETREAT

```blood
const DO_RETREAT: u32 = 2
```

### DO_TRAIN

```blood
const DO_TRAIN: u32 = 1
```

### GRAZE

```blood
const GRAZE: f32 = 0.02
```

How far below the ground a ray may graze before it counts as blocked.

### LAYER_DECKS

```blood
const LAYER_DECKS: u32 = 2
```

Also brings `Config.fall_damage`, and after the slots what level everyone is on.

### LAYER_WATER

```blood
const LAYER_WATER: u32 = 1
```

Which of its optional layers the map has; each that is there follows.

### LOITER_RADII

```blood
const LOITER_RADII: f32 = 3.0
```

Turn radii an aircraft with nothing to do keeps from the point it circles.

### MAP_VERSION

```blood
pub const MAP_VERSION: u32 = 1
```

`"bfmap"` of the files this reads and writes.

### MARK_LANES

```blood
const MARK_LANES: u64 = 4
```

Neighbours handled by one vector operation.

### MAX_FLOW_BUILDS_PER_TICK

```blood
const MAX_FLOW_BUILDS_PER_TICK: u32 = 12
```

Maximum flow fields built for `Move`/`AttackMove` orders in a single tick before deferring
remaining new goals to the next tick (prevents cache-thrashing freezes on 1,000+ unit waves).

### MAX_MAP_SIDE

```blood
pub const MAX_MAP_SIDE: u64 = 4097
```

Grid points along a side.

### MAX_MAP_SPAN

```blood
pub const MAX_MAP_SPAN: f32 = 32768.0
```

Metres along a side. Vision and the spatial grid are laid out over the whole field, so a damaged
file must not be able to ask for one the size of a country.

### MISS_MARGIN

```blood
const MISS_MARGIN: f32 = 0.05
```

How far outside a box a segment has to stay to be ruled out without clipping it: more than
the rounding of the clip can make up.

### NO_SHOOTER

```blood
pub const NO_SHOOTER: bfcore.EntityId = bfcore.EntityId { index: std.u32.MAX, generation: std.u32.MAX }
```

Shooter of a shot no unit on the field fired. Never names a live entity.

### PARALLEL_THRESHOLD

```blood
pub const PARALLEL_THRESHOLD: u64 = 256
```

Live units below which `step_parallel` runs on the calling thread alone.

### REVERSE_ARC

```blood
const REVERSE_ARC: f32 = 2.2
```

Goal bearings further than this off the nose count as "behind" for reversing.

### RIM_REACH

```blood
pub const RIM_REACH: f32 = 1.6
```

How far out a crater's rim reaches, in radii of the bowl.

### RUN_IN_RADII

```blood
const RUN_IN_RADII: f32 = 3.0
```

Turn radii it flies on past its goal before it comes round again.

### SAME_LEVEL

```blood
const SAME_LEVEL: f32 = 1.4
```

Units closer in height than this push each other apart where there are decks. Two that pass over and
under each other are always further apart.

### SEEKS_GROUND

```blood
const SEEKS_GROUND: u32 = 0
```

Events of `SkirmishAi.phase`.

### SKID

```blood
const SKID: f32 = 0.5
```

Share of its speed along the ground a wreck keeps when it comes down.

### SLIDE_FRICTION

```blood
const SLIDE_FRICTION: f32 = 12.0
```

How fast a sliding unit loses speed, in m/s^2.

### SLOPE_LOOKAHEAD

```blood
const SLOPE_LOOKAHEAD: f32 = 2.0
```

Distance ahead over which a unit feels the ground rise.

### SNAPSHOT_MAGIC

```blood
pub const SNAPSHOT_MAGIC: u32 = 0x42465338u32
```

First bytes of a snapshot; its last byte counts up when the layout changes. "BFS1" saves are
refused: they lack the economy, theater, handle generations and statistics.

### SNAPSHOT_OLDEST

```blood
const SNAPSHOT_OLDEST: u32 = 0x42465332u32
```

The oldest still loaded, "BFS2". What the older ones lack:
- before 8: obstacle health and rubble, `Config.crater_rim` and `Config.cover_strip`. Their
  obstacles are indestructible.
- before 8: `World.vel_x`/`vel_z` and shells with a proximity fuse. Weapons that lead aim at where
  their target is for the first tick.
- before 7: `Battle.wrecks`. Those in the air come down on nobody.
- before 6: the map's layers (`LAYER_WATER`, `LAYER_DECKS`). Theirs are dry, without bridges or tunnels.
- before 5: `World.speed`, what slides and how hard shots shove. Units with an `acceleration` set
  off anew, and shells in the air shove nobody.
- before 4: `Battle.game`, which starts empty.
- before 3: the flow fields, closed ground under structures, and two `Config` fields, which get
  their defaults. Units may take other routes than in the saved battle.

### TICK_PROFILE_U32S

```blood
pub const TICK_PROFILE_U32S: u64 = 8
```

Number of `u32` counters written by host tick-profile exports.

### TOUCHING

```blood
const TOUCHING: f32 = 0.0001
```

Centres this close count as one spot.

### UNREACHABLE

```blood
pub const UNREACHABLE: u32 = std.u32.MAX
```

Cost of a cell no route reaches.

### VISION_INTERVAL

```blood
pub const VISION_INTERVAL: u64 = 4
```

Ticks between Fog of War refreshes.

### VIS_EXPLORED

```blood
pub const VIS_EXPLORED: u8 = 1u8
```

### VIS_UNEXPLORED

```blood
pub const VIS_UNEXPLORED: u8 = 0u8
```

### VIS_VISIBLE

```blood
pub const VIS_VISIBLE: u8 = 2u8
```

### WADE_SKID

```blood
const WADE_SKID: f32 = 0.5
```

Deepest water a wreck slides through, in metres.

### WATCH_THRESHOLD

```blood
pub const WATCH_THRESHOLD: u64 = 256
```

Live units from which a unit that is not in a fight looks for targets only on its own turn,
one tick in `WATCH_TURNS`. Below it every unit looks as soon as its weapon is ready.

### WAVE_READY

```blood
const WAVE_READY: u32 = 1
```

### WAVE_SPENT

```blood
const WAVE_SPENT: u32 = 2
```

### WRECK_STOPS

```blood
const WRECK_STOPS: f32 = 1.0
```

A wreck slower than this hurts nobody any more.

### XP_HIT

```blood
pub const XP_HIT: u32 = 10
```

Experience a unit earns for each hit on a hostile, and on top of that for the kill.

### XP_KILL

```blood
pub const XP_KILL: u32 = 50
```
