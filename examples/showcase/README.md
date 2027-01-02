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
and starts again. A click on the ground calls shells down on it, or follows the unit clicked. "Line of sight"
shows what a unit sees, where everyone is going, and the battle's fingerprint, which is the same on every
computer that ran the same battle. Sound is off until you turn it on. `H` hides the controls, and `?at=110` in
the address starts at that second.

Tanks, carriers, howitzers and infantry fight for the bridge and two fords. Gunships and jets fly over them,
flak guns fire at whatever flies, and one soldier in a hundred steers a small drone that dives on a target.
Houses fall when shelled and leave rubble, wrecks crash into what stands below, and the fallen drop limp.

## What is where

| Path | What it holds |
| --- | --- |
| `scenario.blood` | The valley, the units and weapons, the starting armies |
| `rules.blood` | Who stands where, the assaults, reinforcements, where the aircraft fly, the drones, the bridge: the game's side of `GameRules` |
| `visuals.blood` | Models and colours |
| `page/src/show.ts` | Hours, weather and camera over the four minutes |
| `page/src/tools.ts` | The viewer's pointer, strikes, following a unit, the sight view and sound |
| `page/src/aircraft.ts` | The gunships' rotor discs and the trails behind the jets |
| `page/src/ground.ts` | Paints the ground from the shape of the land |
| `page/src/scenery.ts` | Trees, buildings, walls and lamps |
| `art/` | Blender scripts that make every model |

`page/src/layout.ts` repeats the layout of `scenario.blood`, so a change to one needs the other.

## Models and textures

The models were made for this example by the scripts in `art/` and share the repository's licence. Their
textures are baked from CC0 1K/2K scanned PBR material sets downloaded outside the repository and passed
via `--textures-dir` (each script lists the exact subfolders it expects in its header; `soldier`,
`rocketeer` and `drone_operator` are imported with `--budget infantry`, `drone` with `--max-tris 900`):

```sh
blender -b --factory-startup -P examples/showcase/art/units_vehicles.py -- \
  --textures-dir /tmp/pbr-scans --out-dir /tmp/raw
blender -b --factory-startup -P examples/showcase/art/units_air.py -- \
  --textures-dir /tmp/pbr-scans --out-dir /tmp/raw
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

The baked PBR textures embedded in `page/public/assets/props/*.glb` and `page/public/assets/units/*.glb`
were baked from [Poly Haven](https://polyhaven.com) [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
material sets:

| Files | Source |
| --- | --- |
| `farmhouse_a`, `farmhouse_b`, `ruin_a`, `ruin_b`, `rubble_a`, `rubble_b` (brick) | <https://polyhaven.com/a/red_brick> |
| `farmhouse_a`, `farmhouse_b`, `chapel`, `ruin_a`, `ruin_b`, `rubble_a`, `rubble_b` (plaster) | <https://polyhaven.com/a/painted_plaster_wall> |
| `farmhouse_a`, `ruin_a`, `rubble_a`, `rubble_b` (terracotta roof tiles) | <https://polyhaven.com/a/clay_roof_tiles_02> |
| `farmhouse_b`, `barn`, `chapel`, `ruin_b`, `rubble_b` (slate roof) | <https://polyhaven.com/a/roof_slates_02> |
| `farmhouse_*`, `barn`, `chapel`, `ruin_*`, `rubble_*`, `cart`, `crates`, `dead_tree` (planks) | <https://polyhaven.com/a/weathered_brown_planks> |
| `farmhouse_*`, `barn`, `chapel`, `ruin_*`, `rubble_*`, `stone_wall`, `sandbags` (stone) | <https://polyhaven.com/a/rustic_stone_wall_02> |
| `oak_a`, `oak_b`, `birch_a`, `bush_a`, `dead_tree` (bark) | <https://polyhaven.com/a/bark_brown_02> |
| `pine_a`, `pine_b` (pine bark) | <https://polyhaven.com/a/pine_bark> |
| `sandbags`, `hay_bale` (burlap cloth & twine) | <https://polyhaven.com/a/hessian_230> |
| `hay_bale` (straw) | <https://polyhaven.com/a/thatch_roof_angled> |
| `tank`, `carrier`, `howitzer`, `aa_gun`, `gunship`, `jet`, `drone`, `soldier`, `rocketeer`, `drone_operator`, `crates` (painted & chipped metal) | <https://polyhaven.com/a/green_metal_rust> |
| `tank_trap`, `cart`, `crates` (rusted steel) | <https://polyhaven.com/a/rusty_metal_02> |
| `tank`, `carrier`, `howitzer`, `aa_gun`, `gunship`, `jet`, `drone`, `soldier`, `rocketeer`, `drone_operator`, `lamp_post`, `tank_trap` (bare steel & airframe metal) | <https://polyhaven.com/a/metal_plate> |
| `tank`, `carrier`, `howitzer`, `aa_gun`, `jet`, `drone`, `soldier`, `rocketeer`, `drone_operator` (rubber) | <https://polyhaven.com/a/rubber_tiles> |
| `soldier`, `rocketeer`, `drone_operator` (uniform cloth) | <https://polyhaven.com/a/rough_linen> |
| `tank`, `drone`, `soldier`, `rocketeer`, `drone_operator` (tactical leather & stowage gear) | <https://polyhaven.com/a/brown_leather> |

## Sounds

The clips in `page/public/assets/sounds` are cut from recordings; the big guns are the same rifle and shotgun
shots played slower and filtered.

| Files | Source |
| --- | --- |
| `rifle`, `cannon`, `howitzer`, `blast` | [Gunshot sounds](https://opengameart.org/content/gunshot-sounds) by Vincent Sevedge, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), changed as above |
| `deflect`, `impact` | [100 CC0 SFX](https://opengameart.org/content/100-cc0-sfx) by rubberduck, [CC0](https://creativecommons.org/publicdomain/zero/1.0/) |
