<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bfspace`

Fleet combat in space. Newer and less used than the ground battle. Source: [`engine/space`](../../../engine/space). [All packages](../README.md).

## Types

### BadSpaceReplay

```blood
pub struct BadSpaceReplay { pub at: u64 }
```

### HardpointDef

```blood
pub struct HardpointDef {
    pub kind: HardpointKind
    pub max_health: f32
    pub damage: f32
    pub range: f32
    pub cooldown_ticks: u32
    /// True if this weapon tracks small agile `FighterSquadron` targets without penalty.
    pub anti_fighter: bool
    /// Optional orbital support payload this hardpoint enables on the ground theater.
    pub support: Option<bforbital.SupportId>
    /// Optional fighter archetype spawned by a `HangarBay` hardpoint.
    pub launches: Option<ShipDefId>
}
```

### HardpointKind

```blood
pub enum HardpointKind {
    TurretBattery
    ShieldGenerator
    EngineBank
    HangarBay
    OrbitalWeapon
}
```

### HardpointState

```blood
pub struct HardpointState {
    pub health: f32
    pub cooldown: u32
    /// Remaining fighter squadron launches for `HangarBay` hardpoints (finite reserves).
    pub launches_left: u32
}
```

### ShieldArc

```blood
pub enum ShieldArc { Fore, Port, Starboard, Aft }
```

Four-arc directional shields around a ship's hull.

### ShieldProfile

```blood
pub struct ShieldProfile {
    pub fore: f32
    pub port: f32
    pub starboard: f32
    pub aft: f32
    /// Shield hitpoints regenerated per second per arc while a `ShieldGenerator` lives.
    pub regen_per_sec: f32
}
```

### Ship

```blood
pub struct Ship {
    pub id: bfcore.EntityId
    pub def: u32
    pub faction: u32
    pub pos: bfcore.Vec3
    pub yaw: f32
    pub hull: f32
    pub shield_fore: f32
    pub shield_port: f32
    pub shield_starboard: f32
    pub shield_aft: f32
    pub order: SpaceOrder
    pub hardpoints: Vec<HardpointState>
    /// Linked `OrbitalTheater` asset index, when synced with a ground battle.
    pub theater_asset: Option<u32>
    /// Originating strategic `Galaxy` fleet index (prevents duplicate ship returns).
    pub source_fleet: Option<u32>
}
```

### ShipClass

```blood
pub enum ShipClass { Capital, Escort, FighterSquadron, Station }
```

### ShipDef

```blood
pub struct ShipDef {
    pub class: ShipClass
    pub max_hull: f32
    pub shields: ShieldProfile
    pub speed: f32
    pub turn_rate: f32
    pub radius: f32
    /// Weight contributed to `OrbitalTheater` dominance while alive on station.
    pub orbital_strength: f32
    pub hardpoints: Vec<HardpointDef>
}
```

### ShipDefId

```blood
pub struct ShipDefId { pub index: u32 }
```

### SpaceBattle

```blood
pub struct SpaceBattle {
    pub registry: SpaceRegistry
    pub tick: u64
    pub dt: f32
    pub rng: bfcore.Rng
    pub slots: bfcore.Slots
    pub ships: Vec<Ship>
    pub stats: SpaceStats
    // and fields of its own
}
```

#### SpaceBattle.alive

```blood
pub fn bfspace.SpaceBattle.alive(b: SpaceBattle, faction: u32) -> u64
```

#### SpaceBattle.apply

```blood
pub fn bfspace.SpaceBattle.apply(mut b: SpaceBattle, cmd: SpaceCommand) -> bool
```

#### SpaceBattle.index_of

```blood
pub fn bfspace.SpaceBattle.index_of(b: SpaceBattle, id: bfcore.EntityId) -> Option<u64>
```

#### SpaceBattle.is_live_at

```blood
pub fn bfspace.SpaceBattle.is_live_at(b: SpaceBattle, idx: u64) -> bool
```

#### SpaceBattle.new

```blood
pub fn bfspace.SpaceBattle.new(move registry: SpaceRegistry, seed: u64, dt: f32) -> SpaceBattle
```

#### SpaceBattle.orbital_dominance

```blood
pub fn bfspace.SpaceBattle.orbital_dominance(b: SpaceBattle, faction: u32) -> f32
```

Orbital dominance share (0 to 1) of `faction` based on live ships' `orbital_strength`.

#### SpaceBattle.run

```blood
pub fn bfspace.SpaceBattle.run(mut b: SpaceBattle, ticks: u64)
```

#### SpaceBattle.set_source_fleet

```blood
pub fn bfspace.SpaceBattle.set_source_fleet(mut b: SpaceBattle, id: bfcore.EntityId, fleet_idx: u32)
```

Tags a spawned ship with its originating strategic `Galaxy` fleet index.

#### SpaceBattle.spawn

```blood
pub fn bfspace.SpaceBattle.spawn(
    mut b: SpaceBattle,
    def_id: ShipDefId,
    faction: bfsim.FactionId,
    pos: bfcore.Vec3,
    yaw: f32,
) -> bfcore.EntityId
```

#### SpaceBattle.state_hash

```blood
pub fn bfspace.SpaceBattle.state_hash(b: SpaceBattle) -> u64
```

Canonical deterministic state hash of the entire space battle.

#### SpaceBattle.step

```blood
pub fn bfspace.SpaceBattle.step(mut b: SpaceBattle)
```

Advances the space fleet battle by one fixed tick.

#### SpaceBattle.sync_with_theater

```blood
pub fn bfspace.SpaceBattle.sync_with_theater(
    mut b: SpaceBattle,
    mut theater: bforbital.OrbitalTheater,
    ground_tick: u64,
)
```

Bidirectional bridge between a live `SpaceBattle` and a ground battle's `bforbital.OrbitalTheater`:
1. Retires assets for any dead ship (keyed by generational `EntityId` so slot reuse never leaves ghosts).
2. Sums simultaneous space combat damage and ground-to-orbit AA damage as deltas onto both sides.
3. Registers any newly spawned orbital-capable ships as `OrbitalTheater` assets.

### SpaceCommand

```blood
pub enum SpaceCommand {
    Move { ship: bfcore.EntityId, to: bfcore.Vec3 }
    Attack { ship: bfcore.EntityId, target: bfcore.EntityId, focus_hardpoint: Option<u32> }
    Hold { ship: bfcore.EntityId }
}
```

### SpaceCommandLog

```blood
pub struct SpaceCommandLog {
    pub entries: Vec<StampedSpaceCommand>
    // and fields of its own
}
```

#### SpaceCommandLog.decode

```blood
pub fn bfspace.SpaceCommandLog.decode(bytes: [u8]) -> SpaceCommandLog fails { BadSpaceReplay }
```

#### SpaceCommandLog.encode

```blood
pub fn bfspace.SpaceCommandLog.encode(log: SpaceCommandLog) -> Vec<u8>
```

#### SpaceCommandLog.new

```blood
pub fn bfspace.SpaceCommandLog.new() -> SpaceCommandLog
```

#### SpaceCommandLog.next_due

```blood
pub fn bfspace.SpaceCommandLog.next_due(mut log: SpaceCommandLog, tick: u64) -> Option<SpaceCommand>
```

#### SpaceCommandLog.push

```blood
pub fn bfspace.SpaceCommandLog.push(mut log: SpaceCommandLog, tick: u64, command: SpaceCommand)
```

#### SpaceCommandLog.rewind

```blood
pub fn bfspace.SpaceCommandLog.rewind(mut log: SpaceCommandLog)
```

### SpaceOrder

```blood
pub enum SpaceOrder {
    Hold
    Move { to: bfcore.Vec3 }
    Attack { target: bfcore.EntityId, focus_hardpoint: Option<u32> }
}
```

### SpaceRegistry

```blood
pub struct SpaceRegistry {
    pub ships: Vec<ShipDef>
    pub ship_names: Vec<str>
    pub factions: Vec<bfsim.FactionDef>
    pub faction_names: Vec<str>
}
```

#### SpaceRegistry.add_faction

```blood
pub fn bfspace.SpaceRegistry.add_faction(
    mut r: SpaceRegistry,
    name: str,
    def: bfsim.FactionDef,
) -> bfsim.FactionId
```

#### SpaceRegistry.add_ship

```blood
pub fn bfspace.SpaceRegistry.add_ship(
    mut r: SpaceRegistry,
    name: str,
    move def: ShipDef,
) -> ShipDefId
```

#### SpaceRegistry.hostile

```blood
pub fn bfspace.SpaceRegistry.hostile(r: SpaceRegistry, a: u32, b: u32) -> bool
```

#### SpaceRegistry.new

```blood
pub fn bfspace.SpaceRegistry.new() -> SpaceRegistry
```

### SpaceStats

```blood
pub struct SpaceStats {
    pub shots: u64
    pub shield_absorbed: u64
    pub hardpoints_destroyed: u64
    pub ships_destroyed: u64
    pub squadrons_launched: u64
}
```

### StampedSpaceCommand

```blood
pub struct StampedSpaceCommand {
    pub tick: u64
    pub command: SpaceCommand
}
```

## Functions

### shield_arc_hit

```blood
pub fn bfspace.shield_arc_hit(ship_yaw: f32, travel: bfcore.Vec3) -> ShieldArc
```

Classifies which shield arc faces an incoming strike travelling along `travel`.

## Constants

### DEFAULT_HANGAR_RESERVES

```blood
pub const DEFAULT_HANGAR_RESERVES: u32 = 4
```

Default finite fighter squadron reserves per `HangarBay` hardpoint.

### MAX_ACTIVE_SQUADRONS_PER_FACTION

```blood
pub const MAX_ACTIVE_SQUADRONS_PER_FACTION: u64 = 8
```

Hard cap on simultaneous live `FighterSquadron` entities per faction.
