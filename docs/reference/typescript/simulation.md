<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# The simulation

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`AUDIO_CUE_FLOATS`](#audio_cue_floats) · [`AbilitySlotHud`](#abilityslothud) · [`BloodWasmExports`](#bloodwasmexports) · [`ChunkInfo`](#chunkinfo) · [`FactionHud`](#factionhud) · [`FramePacket`](#framepacket) · [`HudSnapshot`](#hudsnapshot) · [`OBSTACLE_STRIDE_FLOATS`](#obstacle_stride_floats) · [`OVERLAY_LINE_FLOATS`](#overlay_line_floats) · [`RENDER_UNIT_STRIDE_FLOATS`](#render_unit_stride_floats) · [`RtsHud`](#rtshud) · [`SPECTATOR_FACTION`](#spectator_faction) · [`SavedSnapshot`](#savedsnapshot) · [`SelectedUnitCard`](#selectedunitcard) · [`SimClient`](#simclient) · [`SimClientOptions`](#simclientoptions) · [`SimThreadMode`](#simthreadmode) · [`StructureDefHud`](#structuredefhud) · [`StructureHud`](#structurehud) · [`TERRAIN_VERTEX_FLOATS`](#terrain_vertex_floats) · [`UnitInterpView`](#unitinterpview) · [`UnitInterpolator`](#unitinterpolator) · [`UnitStanceName`](#unitstancename) · [`VFX_STRIDE_FLOATS`](#vfx_stride_floats) · [`WasmSim`](#wasmsim) · [`WorldPacket`](#worldpacket) · [`formatStateHash`](#formatstatehash) · [`lerpAngle`](#lerpangle) · [`planSteps`](#plansteps) · [`tauriInvoke`](#tauriinvoke) · [`unitSlotTag`](#unitslottag)

## AUDIO_CUE_FLOATS

```ts
const AUDIO_CUE_FLOATS = 6
```

## AbilitySlotHud

```ts
interface AbilitySlotHud {
  asset: number;
  slot: number;
  label: string;
  hotkey: string;
  payload_kind: 'strike' | 'drop_pod' | string;
  ready: boolean;
  cooldown_remaining: number;
  cooldown_total: number;
  min_dominance: number;
  dominance_ok: boolean;
  asset_status: 'on_station' | 'withdrawn' | 'destroyed' | string;
  asset_health: number;
  asset_max_health: number;
}
```

## BloodWasmExports

```ts
interface BloodWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (bytes: number, align: number) => number;
  blood_free: (ptr: number, bytes: number) => void;
  bf_create: (seed: bigint) => bigint;
  bf_destroy: (handle: bigint) => number;
  bf_step: (handle: bigint, steps: number) => bigint;
  bf_step_fast?: (handle: bigint, steps: number) => bigint;
  bf_step_vfx: (handle: bigint, dtSec: number) => number;
  bf_tick: (handle: bigint) => bigint;
  bf_state_hash: (handle: bigint) => bigint;
  bf_grid_width: (handle: bigint) => number;
  bf_grid_depth: (handle: bigint) => number;
  bf_cell_size: (handle: bigint) => number;
  bf_origin_x: (handle: bigint) => number;
  bf_origin_z: (handle: bigint) => number;
  bf_terrain_version: (handle: bigint) => bigint;
  bf_unit_count: (handle: bigint) => number;
  bf_write_heights: (handle: bigint, ptr: number, len: number) => number;
  bf_write_instances: (handle: bigint, ptr: number, len: number) => number;
  // Phase 2 render / chunk / VFX / overlays
  bf_chunk_count: (handle: bigint) => number;
  bf_chunk_info: (handle: bigint, chunk: number, ptr: number, len: number) => number;
  bf_write_chunk_vertices: (handle: bigint, chunk: number, ptr: number, len: number) => number;
  bf_obstacle_count: (handle: bigint) => number;
  bf_write_obstacles: (handle: bigint, ptr: number, len: number) => number;
  bf_write_render_units: (handle: bigint, ptr: number, len: number) => number;
  bf_vfx_count: (handle: bigint) => number;
  bf_write_vfx: (handle: bigint, ptr: number, len: number) => number;
  bf_order_line_count: (handle: bigint) => number;
  bf_write_order_lines: (handle: bigint, ptr: number, len: number) => number;
  bf_write_los_overlay: (handle: bigint, ptr: number, len: number) => number;
  // Optional per-tick work counters (`flow_rebuilds`, `flow_stale`, `craters`, `nav_bumps`, ...)
  bf_write_tick_profile?: (handle: bigint, ptr: number, len: number) => number;
  // Wave 2 FoW, custom meshes, RTS commands & binary snapshots (optional for older WASMs)
  bf_write_vision_overlay?: (handle: bigint, ptr: number, len: number) => number;
  bf_set_fog_of_war?: (handle: bigint, enabled: number) => number;
  bf_custom_mesh_count?: (handle: bigint) => number;
  bf_write_custom_mesh_uri?: (handle: bigint, index: number, ptr: number, len: number) => number;
  bf_place_structure?: (handle: bigint, defId: number, x: number, z: number) => number;
  bf_queue_train?: (handle: bigint, structure: number, recipe: number) => number;
  bf_start_research?: (handle: bigint, tech: number) => number;
  bf_set_stance?: (handle: bigint, stance: number) => number;
  bf_save_snapshot_len?: (handle: bigint) => number;
  bf_write_snapshot?: (handle: bigint, ptr: number, len: number) => number;
  bf_load_snapshot?: (handle: bigint, ptr: number, len: number) => number;
  // Maps (optional for older WASMs)
  bf_load_map?: (handle: bigint, ptr: number, len: number) => number;
  bf_map_json_len?: (handle: bigint, ptr: number, len: number) => number;
  bf_map_bytes_len?: (handle: bigint) => number;
  bf_write_map_json?: (handle: bigint, ptr: number, len: number) => number;
  bf_set_heights?: (handle: bigint, x0: number, z0: number, x1: number, z1: number, ptr: number, len: number) => number;
  bf_set_costs?: (handle: bigint, x0: number, z0: number, x1: number, z1: number, ptr: number, len: number) => number;
  // Wave 3 explicit-entity & explicit-faction lockstep commands (optional for older WASMs)
  bf_selected_count?: (handle: bigint) => number;
  bf_write_selected_ids?: (handle: bigint, ptr: number, len: number) => number;
  bf_select_units?: (handle: bigint, ptr: number, len: number, additive: number) => number;
  bf_game_word_count?: (handle: bigint) => number;
  bf_write_game_words?: (handle: bigint, ptr: number, len: number) => number;
  bf_order_move_units?: (
    handle: bigint,
    ptr: number,
    len: number,
    x: number,
    z: number,
    attack: number,
    hasFacing: number,
    yaw: number,
    level: number,
  ) => number;
  bf_order_focus_units?: (handle: bigint, ptr: number, len: number, targetRaw: bigint) => number;
  bf_order_facing_units?: (handle: bigint, ptr: number, len: number, yaw: number) => number;
  bf_order_stop_units?: (handle: bigint, ptr: number, len: number) => number;
  bf_set_stance_units?: (handle: bigint, ptr: number, len: number, stance: number) => number;
  bf_call_support_for?: (
    handle: bigint,
    faction: number,
    asset: number,
    slot: number,
    x: number,
    z: number,
  ) => number;
  bf_place_structure_for?: (handle: bigint, faction: number, defId: number, x: number, z: number) => number;
  bf_queue_train_for?: (handle: bigint, faction: number, structure: number, recipe: number) => number;
  bf_start_research_for?: (handle: bigint, faction: number, tech: number) => number;
  // Wave 4 ownership-enforced lockstep, live map editor, space & 4X galaxy theaters (optional for older WASMs)
  bf_order_move_units_for?: (
    handle: bigint,
    faction: number,
    ptr: number,
    len: number,
    x: number,
    z: number,
    attack: number,
    hasFacing: number,
    yaw: number,
    level: number,
  ) => number;
  bf_order_focus_units_for?: (
    handle: bigint,
    faction: number,
    ptr: number,
    len: number,
    targetRaw: bigint,
  ) => number;
  bf_order_facing_units_for?: (
    handle: bigint,
    faction: number,
    ptr: number,
    len: number,
    yaw: number,
  ) => number;
  bf_order_stop_units_for?: (handle: bigint, faction: number, ptr: number, len: number) => number;
  bf_game_command_for?: (
    handle: bigint,
    faction: number,
    ptr: number,
    len: number,
    kind: number,
    arg: bigint,
    x: number,
    z: number,
  ) => number;
  bf_set_stance_units_for?: (
    handle: bigint,
    faction: number,
    ptr: number,
    len: number,
    stance: number,
  ) => number;
  bf_sculpt_terrain?: (
    handle: bigint,
    x: number,
    z: number,
    radius: number,
    deltaH: number,
    mode: number,
  ) => number;
  bf_add_obstacle?: (
    handle: bigint,
    cx: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
  ) => number;
  bf_spawn_unit?: (
    handle: bigint,
    archetype: number,
    faction: number,
    x: number,
    z: number,
    yaw: number,
  ) => bigint;
  bf_space_step?: (handle: bigint, steps: number) => bigint;
  bf_space_json_len?: (handle: bigint) => number;
  bf_write_space_json?: (handle: bigint, ptr: number, len: number) => number;
  bf_space_order_move?: (handle: bigint, shipRaw: bigint, x: number, z: number) => number;
  bf_space_order_attack?: (handle: bigint, shipRaw: bigint, targetRaw: bigint) => number;
  bf_galaxy_step?: (handle: bigint, steps: number) => bigint;
  bf_galaxy_json_len?: (handle: bigint) => number;
  bf_write_galaxy_json?: (handle: bigint, ptr: number, len: number) => number;
  bf_galaxy_move_fleet?: (handle: bigint, faction: number, fleet: number, toPlanet: number) => number;
  bf_galaxy_queue_build?: (
    handle: bigint,
    faction: number,
    planet: number,
    kindTag: number,
    defId: number,
  ) => number;
  bf_galaxy_launch_invasion?: (handle: bigint, faction: number, fleet: number, planet: number) => number;
  // Phase 2 controls / selection / HUD
  bf_set_player_faction: (handle: bigint, faction: number) => number;
  bf_pick_unit: (
    handle: bigint,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    toggle: number,
    sameType: number,
  ) => bigint;
  bf_hover_unit: (
    handle: bigint,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
  ) => bigint;
  bf_select_box: (
    handle: bigint,
    vpPtr: number,
    vpLen: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    additive: number,
  ) => number;
  bf_control_group: (handle: bigint, group: number, assign: number, additive: number) => number;
  bf_selection_center: (handle: bigint, ptr: number, len: number) => number;
  bf_order_move: (
    handle: bigint,
    x: number,
    z: number,
    attack: number,
    hasFacing: number,
    yaw: number,
    level: number,
  ) => number;
  bf_order_focus: (handle: bigint, targetRaw: bigint) => number;
  bf_order_facing: (handle: bigint, yaw: number) => number;
  bf_order_stop: (handle: bigint) => number;
  bf_call_support: (handle: bigint, asset: number, slot: number, x: number, z: number) => number;
  bf_hud_json_len: (handle: bigint) => number;
  bf_write_hud_json: (handle: bigint, ptr: number, len: number) => number;
  // Phase 2 procedural audio
  bf_audio_sample_rate: () => number;
  bf_audio_sfx_count: () => number;
  bf_audio_sfx_len: (handle: bigint, kind: number) => number;
  bf_write_audio_sfx: (handle: bigint, kind: number, ptr: number, len: number) => number;
  // Deaths the player saw, for wrecks (optional for older WASMs)
  bf_layer_floats?: (handle: bigint) => number;
  bf_write_layers?: (handle: bigint, ptr: number, len: number) => number;
  bf_death_count?: (handle: bigint) => number;
  bf_drain_deaths?: (handle: bigint, ptr: number, len: number) => number;
  bf_audio_cue_count: (handle: bigint) => number;
  bf_drain_audio_cues: (handle: bigint, ptr: number, len: number) => number;
  bf_set_param?: (handle: bigint, ptr: number, len: number) => number;
}
```

## ChunkInfo

```ts
interface ChunkInfo {
  index: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  dirty: boolean;
  vertexCount: number;
  indexCount: number;
}
```

## FactionHud

```ts
interface FactionHud {
  index: number;
  name: string;
  alive: number;
  orbital_dominance: number;
  /** What the HUD shows it in, `#rrggbb`; missing from a WASM built before this. */
  color?: string;
  /** Where `color` is not that of its units: their primary and accent colours, six numbers. */
  paint?: number[];
}
```

## FramePacket

```ts
interface FramePacket {
  tick: number;
  stateHash: bigint | null;
  steps: number;
  workerSimMs: number;
  workerReadbackMs: number;
  workerTerrainMs: number;
  tickProfile: TickProfileCounters;
  units: Float32Array;
  unitCount: number;
  vfx: Float32Array;
  vfxCount: number;
  orderLines: Float32Array;
  orderLineCount: number;
  audioCues: Float32Array;
  audioCueCount: number;
  /**
   * Slot tags of the units the player saw die since the previous packet; `null` or absent if the
   * simulation cannot tell.
   */
  deaths?: Uint32Array | null;
  terrainVersion: bigint;
  chunks: ChunkPacket[] | null;
  heights: Float32Array | null;
  /** The map's layers (see `decodeLayers`) when the terrain changed; absent if the simulation has none. */
  layers?: Float32Array | null;
  obstacleCount: number;
  obstacles: Float32Array | null;
  losBytes: Uint8Array | null;
  visionBytes: Uint8Array | null;
  hudSnapshot: HudSnapshot | null;
}
```

Everything the renderer needs for one frame. Nullable fields are sent only when they changed.

The `FRAME_STREAMS` arrays are on loan: once a newer packet has arrived, the next tick request
hands their buffers back to the host. Copy them to keep them longer (`visionBytes` stays valid
until newer vision bytes arrive).

## HudSnapshot

```ts
interface HudSnapshot {
  tick: number;
  player_faction: number;
  selected_count: number;
  primary: SelectedUnitCard | null;
  selection?: SelectionHud;
  factions: FactionHud[];
  abilities: AbilitySlotHud[];
  blips: MinimapBlip[];
  control_groups: number[];
  rts?: RtsHud;
  /** What the game's own rules keep in `Battle.game`; left out when that is empty. */
  gameWords?: bigint[];
}
```

What a HUD shows, taken from the simulation about 15 times a second.

## OBSTACLE_STRIDE_FLOATS

```ts
const OBSTACLE_STRIDE_FLOATS = 8
```

## OVERLAY_LINE_FLOATS

```ts
const OVERLAY_LINE_FLOATS = 10
```

## RENDER_UNIT_STRIDE_FLOATS

```ts
const RENDER_UNIT_STRIDE_FLOATS = 22
```

Floats per unit of `bf_write_render_units` (`UNIT_INSTANCE_FLOATS` in `engine/render/frame.blood`).

## RtsHud

```ts
interface RtsHud {
  resources: ResourceHud[];
  supply_used: number;
  supply_cap: number;
  victory_points: number;
  vp_target: number;
  structures: StructureHud[];
  structure_defs?: StructureDefHud[];
  capture_points: CapturePointHud[];
  techs: TechHud[];
  fog_of_war: boolean;
}
```

## SPECTATOR_FACTION

```ts
const SPECTATOR_FACTION = 0xffff_ffff
```

## SavedSnapshot

```ts
interface SavedSnapshot {
  bytes: Uint8Array;
  tick: number;
  stateHash: bigint;
}
```

## SelectedUnitCard

```ts
interface SelectedUnitCard {
  entity_raw: number;
  archetype: string;
  faction: string;
  faction_index: number;
  health: number;
  max_health: number;
  armor_front: number;
  armor_side: number;
  armor_rear: number;
  armor_top: number;
  weapon: string;
  cooldown_remaining: number;
  cooldown_total: number;
  order: string;
  cover_pct: number;
  on_foot: boolean;
  stance?: UnitStanceName;
}
```

## SimClient

```ts
interface SimClient extends Omit<AsyncSimApi, WorldMethod> {}
```

## SimClientOptions

```ts
interface SimClientOptions {
  /** Defaults to true in a browser, unless the page URL has `?worker=0`. */
  useWorker?: boolean;
  createWorker?: () => SimWorkerLike;
  loadSim?: (wasmUrl: string) => Promise<WasmSim>;
  /**
   * Reaches the native simulation; `null` never uses it. Defaults to Tauri's `invoke` inside the
   * desktop app, unless `useWorker` or the page URL asks for another mode.
   */
  nativeInvoke?: NativeInvoke | null;
}
```

## SimThreadMode

```ts
type SimThreadMode = 'native' | 'worker' | 'main';
```

## StructureDefHud

```ts
interface StructureDefHud {
  index: number;
  name: string;
  supply_grant: number;
  build_ticks: number;
  costs: ResourceCostHud[];
  recipes: TrainRecipeHud[];
}
```

## StructureHud

```ts
interface StructureHud {
  index: number;
  def: number;
  name: string;
  faction: number;
  nx: number;
  nz: number;
  health: number;
  max_health: number;
  build_remaining: number;
  build_total: number;
  queue_len: number;
  train_remaining: number;
}
```

## TERRAIN_VERTEX_FLOATS

```ts
const TERRAIN_VERTEX_FLOATS = 9
```

## UnitInterpView

```ts
interface UnitInterpView {
  prev: UnitBank;
  prevEpoch: number;
  alpha: number;
}
```

The tick units are coming from, and how far they are (`0..1`) on the way to the latest one.

## UnitInterpolator

```ts
class UnitInterpolator {
  /** Time units take to glide from the previous tick to the latest one. */
  intervalMs: number;
  /**
   * Takes in the units of simulation tick `tick`, first seen at `nowMs`. Call it every frame: it does
   * nothing for a tick it already has. `expectedTickMs` is the real time a tick lasts at this speed.
   */
  ingest(
    units: Float32Array,
    count: number,
    stride: number,
    tick: number,
    nowMs: number,
    expectedTickMs: number,
  ): void;
  /** Monotonic tick version for skipping redundant per-frame unit packing on the GPU path. */
  get tickVersion(): number;
  /** How far units are from the previous tick (0) to the latest (1); 1 when there is nothing to glide. */
  alpha(nowMs: number, paused: boolean): number;
  /** What `UnitPacker.pack` needs to draw at `alpha`, or `null` to draw the latest tick. Reused. */
  packView(alpha: number): UnitInterpView | null;
  /** Pose `[x, y, z, yaw, ...]` of the unit at `units[at]` as drawn with `view`. Reused. */
  sampleUnit(units: Float32Array, at: number, view: UnitInterpView | null): Float32Array;
  /** Forgets all ticks, so the next one shows at once. */
  reset(): void;
}
```

Places units between ticks, so that they move smoothly at any frame rate.

## UnitStanceName

```ts
type UnitStanceName = 'Aggressive' | 'Defensive' | 'HoldFire';
```

## VFX_STRIDE_FLOATS

```ts
const VFX_STRIDE_FLOATS = 12
```

## WasmSim

```ts
class WasmSim {
  readonly gridWidth!: number;
  readonly gridDepth!: number;
  readonly cellSize!: number;
  readonly originX!: number;
  readonly originZ!: number;
  readonly worldWidth!: number;
  readonly worldDepth!: number;
  static async load(url = '/bloodfront_sim.wasm', seed = 0x51a7_c0de_2026n): Promise<WasmSim>;
  step(steps = 1): bigint;
  /** Fast single-player step that skips per-tick full state hashing when `bf_step_fast` is exported. */
  stepFast(steps = 1): bigint;
  stepVfx(dtSec: number): number;
  tick(): bigint;
  stateHash(): bigint;
  terrainVersion(): bigint;
  unitCount(): number;
  obstacleCount(): number;
  reset(newSeed?: bigint): void;
  readHeights(): Float32Array;
  /** The map's layers for `decodeLayers`, or `null` from a WASM build that predates them. */
  readLayers(): Float32Array | null;
  chunkCount(): number;
  readChunkInfo(chunkIndex: number): ChunkInfo | null;
  readChunkVertices(chunkIndex: number, vertexCount: number): Float32Array;
  readObstacles(): Float32Array;
  readRenderUnits(): { data: Float32Array; count: number };
  readTickProfile(): TickProfileCounters;
  readVfx(): { data: Float32Array; count: number };
  readOrderLines(): { data: Float32Array; count: number };
  readLosOverlay(): Uint8Array;
  /** Reads Fog-of-War vision bytes (`0` unexplored, `128` explored, `255` visible). */
  readVisionOverlay(): Uint8Array;
  /** Enables or disables Fog of War in the running battle session. */
  setFogOfWar(enabled: boolean): boolean;
  /** Reads custom `.glb` mesh URIs registered by the scenario (mesh codes `16 + index`). */
  readCustomMeshUris(): string[];
  readSelectedIds(): bigint[];
  /** Selects these units of the player's; returns how many are then selected. */
  selectUnits(ids: readonly bigint[], additive: boolean): number;
  /** Calls a game's own export, passing this battle's handle before `args`. */
  callExport(name: string, args: readonly (number | bigint)[]): number | bigint;
  /**
   * The JSON a game's own export writes, or `null` if it writes nothing. The export takes the
   * handle, `args` and `mut out: [u8]`, and returns the length of the whole text in bytes,
   * writing it only when `out` is long enough.
   */
  readExportJson(name: string, args: readonly (number | bigint)[]): unknown;
  /** The words a game's rules keep in `Battle.game`; empty if the build lacks the exports. */
  readGameWords(): bigint[];
  orderMoveUnits(
    ids: readonly bigint[],
    x: number,
    z: number,
    attack: boolean,
    facingYaw?: number,
    level = 0,
  ): number;
  orderFocusUnits(ids: readonly bigint[], targetRaw: bigint): number;
  orderFacingUnits(ids: readonly bigint[], yaw: number): number;
  orderStopUnits(ids: readonly bigint[]): number;
  setStanceUnits(ids: readonly bigint[], stance: number): number;
  orderMoveUnitsFor(
    faction: number,
    ids: readonly bigint[],
    x: number,
    z: number,
    attack: boolean,
    facingYaw?: number,
    level = 0,
  ): number;
  orderFocusUnitsFor(faction: number, ids: readonly bigint[], targetRaw: bigint): number;
  orderFacingUnitsFor(faction: number, ids: readonly bigint[], yaw: number): number;
  orderStopUnitsFor(faction: number, ids: readonly bigint[]): number;
  setStanceUnitsFor(faction: number, ids: readonly bigint[], stance: number): number;
  /** Live terrain sculpt brush (`mode`: `0` raise/lower, `1` flatten). */
  sculptTerrain(x: number, z: number, radius: number, deltaH: number, mode: 0 | 1): number;
  /** Live obstacle box placement (`cx, cz` center, `sx, sy, sz` extents). */
  addObstacle(cx: number, cz: number, sx: number, sy: number, sz: number): number;
  /** Live unit spawning in the running battle. Returns raw EntityId or `0n` if unavailable. */
  spawnUnit(archetype: number, faction: number, x: number, z: number, yaw: number): bigint;
  /** Advances the Space Fleet Combat theater by `steps` ticks. */
  spaceStep(steps = 1): bigint;
  /** Reads the live Space Fleet Combat JSON snapshot, or `null` if unavailable. */
  readSpaceSnapshot(): SpaceSnapshot | null;
  spaceOrderMove(shipRaw: bigint, x: number, z: number): number;
  spaceOrderAttack(shipRaw: bigint, targetRaw: bigint): number;
  /** Advances the 4X Strategic Galaxy theater by `steps` ticks. */
  galaxyStep(steps = 1): bigint;
  /** Reads the live 4X Strategic Galaxy JSON snapshot, or `null` if unavailable. */
  readGalaxySnapshot(): GalaxySnapshot | null;
  galaxyMoveFleet(faction: number, fleet: number, toPlanet: number): number;
  galaxyQueueBuild(faction: number, planet: number, kindTag: number, defId: number): number;
  galaxyLaunchInvasion(faction: number, fleet: number, planet: number): number;
  callSupportFor(faction: number, asset: number, slot: number, x: number, z: number): number;
  placeStructureFor(faction: number, defId: number, x: number, z: number): number;
  queueTrainFor(faction: number, structure: number, recipe: number): number;
  /**
   * Files the game's own command `kind` once for each of `ids` that `faction` owns, or once for no
   * unit when `ids` is empty. Returns how many were filed; 0 when the game has no such rules.
   */
  gameCommandFor(
    faction: number,
    ids: readonly bigint[],
    kind: number,
    arg: bigint,
    x: number,
    z: number,
  ): number;
  startResearchFor(faction: number, tech: number): number;
  placeStructure(defId: number, x: number, z: number): number;
  queueTrain(structure: number, recipe: number): number;
  startResearch(tech: number): number;
  setStance(stance: number): number;
  /** Exports a deterministic binary battle snapshot, or `null` if not supported by this WASM. */
  saveSnapshot(): Uint8Array | null;
  /** Restores a binary battle snapshot into the running session. */
  loadSnapshot(bytes: Uint8Array): boolean;
  /** Replaces the battle with a map file's text. Returns why it was refused, leaving the battle alone. */
  loadMap(text: string): MapRefusal | null;
  /** The running battle as a map file named `name`. */
  writeMap(name: string): string;
  /** Sets the grid points from `(x0, z0)` up to `(x1, z1)`, row by row. Returns how many changed. */
  setHeights(x0: number, z0: number, x1: number, z1: number, values: Float32Array): number;
  /** Sets the movement costs of the same points as `setHeights`, row by row. Returns how many were given. */
  setCosts(x0: number, z0: number, x1: number, z1: number, values: Uint8Array): number;
  setPlayerFaction(faction: number): void;
  pickUnit(
    origin: [number, number, number],
    dir: [number, number, number],
    toggle: boolean,
    sameType: boolean,
  ): bigint;
  hoverUnit(origin: [number, number, number], dir: [number, number, number]): bigint;
  selectBox(
    viewProj: Float32Array,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    additive: boolean,
  ): number;
  controlGroup(group: number, assign: boolean, additive: boolean): number;
  selectionCenter(): [number, number, number] | null;
  /** `level` is that of the bridge or tunnel meant (see `MapLayers.decks`), 0 for the ground. */
  orderMove(x: number, z: number, attack: boolean, facingYaw?: number, level = 0): number;
  orderFocus(targetRaw: bigint): number;
  orderFacing(yaw: number): number;
  orderStop(): number;
  callSupport(asset: number, slot: number, x: number, z: number): number;
  readHudSnapshot(): HudSnapshot | null;
  audioSampleRate(): number;
  audioSfxCount(): number;
  readAudioSfx(kind: number): Float32Array;
  /**
   * Slot tags of the units the player saw die since the last call, or `null` if the WASM build
   * predates `bf_drain_deaths`.
   */
  drainDeaths(): Uint32Array | null;
  drainAudioCues(): { data: Float32Array; count: number };
  setParam(kv: string): boolean;
  destroy(): void;
}
```

## WorldPacket

```ts
interface WorldPacket extends FramePacket {
  /** The grid of this world, which need not be the last one's. */
  grid?: GridShape & { chunkCount: number };
  stateHash: bigint;
  chunks: ChunkPacket[];
  heights: Float32Array;
  obstacles: Float32Array;
}
```

A frame with the complete terrain, for boot, reset and snapshot restore.

## formatStateHash

```ts
function formatStateHash(hash: bigint): string
```

## lerpAngle

```ts
function lerpAngle(prev: number, curr: number, alpha: number): number
```

Interpolates between two angles in radians the short way round.

## planSteps

```ts
function planSteps(accumulatedSec: number, simDt: number, maxSteps: number, msPerTick: number): number
```

How many whole ticks to run for `accumulatedSec` of battle time. When ticks are expensive, runs
fewer per packet so that the picture keeps updating.

## tauriInvoke

```ts
function tauriInvoke(): NativeInvoke | null
```

`invoke` of the Tauri shell this page runs in, or `null` in a browser.

## unitSlotTag

```ts
function unitSlotTag(flags: number): number
```

The slot tag in a unit's flags float: 0 if the simulation build predates tags.
