import { EMPTY_TICK_PROFILE, TICK_PROFILE_U32S, type TickProfileCounters, decodeTickProfile } from './profiler';

export interface BloodWasmExports {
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

/** Floats per unit of `bf_write_render_units` (`UNIT_INSTANCE_FLOATS` in `engine/render/frame.blood`). */
export const RENDER_UNIT_STRIDE_FLOATS = 22;
export const TERRAIN_VERTEX_FLOATS = 9;
export const OBSTACLE_STRIDE_FLOATS = 8;

/**
 * Whether the box starting at float `o` is an obstacle that has been destroyed. It keeps its place in the
 * list, with no size, until another battle is loaded.
 */
export function boxFallen(boxes: ArrayLike<number>, o: number): boolean {
  return boxes[o + 3] === 0 && boxes[o + 7]! >= 0;
}
export const VFX_STRIDE_FLOATS = 12;
export const OVERLAY_LINE_FLOATS = 10;
export const AUDIO_CUE_FLOATS = 6;
export const SPECTATOR_FACTION = 0xffff_ffff;

export interface ChunkInfo {
  index: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  dirty: boolean;
  vertexCount: number;
  indexCount: number;
}

export type UnitStanceName = 'Aggressive' | 'Defensive' | 'HoldFire';

export interface SelectionHud {
  stance?: UnitStanceName;
}

export interface SelectedUnitCard {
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

export interface AbilitySlotHud {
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

export interface FactionHud {
  index: number;
  name: string;
  alive: number;
  orbital_dominance: number;
  /** What the HUD shows it in, `#rrggbb`; missing from a WASM built before this. */
  color?: string;
  /** Where `color` is not that of its units: their primary and accent colours, six numbers. */
  paint?: number[];
}

export interface MinimapBlip {
  nx: number;
  nz: number;
  faction: number;
  selected: boolean;
  on_foot: boolean;
}

export interface ResourceHud {
  index: number;
  name: string;
  amount: number;
  /** 0 when storage is unlimited. */
  max_storage: number;
}

export interface StructureHud {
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

export interface CapturePointHud {
  index: number;
  nx: number;
  nz: number;
  radius: number;
  owner: number | null;
  capturing_faction: number | null;
  progress: number;
}

export interface TechHud {
  index: number;
  name: string;
  done: boolean;
  active: boolean;
  available: boolean;
  remaining_ticks: number;
  research_ticks: number;
}

export interface ResourceCostHud {
  resource: number;
  amount: number;
}

export interface TrainRecipeHud {
  index: number;
  archetype: number;
  name: string;
  supply_cost: number;
  train_ticks: number;
  costs: ResourceCostHud[];
}

export interface StructureDefHud {
  index: number;
  name: string;
  supply_grant: number;
  build_ticks: number;
  costs: ResourceCostHud[];
  recipes: TrainRecipeHud[];
}

export interface RtsHud {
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

/** What a HUD shows, taken from the simulation about 15 times a second. */
export interface HudSnapshot {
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

export interface SpaceHardpointHud {
  kind?: string;
  name?: string;
  hp?: number;
  max_hp?: number;
  health?: number;
  max_health?: number;
  launches_left?: number;
}

export interface SpaceShipHud {
  id?: number | string;
  entity_raw?: number | string;
  def?: number;
  name?: string;
  class?: string;
  role?: string;
  class_name?: string;
  faction: number;
  x: number;
  y?: number;
  z: number;
  yaw: number;
  radius?: number;
  hull: number;
  max_hull: number;
  shields?: [number, number, number, number];
  max_shields?: [number, number, number, number];
  shield_fore?: number;
  shield_port?: number;
  shield_starboard?: number;
  shield_aft?: number;
  max_shield_fore?: number;
  max_shield_port?: number;
  max_shield_starboard?: number;
  max_shield_aft?: number;
  order?: string;
  target_x?: number;
  target_z?: number;
  target_id?: number | string;
  hardpoints?: SpaceHardpointHud[];
  hardpoints_alive?: number;
  hardpoints_total?: number;
}

export interface SpaceSnapshot {
  tick: number;
  ships: SpaceShipHud[];
  stats?: {
    shots?: number;
    shield_absorbed?: number;
    hardpoints_destroyed?: number;
    ships_destroyed?: number;
    squadrons_launched?: number;
  };
}

export interface GalaxyPlanetHud {
  index: number;
  name: string;
  x: number;
  z?: number;
  y?: number;
  owner: number;
  income_credits?: number;
  income_alloys?: number;
  garrison_count?: number;
  garrison?: number;
  station?: boolean;
  has_station?: boolean;
  defense_station?: number | null;
  build_queue_len?: number;
  queue_len?: number;
}

export interface GalaxyLaneHud {
  a: number;
  b: number;
  cost?: number;
  travel_ticks?: number;
}

export interface GalaxyFleetHud {
  index: number;
  faction: number;
  at_planet: number;
  dest_planet: number | null;
  travel_remaining: number;
  travel_total?: number;
  ships?: number;
  ship_count?: number;
  ground_forces?: number;
  ground_count?: number;
  alive?: boolean;
}

export interface GalaxyFactionHud {
  index: number;
  name: string;
  credits: number;
  alloys: number;
  diplomacy?: string;
  relation?: string;
}

export interface GalaxyDiplomacyHud {
  a: number;
  b: number;
  relation: string;
}

export interface GalaxyTriggerHud {
  kind: string;
  planet: number;
  attacker_faction?: number;
  defender_faction?: number;
}

export interface GalaxySnapshot {
  tick: number;
  factions: GalaxyFactionHud[];
  planets: GalaxyPlanetHud[];
  lanes: GalaxyLaneHud[];
  fleets: GalaxyFleetHud[];
  relations?: GalaxyDiplomacyHud[];
  diplomacy?: GalaxyDiplomacyHud[];
  triggers?: GalaxyTriggerHud[];
}

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;
const EMPTY_F32 = new Float32Array(0);

const REQUIRED_EXPORTS = [
  'memory',
  'blood_alloc',
  'blood_free',
  'bf_create',
  'bf_destroy',
  'bf_step',
  'bf_step_vfx',
  'bf_tick',
  'bf_state_hash',
  'bf_grid_width',
  'bf_grid_depth',
  'bf_cell_size',
  'bf_origin_x',
  'bf_origin_z',
  'bf_terrain_version',
  'bf_unit_count',
  'bf_write_heights',
  'bf_chunk_count',
  'bf_chunk_info',
  'bf_write_chunk_vertices',
  'bf_obstacle_count',
  'bf_write_obstacles',
  'bf_write_render_units',
  'bf_vfx_count',
  'bf_write_vfx',
  'bf_order_line_count',
  'bf_write_order_lines',
  'bf_write_los_overlay',
  'bf_set_player_faction',
  'bf_pick_unit',
  'bf_hover_unit',
  'bf_select_box',
  'bf_control_group',
  'bf_selection_center',
  'bf_order_move',
  'bf_order_focus',
  'bf_order_facing',
  'bf_order_stop',
  'bf_call_support',
  'bf_hud_json_len',
  'bf_write_hud_json',
  'bf_audio_sample_rate',
  'bf_audio_sfx_count',
  'bf_audio_sfx_len',
  'bf_write_audio_sfx',
  'bf_audio_cue_count',
  'bf_drain_audio_cues',
] as const;

export function formatStateHash(hash: bigint): string {
  return BigInt.asUintN(64, hash).toString(16).padStart(16, '0').toUpperCase();
}

interface ScratchBuf {
  ptr: number;
  bytes: number;
}

function growF32(current: Float32Array<ArrayBuffer>, needed: number): Float32Array<ArrayBuffer> {
  if (current.length >= needed) return current;
  const next = Math.max(needed, Math.max(256, current.length * 2));
  return new Float32Array(next);
}

function growU8(current: Uint8Array<ArrayBuffer>, needed: number): Uint8Array<ArrayBuffer> {
  if (current.length >= needed) return current;
  const next = Math.max(needed, Math.max(256, current.length * 2));
  return new Uint8Array(next);
}

/** Why a map was refused: the place in the file, and what is wrong there. */
export type MapRefusal = [path: string, reason: string];

/** The ground's grid. It changes only when the whole world is replaced. */
export interface GridShape {
  gridWidth: number;
  gridDepth: number;
  cellSize: number;
  originX: number;
  originZ: number;
  worldWidth: number;
  worldDepth: number;
}

const OLD_EXPORTS = 'This WASM build cannot load maps: its exports are from an older engine. Generate them again and rebuild.';

export class WasmSim {
  private readonly exports: BloodWasmExports;
  private handle: bigint;
  private seed: bigint;

