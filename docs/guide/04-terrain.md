# 4. Terrain

At the end the field has a hill to hold, slow ground, cover and a wall.

The map is a grid of heights. Each point of it also has:

- **cost**: how expensive it is to move through. 1 is normal, 3 is rough going, 0 is closed.
- **cover**: how many percent of the damage a unit on foot shrugs off there.

Obstacles are solid boxes: they stop movement, sight and shells. Height blocks sight too, so a unit
behind a crest cannot be shot, and one that only shows its top over it is harder to hit.

`map.blood`:

```blood file=map.blood
namespace hill_war

// The battlefield: 64 x 64 samples, 2 m apart, centred on the origin.

pub const WIDTH: u64 = 64
pub const DEPTH: u64 = 64
pub const CELL: f32 = 2.0
pub const HALF: f32 = 63.0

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
            t.set_height(ix, iz, 8.0 * bump(from_hill, 30.0))
            // Rocks on the shoulders of the hill: cover for those who reach them.
            if from_hill > 10.0 && from_hill < 18.0 { t.set_cover(ix, iz, 50) }
            // Boggy ground to the south, three times slower.
            if at.y > 30.0 && at.x.abs() < 24.0 { t.set_cost(ix, iz, 3) }
        }
    }
    // Largest step in height between neighbouring points that units can cross.
    t.max_climb = 2.5
    // A wall north of the hill.
    t.add_obstacle(bfcore.Aabb { min: v3(-10.0, 0.0, -36.0), max: v3(10.0, 3.0, -33.0) })
    let _ = t.take_dirty()
    t
}
```

The last line tells the renderer that the map it starts with is not a change.

```sh run
bun run check
bun run bloodfront sim . --ticks 600
bun run bloodfront capture . --tick 60 --cam overview --out aov
```

`capture` draws the battle on the CPU into `aov/`: colour, unit ids, depth and line of sight. It is
useful to check a map without a browser. Terrain is also editable while the game runs; see the
`bfground.Terrain` [reference](../reference/blood/ground.md).

Next: [5. Factions and a battle that plays itself](05-armies.md)
