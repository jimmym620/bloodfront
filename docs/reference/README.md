<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Reference

Every public function and type, with the comments from the source. To learn the engine, start with the [guide](../guide/README.md).

## Blood: the simulation

- [`bfcore`](blood/core.md): Vectors, matrices, boxes, seeded random numbers, hashing, entity ids, state machines, behaviour trees, events and triggers.
- [`bfsim`](blood/sim.md): The registry of units, weapons, armor and factions, the unit world, commands, and the RTS economy.
- [`bfground`](blood/ground.md): The battle: terrain, water and bridges, sight, movement, ballistics, Fog of War, rules of your own, saves.
- [`bforbital`](blood/orbital.md): Off-map support: strikes and drop pods.
- [`bfrender`](blood/render.md): How things look: meshes and colours, and the frames a host draws.
- [`bfui`](blood/ui.md): Picking, selection, control groups and the HUD snapshot.
- [`bfaudio`](blood/audio.md): Built-in sound effects and the spatial mixer.
- [`bfqa`](blood/qa.md): Invariants, metrics, replay checks, `--set` overrides and capture checks.
- [`bfweb`](blood/web.md): The session a browser build keeps, for `bf_create` and exports of your own.
- [`bfcli`](blood/cli.md): The `bloodfront` command line, which a game links into its own program.
- [`bfspace`](blood/space.md): Fleet combat in space. Newer and less used than the ground battle.
- [`bfgalaxy`](blood/galaxy.md): A strategic map with fleets, diplomacy and research. Newer and less used than the ground battle.

## TypeScript: the web page

- [The game and its HUD](typescript/game.md)
- [Maps and the map editor](typescript/maps.md)
- [The simulation](typescript/simulation.md)
- [Camera and input](typescript/input.md)
- [Rendering and quality](typescript/rendering.md)
- [Themes, sky, weather and lights](typescript/sky.md)
- [Painted ground, water and bridges](typescript/ground.md)
- [Models and assets](typescript/models.md)
- [Particles](typescript/particles.md)
- [Wrecks, rubble and thrown bodies](typescript/destruction.md)
- [Text in the world](typescript/text.md)
- [Sound](typescript/audio.md)
- [Multiplayer](typescript/multiplayer.md)
- [Profiling and benchmarks](typescript/profiling.md)
