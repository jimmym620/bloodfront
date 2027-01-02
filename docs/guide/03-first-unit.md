# 3. Blood, and a first unit

At the end two squads of riflemen of your own design walk into each other and fight, headless and in
the browser.

## The Blood you need

Blood reads much like Rust. `blood guide` documents the language, and `blood guide std` the standard
library. For this guide you need:

- Every file starts with `namespace hill_war`. All files of the package see each other, so there are
  no imports. Engine packages are reached by name: `bfsim`, `bfground`, `bfcore`.
- `pub` makes something visible outside the package. `const` is a constant.
- `let x = 1` is a variable you can change. A `mut` parameter can be changed by the function.
- The last expression of a function is its result. No `return` needed.
- `.Vehicle` is short for `bfsim.Locomotion.Vehicle` where the type is already known.
- Fields in a struct literal are separated by commas or new lines.
- `test "name" (seed: u64) { assert ... }` is a test, run by `blood test`.

## Data, not code

The engine has no units of its own. You register armor, weapons, unit types and factions in a
`Registry`, and refer to them by the ids you get back. [The `bfsim` reference](../reference/blood/sim.md)
lists every field.

- **Armor** is a thickness for each side of the unit: front, side, rear and top.
- **Weapon** penetration is compared with the armor it hits, in the same unit of measure.
- **Distances** are metres, time is ticks. The simulation runs 30 ticks a second.

`units.blood`:

```blood file=units.blood
namespace hill_war

// What exists in this game. The ids are the order things are registered in.

pub const AMBER: bfsim.FactionId = bfsim.FactionId { index: 0 }
pub const SLATE: bfsim.FactionId = bfsim.FactionId { index: 1 }

pub const RIFLEMAN: bfsim.ArchetypeId = bfsim.ArchetypeId { index: 0 }

pub fn registry() -> bfsim.Registry {
    let r = bfsim.Registry.new()

    let vest = r.add_armor("vest", bfsim.ArmorDef { front: 4.0, side: 3.0, rear: 3.0, top: 3.0 })

    let rifle = r.add_weapon("rifle", bfsim.WeaponDef {
        trajectory: .Direct, range: 40.0, min_range: 0.0, muzzle_speed: 280.0, cooldown_ticks: 20
        damage: 8.0, penetration: 5.0, blast_radius: 0.0, crater_radius: 0.0, crater_depth: 0.0
        dispersion: 0.02, orbit_damage: 0.0
    })

    let _ = r.add_archetype("Rifleman", bfsim.ArchetypeDef {
        locomotion: .Foot, max_health: 40.0, speed: 3.2, reverse_speed: 0.0, turn_rate: 6.0
        radius: 0.5, hull_height: 0.9, eye_height: 1.7, size: v3(0.8, 1.8, 0.8), sight_range: 55.0
        armor: vest, weapon: .Some(rifle)
    })

    let _ = r.add_faction("amber", bfsim.FactionDef { alliance: 0 })
    let _ = r.add_faction("slate", bfsim.FactionDef { alliance: 1 })
    r
}
```

Factions with different `alliance` numbers shoot at each other.

The engine also draws nothing by itself that you did not ask for. `looks.blood` says which built-in
shape and colours each side uses:

```blood file=looks.blood
namespace hill_war

// How things look. Nothing here changes a battle.

pub fn visuals() -> bfrender.VisualRegistry {
    let vr = bfrender.VisualRegistry.new()
    vr.set_archetype(RIFLEMAN, bfrender.ArchetypeStyle { mesh: .SquadTrooper, scale_bias: v3(1.0, 1.0, 1.0) })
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

A flat field is enough for now. `map.blood`:

```blood file=map.blood
namespace hill_war

// The battlefield: 64 x 64 samples, 2 m apart, centred on the origin.

pub const WIDTH: u64 = 64
pub const DEPTH: u64 = 64
pub const CELL: f32 = 2.0
pub const HALF: f32 = 63.0

fn v2(x: f32, y: f32) -> bfcore.Vec2 { bfcore.Vec2 { x, y } }
fn v3(x: f32, y: f32, z: f32) -> bfcore.Vec3 { bfcore.Vec3 { x, y, z } }

pub fn terrain() -> bfground.Terrain {
    bfground.Terrain.flat(WIDTH, DEPTH, CELL, v2(0.0 - HALF, 0.0 - HALF), 0.0)
}
```

Positions are `Vec2` on the ground: `x` east, `y` of the vector is the map's `z`.

## The battle

`build` puts everything together and places the first units. `yaw` is the way a unit faces, in
radians: 0 is +z, and a quarter turn is +x. Orders are commands filed for a tick.

`scenario.blood`:

```blood file=scenario.blood
namespace hill_war

pub const NAME: str = "hill_war"
pub const DT: f32 = 1.0 / 30.0

/// Off-map support (strikes and drop pods). This game has none yet.
pub fn theater() -> bforbital.OrbitalTheater { bforbital.OrbitalTheater.new() }

pub fn ability_metas() -> Vec<bfui.AbilityMeta> { [] }

pub fn build(seed: u64) -> bfground.Battle {
    let b = bfground.Battle.new(registry(), terrain(), theater(), seed, DT, bfground.Config.default())
    let east = std.f32.PI * 0.5
    for k in 0..6 {
        let z = k.to_f32() * 3.0 - 7.5
        let amber = b.spawn(RIFLEMAN, AMBER, v2(-30.0, z), east, bfsim.NO_SQUAD)
        let slate = b.spawn(RIFLEMAN, SLATE, v2(30.0, z), 0.0 - east, bfsim.NO_SQUAD)
        b.command(0, .AttackMove { unit: amber, to: v2(0.0, z) })
        b.command(0, .AttackMove { unit: slate, to: v2(0.0, z) })
    }
    b
}
```

Rules of your own come in chapter 8. Until then `rules.blood` says there are none:

```blood file=rules.blood
namespace hill_war

pub fn rules() -> bfground.GameRules { bfground.GameRules.none() }
```

`web.blood` hands the battle to the browser, and says which side the player is:

```blood file=web.blood
namespace hill_war

// The WASM build. `abi_exports.blood`, written by `bloodfront exports`, forwards everything else
// to the engine.

@export("bf_create")
pub fn bf_create(seed: u64) -> u64 { bfweb.adopt_styled(build(seed), visuals(), ability_metas(), AMBER.index) }
```

The starter's tests asked for things this game does not have. Replace `game_tests.blood`:

```blood file=game_tests.blood
namespace hill_war

test "the battle is sound, repeatable and fought" {
    let v = bfqa.verify(NAME, 1, 600, 50, build, rules())
    assert v.ok && v.failures.len() == 0
    let b = build(1)
    b.run(600, rules())
    assert bfqa.metrics(NAME, 1, b).shots > 0
}
```

## Run it

```sh run
bun run check
bun run test
bun run bloodfront sim . --ticks 600
```

`sim` runs the battle without a window and prints what happened: who is left, shots, hits and kills.
Then `bun run dev` shows it.

Next: [4. Terrain](04-terrain.md)
