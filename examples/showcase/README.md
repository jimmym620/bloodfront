# Showcase

A battle over a river valley, from dawn to night: about 3,000 units, a bridge that is blown up, a storm.
It shows what the engine draws and simulates when a game brings its own models and textures. Like the
other examples it is not a game; unlike them it is made to be looked at.

**[Watch it in the browser](https://jimmym620.github.io/bloodfront/)**, or run it yourself:

```sh
./scripts/showcase.sh          # builds it and opens it in the browser
./scripts/showcase.sh --build  # writes the page to examples/showcase/page/dist, for any web server
```

It needs what [the setup guide](../../docs/SETUP.md) lists, and a browser with WebGPU. The camera follows
the show until you drag; the bar at the bottom changes the hour and the weather, blows the bridge early
and starts again. `H` hides the controls, and `?at=110` in the address starts at that second.

## What is where

| Path | What it holds |
| --- | --- |
| `scenario.blood` | The valley, the units and weapons, the starting armies |
| `rules.blood` | Who stands where, the assaults, reinforcements, where the gunships fly, the bridge: the game's side of `GameRules` |
| `visuals.blood` | Models and colours |
| `page/src/show.ts` | Hours, weather and camera over the four minutes |
| `page/src/ground.ts` | Paints the ground from the shape of the land |
| `page/src/scenery.ts` | Trees, buildings, walls and lamps |
| `art/` | Blender scripts that make every model |

`page/src/layout.ts` repeats the layout of `scenario.blood`, so a change to one needs the other.

## Models and textures

The models were made for this example by the scripts in `art/` and share the repository's licence. To make
them again with Blender 5.2 (each script says what it takes;
the soldier and the rocketeer are imported with `--budget infantry`):

```sh
blender -b --factory-startup -P examples/showcase/art/units_vehicles.py -- --out-dir /tmp/raw
./bloodfront import-glb /tmp/raw/tank.glb --name tank --out-dir examples/showcase/page/public/assets/units \
  --budget vehicle --lod1-tris 900 --lod2-tris 240 --compress
```

The textures of the ground and the bridge are from [Poly Haven](https://polyhaven.com), under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/), scaled down to 1024 pixels:

| Files | Source |
| --- | --- |
| `grass_*` | <https://polyhaven.com/a/forrest_ground_01> |
| `dry_*` | <https://polyhaven.com/a/grass_path_2> |
| `forest_*` | <https://polyhaven.com/a/forest_ground_04> |
| `rock_*` | <https://polyhaven.com/a/aerial_rocks_02> |
| `pebbles_*` | <https://polyhaven.com/a/ganges_river_pebbles> |
| `soil_*` | <https://polyhaven.com/a/brown_mud_02> |
| `road_*` | <https://polyhaven.com/a/rocky_trail> |
| `cobble_*` | <https://polyhaven.com/a/cobblestone_floor_04> |
| `bridge/asphalt_*` | <https://polyhaven.com/a/asphalt_02> |
| `bridge/concrete_*` | <https://polyhaven.com/a/concrete_wall_008> |
