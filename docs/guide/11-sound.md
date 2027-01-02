# 11. Sound

At the end the game plays your own sounds, and a horn when a side takes the hill.

The engine makes its battle sounds and ambience itself, so a new game is not silent. You can replace
clips with files, load music, and play named clips. Browsers start audio only after the player clicks
or presses a key.

Put your files in `public/assets`. The code below still runs without them: a clip that cannot be loaded
becomes a short beep, and music that cannot be loaded is left out.

`src/sound.ts`:

```ts file=src/sound.ts
import type { Game } from 'bloodfront';

export function addSound(game: Game): void {
  const { audio } = game;
  let started = false;
  let amberLeads: boolean | null = null;

  // Loading needs the audio context, which only a click or a key may open.
  const start = (): void => {
    if (started) return;
    started = true;
    audio.unlock(game.sim);
    void audio.loadExternalClip('horn', '/assets/horn.ogg');
    void audio.loadAmbientMusic('/assets/music.ogg');
    // Volumes from 0 to 1.
    audio.setBusLevels({ ambient: 0.4 });
  };

  game.on({
    onPointerDown: () => {
      start();
    },
    onKeyDown: () => {
      start();
    },
    onHud: (snapshot) => {
      const words = snapshot?.gameWords;
      if (!words || words.length < 3) return;
      // `b.game` from the rules: the scores are words 1 and 2.
      const leads = words[1]! > words[2]!;
      if (amberLeads !== null && leads !== amberLeads) audio.playNamedClip('horn');
      amberLeads = leads;
    },
  });
}
```

Add it to `src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';
import { showHill } from './hill';
import { dressUp, effects } from './look';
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

M mutes. The [sound reference](../reference/typescript/audio.md) lists the rest.

Next: [12. Saving](12-saving.md)
