// Render-thread facade over the battle simulation.
//
// In the desktop app the battle runs in Blood's native multi-core binary, reached through the
// `NativeSim` protocol below. In a browser it runs in `sim_worker.ts`; where workers are
// unavailable (or `?worker=0`) the same `SimHost` runs in-process. Either way:
//   - `requestTick` allows one tick in flight, so a slow battle never stalls or queues up frames.
//   - Completed packets are cached here for synchronous, zero-await reads in the render loop.
//   - A superseded packet's buffers ride back with the next tick request and are filled again, so a
//     steady battle allocates no packet buffers.
//   - Everything in `SIM_API` is an async method (`await sim.pickUnit(...)`). Calls and ticks are
//     executed in the order they were issued.

import { type MapLayers, NO_LAYERS, decodeLayers } from './layers';
import { MapError } from './map_editor/map_file';
import { type MatchGuard, SHARED_STATE_CALLS } from './match_guard';
import { EMPTY_TICK_PROFILE, TICK_PROFILE_U32S, decodeTickProfile } from './profiler';
import {
  type BootPacket,
  type ChunkPacket,
  FRAME_STREAMS,
  type FramePacket,
  type FrameStream,
  gridOf,
  type MapReply,
  sameGrid,
  type RecycledBuffer,
  SIM_API,
  type SimApi,
  SimHost,
  type SimMethod,
  type TickRequest,
  type WorkerRequest,
  type WorkerResponse,
  type WorldPacket,
  callSimApi,
} from './sim_worker';
import {
  AUDIO_CUE_FLOATS,
  type GalaxySnapshot,
  type HudSnapshot,
  type MapRefusal,
  OVERLAY_LINE_FLOATS,
  RENDER_UNIT_STRIDE_FLOATS,
  SPECTATOR_FACTION,
  type SpaceSnapshot,
  VFX_STRIDE_FLOATS,
  WasmSim,
} from './wasm';

/** Worker time one packet may take before the battle slows down instead of the frame updates. */
const STEP_BUDGET_MS = 40;

type AsyncSimApi = {
  [M in SimMethod]: SimApi[M] extends (host: SimHost, ...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never;
};

/** Calls whose reply replaces the cached world, so `SimClient` wraps them itself. */
type WorldMethod = 'reset' | 'loadSnapshot' | 'loadMap';
const WORLD_METHODS: ReadonlySet<SimMethod> = new Set<WorldMethod>(['reset', 'loadSnapshot', 'loadMap']);

export type SimThreadMode = 'native' | 'worker' | 'main';

/** The parts of `Worker` the client needs; tests supply an in-process stand-in. */
export type SimWorkerLike = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
};

export interface SimClientOptions {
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

/** Tauri's `invoke`. A binary `payload` is sent as is, and a binary reply is an `ArrayBuffer`. */
export type NativeInvoke = (
  command: string,
  payload?: Uint8Array,
  options?: { headers: Record<string, string> },
) => Promise<unknown>;

interface PendingReply {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export type FrameRequest = Omit<TickRequest, 'terrainVersionKnown' | 'obstacleCountKnown'>;

function workerByDefault(): boolean {
  if (typeof Worker === 'undefined' || typeof location === 'undefined') return false;
  const params = new URLSearchParams(location.search);
  return params.get('worker') !== '0' && params.get('mode') !== 'main';
}

/** `invoke` of the Tauri shell this page runs in, or `null` in a browser. */
export function tauriInvoke(): NativeInvoke | null {
  const internals = (globalThis as { __TAURI_INTERNALS__?: { invoke?: NativeInvoke } }).__TAURI_INTERNALS__;
  return internals?.invoke ? (command, payload, options) => internals.invoke!(command, payload, options) : null;
}

function nativeByDefault(): NativeInvoke | null {
  const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  const mode = params.get('mode');
  const otherMode = mode === 'worker' || mode === 'main' || params.get('worker') === '0';
  // The dev bridge (`?ws=`) needs a synchronous in-process simulation.
  return otherMode || params.has('ws') ? null : tauriInvoke();
}

function createSimWorker(): SimWorkerLike {
  return new Worker(new URL('./sim_worker.ts', import.meta.url), { type: 'module' });
}

/**
 * How many whole ticks to run for `accumulatedSec` of battle time. When ticks are expensive, runs
 * fewer per packet so that the picture keeps updating.
 */
export function planSteps(accumulatedSec: number, simDt: number, maxSteps: number, msPerTick: number): number {
  const affordable = msPerTick > 0 ? Math.floor(STEP_BUDGET_MS / msPerTick) : maxSteps;
  const cap = Math.min(maxSteps, Math.max(1, affordable));
  let steps = 0;
  while (steps < cap && accumulatedSec >= simDt) {
    accumulatedSec -= simDt;
    steps++;
  }
  return steps;
}

export interface SimClient extends Omit<AsyncSimApi, WorldMethod> {}

/** The page's side of the simulation, which runs in a worker (or natively on the desktop). Calls resolve in order. */
export class SimClient {
  public readonly mode: SimThreadMode;
  /** CPU threads stepping the battle: 1 unless it runs natively. */
  public readonly simThreads: number;
  public readonly gridWidth: number;
  public readonly gridDepth: number;
  public readonly cellSize: number;
  public readonly originX: number;
  public readonly originZ: number;
  public readonly worldWidth: number;
  public readonly worldDepth: number;
  public readonly customMeshUris: readonly string[];
  public readonly audioSampleRate: number;
  public readonly audioSfxCount: number;

  /** Called for every completed tick, after the cached state below has been updated. */
  public onFrame: ((frame: FramePacket) => void) | null = null;
  /**
   * Called after a reset, snapshot restore or map load replaced the world. `rebuilt` is false when
   * the grid stayed and the packet holds only the chunks that differ.
   */
  public onWorld: ((world: WorldPacket, rebuilt: boolean) => void) | null = null;
  /** Called once if the simulation dies; no further ticks run after that. */
  public onError: ((message: string) => void) | null = null;

