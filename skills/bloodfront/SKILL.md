---
name: bloodfront
description: Build, simulate, balance, visually verify, and playtest RTS/4X games on the Bloodfront engine using headless CLI/AOV captures, engine-mcp, and multi-provider T3 Code workflows.
---

# Bloodfront Agent Workflow Skill

Use this workflow whenever building or tuning a game on the **Bloodfront** engine.

## Hard Engine Rules

1. **Zero hardcoded game content inside `engine/*`**: Register all units, weapons, armor plates, factions, visual palettes, meshes, and orbital abilities in your game package (`examples/*` or an external repo).
2. **Pure simulation core**: Never add GPU, OS, wall-clock, or network dependencies to `engine/core`, `engine/sim`, `engine/ground`, `engine/orbital`, or `engine/space`.
3. **Every change ships with headless verification**: Run `blood check`, `blood lint`, `blood test`, and `./bloodfront verify <target>`.

## Fast Agent Inner Loop (Zero Manual Clicking)

1. **Discover engine APIs & tunable knobs**:
   ```bash
   ./bloodfront catalog
   ./bloodfront catalog weapon
   ```
2. **Sweep balance & physics knobs without recompiling**:
   ```bash
   ./bloodfront sim <target> --ticks 1200 --seed 1 --set "weapon.HV cannon.damage=110" --metrics json
   ```
   Or via `engine-mcp` (`run_scenario` with `seeds: 200` for a 200-seed statistical balance sweep in ~1 second).
3. **Capture deterministic AOV stills (`albedo`, `id`, `depth`, `los`) & diff against golden frames**:
   ```bash
   ./bloodfront capture <target> --tick 120 --cam overview --size 640x360 --aov albedo,id,depth,los --out /tmp/bf-qa --json
   ./bloodfront capture <target> --tick 120 --cam overview --size 640x360 --out /tmp/bf-qa-new --golden /tmp/bf-qa --json
   ```
4. **Pixel-pick & inspect exact cover/exposure state**:
   ```bash
   ./bloodfront pick <target> --tick 120 --cam overview --size 640x360 --xy 320,180 --json
   ./bloodfront inspect <target> --tick 120 --entity 0 --json
   ```
5. **Verify replay determinism & invariants**:
   ```bash
   ./bloodfront verify <target> --ticks 1200 --every 50 --json
   ```
6. **Build WebGPU WASM or hot-reload dylib**:
   ```bash
   ./scripts/build-wasm.sh <target>
   ./scripts/build-hot.sh <target> --notify-ws ws://127.0.0.1:7337
   ```

## 3D Assets via glTF 2.0 (`.glb`)

Bloodfront renders standard glTF 2.0 `.glb` models from Blender, Mixamo, asset packs, or 3D mesh generators with multi-material PBR, 64-bone GPU skinning, per-instance `idle`/`walk`/`fire`/`die` animation, and 3-tier LODs.

1. **Import any `.glb` into a 3-LOD unit set**:
   ```bash
   ./bloodfront import-glb /path/to/unit.glb \
     --name heavy_trooper --out-dir <web-public>/models --budget infantry --json
   ```
   This writes `heavy_trooper_lod0.glb` (full), `_lod1.glb` (skinned, up to 1200 tris), `_lod2.glb` (static, up to 160 tris) and merges the unit into `manifest.json`. Clips such as `Idle_Loop`, `Walk_Loop`, `Run`, or `Attack` gain `idle`/`walk`/`fire`/`die` aliases. Add `--preset humanoid|mech|tank|turret|ship` to auto-rig a static mesh, and `--strict` to fail when LOD0 is over budget.
2. **Register it** in your game's visual registry. The web host finds `manifest.json` beside the file and loads all 3 LOD tiers automatically:
   ```blood
   let trooper = vis.add_custom_mesh("/models/heavy_trooper_lod0.glb")
   ```

Read `warnings` in the report. Multi-material PBR is supported natively, and GPU skinning supports up to **64 weighted bones**.

## Multi-Provider T3 Code Loop

- **Systems / Simulation / Engine Code (Claude)**: Author pure Blood sim modules, archetype/weapon/map registries, `blood test` + `std.Tape` property tests, and run 200-seed balance sweeps via `run_scenario`.
- **3D Assets / UI / Visual QA Triage (Gemini Neon/Helium)**: Author procedural kitbash or Blender `.glb` unit models, tune WGSL shaders & tactical HUD layouts, and score `capture_frame` AOVs (`albedo` + `id` + `los`) for silhouette clarity and hull-down defilade readability.
- **Interactive Browser Playtesting (Codex / T3 preview)**: Exercise the live `hosts/web` WebGPU canvas (camera pan/orbit/zoom, box-select, right-click move & drag-facing, orbital call-ins, procedural audio) and report console/WebGPU cleanliness.
