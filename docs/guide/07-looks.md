# 7. Looks

At the end the crawlers use a model file, the ground is painted, the sun is low, it rains a little
and the armies have names. Nothing in this chapter changes a battle.

## Models

The engine reads glTF (`.glb`). `import-glb` turns one model into three levels of detail and a
manifest. Without a model of your own, let the engine's rigging tool make a blocky tank:

```sh run
bun run bloodfront rig --generate tank --out crawler.glb
bun run bloodfront import-glb crawler.glb --name crawler --out-dir public/assets
```

With your own model, give its path instead of `crawler.glb`. `--preset tank` (or `humanoid`, `mech`,
`turret`, `ship`) rigs a model that has no skeleton. `--compress` makes smaller files and needs
`bun install` in `node_modules/bloodfront/tools` first.

Now tell the game to draw crawlers with it. `looks.blood`:

```blood file=looks.blood
namespace hill_war

// How things look. Nothing here changes a battle.

pub fn visuals() -> bfrender.VisualRegistry {
    let vr = bfrender.VisualRegistry.new()
    let one = v3(1.0, 1.0, 1.0)
    let crawler = vr.add_custom_mesh("/assets/crawler_lod0.glb")
    vr.set_archetype(RIFLEMAN, bfrender.ArchetypeStyle { mesh: .SquadTrooper, scale_bias: one })
    // `muzzle` is where shots start on the model: right, up and ahead of the unit's middle.
    vr.set_archetype(CRAWLER, bfrender.ArchetypeStyle { mesh: crawler, scale_bias: one, muzzle: .Some(v3(0.0, 1.8, 3.0)) })
    vr.set_archetype(MORTAR, bfrender.ArchetypeStyle { mesh: .ArtilleryCarrier, scale_bias: v3(0.5, 0.6, 0.5) })
    vr.set_faction(AMBER, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.85, 0.55, 0.12)
        secondary: bfrender.Rgb.new(0.95, 0.70, 0.28)
        accent: bfrender.Rgb.new(1.0, 0.88, 0.55)
    })
    vr.set_faction(SLATE, bfrender.FactionStyle {
        primary: bfrender.Rgb.new(0.30, 0.40, 0.55)
        secondary: bfrender.Rgb.new(0.45, 0.56, 0.72)
        accent: bfrender.Rgb.new(0.75, 0.85, 1.0)
    })
    vr
}
```

## Ground, sky, particles and text

These live in the page. Put them in a file of their own, `src/look.ts`:

```ts file=src/look.ts
import type { Game, GameOptions } from 'bloodfront';
import { DEFAULT_PARTICLE_EFFECTS } from 'bloodfront';

/** Effects to replace, passed to `createGame`. Here: a second, greener burst in every explosion. */
export const effects: GameOptions['effects'] = {
  explosion: [
    ...DEFAULT_PARTICLE_EFFECTS.explosion,
    {
      look: 'smoke', count: 4, maxCount: 8, spread: 0.6, height: [0.2, 0.8], outward: [2, 6], rise: [0.5, 2],
      size: [0.4, 1.8], life: [0.8, 1.6], color: [0.32, 0.38, 0.22], gravity: 0, drag: 2.5,
    },
  ],
};

export async function dressUp(game: Game): Promise<void> {
  // Painted ground: layers without pictures are plain colours.
  await game.ground.setLayers([
    { name: 'grass', color: [0.28, 0.36, 0.21] },
    { name: 'mud', color: [0.27, 0.2, 0.14] },
    { name: 'rock', color: [0.42, 0.4, 0.38] },
  ]);
  game.ground.fill('grass');
  game.ground.paint({ x: 0, z: 0, radius: 16, layer: 'rock', falloff: 0.5 });
  for (let x = -20; x <= 20; x += 8) game.ground.paint({ x, z: 42, radius: 9, layer: 'mud' });

  // An evening with a little rain, blended in over ten seconds.
  game.renderer.setTimeOfDay(17.5);
  game.renderer.setWeather({ rain: 0.25, wetness: 0.5, fog: 0.1, wind: [3, 1] }, 10);

  // A lamp on the hill.
  game.renderer.addLight({ position: [0, game.sampleHeight(0, 0) + 5, 0], color: [1, 0.65, 0.3], intensity: 8, radius: 18 });

  // Text in the world: a sign on the map and names for the two sides.
  game.text.label('The Hill', { at: [0, game.sampleHeight(0, 0) + 9, 0], size: 18 });
  game.text.label('Amber', { at: [-44, 5, 0], color: [1, 0.75, 0.35] });
  game.text.label('Slate', { at: [44, 5, 0], color: [0.7, 0.82, 1] });
}
```

`src/main.ts`:

```ts file=src/main.ts
import { GameStartError, attachTacticalHud, createGame } from 'bloodfront';
import 'bloodfront/style.css';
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

`game.ground`, `game.text` and `game.renderer` are described in the
[painted ground](../reference/typescript/ground.md), [text](../reference/typescript/text.md) and
[renderer](../reference/typescript/rendering.md) references. The F3 panel sets the graphics preset
and render scale, and the FX button edits particle effects while the game runs.

Painted ground is only a picture. To make mud slow units, set its cost in `map.blood` as chapter 4
did, so that every player's simulation agrees.

Next: [8. Rules and commands of your own](08-rules.md)
