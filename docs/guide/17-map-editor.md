# 17. The map editor

At the end F2 opens an editor on your running game, and you can keep the maps you make.

![The map editor on a river crossing, with a bridge selected](../media/map-editor.jpg)

`src/editor.ts`:

```ts file=src/editor.ts
import { type Game, attachEditor } from 'bloodfront';

export function addEditor(game: Game): void {
  const editor = attachEditor(game, {
    // What to keep over the map while you try it out. The editor covers the rest of the page.
    playHud: [...document.querySelectorAll<HTMLElement>('#rts-panel, .panel-minimap, #selection-card, #score')],
  });
  game.on({
    onKeyDown: (event) => {
      if (event.code !== 'F2' || event.repeat) return false;
      void editor.open();
      return true;
    },
  });
}
```

`src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';
import { addEditor } from './editor';
import { showHill } from './hill';
import { dressUp, effects } from './look';
import { addSaving } from './save';
import { addSound } from './sound';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const status = document.querySelector<HTMLElement>('#status')!;
// `?room=abc` joins room "abc"; `&relay=wss://...` names another relay.
const query = new URLSearchParams(location.search);
const room = query.get('room');
const relay = query.get('relay') ?? `ws://${location.hostname}:7447`;

try {
  const game = await createGame({
    canvas,
    effects,
    lockstep: room ? { url: relay, room } : undefined,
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
  addEditor(game);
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

```sh run
bun run check
```

The editor's code is downloaded when it is first opened, so players who never open it do not pay
for it.

## Using it

Start the game with `bun run dev` and press F2. The battle stops, and you edit it as it stands.

- **Select, Move, Rotate, Place** (Q, W, E, P) are for units, buildings, obstacles and models.
  Shift+click adds to the selection, and a drag over empty ground selects everything in a box.
- **Raise, Lower, Flatten, Smooth, Paint** (1 to 5) shape and paint the ground.
- **Water, Bridge, Tunnel, Sky** (6 to 9). Drag from one bank to the other to lay a bridge.
- **Passage** (0) brushes where units can go: normal, slow or blocked ground. Slow ground has a
  movement cost, and routes go round it when that is cheaper. Red and amber show both while the tool
  is active.
- **The camera:** drag with the right button to turn, hold Shift as well to pan, and use the wheel to
  zoom. **Reset view** shows the whole map.
- **Import** takes models (`.glb`) and textures. Drag a model onto the map to place it, or a texture to
  paint with it. They are saved inside the map.
- **Data** holds your units, weapons, armor, buildings, factions, resources and techs as tables. Mistakes
  are marked, and the map cannot be played until they are fixed.
- **Play** (F5) fights the battle in place. **Stop** (Shift+F5) puts everything back.

Ctrl+Z or Cmd+Z undoes. Work that is not saved is kept in the browser, and offered the next time you
open the editor.

## Keeping a map

**Save** writes one JSON file. Put it in `public/maps/` and give its text to `createGame`:

```ts skip
const map = await (await fetch('/maps/first.json')).text();
const game = await createGame({ canvas, map });
```

`game.loadMap(text)` changes the map later, and `game.saveMap(name)` gives the running battle as a map.

Two things to know:

- **The map brings its own data.** Its tables replace what `units.blood` registers. Your rules
  (`rules.blood`) still run, and find units and factions by the same ids as long as the tables keep
  their order.
- **Your code's own places stay in your code.** The capture point of Hill War is part of the map and can
  be moved, but the score of chapter 8 still counts around `hill()` in `map.blood`.

[Upgrading a game](../sync-guide.md) has the details, in its sections on maps and the editor. Back to
[the list of chapters](README.md).