  // Cached state of the latest completed packet.
  public latestFrame: FramePacket;
  public heights: Float32Array;
  public obstacles: Float32Array;
  public layers: MapLayers = NO_LAYERS;
  public stateHash: bigint;
  public hudSnapshot: HudSnapshot | null;
  /** True when a call since the last tick request may have changed what the frame shows. */
  public frameStale = false;
  /** Set by a lockstep match: refuses every change to the battle but its committed turns. */
  public guard: MatchGuard | null = null;

  private readonly worker: SimWorkerLike | null;
  private readonly host: SimHost | null;
  private readonly pending: Map<number, PendingReply>;
  private readonly chunkCount: number;
  private readonly freshChunks = new Map<number, ChunkPacket>();
  /** Buffers of superseded packets, waiting for the next tick request to carry them back. */
  private recycled: RecycledBuffer[] = [];
  /** Kept out of `recycled` until replaced: the minimap redraws fog from the last vision bytes. */
  private visionBytes: Uint8Array | null;
  private terrainVersion: bigint;
  private obstacleCount: number;
  private nextId = 1;
  private tickInFlight = false;
  private dead = false;

  private constructor(
    boot: BootPacket,
    backend:
      | { mode: 'native' | 'worker'; worker: SimWorkerLike; pending: Map<number, PendingReply> }
      | { mode: 'main'; host: SimHost },
  ) {
    this.mode = backend.mode;
    this.simThreads = (boot as Partial<NativeBootPacket>).simThreads ?? 1;
    if (backend.mode !== 'main') {
      this.worker = backend.worker;
      this.pending = backend.pending;
      this.host = null;
      this.worker.onerror = (ev) => this.fail(ev.message || 'Simulation worker crashed.');
    } else {
      this.worker = null;
      this.pending = new Map();
      this.host = backend.host;
    }

    this.gridWidth = boot.gridWidth;
    this.gridDepth = boot.gridDepth;
    this.cellSize = boot.cellSize;
    this.originX = boot.originX;
    this.originZ = boot.originZ;
    this.worldWidth = boot.worldWidth;
    this.worldDepth = boot.worldDepth;
    this.chunkCount = boot.chunkCount;
    this.customMeshUris = boot.customMeshUris;
    this.audioSampleRate = boot.audioSampleRate;
    this.audioSfxCount = boot.audioSfxCount;

    const first = boot.initialFrame;
    this.latestFrame = first;
    this.visionBytes = first.visionBytes;
    this.heights = boot.initialHeights;
    this.obstacles = boot.obstacles;
    if (first.layers) this.layers = decodeLayers(first.layers);
    this.stateHash = first.stateHash;
    this.hudSnapshot = first.hudSnapshot;
    this.terrainVersion = first.terrainVersion;
    this.obstacleCount = first.obstacleCount;
    for (const chunk of boot.initialChunks) this.freshChunks.set(chunk.info.index, chunk);

    const methods = this as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of Object.keys(SIM_API) as SimMethod[]) {
      if (!WORLD_METHODS.has(name)) {
        methods[name] = (...args) => this.call(name, args);
      }
    }
  }

  public static async load(
    wasmUrl = '/bloodfront_sim.wasm',
    options: SimClientOptions = {},
  ): Promise<SimClient> {
    const nativeInvoke =
      options.nativeInvoke !== undefined
        ? options.nativeInvoke
        : options.useWorker === undefined
          ? nativeByDefault()
          : null;
    if (nativeInvoke) {
      try {
        return await SimClient.loadBehindMessages('native', wasmUrl, () => createNativeWorker(nativeInvoke));
      } catch (err) {
        console.warn('[Bloodfront] Native simulation unavailable, running the WebAssembly build.', err);
      }
    }
    if (options.useWorker ?? workerByDefault()) {
      try {
        return await SimClient.loadBehindMessages('worker', wasmUrl, options.createWorker ?? createSimWorker);
      } catch (err) {
        console.warn('[Bloodfront] Simulation worker unavailable, running on the main thread.', err);
      }
    }
    const loadSim = options.loadSim ?? ((url: string) => WasmSim.load(url));
    const host = new SimHost(await loadSim(wasmUrl));
    return new SimClient(host.boot(), { mode: 'main', host });
  }

  private static async loadBehindMessages(
    mode: 'native' | 'worker',
    wasmUrl: string,
    create: () => SimWorkerLike,
  ): Promise<SimClient> {
    const worker = create();
    const pending = new Map<number, PendingReply>();
    worker.onmessage = (ev) => {
      const msg = ev.data as WorkerResponse;
      const reply = pending.get(msg.id);
      if (!reply) return;
      pending.delete(msg.id);
      if (msg.type === 'ok') reply.resolve(msg.value);
      else reply.reject(new Error(msg.message));
    };
    try {
      const boot = await new Promise<unknown>((resolve, reject) => {
        pending.set(0, { resolve, reject });
        worker.onerror = (ev) => reject(new Error(ev.message || 'Simulation worker failed to start.'));
        // Resolve against the page: inside the worker, relative URLs mean the script's own folder.
        const url = typeof location === 'undefined' ? wasmUrl : new URL(wasmUrl, location.href).href;
        worker.postMessage({ type: 'init', id: 0, wasmUrl: url } satisfies WorkerRequest);
      });
      return new SimClient(boot as BootPacket, { mode, worker, pending });
    } catch (err) {
      worker.terminate();
      throw err;
    }
  }

  public get tick(): number {
    return this.latestFrame.tick;
  }

  public get unitCount(): number {
    return this.latestFrame.unitCount;
  }

