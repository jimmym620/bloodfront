# Bloodfront

**A game engine for large strategy and simulation games.** You write the game in
[Blood](https://github.com/anomalyco/blood); it runs in a browser with WebGPU. The engine brings the
simulation, the graphics and the places to add your own rules. It is not a game: your units, maps
and rules are yours.

> Blood and Bloodfront are both young. Blood is pre-alpha and changes without backward
> compatibility, so the engine pins one exact version of it. Expect the engine's API to move too.

![A battle over a bridge: tanks and soldiers on both banks, explosions, gunships overhead](docs/media/showcase.jpg)

*The [showcase](examples/showcase/README.md): about 3,000 simulated units in the browser.
**[Watch it here](https://jimmym620.github.io/bloodfront/)**, in a browser with WebGPU.*

## Try it

With [Blood, clang, `wasm-ld` and Bun installed](docs/SETUP.md), from a clone of this repository:

```sh
./bloodfront new ../my-game
cd ../my-game && bun install && bun run dev
```

Open the address it prints.

## Learn it

- **[The guide](docs/guide/README.md)**: from an empty folder to a small game of your own.
- **[The reference](docs/reference/README.md)**: every public function and type.
- [Setup](docs/SETUP.md) for macOS, Linux and Windows (WSL2).
- [Upgrading a game](docs/sync-guide.md), and notes on each newer feature.

## What it can do

- **Battles** with terrain that hides and protects, line of sight, craters, Fog of War, armor by
  facing, turrets, squads and flying units. Runs are deterministic: the same seed and commands give
  the same battle.
- **Building and economy:** resources, buildings, production queues, capture points and a tech tree.
- **Water, ships, bridges and tunnels.**
- **Your own rules and commands**, run inside the simulation, so replays and saves include them.
- **Graphics:** physically based shading, shadows, ambient occlusion, bloom, sun shafts, colour
  grading, time of day, weather, clouds and mist, lights of your own, painted ground, animated glTF
  models (compressed ones too), particles, wrecks and text in the world, with quality presets and a
  scale setting for slower machines.
- **Playing it:** mouse and keyboard, controllers and touch, spatial sound, saved games, and
  lockstep multiplayer.
- **A map editor** in the browser: shape and paint the ground, lay bridges, place units and models,
  change the numbers of units and weapons, and play the result in place.
- **Testing without a screen:** headless runs, balance sweeps over many seeds, replay checks and
  images drawn on the CPU.

## What is missing or experimental

- No general physics engine. Units move and shoot by the rules of the simulation; thrown bodies and
  rubble are for looks.
- The browser runs the simulation on one core.
- The space and galaxy layers (`engine/space`, `engine/galaxy`) are newer and much less used than
  ground battles.
- The multiplayer relay has no accounts or passwords: anyone who can reach it and knows a room
  can join it.
- Painted ground does not change movement, and your own lights cast no shadows.
- Text in the world has no kerning or line breaking.
- The map editor has no brush for cover; a map keeps the cover your scenario placed.

## Working on the engine

```sh
./scripts/setup.sh          # checks Blood and wasm-ld
./scripts/dag.sh            # checks the layer order and that the engine stays generic
blood check && blood lint && blood test
./bloodfront verify examples/skirmish_demo
./scripts/build-wasm.sh examples/skirmish_demo
(cd hosts/web && bun install && bun run dev)
```

[CONTRIBUTING.md](CONTRIBUTING.md) says what to run before a pull request,
[ARCHITECTURE.md](ARCHITECTURE.md) how the parts fit and what each folder holds, and
[PLAN.md](PLAN.md) where it is going. Agents start at [AGENTS.md](AGENTS.md) and
[skills/bloodfront/SKILL.md](skills/bloodfront/SKILL.md). Report a security problem as
[SECURITY.md](SECURITY.md) says.

## License

Bloodfront is free to use under the [MIT license](LICENSE), in games you sell too.
