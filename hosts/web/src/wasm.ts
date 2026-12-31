export interface BloodWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (bytes: number, align: number) => number;
  blood_free: (ptr: number, bytes: number) => void;
  bf_create: (seed: bigint) => bigint;
  bf_destroy: (handle: bigint) => number;
  bf_step: (handle: bigint, steps: number) => bigint;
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
  bf_audio_cue_count: (handle: bigint) => number;
  bf_drain_audio_cues: (handle: bigint, ptr: number, len: number) => number;
  bf_set_param?: (handle: bigint, ptr: number, len: number) => number;
}

export const RENDER_UNIT_STRIDE_FLOATS = 16;
export const TERRAIN_VERTEX_FLOATS = 9;
export const OBSTACLE_STRIDE_FLOATS = 8;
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
}

export interface MinimapBlip {
  nx: number;
  nz: number;
  faction: number;
  selected: boolean;
  on_foot: boolean;
}

export interface HudSnapshot {
  tick: number;
  player_faction: number;
  selected_count: number;
  primary: SelectedUnitCard | null;
  factions: FactionHud[];
  abilities: AbilitySlotHud[];
  blips: MinimapBlip[];
  control_groups: number[];
}

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;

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

export class WasmSim {
  private readonly exports: BloodWasmExports;
  private handle: bigint;
  private seed: bigint;

  public readonly gridWidth: number;
  public readonly gridDepth: number;
  public readonly cellSize: number;
  public readonly originX: number;
  public readonly originZ: number;
  public readonly worldWidth: number;
  public readonly worldDepth: number;

  private readonly scratchF32: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly scratchU32: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly scratchU8: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly matBuf: ScratchBuf = { ptr: 0, bytes: 0 };
  private readonly decoder = new TextDecoder();
  private readonly encoder = new TextEncoder();

  private constructor(exports: BloodWasmExports, seed: bigint) {
    this.exports = exports;
    this.seed = seed;
    this.handle = this.exports.bf_create(seed);
    if (this.handle === 0n) {
      throw new Error(`bf_create(${seed.toString()}) returned null handle (0).`);
    }

    this.gridWidth = this.exports.bf_grid_width(this.handle);
    this.gridDepth = this.exports.bf_grid_depth(this.handle);
    if (this.gridWidth < 2 || this.gridDepth < 2) {
      throw new Error(`Invalid heightfield dimensions ${this.gridWidth} x ${this.gridDepth}.`);
    }
    this.cellSize = this.exports.bf_cell_size(this.handle);
    this.originX = this.exports.bf_origin_x(this.handle);
    this.originZ = this.exports.bf_origin_z(this.handle);
    this.worldWidth = (this.gridWidth - 1) * this.cellSize;
    this.worldDepth = (this.gridDepth - 1) * this.cellSize;

    this.ensureScratch(this.matBuf, 16 * 4);
    this.ensureScratch(this.scratchU32, 16 * 4);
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
  }

  public readHeights(): Float32Array {
    const count = this.gridWidth * this.gridDepth;
    const ptr = this.ensureScratch(this.scratchF32, count * 4);
    const written = this.exports.bf_write_heights(this.handle, ptr, count);
    const copy = new Float32Array(count);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, Math.min(count, written)));
    return copy;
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
    if (count <= 0) return new Float32Array(0);
    const floats = count * OBSTACLE_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_obstacles(this.handle, ptr, floats);
    const copy = new Float32Array(written * OBSTACLE_STRIDE_FLOATS);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written * OBSTACLE_STRIDE_FLOATS));
    return copy;
  }

  public readRenderUnits(): { data: Float32Array; count: number } {
    const count = this.exports.bf_unit_count(this.handle);
    if (count <= 0) return { data: new Float32Array(0), count: 0 };
    const floats = count * RENDER_UNIT_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_render_units(this.handle, ptr, floats);
    const copy = new Float32Array(written * RENDER_UNIT_STRIDE_FLOATS);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written * RENDER_UNIT_STRIDE_FLOATS));
    return { data: copy, count: written };
  }

  public readVfx(): { data: Float32Array; count: number } {
    const count = this.exports.bf_vfx_count(this.handle);
    if (count <= 0) return { data: new Float32Array(0), count: 0 };
    const floats = count * VFX_STRIDE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_vfx(this.handle, ptr, floats);
    const copy = new Float32Array(written * VFX_STRIDE_FLOATS);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written * VFX_STRIDE_FLOATS));
    return { data: copy, count: written };
  }

  public readOrderLines(): { data: Float32Array; count: number } {
    const count = this.exports.bf_order_line_count(this.handle);
    if (count <= 0) return { data: new Float32Array(0), count: 0 };
    const floats = count * OVERLAY_LINE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_write_order_lines(this.handle, ptr, floats);
    const copy = new Float32Array(written * OVERLAY_LINE_FLOATS);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written * OVERLAY_LINE_FLOATS));
    return { data: copy, count: written };
  }

  public readLosOverlay(): Uint8Array {
    const count = this.gridWidth * this.gridDepth;
    const ptr = this.ensureScratch(this.scratchU8, count);
    const written = this.exports.bf_write_los_overlay(this.handle, ptr, count);
    const copy = new Uint8Array(count);
    copy.set(new Uint8Array(this.exports.memory.buffer, ptr, Math.min(count, written)));
    return copy;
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

  public orderMove(x: number, z: number, attack: boolean, facingYaw?: number): number {
    const hasFacing = typeof facingYaw === 'number' && Number.isFinite(facingYaw);
    return this.exports.bf_order_move(
      this.handle,
      x,
      z,
      attack ? 1 : 0,
      hasFacing ? 1 : 0,
      hasFacing ? facingYaw! : 0,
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
    return JSON.parse(text) as HudSnapshot;
  }

  public audioSampleRate(): number {
    return this.exports.bf_audio_sample_rate();
  }

  public audioSfxCount(): number {
    return this.exports.bf_audio_sfx_count();
  }

  public readAudioSfx(kind: number): Float32Array {
    const len = this.exports.bf_audio_sfx_len(this.handle, kind);
    if (len <= 0) return new Float32Array(0);
    const ptr = this.ensureScratch(this.scratchF32, len * 4);
    const written = this.exports.bf_write_audio_sfx(this.handle, kind, ptr, len);
    const copy = new Float32Array(written);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written));
    return copy;
  }

  public drainAudioCues(): { data: Float32Array; count: number } {
    const count = this.exports.bf_audio_cue_count(this.handle);
    if (count <= 0) return { data: new Float32Array(0), count: 0 };
    const floats = count * AUDIO_CUE_FLOATS;
    const ptr = this.ensureScratch(this.scratchF32, floats * 4);
    const written = this.exports.bf_drain_audio_cues(this.handle, ptr, floats);
    const copy = new Float32Array(written * AUDIO_CUE_FLOATS);
    copy.set(new Float32Array(this.exports.memory.buffer, ptr, written * AUDIO_CUE_FLOATS));
    return { data: copy, count: written };
  }

  public setParam(kv: string): boolean {
    if (typeof this.exports.bf_set_param !== 'function') return false;
    const bytes = this.encoder.encode(kv);
    const ptr = this.ensureScratch(this.scratchU8, bytes.length);
    new Uint8Array(this.exports.memory.buffer, ptr, bytes.length).set(bytes);
    return this.exports.bf_set_param(this.handle, ptr, bytes.length) === 1;
  }

  public destroy(): void {
    for (const buf of [this.scratchF32, this.scratchU32, this.scratchU8, this.matBuf]) {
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