  public get workerSimMs(): number {
    return this.latestFrame.workerSimMs;
  }

  /** Whether a tick request is still being worked on. */
  public get inFlight(): boolean {
    return this.tickInFlight;
  }

  /** The in-process simulation in `'main'` mode, else `null`. */
  public get mainThreadSim(): WasmSim | null {
    return this.host?.sim ?? null;
  }

  /**
   * Asks for the next frame packet, delivered through `onFrame`. Returns false, sending nothing,
   * while the previous request is still in flight.
   */
  public requestTick(request: FrameRequest): boolean {
    if (this.tickInFlight || this.dead) return false;
    if (request.steps > 0 && this.guard && !this.guard.allow('SINGLE STEP')) return false;
    this.tickInFlight = true;
    this.frameStale = false;
    const req: TickRequest = {
      ...request,
      terrainVersionKnown: this.terrainVersion,
      obstacleCountKnown: this.obstacleCount,
    };

    const recycled = this.recycled;
    this.recycled = [];

    if (this.host) {
      for (const entry of recycled) this.host.buffers.give(entry);
      let frame: FramePacket;
      try {
        frame = this.host.tick(req);
      } catch (err) {
        this.fail(err instanceof Error ? err.message : String(err));
        return true;
      }
      this.finishTick(frame);
    } else {
      this.post(
        (id) => ({ type: 'tick', id, req, recycled }),
        recycled.map((entry) => entry.buffer),
      ).then(
        (frame) => this.finishTick(frame as FramePacket),
        (err: Error) => this.fail(err.message),
      );
    }
    return true;
  }

  /** Restarts the battle; `seed` defaults to the current one. */
  public async reset(seed?: bigint, playerFaction?: number, fogOfWar?: boolean): Promise<WorldPacket> {
    const world = (await this.call('reset', [seed, playerFaction, fogOfWar])) as WorldPacket | null;
    if (!world) throw new Error('Reset refused during a lockstep match.');
    this.replaceWorld(world);
    return world;
  }

  /** Restores a binary snapshot. Returns `null`, leaving the battle alone, if it is refused. */
  public async loadSnapshot(bytes: Uint8Array): Promise<WorldPacket | null> {
    const world = (await this.call('loadSnapshot', [bytes])) as WorldPacket | null;
    if (world) this.replaceWorld(world);
    return world;
  }

  /**
   * Replaces the battle with a map file's text, at tick 0. Rejects with a `MapError`, leaving the
   * battle alone, if the map is refused.
   */
  public async loadMap(text: string): Promise<WorldPacket> {
    const reply = (await this.call('loadMap', [text])) as MapReply | null;
    if (!reply) throw new Error('Loading a map is refused during a lockstep match.');
    if ('refused' in reply) throw new MapError(...reply.refused);
    this.replaceWorld(reply.world, reply.rebuilt);
    return reply.world;
  }

  /**
   * The cached terrain in the shape `WebGpuRenderer.initTerrainChunks` / `syncDirtyTerrainChunks`
   * read from a `WasmSim`: only chunks received since the last `releaseChunks` are present.
   */
  public terrainSource(): WasmSim {
    const source: Pick<
      WasmSim,
      | 'gridWidth'
      | 'gridDepth'
      | 'cellSize'
      | 'originX'
      | 'originZ'
      | 'worldWidth'
      | 'worldDepth'
      | 'chunkCount'
      | 'readChunkInfo'
      | 'readChunkVertices'
      | 'readObstacles'
    > = {
      gridWidth: this.gridWidth,
      gridDepth: this.gridDepth,
      cellSize: this.cellSize,
      originX: this.originX,
      originZ: this.originZ,
      worldWidth: this.worldWidth,
      worldDepth: this.worldDepth,
      chunkCount: () => this.chunkCount,
      readChunkInfo: (i) => this.freshChunks.get(i)?.info ?? null,
      readChunkVertices: (i) => this.freshChunks.get(i)?.vertices ?? new Float32Array(0),
      readObstacles: () => this.obstacles,
    };
    return source as unknown as WasmSim;
  }

  /** Drops cached chunk vertices once the renderer has uploaded them. */
  public releaseChunks(): void {
    this.freshChunks.clear();
  }

  public destroy(): void {
    this.dead = true;
    this.rejectPending('Simulation client destroyed.');
    this.worker?.terminate();
    this.host?.sim.destroy();
  }

