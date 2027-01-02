// Simulation host: owns a `WasmSim` and turns it into self-contained, transferable packets.
//
// Loaded as a dedicated module worker this file runs the battle off the render thread. Imported
// from the main thread it only supplies `SimHost` + the message types, which `SimClient` uses
// directly for its main-thread fallback, so both modes execute exactly the same code.
//
// Every message goes through one FIFO channel: a command posted before a tick is always applied
// before that tick, and replies come back in the order the requests were made.

import { EMPTY_TICK_PROFILE, type TickProfileCounters } from './profiler';
import { type ChunkInfo, type GridShape, type HudSnapshot, type MapRefusal, OBSTACLE_STRIDE_FLOATS, WasmSim } from './wasm';

/** One unit of work for the render loop's pipelined tick. `steps: 0` only refreshes the frame. */
export interface TickRequest {
  steps: number;
  /** Seconds of VFX time to advance when `steps` is 0 (stepping the battle advances VFX itself). */
  dtSec: number;
  useFastStep: boolean;
  wantOrders: boolean;
  wantLos: boolean;
  wantVision: boolean;
  wantHud: boolean;
  wantHash: boolean;
  terrainVersionKnown: bigint;
  obstacleCountKnown: number;
}

export interface ChunkPacket {
  info: ChunkInfo;
  vertices: Float32Array;
}

/**
 * Everything the renderer needs for one frame. Nullable fields are sent only when they changed.
 *
 * The `FRAME_STREAMS` arrays are on loan: once a newer packet has arrived, the next tick request
 * hands their buffers back to the host. Copy them to keep them longer (`visionBytes` stays valid
 * until newer vision bytes arrive).
 */
export interface FramePacket {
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

/** A frame with the complete terrain, for boot, reset and snapshot restore. */
export interface WorldPacket extends FramePacket {
  /** The grid of this world, which need not be the last one's. */
  grid?: GridShape & { chunkCount: number };
  stateHash: bigint;
  chunks: ChunkPacket[];
  heights: Float32Array;
  obstacles: Float32Array;
}

export interface BootPacket {
  gridWidth: number;
  gridDepth: number;
  cellSize: number;
  originX: number;
  originZ: number;
  worldWidth: number;
  worldDepth: number;
  chunkCount: number;
  customMeshUris: string[];
  audioSampleRate: number;
  audioSfxCount: number;
  initialHeights: Float32Array;
  initialChunks: ChunkPacket[];
  obstacles: Float32Array;
  initialFrame: WorldPacket;
}

/**
 * A loaded map, or why it was refused. With `rebuilt` the grid changed and `world` holds all of its
 * terrain; otherwise only the chunks that differ from the battle before.
 */
export type MapReply = { refused: MapRefusal } | { world: WorldPacket; rebuilt: boolean };

export function sameGrid(a: GridShape, b: GridShape): boolean {
  return a.gridWidth === b.gridWidth && a.gridDepth === b.gridDepth && a.cellSize === b.cellSize
    && a.originX === b.originX && a.originZ === b.originZ;
}

export function gridOf(sim: GridShape & { chunkCount: number | (() => number) }): NonNullable<WorldPacket['grid']> {
  const { gridWidth, gridDepth, cellSize, originX, originZ, worldWidth, worldDepth } = sim;
  const chunkCount = typeof sim.chunkCount === 'function' ? sim.chunkCount() : sim.chunkCount;
  return { gridWidth, gridDepth, cellSize, originX, originZ, worldWidth, worldDepth, chunkCount };
}

export interface SavedSnapshot {
  bytes: Uint8Array;
  tick: number;
  stateHash: bigint;
}

type Vec3 = [number, number, number];

const WORLD_REQUEST: TickRequest = {
  steps: 0,
  dtSec: 0,
  useFastStep: true,
  wantOrders: true,
  wantLos: false,
  wantVision: false,
  wantHud: true,
  wantHash: true,
  terrainVersionKnown: 0n,
  obstacleCountKnown: -1,
};

/** Archetype mix of a stress wave; an index the scenario lacks falls back to archetype 0. */
const STRESS_ARCHETYPES = [0, 1, 2, 2, 1, 3] as const;

/** Per-frame packet fields whose buffers travel back to the host to be filled again. */
export const FRAME_STREAMS = ['units', 'vfx', 'orderLines', 'audioCues', 'losBytes', 'visionBytes'] as const;
export type FrameStream = (typeof FRAME_STREAMS)[number];

/** A packet buffer the render thread has finished with. */
export interface RecycledBuffer {
  stream: FrameStream;
  buffer: ArrayBuffer;
}

/** Two frames are in circulation at a time; the spare covers a reset or restore in between. */
const MAX_POOLED_PER_STREAM = 3;
/** Headroom when a buffer is outgrown, so a growing army does not reallocate every tick. */
const POOL_GROWTH = 1.5;

const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);

