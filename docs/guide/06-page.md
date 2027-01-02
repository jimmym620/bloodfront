# 6. The page

At the end your page has a status line of its own, reacts to what happens in the battle, and jumps
to the hill with the C key.

`createGame` does the work: it starts WebGPU and the simulation, runs the frame loop and turns
clicks into orders. Your page listens through hooks and calls methods on the game it gets back.
`attachTacticalHud` adds the engine's HUD, which you may leave out. Everything here is in the
[page reference](../reference/typescript/game.md).

`index.html`:

```html file=index.html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Hill War</title>
    <link rel="icon" href="data:," />
    <style>
      #status { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); z-index: 10;
                font: 14px system-ui; color: white; text-shadow: 0 1px 2px black; pointer-events: none; }
    </style>
  </head>
  <body>
    <canvas id="viewport"></canvas>
    <div id="status"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

`src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const status = document.querySelector<HTMLElement>('#status')!;

try {
  const game = await createGame({
    canvas,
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

  // `on` adds more hooks later. A hook that returns true keeps the key from the engine.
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

The engine already binds the camera keys (WASD and Q/E), Space to pause, orders, control groups and more, and reads
controllers and touch. `new InputActionMap()` with `rebind` changes them; pass it as
`createGame({ inputMap })`.

Next: [7. Looks](07-looks.md)