  private call(method: SimMethod, args: unknown[]): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error('The simulation has stopped.'));
    const guarded = SHARED_STATE_CALLS[method];
    if (guarded && this.guard && !this.guard.allow(guarded)) {
      // A refused order changed nothing. A refused reset or restore leaves no new world.
      return Promise.resolve(WORLD_METHODS.has(method) ? null : method === 'spawnUnit' ? 0n : 0);
    }
    this.frameStale = true;
    if (!this.host) return this.post((id) => ({ type: 'call', id, method, args }));
    try {
      return Promise.resolve(callSimApi(this.host, method, args));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  private post(build: (id: number) => WorkerRequest, transfer: Transferable[] = []): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker!.postMessage(build(id), transfer);
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private finishTick(frame: FramePacket): void {
    if (this.dead) return;
    this.tickInFlight = false;
    this.ingest(frame);
    this.onFrame?.(frame);
  }

  private replaceWorld(world: WorldPacket, rebuilt = true): void {
    if (rebuilt) {
      this.freshChunks.clear();
      // Fog of another grid would not fit this one
      if (world.grid && !sameGrid(this, world.grid)) this.visionBytes = null;
    }
    if (world.grid) Object.assign(this, world.grid);
    this.ingest(world);
    this.onWorld?.(world, rebuilt);
  }

  private ingest(frame: FramePacket): void {
    for (const stream of FRAME_STREAMS) {
      if (stream !== 'visionBytes') this.recycle(stream, this.latestFrame[stream]);
    }
    if (frame.visionBytes) {
      this.recycle('visionBytes', this.visionBytes);
      this.visionBytes = frame.visionBytes;
    }
    this.latestFrame = frame;
    this.terrainVersion = frame.terrainVersion;
    this.obstacleCount = frame.obstacleCount;
    if (frame.stateHash !== null) this.stateHash = frame.stateHash;
    if (frame.hudSnapshot) this.hudSnapshot = frame.hudSnapshot;
    if (frame.heights) this.heights = frame.heights;
    if (frame.layers) this.layers = decodeLayers(frame.layers);
    if (frame.obstacles) this.obstacles = frame.obstacles;
    for (const chunk of frame.chunks ?? []) this.freshChunks.set(chunk.info.index, chunk);
  }

  private recycle(stream: FrameStream, view: Float32Array | Uint8Array | null): void {
    if (view && view.byteLength > 0) this.recycled.push({ stream, buffer: view.buffer as ArrayBuffer });
  }

  private fail(message: string): void {
    if (this.dead) return;
    this.dead = true;
    this.tickInFlight = false;
    this.rejectPending(message);
    this.onError?.(message);
  }

  private rejectPending(message: string): void {
    const replies = [...this.pending.values()];
    this.pending.clear();
    for (const reply of replies) reply.reject(new Error(message));
  }
}

// ---------------------------------------------------------------------------------------------
// Native simulation protocol, shared with `tools/cli/native_server.blood`.
//
// Little-endian throughout. `String` and `Bytes` are a u32 byte count and the bytes; `Float32Vec`
// is a u32 float count and the floats. A response starts with a u8: 1, or 0 and a `String` error.
// ---------------------------------------------------------------------------------------------

export const NATIVE_OP = { init: 1, tick: 2, cmd: 3, query: 4, quit: 5 } as const;

export const TICK_FLAG = { fast: 1, orders: 2, los: 4, vision: 8, hud: 16, hash: 32 } as const;

/** `OP_CMD` subcommands. Each replies with one u64. */
export const NATIVE_CMD = {
  reset: 1,
  setPlayerFaction: 2,
  setFogOfWar: 3,
  controlGroup: 4,
  orderMove: 5,
  orderFocus: 6,
  orderFacing: 7,
  orderStop: 8,
  callSupport: 9,
  placeStructure: 10,
  queueTrain: 11,
  startResearch: 12,
  setStance: 13,
  orderMoveUnitsFor: 14,
  orderFocusUnitsFor: 15,
  orderFacingUnitsFor: 16,
  orderStopUnitsFor: 17,
  setStanceUnitsFor: 18,
  callSupportFor: 19,
  placeStructureFor: 20,
  queueTrainFor: 21,
  startResearchFor: 22,
  sculptTerrain: 23,
  addObstacle: 24,
  spawnUnit: 25,
  spawnStressWave: 26,
  spaceStep: 27,
  spaceOrderMove: 28,
  spaceOrderAttack: 29,
  galaxyStep: 30,
  galaxyMoveFleet: 31,
  galaxyQueueBuild: 32,
  galaxyLaunchInvasion: 33,
  setParam: 34,
  gameCommandFor: 35,
  selectUnits: 36,
  setHeights: 37,
  setCosts: 38,
} as const;

/** `OP_QUERY` subqueries. */
export const NATIVE_QUERY = {
  pickUnit: 1,
  hoverUnit: 2,
  selectBox: 3,
  selectionCenter: 4,
  selectedIds: 5,
  saveSnapshot: 6,
  loadSnapshot: 7,
  synthesizeSfx: 8,
  spaceSnapshot: 9,
  galaxySnapshot: 10,
  readHud: 11,
  readHeights: 12,
  readObstacles: 13,
  readAllChunks: 14,
  readLos: 15,
  readVision: 16,
  stateHash: 17,
  loadMap: 18,
  writeMap: 19,
} as const;

/** The seed `WasmSim.load` starts from, so that every mode boots the same battle. */
const NATIVE_BOOT_SEED = 0x51a7_c0de_2026n;
/** "Known" versions that never match, so that a tick sends everything. */
const UNKNOWN_TERRAIN = 0xffff_ffff_ffff_ffffn;
const UNKNOWN_OBSTACLES = 0xffff_ffff;

export interface NativeBootPacket extends BootPacket {
  simThreads: number;
}

/** Builds one little-endian request. */
export class ByteWriter {
  private bytes = new Uint8Array(64);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  public u8(value: number | boolean): this {
    this.reserve(1).setUint8(this.length - 1, Number(value));
    return this;
  }

  public u32(...values: number[]): this {
    for (const value of values) this.reserve(4).setUint32(this.length - 4, value >>> 0, true);
    return this;
  }

  public u64(...values: bigint[]): this {
    for (const value of values) this.reserve(8).setBigUint64(this.length - 8, BigInt.asUintN(64, value), true);
    return this;
  }

  public f32(...values: number[]): this {
    for (const value of values) this.reserve(4).setFloat32(this.length - 4, value, true);
    return this;
  }

  /** Any number of them: `f32` takes them as arguments, which a large array cannot be. */
  public floats(values: Float32Array): this {
    this.u32(values.length);
    for (const value of values) this.f32(value);
    return this;
  }

  public blob(value: Uint8Array): this {
    this.u32(value.length);
    this.reserve(value.length);
    this.bytes.set(value, this.length - value.length);
    return this;
  }

  public string(value: string): this {
    return this.blob(new TextEncoder().encode(value));
  }

  public ids(values: readonly bigint[]): this {
    return this.u32(values.length).u64(...values);
  }

  /** An optional facing: u8 present, f32 yaw. */
  public facing(yaw: number | undefined): this {
    const present = yaw !== undefined && Number.isFinite(yaw);
    return this.u8(present).f32(present ? yaw : 0);
  }