/**
 * Buffers for packet fields, reused as the render thread hands them back. Each stream keeps its
 * own list, so small streams never claim the large unit buffers.
 */
export class FrameBufferPool {
  private readonly free = new Map<FrameStream, ArrayBuffer[]>();
  /** Buffers allocated so far; flat once the battle has stopped growing. */
  public allocations = 0;

  public give({ stream, buffer }: RecycledBuffer): void {
    if (buffer.byteLength === 0) return;
    const list = this.free.get(stream);
    if (!list) this.free.set(stream, [buffer]);
    else if (list.length < MAX_POOLED_PER_STREAM) list.push(buffer);
  }

  public pooled(stream: FrameStream): number {
    return this.free.get(stream)?.length ?? 0;
  }

  public copyF32(stream: FrameStream, src: Float32Array): Float32Array {
    // Empty views are never transferred, so giving one a pooled buffer would clone that buffer.
    if (src.length === 0) return EMPTY_F32;
    const out = new Float32Array(this.take(stream, src.byteLength), 0, src.length);
    out.set(src);
    return out;
  }

  public copyU8(stream: FrameStream, src: Uint8Array): Uint8Array {
    if (src.length === 0) return EMPTY_U8;
    const out = new Uint8Array(this.take(stream, src.byteLength), 0, src.length);
    out.set(src);
    return out;
  }

  private take(stream: FrameStream, bytes: number): ArrayBuffer {
    const buffer = this.free.get(stream)?.pop();
    if (buffer && buffer.byteLength >= bytes) return buffer;
    // Nothing to reuse: fit exactly. Outgrown: drop the small buffer and leave headroom.
    this.allocations++;
    return new ArrayBuffer(buffer ? Math.ceil((bytes * POOL_GROWTH) / 4) * 4 : bytes);
  }
}

/** A stand-in for `WasmSim` need not have layers. */
function readLayers(sim: WasmSim): Float32Array | null {
  return typeof sim.readLayers === 'function' ? sim.readLayers() : null;
}

/**
 * Ticks between packets that only tell how far buildings under construction have risen. Every other
 * change of the boxes is sent at once. The same as in `native_server.blood`.
 */
const BOX_HEIGHT_TICKS = 8;

/** How boxes differ from those sent before: not, only in height, or in place, size, kind or number. */
function boxChange(sent: Float32Array, now: Float32Array): 'none' | 'height' | 'other' {
  if (sent.length !== now.length) return 'other';
  let change: 'none' | 'height' = 'none';
  for (let i = 0; i < now.length; i++) {
    if (sent[i] === now[i]) continue;
    const field = i % OBSTACLE_STRIDE_FLOATS;
    if (field !== 1 && field !== 4) return 'other';
    change = 'height';
  }
  return change;
}

export class SimHost {
  public readonly buffers = new FrameBufferPool();
  /** Chunks whose WASM dirty flag an explicit `readAllChunks` cleared before a frame sent them. */
  private readonly owedChunks = new Set<number>();
  /** The boxes of the last packet that had them, and its tick. */
  private sentBoxes: Float32Array = EMPTY_F32;
  private boxesSentAt = 0;

  constructor(public readonly sim: WasmSim) {}

