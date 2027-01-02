<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfgalaxy`

A strategic map with fleets, diplomacy and research. Newer and less used than the ground battle. Source: [`engine/galaxy`](../../../engine/galaxy). [All packages](../README.md).

## Types

### BadStrategicReplay

```blood
pub struct BadStrategicReplay { pub at: u64 }
```

### BuildKind

```blood
pub enum BuildKind {
    Ship { ship_def: u32 }
    GroundUnit { archetype: u32 }
    OrbitalStation { ship_def: u32 }
}
```

### BuildOrder

```blood
pub struct BuildOrder {
    pub kind: BuildKind
    pub remaining_ticks: u32
}
```

### BuildSpec

```blood
pub struct BuildSpec {
    pub kind: BuildKind
    pub cost_credits: f32
    pub cost_alloys: f32
    pub build_ticks: u32
}
```

### DiplomacyMatrix

```blood
pub struct DiplomacyMatrix {
    pub factions: u64
    /// Row-major `factions * factions` symmetric relation table.
    pub table: Vec<Treaty>
}
```

#### DiplomacyMatrix.at_war

```blood
pub fn bfgalaxy.DiplomacyMatrix.at_war(d: DiplomacyMatrix, a: u32, b: u32) -> bool
```

#### DiplomacyMatrix.new

```blood
pub fn bfgalaxy.DiplomacyMatrix.new(galaxy: Galaxy) -> DiplomacyMatrix
```

#### DiplomacyMatrix.relation

```blood
pub fn bfgalaxy.DiplomacyMatrix.relation(d: DiplomacyMatrix, a: u32, b: u32) -> Relation
```

#### DiplomacyMatrix.set_relation

```blood
pub fn bfgalaxy.DiplomacyMatrix.set_relation(
    mut d: DiplomacyMatrix,
    a: u32,
    b: u32,
    relation: Relation,
    duration_ticks: u64,
    tick: u64,
) -> bool
```

Sets a symmetric treaty between factions `a` and `b`. Respects active `Truce` expiry
when trying to declare `War` early.

#### DiplomacyMatrix.step

```blood
pub fn bfgalaxy.DiplomacyMatrix.step(mut d: DiplomacyMatrix, tick: u64)
```

Expires elapsed `Truce` treaties back to `Neutral`.

### EmpireResearch

```blood
pub struct EmpireResearch {
    pub defs: Vec<EmpireTechDef>
    pub completed: Vec<Vec<bool>>
    pub active: Vec<Option<u32>>
    pub remaining: Vec<u32>
}
```

#### EmpireResearch.add_tech

```blood
pub fn bfgalaxy.EmpireResearch.add_tech(mut r: EmpireResearch, move def: EmpireTechDef) -> u32
```

#### EmpireResearch.has_tech

```blood
pub fn bfgalaxy.EmpireResearch.has_tech(r: EmpireResearch, faction: u32, tech: u32) -> bool
```

#### EmpireResearch.new

```blood
pub fn bfgalaxy.EmpireResearch.new(factions: u64) -> EmpireResearch
```

#### EmpireResearch.start

```blood
pub fn bfgalaxy.EmpireResearch.start(
    mut r: EmpireResearch,
    mut g: Galaxy,
    faction: u32,
    tech: u32,
) -> bool
```

#### EmpireResearch.step

```blood
pub fn bfgalaxy.EmpireResearch.step(mut r: EmpireResearch)
```

#### EmpireResearch.upkeep_multiplier

```blood
pub fn bfgalaxy.EmpireResearch.upkeep_multiplier(r: EmpireResearch, faction: u32) -> f32
```

### EmpireTechDef

```blood
pub struct EmpireTechDef {
    pub name: str
    pub cost_credits: f32
    pub cost_alloys: f32
    pub research_ticks: u32
    pub prereq: Option<u32>
    pub economy_mult: f32
    pub upkeep_mult: f32
}
```

Empire-level 4X technology definition.

### Fleet

```blood
pub struct Fleet {
    pub faction: u32
    pub at_planet: u32
    pub dest_planet: Option<u32>
    pub travel_remaining: u32
    pub route: Vec<u32>
    pub ships: Vec<u32>
    pub ground_forces: Vec<u32>
    pub alive: bool
}
```

### FleetId

```blood
pub struct FleetId { pub index: u32 }
```

### Galaxy

```blood
pub struct Galaxy {
    pub tick: u64
    pub factions: Vec<bfsim.FactionDef>
    pub faction_names: Vec<str>
    pub treasuries: Vec<Treasury>
    pub planets: Vec<Planet>
    pub lanes: Vec<StarLane>
    pub fleets: Vec<Fleet>
    pub build_catalog: Vec<BuildSpec>
    pub triggers: Vec<TheaterTrigger>
}
```

#### Galaxy.add_faction

```blood
pub fn bfgalaxy.Galaxy.add_faction(
    mut g: Galaxy,
    name: str,
    alliance: u32,
    credits: f32,
    alloys: f32,
) -> bfsim.FactionId
```

#### Galaxy.add_lane

```blood
pub fn bfgalaxy.Galaxy.add_lane(mut g: Galaxy, a: PlanetId, b: PlanetId, travel_ticks: u32)
```

#### Galaxy.add_planet

```blood
pub fn bfgalaxy.Galaxy.add_planet(
    mut g: Galaxy,
    name: str,
    pos: bfcore.Vec2,
    owner: u32,
    income_credits: f32,
    income_alloys: f32,
    move garrison_units: Vec<u32>,
    defense_station: Option<u32>,
    ground_scenario: str,
) -> PlanetId
```

#### Galaxy.apply

```blood
pub fn bfgalaxy.Galaxy.apply(mut g: Galaxy, cmd: StrategicCommand) -> bool
```

Applies one strategic command (hyperlane fleet move, planetary production order, or invasion launch).

#### Galaxy.hostile

```blood
pub fn bfgalaxy.Galaxy.hostile(g: Galaxy, a: u32, b: u32) -> bool
```

#### Galaxy.new

```blood
pub fn bfgalaxy.Galaxy.new() -> Galaxy
```

#### Galaxy.register_build

```blood
pub fn bfgalaxy.Galaxy.register_build(mut g: Galaxy, spec: BuildSpec)
```

Registers an authoritative engine-side build cost and duration for `kind`.
When registered, `QueueBuild` always enforces this catalog price and build time.

#### Galaxy.resolve_ground_outcome

```blood
pub fn bfgalaxy.Galaxy.resolve_ground_outcome(
    mut g: Galaxy,
    planet: u32,
    winner_faction: u32,
    move surviving_units: Vec<u32>,
)
```

Commits planetary ownership and surviving garrison after a ground invasion concludes.
- On successful defense (`winner_faction == old_owner`), preserves `surviving_units` as the garrison.
- On capture (`winner_faction != old_owner`), transfers ownership and garrisons `surviving_units`.
- In both cases, consumes embarked `ground_forces` from hostile invading fleets at `planet`.

#### Galaxy.resolve_space_outcome

```blood
pub fn bfgalaxy.Galaxy.resolve_space_outcome(mut g: Galaxy, planet: u32, sb: bfspace.SpaceBattle)
```

Writes surviving orbital ships/station back from a concluded `SpaceBattle` onto `planet`.
Each surviving ship returns ONLY to its tagged `source_fleet` (zero ship duplication).

#### Galaxy.run

```blood
pub fn bfgalaxy.Galaxy.run(mut g: Galaxy, ticks: u64)
```

#### Galaxy.shortest_path

```blood
pub fn bfgalaxy.Galaxy.shortest_path(g: Galaxy, start: u32, goal: u32) -> Vec<u32>
```

Dijkstra shortest hyperlane path from `start` to `goal` (returns ordered destination hops,
excluding `start`), or empty `Vec` if unreachable or already there.

#### Galaxy.spawn_fleet

```blood
pub fn bfgalaxy.Galaxy.spawn_fleet(
    mut g: Galaxy,
    faction: u32,
    at_planet: PlanetId,
    move ships: Vec<u32>,
    move ground_forces: Vec<u32>,
) -> FleetId
```

#### Galaxy.spawn_space_battle

```blood
pub fn bfgalaxy.Galaxy.spawn_space_battle(
    g: Galaxy,
    planet: u32,
    move space_registry: bfspace.SpaceRegistry,
    seed: u64,
    dt: f32,
) -> bfspace.SpaceBattle
```

Spawns a live `bfspace.SpaceBattle` directly from all fleets and orbital defense station
currently at `planet`.

#### Galaxy.state_hash

```blood
pub fn bfgalaxy.Galaxy.state_hash(g: Galaxy) -> u64
```

Canonical deterministic state hash of the strategic galaxy map.

#### Galaxy.step

```blood
pub fn bfgalaxy.Galaxy.step(mut g: Galaxy)
```

Advances the strategic galaxy by one tick: income, build queues, hyperlane fleet transit,
and orbital collision detection emitting `TheaterTrigger.SpaceBattle`.

#### Galaxy.take_triggers

```blood
pub fn bfgalaxy.Galaxy.take_triggers(mut g: Galaxy) -> Vec<TheaterTrigger>
```

### GalaxyAi

```blood
pub struct GalaxyAi {
    pub faction: u32
    pub think_interval: u64
    pub last_think: u64
}
```

Built-in deterministic 4X strategic AI for a faction:
builds fleets from `build_catalog`, dispatches idle fleets toward hostile worlds, and
launches invasions once enemy orbits are clear.

#### GalaxyAi.new

```blood
pub fn bfgalaxy.GalaxyAi.new(faction: u32, think_interval: u64) -> GalaxyAi
```

#### GalaxyAi.think

```blood
pub fn bfgalaxy.GalaxyAi.think(mut ai: GalaxyAi, mut g: Galaxy, diplomacy: DiplomacyMatrix) -> u64
```

### Planet

```blood
pub struct Planet {
    pub name: str
    pub pos: bfcore.Vec2
    pub owner: u32
    pub income_credits: f32
    pub income_alloys: f32
    pub garrison_units: Vec<u32>
    pub defense_station: Option<u32>
    pub ground_scenario: str
    pub build_queue: Vec<BuildOrder>
}
```

### PlanetId

```blood
pub struct PlanetId { pub index: u32 }
```

### Relation

```blood
pub enum Relation {
    War
    Neutral
    Truce
    Allied
}
```

### StampedStrategicCommand

```blood
pub struct StampedStrategicCommand {
    pub tick: u64
    pub command: StrategicCommand
}
```

### StarLane

```blood
pub struct StarLane {
    pub a: u32
    pub b: u32
    pub travel_ticks: u32
}
```

### StrategicCommand

```blood
pub enum StrategicCommand {
    MoveFleet { faction: u32, fleet: u32, to_planet: u32 }
    QueueBuild { faction: u32, planet: u32, kind: BuildKind, cost_credits: f32, cost_alloys: f32, build_ticks: u32 }
    LaunchInvasion { faction: u32, fleet: u32, planet: u32 }
}
```

### StrategicCommandLog

```blood
pub struct StrategicCommandLog {
    pub entries: Vec<StampedStrategicCommand>
    // and fields of its own
}
```

#### StrategicCommandLog.decode

```blood
pub fn bfgalaxy.StrategicCommandLog.decode(
    bytes: [u8],
) -> StrategicCommandLog fails { BadStrategicReplay }
```

#### StrategicCommandLog.encode

```blood
pub fn bfgalaxy.StrategicCommandLog.encode(log: StrategicCommandLog) -> Vec<u8>
```

#### StrategicCommandLog.new

```blood
pub fn bfgalaxy.StrategicCommandLog.new() -> StrategicCommandLog
```

#### StrategicCommandLog.next_due

```blood
pub fn bfgalaxy.StrategicCommandLog.next_due(
    mut log: StrategicCommandLog,
    tick: u64,
) -> Option<StrategicCommand>
```

#### StrategicCommandLog.push

```blood
pub fn bfgalaxy.StrategicCommandLog.push(
    mut log: StrategicCommandLog,
    tick: u64,
    command: StrategicCommand,
)
```

### TheaterTrigger

```blood
pub enum TheaterTrigger {
    SpaceBattle { planet: u32, attacker_faction: u32, defender_faction: u32 }
    PlanetaryInvasion { planet: u32, attacker_faction: u32, defender_faction: u32 }
}
```

Multi-theater escalation events emitted by `Galaxy.step()`.

### Treasury

```blood
pub struct Treasury {
    pub credits: f32
    pub alloys: f32
}
```

### Treaty

```blood
pub struct Treaty {
    pub relation: Relation
    pub expires_tick: u64
}
```

## Functions

### apply_upkeep

```blood
pub fn bfgalaxy.apply_upkeep(
    mut g: Galaxy,
    research: EmpireResearch,
    ship_credits: f32,
    garrison_credits: f32,
)
```

Deducts per-ship & per-garrison upkeep from each faction's treasury (clamped at 0).
