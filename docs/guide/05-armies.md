# 5. Factions and a battle that plays itself

At the end both sides have tanks and mortars, and each picks its own targets and fights it out.

Add a vehicle and a mortar. A vehicle turns along a curve, can reverse, and has thick armor in front.
A mortar fires `.Arcing`: its shells fly over the hill and blow craters.

`units.blood`:

```blood file=units.blood
namespace hill_war

// What exists in this game. The ids are the order things are registered in.

pub const AMBER: bfsim.FactionId = bfsim.FactionId { index: 0 }
pub const SLATE: bfsim.FactionId = bfsim.FactionId { index: 1 }

pub const RIFLEMAN: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 0 }
pub const CRAWLER: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 1 }
pub const MORTAR: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 2 }

pub fn registry() -> bfsim.Registry {
    let r = bfsim.Registry.new()

    let vest = r.add_armor("vest", bfsim.ArmorDef { front: 4.0, side: 3.0, rear: 3.0, top: 3.0 })
    let plate = r.add_armor("plate", bfsim.ArmorDef { front: 80.0, side: 45.0, rear: 20.0, top: 15.0 })

    let rifle = r.add_weapon("rifle", bfsim.WeaponDef {
        trajectory: .Direct, range: 40.0, min_range: 0.0, muzzle_speed: 280.0, cooldown_ticks: 20
        damage: 8.0, penetration: 5.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.02, orbit_damage: 0.0
    })
    let cannon = r.add_weapon("cannon", bfsim.WeaponDef {
        trajectory: .Direct, range: 60.0, min_range: 0.0, muzzle_speed: 220.0, cooldown_ticks: 75
        damage: 70.0, penetration: 95.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.012, orbit_damage: 0.0
    })
    // A lobbed shell takes a while: muzzle speed a little above sqrt(9.81 * range).
    let shell = r.add_weapon("mortar shell", bfsim.WeaponDef {
        trajectory: .Arcing, range: 70.0, min_range: 15.0, muzzle_speed: 32.0, cooldown_ticks: 120
        damage: 45.0, penetration: 30.0, blast_radius: 5.0, crater_radius: 3.0, crater_depth: 1.0
        dispersion: 0.03, orbit_damage: 0.0
    })

    let _ = r.add_archetype("Rifleman", bfsim.ArchetypeDef {
        locomotion: .Foot, max_health: 40.0, speed: 3.2, reverse_speed: 0.0, turn_rate: 6.0
        radius: 0.5, hull_height: 0.9, eye_height: 1.7, size: v3(0.8, 1.8, 0.8), sight_range: 55.0
        armor: vest, weapon: .Some(rifle)
    })
    let _ = r.add_archetype("Crawler", bfsim.ArchetypeDef {
        locomotion: .Vehicle, max_health: 200.0, speed: 5.0, reverse_speed: 2.5, turn_rate: 1.4
        radius: 1.8, hull_height: 1.0, eye_height: 2.3, size: v3(3.2, 2.3, 5.2), sight_range: 70.0
        armor: plate, weapon: .Some(cannon)
        // Optional physics. Left out, a unit starts and stops at once and drives uphill at full speed.
        acceleration: 2.5, mass: 30.0, slope_slowdown: 1.0
    })
    let _ = r.add_archetype("Mortar", bfsim.ArchetypeDef {
        locomotion: .Foot, max_health: 45.0, speed: 2.4, reverse_speed: 0.0, turn_rate: 4.0
        radius: 0.7, hull_height: 0.9, eye_height: 1.7, size: v3(1.2, 1.6, 1.2), sight_range: 45.0
        armor: vest, weapon: .Some(shell)
    })

    let _ = r.add_faction("amber", bfsim.FactionDef { alliance: 0 })
    let _ = r.add_faction("slate", bfsim.FactionDef { alliance: 1 })
    r
}
```

`looks.blood`:

```blood file=looks.blood
namespace hill_war

// How things look. Nothing here changes a battle.

pub fn visuals() -> bfrender.VisualRegistry {
    let vr = bfrender.VisualRegistry.new()
    let one = v3(1.0, 1.0, 1.0)
    vr.set_archetype(RIFLEMAN, bfrender.ArchetypeStyle { mesh: .SquadTrooper, scale_bias: one })
    vr.set_archetype(CRAWLER, bfrender.ArchetypeStyle { mesh: .TrackedArmor, scale_bias: one })
    vr.set_archetype(MORTAR, bfrender.ArchetypeStyle { mesh: .ArtilleryCarrier, scale_bias: v3(0.5, 0.6, 0.5) })
    vr.set_faction(AMBER, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.85, 0.55, 0.12)
        secondary: bfrender.Rgb.new(0.95, 0.70, 0.28)
        accent: bfrender.Rgb.new(1.0, 0.88, 0.55)
    })
    vr.set_faction(SLATE, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.30, 0.40, 0.55)
        secondary: bfrender.Rgb.new(0.45, 0.56, 0.72)
        accent: bfrender.Rgb.new(0.75, 0.85, 1.0)
    })
    vr
}
```