  public boot(): BootPacket {
    const { sim } = this;
    const world = this.world();
    return {
      gridWidth: sim.gridWidth,
      gridDepth: sim.gridDepth,
      cellSize: sim.cellSize,
      originX: sim.originX,
      originZ: sim.originZ,
      worldWidth: sim.worldWidth,
      worldDepth: sim.worldDepth,
      chunkCount: sim.chunkCount(),
      customMeshUris: sim.readCustomMeshUris(),
      audioSampleRate: sim.audioSampleRate(),
      audioSfxCount: sim.audioSfxCount(),
      initialHeights: world.heights,
      initialChunks: world.chunks,
      obstacles: world.obstacles,
      initialFrame: world,
    };
  }

  public tick(req: TickRequest): FramePacket {
    const { sim, buffers } = this;
    const startMs = performance.now();
    let stateHash: bigint | null = null;
    if (req.steps > 0) {
      if (req.useFastStep) sim.stepFast(req.steps);
      else stateHash = sim.step(req.steps);
    } else if (req.dtSec > 0) {
      sim.stepVfx(req.dtSec);
    }
    const workerSimMs = performance.now() - startMs;

    const readStartMs = performance.now();
    const terrainVersion = sim.terrainVersion();
    const terrainChanged = terrainVersion !== req.terrainVersionKnown;
    const obstacleCount = sim.obstacleCount();
    const units = sim.readRenderUnits();
    const vfx = sim.readVfx();
    const orders = req.wantOrders ? sim.readOrderLines() : { data: EMPTY_F32, count: 0 };
    const cues = sim.drainAudioCues();
    const deaths = typeof sim.drainDeaths === 'function' ? sim.drainDeaths() : null;
    const tickProfile = typeof sim.readTickProfile === 'function' ? sim.readTickProfile() : { ...EMPTY_TICK_PROFILE };

    const terrainStartMs = performance.now();
    const chunks = terrainChanged ? this.takeDirtyChunks() : null;
    const heights = terrainChanged ? sim.readHeights() : null;
    const layers = terrainChanged ? readLayers(sim) : null;
    const workerTerrainMs = terrainChanged ? performance.now() - terrainStartMs : 0;

    const obstacles = this.changedBoxes(obstacleCount, req.obstacleCountKnown);
    const losBytes = req.wantLos ? buffers.copyU8('losBytes', sim.readLosOverlay()) : null;
    const visionBytes = req.wantVision ? buffers.copyU8('visionBytes', sim.readVisionOverlay()) : null;
    const hudSnapshot = req.wantHud ? sim.readHudSnapshot() : null;
    const copiedUnits = buffers.copyF32('units', units.data);
    const copiedVfx = buffers.copyF32('vfx', vfx.data);
    const copiedOrders = buffers.copyF32('orderLines', orders.data);
    const copiedCues = buffers.copyF32('audioCues', cues.data);
    const workerReadbackMs = Math.max(0, performance.now() - readStartMs - workerTerrainMs);

    // `WasmSim` returns views of reused scratch arenas: copy once into buffers we can give away.
    return {
      tick: Number(sim.tick()),
      stateHash: stateHash ?? (req.wantHash ? sim.stateHash() : null),
      steps: req.steps,
      workerSimMs,
      workerReadbackMs,
      workerTerrainMs,
      tickProfile,
      units: copiedUnits,
      unitCount: units.count,
      vfx: copiedVfx,
      vfxCount: vfx.count,
      orderLines: copiedOrders,
      orderLineCount: orders.count,
      audioCues: copiedCues,
      audioCueCount: cues.count,
      deaths,
      terrainVersion,
      chunks,
      heights,
      layers,
      obstacleCount,
      obstacles,
      losBytes,
      visionBytes,
      hudSnapshot,
    };
  }

  /** The boxes if the host has to hear of them. Their number alone misses one sold as another is placed. */
  private changedBoxes(count: number, known: number): Float32Array | null {
    const boxes = count > 0 ? this.sim.readObstacles() : EMPTY_F32;
    const tick = Number(this.sim.tick());
    if (count === known) {
      const change = boxChange(this.sentBoxes, boxes);
      if (change === 'none' || (change === 'height' && Math.abs(tick - this.boxesSentAt) < BOX_HEIGHT_TICKS)) return null;
    }
    this.sentBoxes = boxes.slice();
    this.boxesSentAt = tick;
    return boxes.slice();
  }