  public readonly gridWidth!: number;
  public readonly gridDepth!: number;
  public readonly cellSize!: number;
  public readonly originX!: number;
  public readonly originZ!: number;
  public readonly worldWidth!: number;
  public readonly worldDepth!: number;

  // WASM-side linear memory scratch arenas
  private readonly scratchF32: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly scratchU32: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly scratchU64: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly scratchU8: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly matBuf: ScratchBuf = { ptr: 0, bytes: 0 };

  // Zero-GC JS-side reusable scratch buffers (returned as `.subarray(0, len)` views)
  private unitScratch = new Float32Array(256 * RENDER_UNIT_STRIDE_FLOATS);
  private vfxScratch = new Float32Array(512 * VFX_STRIDE_FLOATS);
  private orderScratch = new Float32Array(128 * OVERLAY_LINE_FLOATS);
  private obstacleScratch = new Float32Array(64 * OBSTACLE_STRIDE_FLOATS);
  private audioCueScratch = new Float32Array(64 * AUDIO_CUE_FLOATS);
  private visionScratch = new Uint8Array(0);
  private losScratch = new Uint8Array(0);

  private readonly unitResult = { data: EMPTY_F32 as Float32Array, count: 0 };
  private readonly vfxResult = { data: EMPTY_F32 as Float32Array, count: 0 };
  private readonly orderResult = { data: EMPTY_F32 as Float32Array, count: 0 };
  private readonly audioCueResult = { data: EMPTY_F32 as Float32Array, count: 0 };

  private readonly decoder = new TextDecoder();
  private readonly encoder = new TextEncoder();

  private constructor(exports: BloodWasmExports, seed: bigint) {
    this.exports = exports;
    this.seed = seed;
    this.handle = this.exports.bf_create(seed);
    if (this.handle === 0n) {
      throw new Error(`bf_create(${seed.toString()}) returned null handle (0).`);
    }

    this.readGrid();
    this.ensureScratch(this.matBuf, 16 * 4);
    this.ensureScratch(this.scratchU32, 16 * 4);
  }

  private readGrid(): void {
    const width = this.exports.bf_grid_width(this.handle);
    const depth = this.exports.bf_grid_depth(this.handle);
    if (width < 2 || depth < 2) {
      throw new Error(`Invalid heightfield dimensions ${width} x ${depth}.`);
    }
    const cellSize = this.exports.bf_cell_size(this.handle);
    const grid: GridShape = {
      gridWidth: width,
      gridDepth: depth,
      cellSize,
      originX: this.exports.bf_origin_x(this.handle),
      originZ: this.exports.bf_origin_z(this.handle),
      worldWidth: (width - 1) * cellSize,
      worldDepth: (depth - 1) * cellSize,
    };
    Object.assign(this, grid);
    this.visionScratch = new Uint8Array(width * depth).fill(255);
    this.losScratch = new Uint8Array(width * depth);
  }

