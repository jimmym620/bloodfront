# 13. Testing and balance

At the end you can check a build without opening it, and measure whether one unit is too strong.

The simulation is deterministic: the same seed and commands give the same battle, bit for bit. That
makes tests cheap.

- `sim` runs a battle and reports it. `--metrics json` prints it for a script, with a `problems` list
  that should be empty. `--seed` picks the battle.
- `verify` plays it twice, the second time from the recorded commands, and fails on any difference or
  broken invariant. It also runs your tests.
- `--set key=value` changes a number for one run, without editing or rebuilding.

```sh run
bun run bloodfront sim . --ticks 1200 --seed 7 --metrics json
bun run bloodfront sim . --ticks 1200 --set weapon.cannon.damage=50
bun run bloodfront sim . --ticks 1200 --set archetype.Crawler.max_health=300
```

A balance sweep is a test that runs many battles. Keep it off the map, so that only the units differ.
`balance_tests.blood`:

```blood file=balance_tests.blood
namespace hill_war

/// `n` of kind `a` against `m` of kind `c` on open ground. True when `a`'s side has more health left.
priv fn duel(seed: u64, a: bfsim.ArchetypeId, n: u64, c: bfsim.ArchetypeId, m: u64) -> bool {
    let field = bfground.Terrain.flat(WIDTH, DEPTH, CELL, v2(0.0 - HALF, 0.0 - HALF), 0.0)
    let b = bfground.Battle.new(registry(), field, theater(), seed, DT, bfground.Config.default())
    // Change sides each seed, so that the side of the field does not decide.
    let side: f32 = if seed % 2 == 0 { -1.0 } else { 1.0 }
    for k in 0..std.num.max(n, m) {
        let z = k.to_f32() * 3.0 - 30.0
        if k < n {
            let id = b.spawn(a, AMBER, v2(side * 25.0, z), 0.0, bfsim.NO_SQUAD)
            b.command(0, .AttackMove { unit: id, to: v2(0.0 - side * 25.0, z) })
        }
        if k < m {
            let id = b.spawn(c, SLATE, v2(0.0 - side * 25.0, z), 0.0, bfsim.NO_SQUAD)
            b.command(0, .AttackMove { unit: id, to: v2(side * 25.0, z) })
        }
    }
    b.run(1200)
    let left: [f32; 2] = [0.0, 0.0]
    for i in 0..b.world.capacity() {
        if b.world.is_live_at(i) { left[b.world.faction[i].to_u64()] += b.world.health[i] }
    }
    left[0] > left[1]
}

/// Wins out of twenty seeds.
priv fn wins(a: bfsim.ArchetypeId, n: u64, c: bfsim.ArchetypeId, m: u64) -> u64 {
    let won: u64 = 0
    for seed in 1u64..21 {
        if duel(seed, a, n, c, m) { won += 1 }
    }
    won
}

test "riflemen cannot hurt a crawler's armor" (seed: u64) {
    assert wins(CRAWLER, 1, RIFLEMAN, 8) >= 19
}
```

A test with a `(seed: u64)` parameter is compiled, which a battle needs. Tests with a `std.Tape`
parameter run in an interpreter and must stay tiny.

```sh run
bun run test
bun run bloodfront verify . --ticks 1200
```

Print the numbers you care about with `dbg(x)` and `blood test --show-output`. Change one value at a
time, and use many seeds: one battle says little.

Next: [14. Speed](14-speed.md)
