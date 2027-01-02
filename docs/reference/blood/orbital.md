<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# `bforbital`

Off-map support: strikes and drop pods. Source: [`engine/orbital`](../../../engine/orbital). [All packages](../README.md).

## Types

### Asset

```blood
pub struct Asset {
    pub faction: u32
    pub max_health: f32
    pub health: f32
    /// Weight of this asset in the dominance share.
    pub strength: f32
    /// Health fraction at or below which the asset breaks orbit.
    pub withdraw_at: f32
    /// Ticks a withdrawn asset stays away.
    pub withdraw_ticks: u32
    /// While `tick < away_until` the asset is off station: no dominance, no calls, no target.
    pub away_until: u64
    pub slots: Vec<Slot>
}
```

Something in orbit: it carries support slots, counts toward its faction's dominance and
can be damaged from the ground.

### OrbitalTheater

```blood
pub struct OrbitalTheater {
    pub supports: Vec<SupportDef>
    pub assets: Vec<Asset>
    // and fields of its own
}
```

#### OrbitalTheater.add_asset

```blood
pub fn bforbital.OrbitalTheater.add_asset(
    mut t: OrbitalTheater,
    faction: u32,
    max_health: f32,
    strength: f32,
    slots: Vec<SupportId>,
) -> u32
```

Puts an asset on station at full health. Returns its index, the `asset` of a support call.

#### OrbitalTheater.add_support

```blood
pub fn bforbital.OrbitalTheater.add_support(mut t: OrbitalTheater, def: SupportDef) -> SupportId
```

#### OrbitalTheater.can_request

```blood
pub fn bforbital.OrbitalTheater.can_request(
    t: OrbitalTheater,
    faction: u32,
    asset: u32,
    slot: u32,
    at: bfcore.Vec2,
    tick: u64,
) -> Option<Refusal>
```

Checks whether a support call would be accepted right now, without mutating state.

#### OrbitalTheater.decode_state

```blood
pub fn bforbital.OrbitalTheater.decode_state(mut t: OrbitalTheater, bytes: [u8]) -> bool
```

Restores what `encode_state` wrote into a theater with the same assets and slots. Returns
false and changes nothing when the bytes are damaged or do not fit.

#### OrbitalTheater.dominance

```blood
pub fn bforbital.OrbitalTheater.dominance(t: OrbitalTheater, faction: u32, tick: u64) -> f32
```

The faction's share (0 to 1) of all strength on station. 0 when the orbit is empty.

#### OrbitalTheater.encode_state

```blood
pub fn bforbital.OrbitalTheater.encode_state(t: OrbitalTheater) -> Vec<u8>
```

Canonical bytes of everything that changes during a battle: asset health, time off station,
slot cooldowns and payloads on their way. Assets and supports themselves are not included:
decode into a theater set up the same way.

#### OrbitalTheater.first_target

```blood
pub fn bforbital.OrbitalTheater.first_target(
    t: OrbitalTheater,
    tick: u64,
    hostile_to: u32 -> bool,
) -> Option<u32>
```

First asset on station that `hostile_to(asset_faction)` accepts: what ground fire aims at.

#### OrbitalTheater.hash

```blood
pub fn bforbital.OrbitalTheater.hash(t: OrbitalTheater, seed: u64) -> u64
```

Folds everything that can change during a battle into `seed`.

#### OrbitalTheater.new

```blood
pub fn bforbital.OrbitalTheater.new() -> OrbitalTheater
```

#### OrbitalTheater.on_station

```blood
pub fn bforbital.OrbitalTheater.on_station(t: OrbitalTheater, asset: u32, tick: u64) -> bool
```

True while the asset is alive and not driven off.

#### OrbitalTheater.pending_count

```blood
pub fn bforbital.OrbitalTheater.pending_count(t: OrbitalTheater) -> u64
```

#### OrbitalTheater.request

```blood
pub fn bforbital.OrbitalTheater.request(
    mut t: OrbitalTheater,
    faction: u32,
    asset: u32,
    slot: u32,
    at: bfcore.Vec2,
    tick: u64,
) -> Option<Refusal>
```

Accepts or refuses a support call. An accepted call starts the slot's cooldown and
releases its payload `delay_ticks` later, even if the asset is lost in between.

#### OrbitalTheater.return_fire

```blood
pub fn bforbital.OrbitalTheater.return_fire(
    mut t: OrbitalTheater,
    asset: u32,
    damage: f32,
    tick: u64,
) -> ReturnFire
```

Ground-to-orbit fire against one asset.

#### OrbitalTheater.set_withdrawal

```blood
pub fn bforbital.OrbitalTheater.set_withdrawal(
    mut t: OrbitalTheater,
    asset: u32,
    fraction: f32,
    ticks: u32,
)
```

Makes the asset break orbit for `ticks` whenever its health falls to `fraction` or less.

#### OrbitalTheater.step

```blood
pub fn bforbital.OrbitalTheater.step(mut t: OrbitalTheater, tick: u64, mut out: Vec<Release>)
```

Moves every payload due at `tick` into `out`, in the order the calls were accepted.

### Payload

```blood
pub enum Payload {
    /// A projectile released straight down from `altitude` metres above the target point.
    Strike {
        damage: f32
        penetration: f32
        blast_radius: f32
        crater_radius: f32
        crater_depth: f32
        altitude: f32
        fall_speed: f32
    }
    /// A pod that falls from `altitude` and lands `count` units of ground archetype `archetype`.
    DropPod { archetype: u32, count: u32, altitude: f32, fall_speed: f32 }
}
```

What a support call delivers to the ground.

### Refusal

```blood
pub enum Refusal {
    /// No such asset or slot, or the asset belongs to another faction.
    Unknown
    /// The target point is not finite.
    BadTarget
    Destroyed
    /// The asset has been driven off station for now.
    Withdrawn
    Cooldown
    /// The faction holds too little of the orbit for this support.
    Contested
}
```

### Release

```blood
pub struct Release {
    pub faction: u32
    pub payload: Payload
    pub at: bfcore.Vec2
    pub knockback: f32 = 0.0
}
```

A payload arriving over the battlefield this tick.

### ReturnFire

```blood
pub enum ReturnFire {
    /// The asset was not on station, so nothing was hit.
    Missed
    Damaged
    /// The hit drove the asset off station.
    Withdrew
    Destroyed
}
```

### Slot

```blood
pub struct Slot {
    pub support: SupportId
    pub ready_tick: u64
}
```

One support the asset carries, and the first tick it may be called again.

### SupportDef

```blood
pub struct SupportDef {
    pub payload: Payload
    /// Ticks between a call being accepted and the payload being released.
    pub delay_ticks: u32
    /// Ticks after a call before the same slot accepts another.
    pub cooldown_ticks: u32
    /// Share of orbital dominance (0 to 1) the caller's faction must hold.
    pub min_dominance: f32
    /// How hard a strike shoves what its blast reaches, as `WeaponDef.knockback` does.
    pub knockback: f32 = 0.0
}
```

### SupportId

```blood
pub struct SupportId { pub index: u32 }
```

## Constants

### STATE_MAGIC

```blood
const STATE_MAGIC: u32 = 0x3242_524f
```

First bytes of `encode_state` output; bump it when the layout changes.

### STATE_MAGIC_1

```blood
const STATE_MAGIC_1: u32 = 0x3142_524f
```

Still read. These lack `Release.knockback`: payloads on their way shove nobody.
