# 8. Rules and commands of your own

At the end holding the hill scores points, the player can switch the computer off for their own army,
and the page shows the score.

The engine has no rules of play. It carries your commands and runs your code inside the tick.

- `on_tick` runs at the start of every tick.
- `on_command` receives a `GameCommand`: a `kind` you choose, the sender's faction, an optional unit,
  a number `arg` and a point. Return false to refuse it.
- `b.game` is a list of numbers of your own. The engine saves it and includes it in the state hash.
  Keep everything your rules remember there. Anything kept elsewhere breaks saves and multiplayer.
- Use `b.apply` to give orders, and only `b.world.rng` for random numbers.

`rules.blood`:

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
        if b.game[WORD_MANUAL] & (1u64 << faction.to_u64()) == 0 { command_army(mut b, faction) }
    }
}

pub fn rules() -> bfground.GameRules { bfground.GameRules { on_command, on_tick } }
```

The armies should now fight for the hill, not only for each other. `commander.blood`:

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

/// Sends every idle unit of `faction` to the hill, and from there at the nearest enemy.
pub fn command_army(mut b: bfground.Battle, faction: u32) {
    for i in 0..b.world.capacity() {
        if !b.world.is_live_at(i) || b.world.faction[i] != faction || b.world.order[i] != bfsim.Order.Idle { continue }
        let at = b.world.ground_position(i)
        let to = if at.dist(hill()) > 12.0 {
            // Spread around the top instead of all on one spot.
            hill().add(bfground.formation_offset((i % 16).to_u32(), 16, 4.0))
        } else {
            nearest_enemy(b, faction, at) ?? continue
        }
        let _ = b.apply(.AttackMove { unit: b.world.id_at(i), to })
    }
}
```

## An export of your own

The page can read the score directly from `b.game` (the HUD snapshot carries it as `gameWords`). For
anything you must work out, export a function. Its first parameter is the battle's handle, which the
engine passes for you. `hill.blood`:

```blood file=hill.blood
namespace hill_war

// What the page asks about the hill.

@export("bf_hill_json")
pub fn bf_hill_json(handle: u64, mut out: [u8]) -> u32 {
    std.hot.try_with_box<bfweb.HostSession, u32>(handle) { s =>
        let amber = on_hill(s.battle, AMBER.index)
        let slate = on_hill(s.battle, SLATE.index)
        let amber_score = score(s.battle, AMBER.index)
        let slate_score = score(s.battle, SLATE.index)
        let text = "{\"amber\":$amber,\"slate\":$slate,\"amberScore\":$amber_score,\"slateScore\":$slate_score}"
        let bytes = std.bytes.of_str(text)
        if out.len() >= bytes.len() {
            for i in 0..bytes.len() { out[i] = bytes[i] }
        }
        bytes.len().to_u32()
    } ?? 0
}
```

The export returns the length of the whole text and writes it only when `out` is long enough. Names
must start with `bf_`, as `package.blood` admits only those.

`src/hill.ts`:

```ts file=src/hill.ts
import type { Game } from 'bloodfront';

/** `TOGGLE_AUTO` in `rules.blood`. */
const TOGGLE_AUTO = 1;

interface Hill {
  amber: number;
  slate: number;
  amberScore: number;
  slateScore: number;
}

export function showHill(game: Game, element: HTMLElement): void {
  game.on({
    // About 15 times a second.
    onHud: () => {
      void game.sim.queryExportJson('bf_hill_json').then((answer) => {
        const hill = answer as Hill | null;
        if (hill) element.textContent = `Amber ${hill.amberScore} (${hill.amber} on the hill)  Slate ${hill.slateScore} (${hill.slate})`;
      });
    },
    onKeyDown: (event) => {
      if (event.code !== 'KeyT' || event.repeat) return false;
      // `dispatch` goes through the command log offline, and through the other players in a match.
      game.dispatch({ kind: 'Game', code: TOGGLE_AUTO });
      game.toast('Computer command for your army switched');
      return true;
    },
  });
}
```

`index.html` gets a line for the score:

```html file=index.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Hill War</title>
    <link rel="icon" href="data:," />
    <style>
      #status, #score { position: fixed; left: 50%; transform: translateX(-50%); z-index: 10;
                        font: 14px system-ui; color: white; text-shadow: 0 1px 2px black; pointer-events: none; }
      #score { top: 8px; }
      #status { top: 30px; }
    </style>
  </head>
  <body>
    <canvas id="viewport"></canvas>
    <div id="score"></div>
    <div id="status"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

`src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';
import { showHill } from './hill';
import { dressUp, effects } from './look';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const status = document.querySelector<HTMLElement>('#status')!;

try {
  const game = await createGame({
    canvas,
    effects,
    hooks: {
      onError: (title, message) => alert(`${title}: ${message}`),
      onToast: (message) => {
        status.textContent = message;
      },
      onSelectionChanged: (ids) => {
        status.textContent = ids.length === 0 ? '' : `${ids.length} selected`;
      },
    },
  });
  attachTacticalHud(game);
  showHill(game, document.querySelector<HTMLElement>('#score')!);
  await dressUp(game);

  game.on({
    onKeyDown: (event) => {
      if (event.code !== 'KeyC' || event.repeat) return false;
      game.camera.focusWorld(0, game.sampleHeight(0, 0), 0, 60);
      game.toast('The hill');
      return true;
    },
  });
} catch (err) {
  if (!(err instanceof GameStartError)) throw err;
  document.body.textContent =
    err.stage === 'gpu'
      ? `This game needs WebGPU: ${err.message}`
      : `The simulation did not load (run \`bun run dev\`): ${err.message}`;
}
```

A test that the rules do what they say. `rules_tests.blood`:

```blood file=rules_tests.blood
namespace hill_war

test "a side alone on the hill scores" {
    let b = bfground.Battle.new(registry(), terrain(), theater(), 1, DT, bfground.Config.default())
    let _ = b.spawn(RIFLEMAN, AMBER, hill(), 0.0, bfsim.NO_SQUAD)
    b.run(91, rules())
    assert score(b, AMBER.index) >= 3 && score(b, SLATE.index) == 0
}

test "the player can take over their army" {
    let b = build(1)
    b.command(0, .Game { call: bfsim.GameCommand { faction: AMBER.index, kind: TOGGLE_AUTO, unit: bfcore.EntityId.none(), arg: 0, at: hill() } })
    b.run(1, rules())
    assert b.game[WORD_MANUAL] == 1
}
```

```sh run
bun run check
bun run test
```

Next: [9. Buildings and economy](09-economy.md)