  public finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }

  /** Makes room for `size` more bytes, and returns the view to write them through. */
  private reserve(size: number): DataView {
    this.length += size;
    if (this.length > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.length, this.bytes.length * 2));
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    return this.view;
  }
}

/** Reads one little-endian response. Arrays are copied out, so they own their buffers. */
export class ByteReader {
  private readonly view: DataView;
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  public remaining(): number {
    return this.bytes.byteLength - this.at;
  }

  public u8(): number {
    return this.view.getUint8(this.advance(1));
  }

  public u32(): number {
    return this.view.getUint32(this.advance(4), true);
  }

  public u64(): bigint {
    return this.view.getBigUint64(this.advance(8), true);
  }

  public f32(): number {
    return this.view.getFloat32(this.advance(4), true);
  }

  public f32Vec(): Float32Array<ArrayBuffer> {
    return new Float32Array(this.copy(this.u32() * 4));
  }

  public blob(): Uint8Array<ArrayBuffer> {
    return new Uint8Array(this.copy(this.u32()));
  }

  public string(): string {
    const size = this.u32();
    const at = this.advance(size);
    return new TextDecoder().decode(this.bytes.subarray(at, at + size));
  }

  /** A `Bytes` field holding JSON, or `null` when it is empty. */
  public json<T>(): T | null {
    const text = this.string();
    return text === '' ? null : (JSON.parse(text) as T);
  }

  public chunks(): ChunkPacket[] {
    return Array.from({ length: this.u32() }, () => ({
      info: {
        index: this.u32(),
        minX: this.u32(),
        minZ: this.u32(),
        maxX: this.u32(),
        maxZ: this.u32(),
        dirty: this.u8() !== 0,
        vertexCount: this.u32(),
        indexCount: this.u32(),
      },
      vertices: this.f32Vec(),
    }));
  }

  private copy(size: number): ArrayBuffer {
    const start = this.bytes.byteOffset + this.advance(size);
    return this.bytes.buffer.slice(start, start + size) as ArrayBuffer;
  }

  private advance(size: number): number {
    const at = this.at;
    if (at + size > this.bytes.length) {
      throw new Error(`Native simulation reply ends early (${this.bytes.length} bytes, needed ${at + size}).`);
    }
    this.at = at + size;
    return at;
  }
}

export function encodeInit(seed: bigint): Uint8Array {
  return new ByteWriter().u8(NATIVE_OP.init).u64(seed).finish();
}

export function encodeTick(req: TickRequest): Uint8Array {
  const flags =
    (req.useFastStep ? TICK_FLAG.fast : 0) |
    (req.wantOrders ? TICK_FLAG.orders : 0) |
    (req.wantLos ? TICK_FLAG.los : 0) |
    (req.wantVision ? TICK_FLAG.vision : 0) |
    (req.wantHud ? TICK_FLAG.hud : 0) |
    (tickHashes(req) ? TICK_FLAG.hash : 0);
  return new ByteWriter()
    .u8(NATIVE_OP.tick)
    .u32(req.steps)
    .f32(req.steps > 0 ? 0 : req.dtSec) // stepping the battle advances VFX itself
    .u8(flags)
    .u64(req.terrainVersionKnown)
    .u32(req.obstacleCountKnown)
    .finish();
}

/** A full step always hashes the battle; a fast one only when asked. */
function tickHashes(req: TickRequest): boolean {
  return req.wantHash || (req.steps > 0 && !req.useFastStep);
}

/** Absent from older native servers, and empty when nothing changed. */
function decodeLayerList(r: ByteReader): Float32Array | null {
  const floats = r.remaining() >= 4 ? r.f32Vec() : null;
  return floats?.length ? floats : null;
}

export function decodeFrame(r: ByteReader, req: TickRequest): FramePacket {
  const tick = Number(r.u64());
  const hash = r.u64();
  r.u32(); // live units; the unit stream leaves out those hidden by the Fog of War
  const workerSimMs = r.f32();
  const terrainVersion = r.u64();
  const obstacleCount = r.u32();
  const units = r.f32Vec();
  const vfx = r.f32Vec();
  const orderLines = r.f32Vec();
  const audioCues = r.f32Vec();
  const chunks = r.chunks();
  // `syncDirtyTerrainChunks` uploads only chunks marked dirty, and these were all sent for that.
  for (const chunk of chunks) chunk.info.dirty = true;
  const heights = r.u8() ? r.f32Vec() : null;
  const obstacles = r.u8() ? r.f32Vec() : null;
  const losBytes = r.blob();
  const visionBytes = r.blob();
  const hudSnapshot = r.json<HudSnapshot>();
  let tickProfile = { ...EMPTY_TICK_PROFILE };
  if (r.remaining() >= TICK_PROFILE_U32S * 4) {
    const words = new Uint32Array(TICK_PROFILE_U32S);
    for (let i = 0; i < TICK_PROFILE_U32S; i++) words[i] = r.u32();
    tickProfile = decodeTickProfile(words);
  }
  // Absent from older native servers.
  let deaths: Uint32Array | null = null;
  if (r.remaining() >= 4) {
    deaths = new Uint32Array(r.u32());
    for (let i = 0; i < deaths.length; i++) deaths[i] = r.u32();
  }
  const layers = decodeLayerList(r);
  return {
    tick,
    stateHash: tickHashes(req) ? hash : null,
    steps: req.steps,
    workerSimMs,
    workerReadbackMs: 0,
    workerTerrainMs: 0,
    tickProfile,
    units,
    unitCount: units.length / RENDER_UNIT_STRIDE_FLOATS,
    vfx,
    vfxCount: vfx.length / VFX_STRIDE_FLOATS,
    orderLines,
    orderLineCount: orderLines.length / OVERLAY_LINE_FLOATS,
    audioCues,
    audioCueCount: audioCues.length / AUDIO_CUE_FLOATS,
    deaths,
    terrainVersion,
    chunks: terrainVersion !== req.terrainVersionKnown ? chunks : null,
    heights,
    layers,
    obstacleCount,
    obstacles,
    losBytes: req.wantLos ? losBytes : null,
    visionBytes: req.wantVision ? visionBytes : null,
    hudSnapshot,
  };
}

