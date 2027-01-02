# 14. Speed

At the end you know what costs what, and how to measure it.

```sh run
bun run bloodfront bench . --units 1000,4000 --ticks 100
bun run bloodfront bench . --units 4000 --ticks 100 --field --fog
```

`bench` fights your unit types in large numbers and prints milliseconds a tick. A tick must fit in
33 ms to run at full speed, and the browser runs the simulation on one core.

What costs, roughly in the order you meet it:

| Where | What costs | What helps |
| --- | --- | --- |
| Simulation | Units that look for targets and move; many different goals at once (a route field each); craters that change routes. | Move groups to shared goals. Keep `on_tick` light: look at your army every few seconds, not every tick. |
| Your rules | A loop over all units inside a loop over all units. The commander in this guide does that, and is fine for hundreds of units, not tens of thousands. | Think less often, or search `b.spatial`. |
| Drawing | Triangles of the models, most of all. Then particles that cover much of the screen. | Give models levels of detail (`import-glb`), keep LOD0 within its budget, lower the graphics preset or the render scale. |
| Lights | How much lights overlap. | Small radii. |

In the running game, F3 opens the profiler: time per tick and per frame, what a slow frame was made
of, the graphics preset (Low, Medium, High), the render scale and a benchmark. `blood profile` profiles the
native build.

Next: [15. Multiplayer](15-multiplayer.md)
