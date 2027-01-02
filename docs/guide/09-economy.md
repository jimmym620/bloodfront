# 9. Buildings and economy

At the end each side has ore, a barracks that trains riflemen, and the hill pays ore to its owner.

The economy is `bfsim.RtsState`, in `b.rts`: resources, structure types with what they train, tech,
capture points and resource nodes. All of it is data.

`economy.blood`:

```blood file=economy.blood
namespace hill_war

pub const ORE: u32 = 0
pub const BARRACKS: bfsim.StructureDefId = bfsim.StructureDefId { index: 0 }

pub fn economy() -> bfsim.RtsState {
    let r = bfsim.RtsState.new(2)
    // Starting amount, and the most a side can store.
    let _ = r.add_resource("ore", 300.0, 2000.0)
    let _ = r.add_structure_def(bfsim.StructureDef {
        name: "Barracks", max_health: 1200.0, build_ticks: 300, radius: 4.0, supply_grant: 20
        costs: [bfsim.ResourceCost { resource: ORE, amount: 200.0 }], prereq_tech: .None
        recipes: [
            bfsim.TrainRecipe {
                archetype: RIFLEMAN, train_ticks: 120, supply_cost: 1, prereq_tech: .None
                costs: [bfsim.ResourceCost { resource: ORE, amount: 60.0 }]
            }
        ]
    })
    // Whoever stands on the hill alone for five seconds owns it, and it pays them.
    let _ = r.add_capture_point(bfsim.CapturePoint {
        pos: hill(), radius: 14.0, owner: .None, progress: 0.0, capturing_faction: .None
        capture_rate_per_sec: 0.2, resource: ORE, income_per_sec: 8.0, vp_per_sec: 1.0
    })
    r
}

/// The computer spends: a rifleman at every barracks of `faction` that has nothing to do.
pub fn train_army(mut b: bfground.Battle, faction: u32) {
    for s in 0..b.rts.structures.len() {
        if b.rts.structures[s].faction != faction || b.rts.structures[s].queue.len() > 0 { continue }
        if b.can_train(faction, s.to_u32(), 0) {
            let _ = b.apply(.QueueTrain { faction, structure: s.to_u32(), recipe: 0 })
        }
    }
}
```

`rules.blood` calls it:

```blood file=rules.blood
namespace hill_war

/// The one command of this game: switch the computer on or off for the sender's army.
pub const TOGGLE_AUTO: u32 = 1

/// Where `b.game` keeps what: which factions give their own orders (a bit each), then each score.
pub const WORD_MANUAL: u64 = 0
pub const WORD_SCORE: u64 = 1

/// How close to the middle of the hill a unit must be to hold it, in metres.
const HILL_RADIUS: f32 = 14.0

/// A new battle, and a save from before a word was added, has fewer words than the rules use.
priv fn words(mut b: bfground.Battle) {
    while b.game.len() < 3 { b.game.push(0) }
}

/// Live units of `faction` on the hill.
pub fn on_hill(b: bfground.Battle, faction: u32) -> u64 {
    let n: u64 = 0
    for i in 0..b.world.capacity() {
        if b.world.is_live_at(i) && b.world.faction[i] == faction && b.world.ground_position(i).dist(hill()) <= HILL_RADIUS {
            n += 1
        }
    }
    n
}

pub fn score(b: bfground.Battle, faction: u32) -> u64 {
    let at = WORD_SCORE + faction.to_u64()
    if at < b.game.len() { b.game[at] } else { 0 }
}

priv fn on_command(mut b: bfground.Battle, call: bfsim.GameCommand) -> bool {
    if call.kind != TOGGLE_AUTO || call.faction >= 2 { return false }
    words(mut b)
    b.game[WORD_MANUAL] = b.game[WORD_MANUAL] ^ (1u64 << call.faction.to_u64())
    true
}

priv fn on_tick(mut b: bfground.Battle) {
    words(mut b)
    // Once a second, a side that has the hill to itself scores a point.
    if b.world.tick % 30 == 0 {
        let amber = on_hill(b, AMBER.index)
        let slate = on_hill(b, SLATE.index)
        if amber > 0 && slate == 0 { b.game[WORD_SCORE + AMBER.index.to_u64()] += 1 }
        if slate > 0 && amber == 0 { b.game[WORD_SCORE + SLATE.index.to_u64()] += 1 }
    }
    if b.world.tick % THINK_TICKS != 0 { return }
    for faction in 0u32..2 {
        if b.game[WORD_MANUAL] & (1u64 << faction.to_u64()) == 0 {
            command_army(mut b, faction)
            train_army(mut b, faction)
        }
    }
}

pub fn rules() -> bfground.GameRules { bfground.GameRules { on_command, on_tick } }
```

`scenario.blood` sets the economy and gives each side a finished barracks:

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
    // A base that is there from the start costs nothing and needs no building time.
    let _ = b.rts.place_structure(faction.index, BARRACKS, v2(side * 56.0, -20.0), true)
}

pub fn build(seed: u64) -> bfground.Battle {
    let b = bfground.Battle.new(registry(), terrain(), theater(), seed, DT, bfground.Config.default())
    b.rts = economy()
    army(mut b, AMBER, -1.0)
    army(mut b, SLATE, 1.0)
    // Units that are already there count against the supply limit too.
    b.sync_supply_used(1)
    b
}
```

`economy_tests.blood`:

```blood file=economy_tests.blood
namespace hill_war

test "the barracks trains riflemen" {
    let b = build(1)
    let start = b.alive(AMBER.index)
    b.run(200, rules())
    assert b.alive(AMBER.index) == start + 1
    assert b.rts.balance(AMBER.index, ORE) < 300.0
}
```

```sh run
bun run check
bun run test
bun run bloodfront sim . --ticks 1200
```

The HUD shows the resources, the barracks and its training queue by itself. A player builds with
`PlaceStructure` and trains with `QueueTrain`, which the HUD already sends. A building being built
takes `build_ticks`, and the engine refuses one that does not fit.

Next: [10. Water and bridges](10-water.md)
