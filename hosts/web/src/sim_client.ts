// Render-thread facade over the battle simulation.
//
// By default the battle runs in `sim_worker.ts`; where workers are unavailable (or `?worker=0`)
// the same `SimHost` runs in-process. Either way:
//   - `requestTick` allows one tick in flight, so a slow battle never stalls or queues up frames.
//   - Completed packets are cached here for synchronous, zero-await reads in the render loop.
//   - A superseded packet's buffers ride back with the next tick request and are filled again, so a
//     steady battle allocates no packet buffers.
//   - Everything in `SIM_API` is an async method (`await sim.pickUnit(...)`). Calls and ticks are
//     executed in the order they were issued.

import {
  type BootPacket,
  type ChunkPacket,
  FRAME_STREAMS,
  type FramePacket,
  type FrameStream,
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
import { type HudSnapshot, WasmSim } from './wasm';

/** Worker time one packet may take before the battle slows down instead of the frame updates. */
const STEP_BUDGET_MS = 40;

type AsyncSimApi = {
  [M in SimMethod]: SimApi[M] extends (host: SimHost, ...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never;
};

/** Calls whose reply replaces the cached world, so `SimClient` wraps them itself. */
type WorldMethod = 'reset' | 'loadSnapshot';

export type SimMode = 'worker' | 'main';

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
}

interface PendingReply {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export type FrameRequest = Omit<TickRequest, 'terrainVersionKnown' | 'obstacleCountKnown'>;

function workerByDefault(): boolean {
  if (typeof Worker === 'undefined' || typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('worker') !== '0';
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

export class SimClient {
  public readonly mode: SimMode;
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
  /** Called after a reset or snapshot restore replaced the whole world. */
  public onWorld: ((world: WorldPacket) => void) | null = null;
  /** Called once if the simulation dies; no further ticks run after that. */
  public onError: ((message: string) => void) | null = null;

  // Cached state of the latest completed packet.
  public latestFrame: FramePacket;
  public heights: Float32Array;
  public obstacles: Float32Array;
  public stateHash: bigint;
  public hudSnapshot: HudSnapshot | null;
  /** True when a call since the last tick request may have changed what the frame shows. */
  public frameStale = false;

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
    backend: { worker: SimWorkerLike; pending: Map<number, PendingReply> } | { host: SimHost },
  ) {
    if ('worker' in backend) {
      this.mode = 'worker';
      this.worker = backend.worker;
      this.pending = backend.pending;
      this.host = null;
      this.worker.onerror = (ev) => this.fail(ev.message || 'Simulation worker crashed.');
    } else {
      this.mode = 'main';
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
    this.stateHash = first.stateHash;
    this.hudSnapshot = first.hudSnapshot;
    this.terrainVersion = first.terrainVersion;
    this.obstacleCount = first.obstacleCount;
    for (const chunk of boot.initialChunks) this.freshChunks.set(chunk.info.index, chunk);

    const methods = this as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of Object.keys(SIM_API) as SimMethod[]) {
      if (name !== 'reset' && name !== 'loadSnapshot') {
        methods[name] = (...args) => this.call(name, args);
      }
    }
  }

  public static async load(
    wasmUrl = '/bloodfront_sim.wasm',
    options: SimClientOptions = {},
  ): Promise<SimClient> {
    if (options.useWorker ?? workerByDefault()) {
      try {
        return await SimClient.loadInWorker(wasmUrl, options.createWorker ?? createSimWorker);
      } catch (err) {
        console.warn('[Bloodfront] Simulation worker unavailable, running on the main thread.', err);
      }
    }
    const loadSim = options.loadSim ?? ((url: string) => WasmSim.load(url));
    const host = new SimHost(await loadSim(wasmUrl));
    return new SimClient(host.boot(), { host });
  }

  private static async loadInWorker(wasmUrl: string, create: () => SimWorkerLike): Promise<SimClient> {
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
      return new SimClient(boot as BootPacket, { worker, pending });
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
    const world = (await this.call('reset', [seed, playerFaction, fogOfWar])) as WorldPacket;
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

  private replaceWorld(world: WorldPacket): void {
    this.freshChunks.clear();
    this.ingest(world);
    this.onWorld?.(world);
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
