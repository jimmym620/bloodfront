# 10. Water and bridges

At the end a river runs between the western army and the hill, with one bridge across it.

`t.set_water(height)` fills everything below that height. Units on foot and vehicles wade up to 0.5 m
(`wade_depth`), ships need `draught` metres, and `.Amphibious` units swim. A `Deck` is a bridge above
the ground or a tunnel under it. Units find their own way over and through.

`map.blood`:

```blood file=map.blood
namespace hill_war

// The battlefield: 64 x 64 samples, 2 m apart, centred on the origin.

pub const WIDTH: u64 = 64
pub const DEPTH: u64 = 64
pub const CELL: f32 = 2.0
pub const HALF: f32 = 63.0

/// The river runs north to south, west of the hill.
pub const RIVER_X: f32 = -28.0

fn v2(x: f32, y: f32) -> bfcore.Vec2 { bfcore.Vec2 { x, y } }
fn v3(x: f32, y: f32, z: f32) -> bfcore.Vec3 { bfcore.Vec3 { x, y, z } }

/// The middle of the hill, which the armies fight over.
pub fn hill() -> bfcore.Vec2 { v2(0.0, 0.0) }

/// 1 in the middle, falling smoothly to 0 at `radius`.
priv fn bump(distance: f32, radius: f32) -> f32 {
    let q = distance / radius
    let t = std.f32.max(0.0, 1.0 - q * q)
    t * t
}

pub fn terrain() -> bfground.Terrain {
    let t = bfground.Terrain.flat(WIDTH, DEPTH, CELL, v2(0.0 - HALF, 0.0 - HALF), 0.0)
    for iz in 0..DEPTH {
        for ix in 0..WIDTH {
            let at = v2(t.world_x(ix), t.world_z(iz))
            let from_hill = at.dist(hill())
            // The river bed: 3 m deep, with sloping banks.
            let bed = 3.0 * bump((at.x - RIVER_X).abs(), 8.0)
            t.set_height(ix, iz, 8.0 * bump(from_hill, 18.0) - bed)
            if from_hill > 8.0 && from_hill < 14.0 { t.set_cover(ix, iz, 50) }
            if at.y > 30.0 && at.x.abs() < 16.0 { t.set_cost(ix, iz, 3) }
        }
    }
    t.max_climb = 2.5
    t.add_obstacle(bfcore.Aabb { min: v3(-10.0, 0.0, -36.0), max: v3(10.0, 3.0, -33.0) })
    t.set_water(.Some(-1.0))
    // From bank to bank, high enough to clear the water. Width, then health: shells can bring it down.
    let _ = t.add_deck(bfground.Deck.bridge(v3(RIVER_X - 9.0, 0.0, 0.0), v3(RIVER_X + 9.0, 0.0, 0.0), 7.0, 1500.0))
    let _ = t.take_dirty()
    t
}
```

Decks must be added before the `Battle` is made. An end within 1 m of the ground is a way on and off;
chain several decks for ramps and bends. A bridge that is shot down drops whoever is on it, and the
routes change at once.

```sh run
bun run check
bun run test
bun run bloodfront sim . --ticks 2400
bun run bloodfront verify . --ticks 600
```

The western army has to funnel over one bridge, which is a fine way to lose. The engine draws water
and bridges by itself. See `bfground.Deck` in the [reference](../reference/blood/ground.md), and
[section 14 of the sync guide](../sync-guide.md) for tunnels and your own bridge models.

Next: [11. Sound](11-sound.md)
