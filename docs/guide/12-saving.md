# 12. Saving

At the end F5 saves the battle in the browser and F9 loads it.

A save is the whole battle as bytes: units, terrain, economy, your `b.game` words. `sim.saveSnapshot`
makes one and `sim.loadSnapshot` puts it back. The page decides where to keep it.

`src/save.ts`:

```ts file=src/save.ts
import { type Game, base64ToBytes, bytesToBase64 } from 'bloodfront';

const SLOT = 'hill-war-save';

async function save(game: Game): Promise<void> {
  const saved = await game.sim.saveSnapshot();
  if (!saved) return;
  localStorage.setItem(SLOT, bytesToBase64(saved.bytes));
  game.toast('Saved');
}

async function load(game: Game): Promise<void> {
  const text = localStorage.getItem(SLOT);
  if (!text) return;
  const world = await game.sim.loadSnapshot(base64ToBytes(text));
  game.toast(world ? 'Loaded' : 'That save does not fit this version of the game');
}

export function addSaving(game: Game): void {
  game.on({
    onKeyDown: (event) => {
      if (event.code !== 'F5' && event.code !== 'F9') return false;
      event.preventDefault();
      if (!event.repeat) void (event.code === 'F5' ? save(game) : load(game));
      return true;
    },
  });
}
```

`src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';
import { showHill } from './hill';
import { dressUp, effects } from './look';
import { addSaving } from './save';
import { addSound } from './sound';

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
  addSound(game);
  addSaving(game);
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

The same works in Blood, and a test can show that a loaded battle goes on exactly like the one that
was saved. The registry, the off-map support and the economy's definitions are not in the file: you
give them again. `save_tests.blood`:

```blood file=save_tests.blood
namespace hill_war

test "a loaded battle goes on like the saved one" {
    let b = build(1)
    b.run(300, rules())
    let bytes = b.save_snapshot()
    let r = bfground.Battle.load_snapshot_with_rts(bytes, registry(), theater(), economy())?
    b.run(60, rules())
    r.run(60, rules())
    assert r.state_hash() == b.state_hash()
}
```

```sh run
bun run check
bun run test
```

Old saves keep loading in newer engines. Your own `b.game` words are yours to keep compatible: add
new ones at the end, as `words` in `rules.blood` does.

Next: [13. Testing and balance](13-testing.md)