  public world(): WorldPacket {
    const chunks = this.readChunks(() => true);
    this.owedChunks.clear();
    const frame = this.tick({ ...WORLD_REQUEST, terrainVersionKnown: this.sim.terrainVersion() });
    return {
      ...frame,
      stateHash: frame.stateHash ?? this.sim.stateHash(),
      chunks,
      heights: this.sim.readHeights(),
      layers: readLayers(this.sim),
      obstacles: frame.obstacles ?? new Float32Array(0),
      grid: gridOf(this.sim),
    };
  }

  public loadMap(text: string): MapReply {
    const before = gridOf(this.sim);
    const refused = this.sim.loadMap(text);
    if (refused) return { refused };
    const grid = gridOf(this.sim);
    if (!sameGrid(before, grid)) return { world: this.world(), rebuilt: true };
    // Versions that never match, so that the packet brings heights, obstacles and the dirty chunks.
    const frame = this.tick({ ...WORLD_REQUEST, terrainVersionKnown: -1n });
    return { world: { ...frame, grid } as WorldPacket, rebuilt: false };
  }

  public readAllChunks(): ChunkPacket[] {
    const chunks = this.readChunks(() => true);
    for (const { info } of chunks) {
      if (info.dirty) this.owedChunks.add(info.index);
    }
    return chunks;
  }

  /**
   * Spawns `countPerSide` mixed units for each of factions 0 and 1 on facing west/east bands of
   * the map and sends both at each other. Returns how many units were actually placed.
   */
  public spawnStressWave(countPerSide: number): number {
    const { sim } = this;
    const perSide = Math.max(0, Math.floor(countPerSide));
    const rows = Math.max(1, Math.ceil(Math.sqrt(perSide * 2.5)));
    const cols = Math.max(1, Math.ceil(perSide / rows));
    let spawned = 0;
    for (const faction of [0, 1]) {
      const dir = faction === 0 ? 1 : -1;
      const ids: bigint[] = [];
      for (let i = 0; i < perSide; i++) {
        const col = Math.floor(i / rows);
        const row = i % rows;
        // Bands at 14-36% and 64-86% of the width, over the middle 84% of the depth.
        const inset = 0.36 - ((col + 0.5) / cols) * 0.22;
        const nx = faction === 0 ? inset : 1 - inset;
        const nz = 0.08 + ((row + (col % 2 === 0 ? 0.35 : 0.65)) / rows) * 0.84;
        const x = sim.originX + nx * sim.worldWidth;
        const z = sim.originZ + nz * sim.worldDepth;
        const yaw = dir * Math.PI * 0.5;
        const archetype = STRESS_ARCHETYPES[i % STRESS_ARCHETYPES.length]!;
        let id = sim.spawnUnit(archetype, faction, x, z, yaw);
        if (id === 0n && archetype !== 0) id = sim.spawnUnit(0, faction, x, z, yaw);
        if (id !== 0n) ids.push(id);
      }
      spawned += ids.length;
      if (ids.length > 0) {
        const x = sim.originX + (0.5 + dir * 0.12) * sim.worldWidth;
        sim.orderMoveUnitsFor(faction, ids, x, sim.originZ + sim.worldDepth * 0.5, true);
      }
    }
    return spawned;
  }

  private takeDirtyChunks(): ChunkPacket[] {
    const chunks = this.readChunks((info) => info.dirty || this.owedChunks.has(info.index));
    this.owedChunks.clear();
    for (const chunk of chunks) chunk.info.dirty = true;
    return chunks;
  }

  private readChunks(wanted: (info: ChunkInfo) => boolean): ChunkPacket[] {
    const out: ChunkPacket[] = [];
    const count = this.sim.chunkCount();
    for (let i = 0; i < count; i++) {
      const info = this.sim.readChunkInfo(i);
      if (!info || !wanted(info)) continue;
      out.push({ info, vertices: this.sim.readChunkVertices(i, info.vertexCount) });
    }
    return out;
  }
}

/**
 * Commands and queries callable by name across the worker boundary. `SimClient` exposes each as
 * an async method with the same arguments (minus the host).
 */