/** What a frame that carries a complete world asks for. */
const NATIVE_WORLD_REQUEST: TickRequest = {
  steps: 0,
  dtSec: 0,
  useFastStep: true,
  wantOrders: true,
  wantLos: false,
  wantVision: false,
  wantHud: true,
  wantHash: true,
  terrainVersionKnown: UNKNOWN_TERRAIN,
  obstacleCountKnown: UNKNOWN_OBSTACLES,
};

export function decodeInit(r: ByteReader): NativeBootPacket {
  const simThreads = r.u32();
  const gridWidth = r.u32();
  const gridDepth = r.u32();
  const cellSize = r.f32();
  const originX = r.f32();
  const originZ = r.f32();
  const worldWidth = r.f32();
  const worldDepth = r.f32();
  const chunkCount = r.u32();
  const audioSampleRate = r.u32();
  const audioSfxCount = r.u32();
  const customMeshUris = Array.from({ length: r.u32() }, () => r.string());
  const heights = r.f32Vec();
  const chunks = r.chunks();
  const obstacles = r.f32Vec();
  const frame = decodeFrame(r, NATIVE_WORLD_REQUEST);
  const layers = decodeLayerList(r);
  return {
    simThreads,
    gridWidth,
    gridDepth,
    cellSize,
    originX,
    originZ,
    worldWidth,
    worldDepth,
    chunkCount,
    customMeshUris,
    audioSampleRate,
    audioSfxCount,
    initialHeights: heights,
    initialChunks: chunks,
    obstacles,
    initialFrame: { ...frame, stateHash: frame.stateHash ?? 0n, chunks, heights, layers, obstacles },
  };
}

/**
 * `SimHost`'s counterpart for the native binary: the same ticks and the same `SIM_API`, each made
 * of one or more round trips. Callers must run one operation at a time.
 */
/** The native simulation is the engine's own program; a game's exports are only in its WASM. */
const noGameExports = (name: string): Promise<never> =>
  Promise.reject(new Error(`Cannot call "${name}": the desktop's native simulation has no WASM exports. Use ?worker=1 for the WASM build.`));

class NativeSim {
  private seed = NATIVE_BOOT_SEED;
  /** Tick of the last frame. Only frames advance the battle, so this is always current. */
  private lastTick = 0;

  constructor(private readonly invoke: NativeInvoke) {}

  public async boot(seed = this.seed): Promise<NativeBootPacket> {
    const boot = decodeInit(await this.rpc(encodeInit(seed)));
    this.seed = seed;
    this.lastTick = boot.initialFrame.tick;
    return boot;
  }

  public async tick(req: TickRequest): Promise<FramePacket> {
    const frame = decodeFrame(await this.rpc(encodeTick(req)), req);
    this.lastTick = frame.tick;
    return frame;
  }

  private async world(): Promise<WorldPacket> {
    const frame = await this.tick(NATIVE_WORLD_REQUEST);
    const chunks = (await this.query(NATIVE_QUERY.readAllChunks)).chunks();
    // The tick above marked them clean, but to the renderer they are all new.
    for (const chunk of chunks) chunk.info.dirty = true;
    return {
      ...frame,
      stateHash: frame.stateHash ?? 0n,
      chunks,
      heights: frame.heights ?? new Float32Array(0),
      obstacles: frame.obstacles ?? new Float32Array(0),
    };
  }

  private async rpc(request: Uint8Array): Promise<ByteReader> {
    const reply = await this.invoke('sim_rpc', request);
    if (!(reply instanceof ArrayBuffer) && !ArrayBuffer.isView(reply)) {
      throw new Error('The native simulation sent a reply that is not binary.');
    }
    const bytes =
      reply instanceof ArrayBuffer
        ? new Uint8Array(reply)
        : new Uint8Array(reply.buffer, reply.byteOffset, reply.byteLength);
    const r = new ByteReader(bytes);
    if (r.u8() !== 1) throw new Error(r.string());
    return r;
  }

  private async cmd(
    name: keyof typeof NATIVE_CMD,
    args: (w: ByteWriter) => ByteWriter = (w) => w,
  ): Promise<bigint> {
    const request = args(new ByteWriter().u8(NATIVE_OP.cmd).u8(NATIVE_CMD[name])).finish();
    return (await this.rpc(request)).u64();
  }

  private async count(name: keyof typeof NATIVE_CMD, args?: (w: ByteWriter) => ByteWriter): Promise<number> {
    return Number(await this.cmd(name, args));
  }

  private query(id: number, args: (w: ByteWriter) => ByteWriter = (w) => w): Promise<ByteReader> {
    return this.rpc(args(new ByteWriter().u8(NATIVE_OP.query).u8(id)).finish());
  }