## Who gives the orders

A battle changes only through commands. A "computer player" is code that files them. Write your own:
every two seconds, send the units that have nothing to do at the nearest enemy.

`commander.blood`:

```blood file=commander.blood
namespace hill_war

/// Ticks between two looks at the army.
pub const THINK_TICKS: u64 = 60

/// The nearest enemy of `faction` to `from`, or `.None` when there is none left.
priv fn nearest_enemy(b: bfground.Battle, faction: u32, from: bfcore.Vec2) -> Option<bfcore.Vec2> {
    let found: Option<bfcore.Vec2> = .None
    let best: f32 = 1000000.0
    for j in 0..b.world.capacity() {
        if !b.world.is_live_at(j) || !b.registry.hostile(faction, b.world.faction[j]) { continue }
        let at = b.world.ground_position(j)
        if at.dist(from) < best {
            best = at.dist(from)
            found = .Some(at)
        }
    }
    found
}

/// Sends every idle unit of `faction` towards the nearest enemy.
pub fn command_army(mut b: bfground.Battle, faction: u32) {
    for i in 0..b.world.capacity() {
        if !b.world.is_live_at(i) || b.world.faction[i] != faction || b.world.order[i] != bfsim.Order.Idle { continue }
        if nearest_enemy(b, faction, b.world.ground_position(i)) is .Some(to) {
            let _ = b.apply(.AttackMove { unit: b.world.id_at(i), to })
        }
    }
}
```

The slot index `i` is not a unit's identity: slots are reused. `b.world.id_at(i)` is the id to keep
and to give orders to.

## Run it inside the tick

`GameRules` are functions the engine calls inside each tick, so a replay, a save and every player in
a multiplayer match see the same thing. Orders given from them use `b.apply`, not `b.command`: the
rules run again in a replay, so logged orders would be given twice.

`rules.blood`:

```blood file=rules.blood
namespace hill_war

priv fn no_commands(mut b: bfground.Battle, call: bfsim.GameCommand) -> bool { false }

priv fn on_tick(mut b: bfground.Battle) {
    if b.world.tick % THINK_TICKS != 0 { return }
    command_army(mut b, AMBER.index)
    command_army(mut b, SLATE.index)
}

pub fn rules() -> bfground.GameRules { bfground.GameRules { on_command: no_commands, on_tick } }
```

Whatever steps the battle must get the same rules. `bloodfront exports`, which `bun run check` runs,
sees your `fn rules()` and passes it to the browser's step functions.

`scenario.blood`:

```blood file=scenario.blood
namespace hill_war

pub const NAME: str = "hill_war"
pub const DT: f32 = 1.0 / 30.0

/// Off-map support (strikes and drop pods). This game has none.
pub fn theater() -> bforbital.OrbitalTheater { bforbital.OrbitalTheater.new() }

pub fn ability_metas() -> Vec<bfui.AbilityMeta> { [] }

/// `count` units of one kind in a line across the field, starting at `x`.
priv fn line(mut b: bfground.Battle, kind: bfsim.ArchetypeId, faction: bfsim.FactionId, x: f32, count: u64, spacing: f32) {
    // Face the other side.
    let yaw = if x < 0.0 { std.f32.PI * 0.5 } else { 0.0 - std.f32.PI * 0.5 }
    for k in 0..count {
        let z = (k.to_f32() - (count - 1).to_f32() * 0.5) * spacing
        let _ = b.spawn(kind, faction, v2(x, z), yaw, bfsim.NO_SQUAD)
    }
}

/// One army: riflemen in front, crawlers behind, mortars at the back. `side` is -1 west, 1 east.
priv fn army(mut b: bfground.Battle, faction: bfsim.FactionId, side: f32) {
    line(mut b, RIFLEMAN, faction, side * 36.0, 12, 3.0)
    line(mut b, CRAWLER, faction, side * 44.0, 3, 14.0)
    line(mut b, MORTAR, faction, side * 52.0, 2, 20.0)
}

pub fn build(seed: u64) -> bfground.Battle {
    let b = bfground.Battle.new(registry(), terrain(), theater(), seed, DT, bfground.Config.default())
    army(mut b, AMBER, -1.0)
    army(mut b, SLATE, 1.0)
    b
}
```

```sh run
bun run check
bun run test
bun run bloodfront sim . --ticks 3600
```

Two minutes of battle run in a second or so. Fog of War is one switch: set `fog_of_war` in the
`bfground.Config` you give `Battle.new`.

Next: [6. The page](06-page.md)