export const SIM_API = {
  // A game's own exports: `callExport` may change the battle, the `query` ones must not.
  callExport: (h: SimHost, name: string, ...args: (number | bigint)[]) => h.sim.callExport(name, args),
  queryExport: (h: SimHost, name: string, ...args: (number | bigint)[]) => h.sim.callExport(name, args),
  queryExportJson: (h: SimHost, name: string, ...args: (number | bigint)[]) => h.sim.readExportJson(name, args),

  // Selection & picking
  setPlayerFaction: (h: SimHost, faction: number) => h.sim.setPlayerFaction(faction),
  pickUnit: (h: SimHost, origin: Vec3, dir: Vec3, toggle: boolean, sameType: boolean) =>
    h.sim.pickUnit(origin, dir, toggle, sameType),
  hoverUnit: (h: SimHost, origin: Vec3, dir: Vec3) => h.sim.hoverUnit(origin, dir),
  selectBox: (
    h: SimHost,
    viewProj: Float32Array,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    additive: boolean,
  ) => h.sim.selectBox(viewProj, minX, minY, maxX, maxY, additive),
  controlGroup: (h: SimHost, group: number, assign: boolean, additive: boolean) =>
    h.sim.controlGroup(group, assign, additive),
  selectionCenter: (h: SimHost) => h.sim.selectionCenter(),
  selectedIds: (h: SimHost) => h.sim.readSelectedIds(),
  selectUnits: (h: SimHost, ids: bigint[], additive: boolean) => h.sim.selectUnits(ids, additive),

  // Orders
  orderMove: (h: SimHost, x: number, z: number, attack: boolean, yaw?: number, level?: number) =>
    h.sim.orderMove(x, z, attack, yaw, level),
  orderFocus: (h: SimHost, target: bigint) => h.sim.orderFocus(target),
  orderFacing: (h: SimHost, yaw: number) => h.sim.orderFacing(yaw),
  orderStop: (h: SimHost) => h.sim.orderStop(),
  /** Right-click: focus the enemy under the ray, or else move to `(x, z)` on `level`. */
  orderContext: (h: SimHost, origin: Vec3, dir: Vec3, x: number, z: number, attack: boolean, level?: number) => {
    const target = h.sim.hoverUnit(origin, dir);
    const focused = target !== 0n ? h.sim.orderFocus(target) : 0;
    return focused !== 0 ? focused : h.sim.orderMove(x, z, attack, undefined, level);
  },
  orderMoveUnits: (h: SimHost, ids: bigint[], x: number, z: number, attack: boolean, yaw?: number, level?: number) =>
    h.sim.orderMoveUnits(ids, x, z, attack, yaw, level),
  orderFocusUnits: (h: SimHost, ids: bigint[], target: bigint) => h.sim.orderFocusUnits(ids, target),
  orderFacingUnits: (h: SimHost, ids: bigint[], yaw: number) => h.sim.orderFacingUnits(ids, yaw),
  orderStopUnits: (h: SimHost, ids: bigint[]) => h.sim.orderStopUnits(ids),
  orderFocusUnitsFor: (h: SimHost, faction: number, ids: bigint[], target: bigint) =>
    h.sim.orderFocusUnitsFor(faction, ids, target),
  orderFacingUnitsFor: (h: SimHost, faction: number, ids: bigint[], yaw: number) =>
    h.sim.orderFacingUnitsFor(faction, ids, yaw),
  setStance: (h: SimHost, stance: number) => h.sim.setStance(stance),
  setStanceUnits: (h: SimHost, ids: bigint[], stance: number) => h.sim.setStanceUnits(ids, stance),
  orderMoveUnitsFor: (
    h: SimHost,
    faction: number,
    ids: bigint[],
    x: number,
    z: number,
    attack: boolean,
    yaw?: number,
    level?: number,
  ) => h.sim.orderMoveUnitsFor(faction, ids, x, z, attack, yaw, level),
  orderStopUnitsFor: (h: SimHost, faction: number, ids: bigint[]) => h.sim.orderStopUnitsFor(faction, ids),
  setStanceUnitsFor: (h: SimHost, faction: number, ids: bigint[], stance: number) =>
    h.sim.setStanceUnitsFor(faction, ids, stance),

  // Orbital support & RTS economy
  callSupport: (h: SimHost, asset: number, slot: number, x: number, z: number) =>
    h.sim.callSupport(asset, slot, x, z),
  callSupportFor: (h: SimHost, faction: number, asset: number, slot: number, x: number, z: number) =>
    h.sim.callSupportFor(faction, asset, slot, x, z),
  placeStructure: (h: SimHost, defId: number, x: number, z: number) => h.sim.placeStructure(defId, x, z),
  placeStructureFor: (h: SimHost, faction: number, defId: number, x: number, z: number) =>
    h.sim.placeStructureFor(faction, defId, x, z),
  queueTrain: (h: SimHost, structure: number, recipe: number) => h.sim.queueTrain(structure, recipe),
  queueTrainFor: (h: SimHost, faction: number, structure: number, recipe: number) =>
    h.sim.queueTrainFor(faction, structure, recipe),
  startResearch: (h: SimHost, tech: number) => h.sim.startResearch(tech),
  startResearchFor: (h: SimHost, faction: number, tech: number) => h.sim.startResearchFor(faction, tech),
  gameCommandFor: (h: SimHost, faction: number, ids: bigint[], kind: number, arg: bigint, x: number, z: number) =>
    h.sim.gameCommandFor(faction, ids, kind, arg, x, z),

  // Session configuration & map editor
  setFogOfWar: (h: SimHost, enabled: boolean) => h.sim.setFogOfWar(enabled),
  setParam: (h: SimHost, kv: string) => h.sim.setParam(kv),
  sculptTerrain: (h: SimHost, x: number, z: number, radius: number, deltaH: number, mode: 0 | 1) =>
    h.sim.sculptTerrain(x, z, radius, deltaH, mode),
  setHeights: (h: SimHost, x0: number, z0: number, x1: number, z1: number, values: Float32Array) =>
    h.sim.setHeights(x0, z0, x1, z1, values),
  setCosts: (h: SimHost, x0: number, z0: number, x1: number, z1: number, values: Uint8Array) =>
    h.sim.setCosts(x0, z0, x1, z1, values),
  writeMap: (h: SimHost, name: string) => h.sim.writeMap(name),
  addObstacle: (h: SimHost, cx: number, cz: number, sx: number, sy: number, sz: number) =>
    h.sim.addObstacle(cx, cz, sx, sy, sz),
  spawnUnit: (h: SimHost, archetype: number, faction: number, x: number, z: number, yaw: number) =>
    h.sim.spawnUnit(archetype, faction, x, z, yaw),
  spawnStressWave: (h: SimHost, countPerSide: number) => h.spawnStressWave(countPerSide),

  // Space & 4X galaxy theaters
  spaceStep: (h: SimHost, steps: number) => h.sim.spaceStep(steps),
  spaceSnapshot: (h: SimHost) => h.sim.readSpaceSnapshot(),
  spaceOrderMove: (h: SimHost, ship: bigint, x: number, z: number) => h.sim.spaceOrderMove(ship, x, z),
  spaceOrderAttack: (h: SimHost, ship: bigint, target: bigint) => h.sim.spaceOrderAttack(ship, target),
  galaxyStep: (h: SimHost, steps: number) => h.sim.galaxyStep(steps),
  galaxySnapshot: (h: SimHost) => h.sim.readGalaxySnapshot(),
  galaxyMoveFleet: (h: SimHost, faction: number, fleet: number, toPlanet: number) =>
    h.sim.galaxyMoveFleet(faction, fleet, toPlanet),
  galaxyQueueBuild: (h: SimHost, faction: number, planet: number, kindTag: number, defId: number) =>
    h.sim.galaxyQueueBuild(faction, planet, kindTag, defId),
  galaxyLaunchInvasion: (h: SimHost, faction: number, fleet: number, planet: number) =>
    h.sim.galaxyLaunchInvasion(faction, fleet, planet),

  // Readbacks
  synthesizeSfx: (h: SimHost, kind: number) => h.sim.readAudioSfx(kind),
  readHeights: (h: SimHost) => h.sim.readHeights(),
  readAllChunks: (h: SimHost) => h.readAllChunks(),
  readObstacles: (h: SimHost) => h.sim.readObstacles().slice(),
  readLosOverlay: (h: SimHost) => h.sim.readLosOverlay().slice(),
  readVisionOverlay: (h: SimHost) => h.sim.readVisionOverlay().slice(),
  readHudSnapshot: (h: SimHost) => h.sim.readHudSnapshot(),
  saveSnapshot: (h: SimHost): SavedSnapshot | null => {
    const bytes = h.sim.saveSnapshot();
    return bytes ? { bytes, tick: Number(h.sim.tick()), stateHash: h.sim.stateHash() } : null;
  },

  // Whole-world replacements: the reply carries the complete new world.
  reset: (h: SimHost, seed?: bigint, playerFaction?: number, fogOfWar?: boolean): WorldPacket => {
    h.sim.reset(seed);
    if (playerFaction !== undefined) h.sim.setPlayerFaction(playerFaction);
    if (fogOfWar) h.sim.setFogOfWar(true);
    return h.world();
  },
  /** Replies `null`, leaving the battle alone, when the snapshot is refused. */
  loadSnapshot: (h: SimHost, bytes: Uint8Array): WorldPacket | null =>
    h.sim.loadSnapshot(bytes) ? h.world() : null,
  loadMap: (h: SimHost, text: string): MapReply => h.loadMap(text),
};