  public readonly api: AsyncSimApi = {
    setPlayerFaction: async (faction) => {
      await this.cmd('setPlayerFaction', (w) => w.u32(faction));
    },
    pickUnit: async (origin, dir, toggle, sameType) =>
      (
        await this.query(NATIVE_QUERY.pickUnit, (w) => w.f32(...origin, ...dir).u8(toggle).u8(sameType))
      ).u64(),
    hoverUnit: async (origin, dir) =>
      (await this.query(NATIVE_QUERY.hoverUnit, (w) => w.f32(...origin, ...dir))).u64(),
    selectBox: async (viewProj, minX, minY, maxX, maxY, additive) =>
      (
        await this.query(NATIVE_QUERY.selectBox, (w) =>
          w.f32(...viewProj.subarray(0, 16), minX, minY, maxX, maxY).u8(additive),
        )
      ).u32(),
    callExport: noGameExports,
    queryExport: noGameExports,
    queryExportJson: noGameExports,
    selectUnits: (ids, additive) => this.count('selectUnits', (w) => w.ids(ids).u8(additive)),
    controlGroup: (group, assign, additive) =>
      this.count('controlGroup', (w) => w.u32(group).u8(assign).u8(additive)),
    selectionCenter: async () => {
      const r = await this.query(NATIVE_QUERY.selectionCenter);
      return r.u8() ? [r.f32(), r.f32(), r.f32()] : null;
    },
    selectedIds: async () => {
      const r = await this.query(NATIVE_QUERY.selectedIds);
      return Array.from({ length: r.u32() }, () => r.u64());
    },

    orderMove: (x, z, attack, yaw, level = 0) =>
      this.count('orderMove', (w) => w.f32(x, z).u8(attack).facing(yaw).u32(level)),
    orderFocus: (target) => this.count('orderFocus', (w) => w.u64(target)),
    orderFacing: (yaw) => this.count('orderFacing', (w) => w.f32(yaw)),
    orderStop: () => this.count('orderStop'),
    orderContext: async (origin, dir, x, z, attack, level) => {
      const target = await this.api.hoverUnit(origin, dir);
      const focused = target !== 0n ? await this.api.orderFocus(target) : 0;
      return focused !== 0 ? focused : this.api.orderMove(x, z, attack, undefined, level);
    },
    // As in the WebAssembly ABI, a spectator's orders are not limited to units of one faction.
    orderMoveUnits: (ids, x, z, attack, yaw, level) =>
      this.api.orderMoveUnitsFor(SPECTATOR_FACTION, ids, x, z, attack, yaw, level),
    orderStopUnits: (ids) => this.api.orderStopUnitsFor(SPECTATOR_FACTION, ids),
    setStanceUnits: (ids, stance) => this.api.setStanceUnitsFor(SPECTATOR_FACTION, ids, stance),
    orderFocusUnits: (ids, target) => this.api.orderFocusUnitsFor(SPECTATOR_FACTION, ids, target),
    orderFacingUnits: (ids, yaw) => this.api.orderFacingUnitsFor(SPECTATOR_FACTION, ids, yaw),
    setStance: (stance) => this.count('setStance', (w) => w.u32(stance)),
    orderMoveUnitsFor: async (faction, ids, x, z, attack, yaw, level = 0) =>
      ids.length === 0
        ? 0
        : this.count('orderMoveUnitsFor', (w) => w.u32(faction).ids(ids).f32(x, z).u8(attack).facing(yaw).u32(level)),
    orderFocusUnitsFor: async (faction, ids, target) =>
      ids.length === 0 ? 0 : this.count('orderFocusUnitsFor', (w) => w.u32(faction).ids(ids).u64(target)),
    orderFacingUnitsFor: async (faction, ids, yaw) =>
      ids.length === 0 ? 0 : this.count('orderFacingUnitsFor', (w) => w.u32(faction).ids(ids).f32(yaw)),
    orderStopUnitsFor: async (faction, ids) =>
      ids.length === 0 ? 0 : this.count('orderStopUnitsFor', (w) => w.u32(faction).ids(ids)),
    setStanceUnitsFor: async (faction, ids, stance) =>
      ids.length === 0 ? 0 : this.count('setStanceUnitsFor', (w) => w.u32(faction).ids(ids).u32(stance)),

    callSupport: (asset, slot, x, z) => this.count('callSupport', (w) => w.u32(asset, slot).f32(x, z)),
    callSupportFor: (faction, asset, slot, x, z) =>
      this.count('callSupportFor', (w) => w.u32(faction, asset, slot).f32(x, z)),
    placeStructure: (defId, x, z) => this.count('placeStructure', (w) => w.u32(defId).f32(x, z)),
    placeStructureFor: (faction, defId, x, z) =>
      this.count('placeStructureFor', (w) => w.u32(faction, defId).f32(x, z)),
    queueTrain: (structure, recipe) => this.count('queueTrain', (w) => w.u32(structure, recipe)),
    queueTrainFor: (faction, structure, recipe) =>
      this.count('queueTrainFor', (w) => w.u32(faction, structure, recipe)),
    startResearch: (tech) => this.count('startResearch', (w) => w.u32(tech)),
    startResearchFor: (faction, tech) => this.count('startResearchFor', (w) => w.u32(faction, tech)),
    gameCommandFor: (faction, ids, kind, arg, x, z) =>
      this.count('gameCommandFor', (w) => w.u32(faction).ids(ids).u32(kind).u64(arg).f32(x, z)),

    setFogOfWar: async (enabled) => (await this.cmd('setFogOfWar', (w) => w.u8(enabled))) !== 0n,
    setParam: async (kv) => (await this.cmd('setParam', (w) => w.string(kv))) === 1n,
    sculptTerrain: (x, z, radius, deltaH, mode) =>
      this.count('sculptTerrain', (w) => w.f32(x, z, radius, deltaH).u32(mode)),
    addObstacle: (cx, cz, sx, sy, sz) => this.count('addObstacle', (w) => w.f32(cx, cz, sx, sy, sz)),
    spawnUnit: (archetype, faction, x, z, yaw) =>
      this.cmd('spawnUnit', (w) => w.u32(archetype, faction).f32(x, z, yaw)),
    spawnStressWave: (countPerSide) =>
      this.count('spawnStressWave', (w) => w.u32(Math.max(0, Math.floor(countPerSide)))),

    spaceStep: (steps) => this.cmd('spaceStep', (w) => w.u32(steps)),
    spaceSnapshot: async () => (await this.query(NATIVE_QUERY.spaceSnapshot)).json<SpaceSnapshot>(),
    spaceOrderMove: (ship, x, z) => this.count('spaceOrderMove', (w) => w.u64(ship).f32(x, z)),
    spaceOrderAttack: (ship, target) => this.count('spaceOrderAttack', (w) => w.u64(ship, target)),
    galaxyStep: (steps) => this.cmd('galaxyStep', (w) => w.u32(steps)),
    galaxySnapshot: async () => (await this.query(NATIVE_QUERY.galaxySnapshot)).json<GalaxySnapshot>(),
    galaxyMoveFleet: (faction, fleet, toPlanet) =>
      this.count('galaxyMoveFleet', (w) => w.u32(faction, fleet, toPlanet)),
    galaxyQueueBuild: (faction, planet, kindTag, defId) =>
      this.count('galaxyQueueBuild', (w) => w.u32(faction, planet, kindTag, defId)),
    galaxyLaunchInvasion: (faction, fleet, planet) =>
      this.count('galaxyLaunchInvasion', (w) => w.u32(faction, fleet, planet)),

    synthesizeSfx: async (kind) => (await this.query(NATIVE_QUERY.synthesizeSfx, (w) => w.u32(kind))).f32Vec(),
    readHeights: async () => (await this.query(NATIVE_QUERY.readHeights)).f32Vec(),
    readAllChunks: async () => (await this.query(NATIVE_QUERY.readAllChunks)).chunks(),
    readObstacles: async () => (await this.query(NATIVE_QUERY.readObstacles)).f32Vec(),
    readLosOverlay: async () => (await this.query(NATIVE_QUERY.readLos)).blob(),
    readVisionOverlay: async () => (await this.query(NATIVE_QUERY.readVision)).blob(),
    readHudSnapshot: async () => (await this.query(NATIVE_QUERY.readHud)).json<HudSnapshot>(),
    saveSnapshot: async () => {
      const bytes = (await this.query(NATIVE_QUERY.saveSnapshot)).blob();
      if (bytes.length === 0) return null;
      const stateHash = (await this.query(NATIVE_QUERY.stateHash)).u64();
      return { bytes, tick: this.lastTick, stateHash };
    },

    // A new `OP_INIT` rather than the `reset` command, which cannot change the seed.
    reset: async (seed, playerFaction, fogOfWar) => {
      const world = (await this.boot(seed)).initialFrame;
      if (playerFaction === undefined && !fogOfWar) return world;
      if (playerFaction !== undefined) await this.api.setPlayerFaction(playerFaction);
      if (fogOfWar) await this.api.setFogOfWar(true);
      return this.world();
    },
    loadSnapshot: async (bytes) => {
      if (bytes.length === 0) return null;
      const loaded = (await this.query(NATIVE_QUERY.loadSnapshot, (w) => w.blob(bytes))).u8();
      return loaded ? this.world() : null;
    },
    loadMap: async (text): Promise<MapReply> => {
      const r = await this.query(NATIVE_QUERY.loadMap, (w) => w.string(text));
      if (!r.u8()) return { refused: JSON.parse(r.string()) as MapRefusal };
      const [gridWidth, gridDepth, cellSize, originX, originZ, chunkCount] = [r.u32(), r.u32(), r.f32(), r.f32(), r.f32(), r.u32()];
      const grid = gridOf({
        gridWidth, gridDepth, cellSize, originX, originZ,
        worldWidth: (gridWidth - 1) * cellSize, worldDepth: (gridDepth - 1) * cellSize, chunkCount,
      });
      // The server says so, since only it knows the grid the battle had
      const rebuilt = r.u8() !== 0;
      const world = rebuilt ? await this.world() : ((await this.tick(NATIVE_WORLD_REQUEST)) as WorldPacket);
      return { world: { ...world, grid }, rebuilt };
    },
    setHeights: (x0, z0, x1, z1, values) =>
      this.count('setHeights', (w) => w.u32(x0, z0, x1, z1).floats(values)),
    setCosts: (x0, z0, x1, z1, values) =>
      this.count('setCosts', (w) => w.u32(x0, z0, x1, z1).blob(values)),
    writeMap: async (name) => (await this.query(NATIVE_QUERY.writeMap, (w) => w.string(name))).string(),
  };
}

