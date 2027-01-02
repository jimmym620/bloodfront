# 2. A new game

At the end you have a playable game in its own folder, and you know what each file is for.

From the engine's folder:

```sh skip
./bloodfront new ../hill_war
cd ../hill_war
bun install
bun run check && bun run test
bun run dev
```

Open the address `bun run dev` prints. You see a small battle between two sides. Drag a box around
your units, right-click to move them, and try the buttons of the HUD.

The game installs the engine as a package in `node_modules/bloodfront`, at the git tag of the
version that wrote it. If `bun install` cannot find that tag (it is not released yet), pack your
copy of the engine and point the game at the file:

```sh skip
bun pm pack --destination ..
./bloodfront new ../hill_war --engine "file:../bloodfront-0.10.0.tgz"
```

A relative `file:` path is read from the game's folder.

## What is in the folder

| File | What it is for |
| --- | --- |
| `scenario.blood` | The game: units, weapons, sides, map and starting armies. |
| `web.blood` | Hands the battle to the browser. |
| `main.blood` | The command line program: `sim`, `verify`, `capture` and `bench`. |
| `game_tests.blood` | Tests. |
| `abi_exports.blood` | Written by `bloodfront exports`. Never edit it. |
| `src/main.ts` | The web page. |
| `index.html` | The page's HTML. |
| `package.blood`, `workspace.blood` | What Blood builds, and where the engine's packages are. |
| `package.json`, `vite.config.ts`, `tsconfig.json` | The web build. |
| `public/` | Files the page serves: models, textures, sounds. |

Your game's code lives in this folder. Do not edit anything in `node_modules/bloodfront`: upgrade it
with `bun run bloodfront upgrade`.

The chapters that follow replace the starter files with a game of our own, **Hill War**: two armies,
one hill. Each code block names the file it belongs in, above the block. Paste the whole block over
the file.

Next: [3. Blood, and a first unit](03-first-unit.md)