export type SimApi = typeof SIM_API;
export type SimMethod = keyof SimApi;

/** Runs one named call; the single place where the typed table is indexed dynamically. */
export function callSimApi(host: SimHost, method: SimMethod, args: unknown[]): unknown {
  return (SIM_API[method] as (h: SimHost, ...rest: unknown[]) => unknown)(host, ...args);
}

export type WorkerRequest =
  | { type: 'init'; id: number; wasmUrl: string }
  | { type: 'tick'; id: number; req: TickRequest; recycled: RecycledBuffer[] }
  | { type: 'call'; id: number; method: SimMethod; args: unknown[] };

export type WorkerResponse =
  | { type: 'ok'; id: number; value: unknown }
  | { type: 'error'; id: number; message: string };

/** Collects the distinct buffers of every typed array inside a packet, for the transfer list. */
export function collectTransferables(value: unknown, out = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer && value.byteLength > 0) out.add(value.buffer);
  } else if (Array.isArray(value)) {
    // Only chunk lists hold buffers; skip long plain lists such as HUD blips.
    for (const item of value) {
      if (typeof item === 'object' && item !== null) collectTransferables(item, out);
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key !== 'hudSnapshot') collectTransferables(item, out);
    }
  }
  return out;
}

export interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (msg: WorkerResponse, transfer: Transferable[]) => void;
}

