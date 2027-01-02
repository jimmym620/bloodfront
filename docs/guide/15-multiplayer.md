# 15. Multiplayer

At the end two browsers fight each other, one as Amber and one as Slate.

The engine uses lockstep: players exchange only their commands, and each runs the same simulation. A
relay orders the commands and compares state hashes, so a difference is noticed at once. That is why
rules give orders with `b.apply`, keep state in `b.game` and draw randomness from `world.rng`.

The page joins a match when `createGame` gets a relay and a room. Here both come from the address.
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

Start a relay and the page, then open `http://localhost:5173/?room=abc` in two windows:

```sh skip
bun node_modules/bloodfront/tools/net/lockstep-relay.ts --allow-origin http://localhost:5173
bun run dev
```

Each player starts with the computer commanding their army: press T to take over. In a match,
pausing and loading a save are refused, as only an agreed command may change a shared battle.

For players on other machines, give the relay `--host 0.0.0.0` and `--allow-origin` your page's
address. The relay has no accounts or passwords; anyone who can reach it and knows a room can join it.

Next: [16. Publishing](16-publishing.md)