/**
 * Serves `WorkerRequest`s from the native simulation, so that `SimClient` drives it exactly like a
 * worker. Requests run strictly one after another: Tauri may run concurrent commands in any order.
 */
function createNativeWorker(invoke: NativeInvoke): SimWorkerLike {
  const sim = new NativeSim(invoke);
  let queue: Promise<void> = Promise.resolve();
  let terminated = false;

  const handle = (msg: WorkerRequest): Promise<unknown> => {
    if (msg.type === 'init') return sim.boot();
    if (msg.type === 'tick') return sim.tick(msg.req);
    return (sim.api[msg.method] as (...args: unknown[]) => Promise<unknown>)(...msg.args);
  };

  const worker: SimWorkerLike = {
    onmessage: null,
    onerror: null,
    // The process outlives the page; the desktop shell stops it on exit.
    terminate: () => {
      terminated = true;
    },
    postMessage: (msg: WorkerRequest) => {
      queue = queue.then(async () => {
        if (terminated) return;
        let data: WorkerResponse;
        try {
          data = { type: 'ok', id: msg.id, value: await handle(msg) };
        } catch (err) {
          // Tauri rejects with the command's error string.
          data = { type: 'error', id: msg.id, message: err instanceof Error ? err.message : String(err) };
        }
        if (!terminated) worker.onmessage?.({ data } as MessageEvent);
      });
    },
  };
  return worker;
}