/** Serves `WorkerRequest`s on `scope` in strict arrival order. */
export function serveSim(
  scope: WorkerScopeLike,
  load: (url: string) => Promise<WasmSim> = (url) => WasmSim.load(url),
): void {
  let host: SimHost | null = null;

  const handle = (msg: WorkerRequest): unknown => {
    if (!host) throw new Error('Simulation worker used before init.');
    if (msg.type === 'tick') {
      for (const entry of msg.recycled) host.buffers.give(entry);
      return host.tick(msg.req);
    }
    if (msg.type === 'call') return callSimApi(host, msg.method, msg.args);
    throw new Error('Simulation worker is already initialised.');
  };

  const reply = (id: number, run: () => unknown): void => {
    try {
      const value = run();
      scope.postMessage({ type: 'ok', id, value }, [...collectTransferables(value)]);
    } catch (err) {
      scope.postMessage({ type: 'error', id, message: err instanceof Error ? err.message : String(err) }, []);
    }
  };

  scope.onmessage = (ev) => {
    const msg = ev.data;
    if (msg.type === 'init' && !host) {
      load(msg.wasmUrl).then(
        (sim) =>
          reply(msg.id, () => {
            host = new SimHost(sim);
            return host.boot();
          }),
        (err: unknown) =>
          reply(msg.id, () => {
            throw err;
          }),
      );
      return;
    }
    reply(msg.id, () => handle(msg));
  };
}

// Only a real worker thread serves messages; importing this module elsewhere has no side effects.
const workerScopeCtor = (globalThis as { WorkerGlobalScope?: new () => object }).WorkerGlobalScope;
if (workerScopeCtor && globalThis instanceof workerScopeCtor) {
  serveSim(globalThis as unknown as WorkerScopeLike);
}