  public static async load(url = '/bloodfront_sim.wasm', seed = 0x51a7_c0de_2026n): Promise<WasmSim> {
    let response: Response;
    try {
      response = await fetch(url, { cache: 'no-store' });
    } catch (err) {
      throw new Error(`Network error fetching ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!response.ok) {
      throw new Error(
        `Failed to fetch ${url} (HTTP ${response.status} ${response.statusText}). ` +
          `Run ./scripts/build-wasm.sh to build hosts/web/public/bloodfront_sim.wasm.`,
      );
    }

    const bytes = await response.arrayBuffer();
    const header = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
    if (
      header.length < 4 ||
      header[0] !== WASM_MAGIC[0] ||
      header[1] !== WASM_MAGIC[1] ||
      header[2] !== WASM_MAGIC[2] ||
      header[3] !== WASM_MAGIC[3]
    ) {
      throw new Error(`${url} is not a valid WebAssembly binary (missing \\0asm header).`);
    }

    const instantiated = await WebAssembly.instantiate(bytes, {});
    const rawExports = instantiated.instance.exports;

    for (const key of REQUIRED_EXPORTS) {
      if (!(key in rawExports)) {
        throw new Error(`WASM module at ${url} is missing required export "${key}".`);
      }
    }

    const exports = rawExports as unknown as BloodWasmExports;
    if (typeof exports.__wasm_call_ctors === 'function') {
      exports.__wasm_call_ctors();
    }
    return new WasmSim(exports, seed);
  }

  private ensureScratch(buf: ScratchBuf, minBytes: number): number {
    const aligned = Math.max(64, Math.ceil(minBytes / 16) * 16);
    if (buf.ptr !== 0 && buf.bytes >= aligned) return buf.ptr;
    if (buf.ptr !== 0) {
      this.exports.blood_free(buf.ptr, buf.bytes);
    }
    const nextBytes = Math.max(aligned, buf.bytes * 2);
    const ptr = this.exports.blood_alloc(nextBytes, 16) >>> 0;
    if (ptr === 0) {
      throw new Error(`blood_alloc(${nextBytes}, 16) failed.`);
    }
    buf.ptr = ptr;
    buf.bytes = nextBytes;
    return ptr;
  }

  public step(steps = 1): bigint {
    return BigInt.asUintN(64, this.exports.bf_step(this.handle, steps));
  }

  /** Fast single-player step that skips per-tick full state hashing when `bf_step_fast` is exported. */
  public stepFast(steps = 1): bigint {
    if (typeof this.exports.bf_step_fast === 'function') {
      return BigInt.asUintN(64, this.exports.bf_step_fast(this.handle, steps));
    }
    return this.step(steps);
  }

  public stepVfx(dtSec: number): number {
    return this.exports.bf_step_vfx(this.handle, dtSec);
  }

  public tick(): bigint {
    return BigInt.asUintN(64, this.exports.bf_tick(this.handle));
  }

  public stateHash(): bigint {
    return BigInt.asUintN(64, this.exports.bf_state_hash(this.handle));
  }

  public terrainVersion(): bigint {
    return BigInt.asUintN(64, this.exports.bf_terrain_version(this.handle));
  }

  public unitCount(): number {
    return this.exports.bf_unit_count(this.handle);
  }

  public obstacleCount(): number {
    return this.exports.bf_obstacle_count(this.handle);
  }

  public reset(newSeed?: bigint): void {
    const targetSeed = newSeed ?? this.seed;
    if (this.handle !== 0n) {
      this.exports.bf_destroy(this.handle);
      this.handle = 0n;
    }
    this.seed = targetSeed;
    this.handle = this.exports.bf_create(targetSeed);
    if (this.handle === 0n) {
      throw new Error(`bf_create(${targetSeed.toString()}) failed during reset.`);
    }
    this.readGrid();
  }

  public readHeights(): Float32Array {
    const count = this.gridWidth * this.gridDepth;
    const ptr = this.ensureScratch(this.scratchF32, count * 4);
    const written = this.exports.bf_write_heights(this.handle, ptr, count);
    const copy = new Float32Array(count);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, Math.min(count, written)));
    return copy;
  }

  /** The map's layers for `decodeLayers`, or `null` from a WASM build that predates them. */
  public readLayers(): Float32Array | null {
    const { bf_layer_floats, bf_write_layers } = this.exports;
    if (typeof bf_layer_floats !== 'function' || typeof bf_write_layers !== 'function') return null;
    const count = bf_layer_floats(this.handle);
    const ptr = this.ensureScratch(this.scratchF32, count * 4);
    const written = bf_write_layers(this.handle, ptr, count);
    return new Float32Array(this.exports.memory.buffer, ptr, written).slice();
  }

  public chunkCount(): number {
    return this.exports.bf_chunk_count(this.handle);
  }

  public readChunkInfo(chunkIndex: number): ChunkInfo | null {
    const ptr = this.ensureScratch(this.scratchU32, 7 * 4);
    if (this.exports.bf_chunk_info(this.handle, chunkIndex, ptr, 7) !== 7) return null;
    const u = new Uint32Array(this.exports.memory.buffer, ptr, 7);
    return {
      index: chunkIndex,
      minX: u[0]!,
      minZ: u[1]!,
      maxX: u[2]!,
      maxZ: u[3]!,
      dirty: u[4]! !== 0,
      vertexCount: u[5]!,
      indexCount: u[6]!,
    };
  }

  public readChunkVertices(chunkIndex: number, vertexCount: number): Float32Array {
    const floats = vertexCount * TERRAIN_VERTEX_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_chunk_vertices(this.handle, chunkIndex, ptr, floats);
    const copy = new Float32Array(written);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written));
    return copy;
  }

  public readObstacles(): Float32Array {
    const count = this.exports.bf_obstacle_count(this.handle);
    if (count <= 0) return EMPTY_F32;
    const floats = count * OBSTACLE_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_obstacles(this.handle, ptr, floats);
    const outFloats = written * OBSTACLE_STRIDE_FLOATS;
    this.obstacleScratch = growF32(this.obstacleScratch, outFloats);
    this.obstacleScratch.set(new Float32Array(this.exports.memory.buffer, ptr, outFloats));
    return this.obstacleScratch.subarray(0, outFloats);
  }

  public readRenderUnits(): { data: Float32Array; count: number } {
    const count = this.exports.bf_unit_count(this.handle);
    if (count <= 0) {
      this.unitResult.data = EMPTY_F32;
      this.unitResult.count = 0;
      return this.unitResult;
    }
    const floats = count * RENDER_UNIT_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_render_units(this.handle, ptr, floats);
    const outFloats = written * RENDER_UNIT_STRIDE_FLOATS;
    this.unitScratch = growF32(this.unitScratch, outFloats);
    this.unitScratch.set(new Float32Array(this.exports.memory.buffer, ptr, outFloats));
    this.unitResult.data = this.unitScratch.subarray(0, outFloats);
    this.unitResult.count = written;
    return this.unitResult;
  }

  public readTickProfile(): TickProfileCounters {
    if (typeof this.exports.bf_write_tick_profile !== 'function') {
      return { ...EMPTY_TICK_PROFILE };
    }
    const ptr = this.ensureScratch(this.scratchF32, TICK_PROFILE_U32S * 4);
    const written = this.exports.bf_write_tick_profile(this.handle, ptr, TICK_PROFILE_U32S);
    if (written < TICK_PROFILE_U32S) return { ...EMPTY_TICK_PROFILE };
    return decodeTickProfile(new Uint32Array(this.exports.memory.buffer, ptr, TICK_PROFILE_U32S));
  }

  public readVfx(): { data: Float32Array; count: number } {
    const count = this.exports.bf_vfx_count(this.handle);
    if (count <= 0) {
      this.vfxResult.data = EMPTY_F32;
      this.vfxResult.count = 0;
      return this.vfxResult;
    }
    const floats = count * VFX_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_vfx(this.handle, ptr, floats);
    const outFloats = written * VFX_STRIDE_FLOATS;
    this.vfxScratch = growF32(this.vfxScratch, outFloats);
    this.vfxScratch.set(new Float32Array(this.exports.memory.buffer, ptr, outFloats));
    this.vfxResult.data = this.vfxScratch.subarray(0, outFloats);
    this.vfxResult.count = written;
    return this.vfxResult;
  }

  public readOrderLines(): { data: Float32Array; count: number } {
    const count = this.exports.bf_order_line_count(this.handle);
    if (count <= 0) {
      this.orderResult.data = EMPTY_F32;
      this.orderResult.count = 0;
      return this.orderResult;
    }
    const floats = count * OVERLAY_LINE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_order_lines(this.handle, ptr, floats);
    const outFloats = written * OVERLAY_LINE_FLOATS;
    this.orderScratch = growF32(this.orderScratch, outFloats);
    this.orderScratch.set(new Float32Array(this.exports.memory.buffer, ptr, outFloats));
    this.orderResult.data = this.orderScratch.subarray(0, outFloats);
    this.orderResult.count = written;
    return this.orderResult;
  }

  public readLosOverlay(): Uint8Array {
    const count = this.gridWidth * this.gridDepth;
    const ptr = this.ensureScratch(this.scratchU8, count);
    const written = this.exports.bf_write_los_overlay(this.handle, ptr, count);
    this.losScratch = growU8(this.losScratch, count);
    this.losScratch.set(new Uint8Array(this.exports.memory.buffer, ptr, Math.min(count, written)));
    return this.losScratch.subarray(0, count);
  }

  /** Reads Fog-of-War vision bytes (`0` unexplored, `128` explored, `255` visible). */
  public readVisionOverlay(): Uint8Array {
    const count = this.gridWidth * this.gridDepth;
    this.visionScratch = growU8(this.visionScratch, count);
    const view = this.visionScratch.subarray(0, count);
    if (typeof this.exports.bf_write_vision_overlay !== 'function') {
      view.fill(255);
      return view;
    }
    const ptr = this.ensureScratch(this.scratchU8, count);
    const written = this.exports.bf_write_vision_overlay(this.handle, ptr, count);
    if (written > 0) {
      view.set(new Uint8Array(this.exports.memory.buffer, ptr, Math.min(count, written)));
    } else {
      view.fill(255);
    }
    return view;
  }

  /** Enables or disables Fog of War in the running battle session. */
  public setFogOfWar(enabled: boolean): boolean {
    return (this.exports.bf_set_fog_of_war?.(this.handle, enabled ? 1 : 0) ?? 0) !== 0;
  }

  /** Reads custom `.glb` mesh URIs registered by the scenario (mesh codes `16 + index`). */
  public readCustomMeshUris(): string[] {
    const count = this.exports.bf_custom_mesh_count?.(this.handle) ?? 0;
    if (count <= 0 || typeof this.exports.bf_write_custom_mesh_uri !== 'function') return [];
    const uris: string[] = [];
    const cap = 1024;
    const ptr = this.ensureScratch(this.scratchU8, cap);
    for (let i = 0; i < count; i++) {
      const n = this.exports.bf_write_custom_mesh_uri(this.handle, i, ptr, cap);
      if (n > 0) {
        uris.push(this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, n)));
      }
    }
    return uris;
  }

  private writeEntityIdsScratch(ids: readonly bigint[]): { ptr: number; len: number } {
    if (ids.length === 0) return { ptr: 0, len: 0 };
    const ptr = this.ensureScratch(this.scratchU64, ids.length * 8);
    const view = new BigUint64Array(this.exports.memory.buffer, ptr, ids.length);
    for (let i = 0; i < ids.length; i++) {
      view[i] = BigInt.asUintN(64, ids[i]!);
    }
    return { ptr, len: ids.length };
  }

  public readSelectedIds(): bigint[] {
    return this.readWords(this.exports.bf_selected_count, this.exports.bf_write_selected_ids);
  }

  /** Selects these units of the player's; returns how many are then selected. */
  public selectUnits(ids: readonly bigint[], additive: boolean): number {
    if (typeof this.exports.bf_select_units !== 'function') return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_select_units(this.handle, ptr, len, additive ? 1 : 0);
  }

  /** Calls a game's own export, passing this battle's handle before `args`. */
  public callExport(name: string, args: readonly (number | bigint)[]): number | bigint {
    return this.gameExport(name, args.length + 1)(this.handle, ...args);
  }

  /**
   * The JSON a game's own export writes, or `null` if it writes nothing. The export takes the
   * handle, `args` and `mut out: [u8]`, and returns the length of the whole text in bytes,
   * writing it only when `out` is long enough.
   */
  public readExportJson(name: string, args: readonly (number | bigint)[]): unknown {
    // The buffer is two parameters to WASM: where it is and how long.
    const write = this.gameExport(name, args.length + 3);
    let cap = Math.max(this.scratchU8.bytes, 4096);
    for (;;) {
      const ptr = this.ensureScratch(this.scratchU8, cap);
      const len = Number(write(this.handle, ...args, ptr, cap)) >>> 0;
      if (len === 0) return null;
      if (len <= cap) return JSON.parse(this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len)));
      cap = len;
    }
  }

  private gameExport(name: string, params: number): (...args: (number | bigint)[]) => number | bigint {
    const found = (this.exports as unknown as Record<string, unknown>)[name];
    if (typeof found !== 'function') {
      throw new Error(`The simulation build has no export "${name}". Add @export("${name}") to your .blood package and rebuild.`);
    }
    // WASM would quietly turn a missing argument into zero and drop an extra one.
    if (found.length !== params) {
      throw new Error(`Export "${name}" takes ${found.length} WASM parameters, but this call passes ${params}.`);
    }
    return found as (...args: (number | bigint)[]) => number | bigint;
  }

  /** The words a game's rules keep in `Battle.game`; empty if the build lacks the exports. */
  public readGameWords(): bigint[] {
    return this.readWords(this.exports.bf_game_word_count, this.exports.bf_write_game_words);
  }

  private readWords(
    countOf: BloodWasmExports['bf_selected_count'],
    write: BloodWasmExports['bf_write_selected_ids'],
  ): bigint[] {
    if (typeof countOf !== 'function' || typeof write !== 'function') return [];
    const count = countOf(this.handle);
    if (count <= 0) return [];
    const ptr = this.ensureScratch(this.scratchU64, count * 8);
    const written = write(this.handle, ptr, count);
    if (written <= 0) return [];
    const view = new BigUint64Array(this.exports.memory.buffer, ptr, Math.min(count, written));
    const out: bigint[] = new Array(view.length);
    for (let i = 0; i < view.length; i++) {
      out[i] = BigInt.asUintN(64, view[i]!);
    }
    return out;
  }

  public orderMoveUnits(
    ids: readonly bigint[],
    x: number,
    z: number,
    attack: boolean,
    facingYaw?: number,
    level = 0,
  ): number {
    if (typeof this.exports.bf_order_move_units !== 'function') {
      return this.orderMove(x, z, attack, facingYaw, level);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    const hasFacing = typeof facingYaw === 'number' && Number.isFinite(facingYaw);
    return this.exports.bf_order_move_units(
      this.handle,
      ptr,
      len,
      x,
      z,
      attack ? 1 : 0,
      hasFacing ? 1 : 0,
      hasFacing ? facingYaw! : 0,
      level,
    );
  }

  public orderFocusUnits(ids: readonly bigint[], targetRaw: bigint): number {
    if (typeof this.exports.bf_order_focus_units !== 'function') {
      return this.orderFocus(targetRaw);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_focus_units(this.handle, ptr, len, targetRaw);
  }

  public orderFacingUnits(ids: readonly bigint[], yaw: number): number {
    if (typeof this.exports.bf_order_facing_units !== 'function') {
      return this.orderFacing(yaw);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_facing_units(this.handle, ptr, len, yaw);
  }

  public orderStopUnits(ids: readonly bigint[]): number {
    if (typeof this.exports.bf_order_stop_units !== 'function') {
      return this.orderStop();
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_stop_units(this.handle, ptr, len);
  }

  public setStanceUnits(ids: readonly bigint[], stance: number): number {
    if (typeof this.exports.bf_set_stance_units !== 'function') {
      return this.setStance(stance);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_set_stance_units(this.handle, ptr, len, stance >>> 0);
  }

  public orderMoveUnitsFor(
    faction: number,
    ids: readonly bigint[],
    x: number,
    z: number,
    attack: boolean,
    facingYaw?: number,
    level = 0,
  ): number {
    if (typeof this.exports.bf_order_move_units_for !== 'function') {
      return this.orderMoveUnits(ids, x, z, attack, facingYaw, level);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    const hasFacing = typeof facingYaw === 'number' && Number.isFinite(facingYaw);
    return this.exports.bf_order_move_units_for(
      this.handle,
      faction >>> 0,
      ptr,
      len,
      x,
      z,
      attack ? 1 : 0,
      hasFacing ? 1 : 0,
      hasFacing ? facingYaw! : 0,
      level,
    );
  }

  public orderFocusUnitsFor(faction: number, ids: readonly bigint[], targetRaw: bigint): number {
    if (typeof this.exports.bf_order_focus_units_for !== 'function') {
      return this.orderFocusUnits(ids, targetRaw);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_focus_units_for(this.handle, faction >>> 0, ptr, len, targetRaw);
  }

  public orderFacingUnitsFor(faction: number, ids: readonly bigint[], yaw: number): number {
    if (typeof this.exports.bf_order_facing_units_for !== 'function') {
      return this.orderFacingUnits(ids, yaw);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_facing_units_for(this.handle, faction >>> 0, ptr, len, yaw);
  }

  public orderStopUnitsFor(faction: number, ids: readonly bigint[]): number {
    if (typeof this.exports.bf_order_stop_units_for !== 'function') {
      return this.orderStopUnits(ids);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_order_stop_units_for(this.handle, faction >>> 0, ptr, len);
  }

  public setStanceUnitsFor(faction: number, ids: readonly bigint[], stance: number): number {
    if (typeof this.exports.bf_set_stance_units_for !== 'function') {
      return this.setStanceUnits(ids, stance);
    }
    if (ids.length === 0) return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_set_stance_units_for(this.handle, faction >>> 0, ptr, len, stance >>> 0);
  }

  /** Live terrain sculpt brush (`mode`: `0` raise/lower, `1` flatten). */
  public sculptTerrain(x: number, z: number, radius: number, deltaH: number, mode: 0 | 1): number {
    return this.exports.bf_sculpt_terrain?.(this.handle, x, z, radius, deltaH, mode) ?? 0;
  }

  /** Live obstacle box placement (`cx, cz` center, `sx, sy, sz` extents). */
  public addObstacle(cx: number, cz: number, sx: number, sy: number, sz: number): number {
    return this.exports.bf_add_obstacle?.(this.handle, cx, cz, sx, sy, sz) ?? 0;
  }

  /** Live unit spawning in the running battle. Returns raw EntityId or `0n` if unavailable. */
  public spawnUnit(archetype: number, faction: number, x: number, z: number, yaw: number): bigint {
    if (typeof this.exports.bf_spawn_unit !== 'function') return 0n;
    return BigInt.asUintN(
      64,
      this.exports.bf_spawn_unit(this.handle, archetype >>> 0, faction >>> 0, x, z, yaw),
    );
  }

  /** Advances the Space Fleet Combat theater by `steps` ticks. */
  public spaceStep(steps = 1): bigint {
    if (typeof this.exports.bf_space_step !== 'function') return 0n;
    return BigInt.asUintN(64, this.exports.bf_space_step(this.handle, steps));
  }

  /** Reads the live Space Fleet Combat JSON snapshot, or `null` if unavailable. */
  public readSpaceSnapshot(): SpaceSnapshot | null {
    if (
      typeof this.exports.bf_space_json_len !== 'function' ||
      typeof this.exports.bf_write_space_json !== 'function'
    ) {
      return null;
    }
    const len = this.exports.bf_space_json_len(this.handle);
    if (len <= 0) return null;
    const ptr = this.ensureScratch(this.scratchU8, len);
    const written = this.exports.bf_write_space_json(this.handle, ptr, len);
    if (written <= 0) return null;
    const text = this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, written));
    return JSON.parse(text) as SpaceSnapshot;
  }

  public spaceOrderMove(shipRaw: bigint, x: number, z: number): number {
    return this.exports.bf_space_order_move?.(this.handle, BigInt.asUintN(64, shipRaw), x, z) ?? 0;
  }

  public spaceOrderAttack(shipRaw: bigint, targetRaw: bigint): number {
    return (
      this.exports.bf_space_order_attack?.(
        this.handle,
        BigInt.asUintN(64, shipRaw),
        BigInt.asUintN(64, targetRaw),
      ) ?? 0
    );
  }

  /** Advances the 4X Strategic Galaxy theater by `steps` ticks. */
  public galaxyStep(steps = 1): bigint {
    if (typeof this.exports.bf_galaxy_step !== 'function') return 0n;
    return BigInt.asUintN(64, this.exports.bf_galaxy_step(this.handle, steps));
  }

  /** Reads the live 4X Strategic Galaxy JSON snapshot, or `null` if unavailable. */
  public readGalaxySnapshot(): GalaxySnapshot | null {
    if (
      typeof this.exports.bf_galaxy_json_len !== 'function' ||
      typeof this.exports.bf_write_galaxy_json !== 'function'
    ) {
      return null;
    }
    const len = this.exports.bf_galaxy_json_len(this.handle);
    if (len <= 0) return null;
    const ptr = this.ensureScratch(this.scratchU8, len);
    const written = this.exports.bf_write_galaxy_json(this.handle, ptr, len);
    if (written <= 0) return null;
    const text = this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, written));
    return JSON.parse(text) as GalaxySnapshot;
  }

  public galaxyMoveFleet(faction: number, fleet: number, toPlanet: number): number {
    return (
      this.exports.bf_galaxy_move_fleet?.(
        this.handle,
        faction >>> 0,
        fleet >>> 0,
        toPlanet >>> 0,
      ) ?? 0
    );
  }

  public galaxyQueueBuild(faction: number, planet: number, kindTag: number, defId: number): number {
    return (
      this.exports.bf_galaxy_queue_build?.(
        this.handle,
        faction >>> 0,
        planet >>> 0,
        kindTag >>> 0,
        defId >>> 0,
      ) ?? 0
    );
  }

  public galaxyLaunchInvasion(faction: number, fleet: number, planet: number): number {
    return (
      this.exports.bf_galaxy_launch_invasion?.(
        this.handle,
        faction >>> 0,
        fleet >>> 0,
        planet >>> 0,
      ) ?? 0
    );
  }

  public callSupportFor(faction: number, asset: number, slot: number, x: number, z: number): number {
    if (typeof this.exports.bf_call_support_for !== 'function') {
      return this.callSupport(asset, slot, x, z);
    }
    return this.exports.bf_call_support_for(
      this.handle,
      faction >>> 0,
      asset >>> 0,
      slot >>> 0,
      x,
      z,
    );
  }

  public placeStructureFor(faction: number, defId: number, x: number, z: number): number {
    if (typeof this.exports.bf_place_structure_for !== 'function') {
      return this.placeStructure(defId, x, z);
    }
    return this.exports.bf_place_structure_for(this.handle, faction >>> 0, defId >>> 0, x, z);
  }

  public queueTrainFor(faction: number, structure: number, recipe: number): number {
    if (typeof this.exports.bf_queue_train_for !== 'function') {
      return this.queueTrain(structure, recipe);
    }
    return this.exports.bf_queue_train_for(this.handle, faction >>> 0, structure >>> 0, recipe >>> 0);
  }

  /**
   * Files the game's own command `kind` once for each of `ids` that `faction` owns, or once for no
   * unit when `ids` is empty. Returns how many were filed; 0 when the game has no such rules.
   */
  public gameCommandFor(
    faction: number,
    ids: readonly bigint[],
    kind: number,
    arg: bigint,
    x: number,
    z: number,
  ): number {
    if (typeof this.exports.bf_game_command_for !== 'function') return 0;
    const { ptr, len } = this.writeEntityIdsScratch(ids);
    return this.exports.bf_game_command_for(this.handle, faction >>> 0, ptr, len, kind >>> 0, arg, x, z);
  }

  public startResearchFor(faction: number, tech: number): number {
    if (typeof this.exports.bf_start_research_for !== 'function') {
      return this.startResearch(tech);
    }
    return this.exports.bf_start_research_for(this.handle, faction >>> 0, tech >>> 0);
  }

  public placeStructure(defId: number, x: number, z: number): number {
    return this.exports.bf_place_structure?.(this.handle, defId >>> 0, x, z) ?? 0;
  }

  public queueTrain(structure: number, recipe: number): number {
    return this.exports.bf_queue_train?.(this.handle, structure >>> 0, recipe >>> 0) ?? 0;
  }

  public startResearch(tech: number): number {
    return this.exports.bf_start_research?.(this.handle, tech >>> 0) ?? 0;
  }

  public setStance(stance: number): number {
    return this.exports.bf_set_stance?.(this.handle, stance >>> 0) ?? 0;
  }

  /** Exports a deterministic binary battle snapshot, or `null` if not supported by this WASM. */
  public saveSnapshot(): Uint8Array | null {
    if (
      typeof this.exports.bf_save_snapshot_len !== 'function' ||
      typeof this.exports.bf_write_snapshot !== 'function'
    ) {
      return null;
    }
    const len = this.exports.bf_save_snapshot_len(this.handle);
    if (len <= 0) return null;
    const ptr = this.ensureScratch(this.scratchU8, len);
    const written = this.exports.bf_write_snapshot(this.handle, ptr, len);
    if (written <= 0) return null;
    const out = new Uint8Array(written);
    out.set(new Uint8Array(this.exports.memory.buffer, ptr, written));
    return out;
  }

  /** Restores a binary battle snapshot into the running session. */
  public loadSnapshot(bytes: Uint8Array): boolean {
    if (typeof this.exports.bf_load_snapshot !== 'function' || bytes.length === 0) return false;
    const ptr = this.ensureScratch(this.scratchU8, bytes.length);
    new Uint8Array(this.exports.memory.buffer, ptr, bytes.length).set(bytes);
    return this.exports.bf_load_snapshot(this.handle, ptr, bytes.length) !== 0;
  }

  /** Replaces the battle with a map file's text. Returns why it was refused, leaving the battle alone. */
  public loadMap(text: string): MapRefusal | null {
    const { bf_load_map: load, bf_map_bytes_len: length } = this.exports;
    if (!load || !length) throw new Error(OLD_EXPORTS);
    const [ptr, len] = this.passText(text);
    if (load(this.handle, ptr, len) === 0) {
      return JSON.parse(this.readMapText(length(this.handle))) as MapRefusal;
    }
    this.readGrid();
    return null;
  }

  /** The running battle as a map file named `name`. */
  public writeMap(name: string): string {
    const write = this.exports.bf_map_json_len;
    if (!write) throw new Error(OLD_EXPORTS);
    const [ptr, len] = this.passText(name);
    return this.readMapText(write(this.handle, ptr, len));
  }

  /** Sets the grid points from `(x0, z0)` up to `(x1, z1)`, row by row. Returns how many changed. */
  public setHeights(x0: number, z0: number, x1: number, z1: number, values: Float32Array): number {
    const set = this.exports.bf_set_heights;
    if (!set) throw new Error(OLD_EXPORTS);
    const ptr = this.ensureScratch(this.scratchF32, values.length * 4);
    new Float32Array(this.exports.memory.buffer, ptr, values.length).set(values);
    return set(this.handle, x0, z0, x1, z1, ptr, values.length);
  }

  /** Sets the movement costs of the same points as `setHeights`, row by row. Returns how many were given. */
  public setCosts(x0: number, z0: number, x1: number, z1: number, values: Uint8Array): number {
    const set = this.exports.bf_set_costs;
    if (!set) throw new Error(OLD_EXPORTS);
    const ptr = this.ensureScratch(this.scratchU8, values.length);
    new Uint8Array(this.exports.memory.buffer, ptr, values.length).set(values);
    return set(this.handle, x0, z0, x1, z1, ptr, values.length);
  }

  private passText(text: string): [ptr: number, len: number] {
    const bytes = this.encoder.encode(text);
    const ptr = this.ensureScratch(this.scratchU8, bytes.length);
    new Uint8Array(this.exports.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  }

  private readMapText(len: number): string {
    const ptr = this.ensureScratch(this.scratchU8, len);
    const written = this.exports.bf_write_map_json?.(this.handle, ptr, len) ?? 0;
    return this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, written));
  }

  public setPlayerFaction(faction: number): void {
    this.exports.bf_set_player_faction(this.handle, faction >>> 0);
  }

  public pickUnit(
    origin: [number, number, number],
    dir: [number, number, number],
    toggle: boolean,
    sameType: boolean,
  ): bigint {
    return BigInt.asUintN(
      64,
      this.exports.bf_pick_unit(
        this.handle,
        origin[0],
        origin[1],
        origin[2],
        dir[0],
        dir[1],
        dir[2],
        toggle ? 1 : 0,
        sameType ? 1 : 0,
      ),
    );
  }

  public hoverUnit(origin: [number, number, number], dir: [number, number, number]): bigint {
    return BigInt.asUintN(
      64,
      this.exports.bf_hover_unit(
        this.handle,
        origin[0],
        origin[1],
        origin[2],
        dir[0],
        dir[1],
        dir[2],
      ),
    );
  }

  public selectBox(
    viewProj: Float32Array,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    additive: boolean,
  ): number {
    const ptr = this.ensureScratch(this.matBuf, 16 * 4);
    new Float32Array(this.exports.memory.buffer, ptr, 16).set(viewProj);
    return this.exports.bf_select_box(
      this.handle,
      ptr,
      16,
      minX,
      minY,
      maxX,
      maxY,
      additive ? 1 : 0,
    );
  }

  public controlGroup(group: number, assign: boolean, additive: boolean): number {
    return this.exports.bf_control_group(this.handle, group, assign ? 1 : 0, additive ? 1 : 0);
  }

  public selectionCenter(): [number, number, number] | null {
    const ptr = this.ensureScratch(this.scratchF32, 3 * 4);
    if (this.exports.bf_selection_center(this.handle, ptr, 3) === 0) return null;
    const v = new Float32Array(this.exports.memory.buffer, ptr, 3);
    return [v[0]!, v[1]!, v[2]!];
  }

  /** `level` is that of the bridge or tunnel meant (see `MapLayers.decks`), 0 for the ground. */
  public orderMove(x: number, z: number, attack: boolean, facingYaw?: number, level = 0): number {
    const hasFacing = typeof facingYaw === 'number' && Number.isFinite(facingYaw);
    return this.exports.bf_order_move(
      this.handle,
      x,
      z,
      attack ? 1 : 0,
      hasFacing ? 1 : 0,
      hasFacing ? facingYaw! : 0,
      level,
    );
  }

  public orderFocus(targetRaw: bigint): number {
    return this.exports.bf_order_focus(this.handle, targetRaw);
  }

  public orderFacing(yaw: number): number {
    return this.exports.bf_order_facing(this.handle, yaw);
  }

  public orderStop(): number {
    return this.exports.bf_order_stop(this.handle);
  }

  public callSupport(asset: number, slot: number, x: number, z: number): number {
    return this.exports.bf_call_support(this.handle, asset, slot, x, z);
  }

  public readHudSnapshot(): HudSnapshot | null {
    const len = this.exports.bf_hud_json_len(this.handle);
    if (len <= 0) return null;
    const ptr = this.ensureScratch(this.scratchU8, len);
    const written = this.exports.bf_write_hud_json(this.handle, ptr, len);
    if (written <= 0) return null;
    const text = this.decoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, written));
    const snapshot = JSON.parse(text) as HudSnapshot;
    const gameWords = this.readGameWords();
    if (gameWords.length > 0) snapshot.gameWords = gameWords;
    return snapshot;
  }

  public audioSampleRate(): number {
    return this.exports.bf_audio_sample_rate();
  }

  public audioSfxCount(): number {
    return this.exports.bf_audio_sfx_count();
  }

  public readAudioSfx(kind: number): Float32Array {
    const len = this.exports.bf_audio_sfx_len(this.handle, kind);
    if (len <= 0) return EMPTY_F32;
    const ptr = this.ensureScratch(this.scratchF32, len * 4);
    const written = this.exports.bf_write_audio_sfx(this.handle, kind, ptr, len);
    const copy = new Float32Array(written);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written));
    return copy;
  }

  /**
   * Slot tags of the units the player saw die since the last call, or `null` if the WASM build
   * predates `bf_drain_deaths`.
   */
  public drainDeaths(): Uint32Array | null {
    const { bf_death_count, bf_drain_deaths } = this.exports;
    if (typeof bf_death_count !== 'function' || typeof bf_drain_deaths !== 'function') return null;
    const count = bf_death_count(this.handle);
    if (count <= 0) return new Uint32Array(0);
    const ptr = this.ensureScratch(this.scratchF32, count * 4);
    const written = bf_drain_deaths(this.handle, ptr, count);
    return new Uint32Array(this.exports.memory.buffer, ptr, written).slice();
  }

  public drainAudioCues(): { data: Float32Array; count: number } {
    const count = this.exports.bf_audio_cue_count(this.handle);
    if (count <= 0) {
      this.audioCueResult.data = EMPTY_F32;
      this.audioCueResult.count = 0;
      return this.audioCueResult;
    }
    const floats = count * AUDIO_CUE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_drain_audio_cues(this.handle, ptr, floats);
    const outFloats = written * AUDIO_CUE_FLOATS;
    this.audioCueScratch = growF32(this.audioCueScratch, outFloats);
    this.audioCueScratch.set(new Float32Array(this.exports.memory.buffer, ptr, outFloats));
    this.audioCueResult.data = this.audioCueScratch.subarray(0, outFloats);
    this.audioCueResult.count = written;
    return this.audioCueResult;
  }

  public setParam(kv: string): boolean {
    if (typeof this.exports.bf_set_param !== 'function') return false;
    const bytes = this.encoder.encode(kv);
    const ptr = this.ensureScratch(this.scratchU8, bytes.length);
    new Uint8Array(this.exports.memory.buffer, ptr, bytes.length).set(bytes);
    return this.exports.bf_set_param(this.handle, ptr, bytes.length) === 1;
  }

  public destroy(): void {
    for (const buf of [this.scratchF32, this.scratchU32, this.scratchU64, this.scratchU8, this.matBuf]) {
      if (buf.ptr !== 0) {
        this.exports.blood_free(buf.ptr, buf.bytes);
        buf.ptr = 0;
        buf.bytes = 0;
      }
    }
    if (this.handle !== 0n) {
      this.exports.bf_destroy(this.handle);
      this.handle = 0n;
    }
  }
}
