export interface BloodWasmExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (bytes: number, align: number) => number;
  blood_free: (ptr: number, bytes: number) => void;
  bf_create: (seed: bigint) => bigint;
  bf_destroy: (handle: bigint) => number;
  bf_step: (handle: bigint, steps: number) => bigint;
  bf_tick: (handle: bigint) => bigint;
  bf_grid_width: (handle: bigint) => number;
  bf_grid_depth: (handle: bigint) => number;
  bf_cell_size: (handle: bigint) => number;
  bf_origin_x: (handle: bigint) => number;
  bf_origin_z: (handle: bigint) => number;
  bf_terrain_version: (handle: bigint) => bigint;
  bf_unit_count: (handle: bigint) => number;
  bf_write_heights: (handle: bigint, ptr: number, len: number) => number;
  bf_write_instances: (handle: bigint, ptr: number, len: number) => number;
  bf_state_hash: (handle: bigint) => bigint;
}

export const INSTANCE_STRIDE_FLOATS = 8;

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d] as const;

const REQUIRED_EXPORTS = [
  'memory',
  'blood_alloc',
  'blood_free',
  'bf_create',
  'bf_destroy',
  'bf_step',
  'bf_tick',
  'bf_grid_width',
  'bf_grid_depth',
  'bf_cell_size',
  'bf_origin_x',
  'bf_origin_z',
  'bf_terrain_version',
  'bf_unit_count',
  'bf_write_heights',
  'bf_write_instances',
  'bf_state_hash',
] as const;

export function formatStateHash(hash: bigint): string {
  return BigInt.asUintN(64, hash).toString(16).padStart(16, '0').toUpperCase();
}

export class WasmSim {
  private readonly exports: BloodWasmExports;
  private handle: bigint;
  private seed: bigint;

  /** Heightfield samples per side. The renderer draws square fields only. */
  public readonly gridSize: number;
  public readonly cellSize: number;
  /** World X and Z of heightfield sample (0, 0). */
  public readonly originX: number;
  public readonly originZ: number;

  private heightsPtr = 0;
  private heightsBytes = 0;

  private instancesPtr = 0;
  private instancesBytes = 0;
  private instancesCapacityUnits = 0;

  private constructor(exports: BloodWasmExports, seed: bigint) {
    this.exports = exports;
    this.seed = seed;
    this.handle = this.exports.bf_create(seed);
    if (this.handle === 0n) {
      throw new Error(`bf_create(${seed.toString()}) returned null handle (0).`);
    }

    this.gridSize = this.exports.bf_grid_width(this.handle);
    const gridDepth = this.exports.bf_grid_depth(this.handle);
    if (this.gridSize < 2 || gridDepth !== this.gridSize) {
      throw new Error(
        `The renderer needs a square heightfield; the scenario is ${this.gridSize} x ${gridDepth} samples.`,
      );
    }
    this.cellSize = this.exports.bf_cell_size(this.handle);
    this.originX = this.exports.bf_origin_x(this.handle);
    this.originZ = this.exports.bf_origin_z(this.handle);

    const heightCount = this.gridSize * this.gridSize;
    this.heightsBytes = heightCount * Float32Array.BYTES_PER_ELEMENT;
    this.heightsPtr = this.alloc(this.heightsBytes, 16);

    const initialUnits = Math.max(64, this.exports.bf_unit_count(this.handle));
    this.ensureInstanceCapacity(initialUnits);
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
          `Build the Blood simulation WASM into hosts/web/public/bloodfront_sim.wasm first.`,
      );
    }

    const bytes = await response.arrayBuffer();
    const header = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
    const isWasm =
      header.length === 4 &&
      header[0] === WASM_MAGIC[0] &&
      header[1] === WASM_MAGIC[1] &&
      header[2] === WASM_MAGIC[2] &&
      header[3] === WASM_MAGIC[3];

    if (!isWasm) {
      throw new Error(
        `${url} is not a valid WebAssembly binary (missing \\0asm header). ` +
          `Ensure hosts/web/public/bloodfront_sim.wasm has been built.`,
      );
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

  private alloc(bytes: number, align: number): number {
    const ptr = this.exports.blood_alloc(bytes, align) >>> 0;
    if (ptr === 0) {
      throw new Error(`blood_alloc(${bytes}, ${align}) failed (returned 0).`);
    }
    return ptr;
  }

  private ensureInstanceCapacity(requiredUnits: number): void {
    if (requiredUnits <= this.instancesCapacityUnits && this.instancesPtr !== 0) {
      return;
    }

    if (this.instancesPtr !== 0) {
      this.exports.blood_free(this.instancesPtr, this.instancesBytes);
      this.instancesPtr = 0;
      this.instancesBytes = 0;
    }

    const nextCapacity = Math.max(64, requiredUnits * 2);
    const bytes = nextCapacity * INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
    this.instancesPtr = this.alloc(bytes, 16);
    this.instancesBytes = bytes;
    this.instancesCapacityUnits = nextCapacity;
  }

  public step(steps = 1): bigint {
    return BigInt.asUintN(64, this.exports.bf_step(this.handle, steps));
  }

  public tick(): bigint {
    return BigInt.asUintN(64, this.exports.bf_tick(this.handle));
  }

  public stateHash(): bigint {
    return BigInt.asUintN(64, this.exports.bf_state_hash(this.handle));
  }

  /** Changes whenever the sim deforms the ground (craters): time to re-read heights. */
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

  /**
   * Copies heightfield data out of WASM linear memory into a standalone Float32Array.
   * Always creates a fresh view over memory.buffer in case WASM memory grew.
   */
  public readHeights(): Float32Array {
    const expected = this.gridSize * this.gridSize;
    const written = this.exports.bf_write_heights(this.handle, this.heightsPtr, expected);
    const count = Math.min(expected, Math.max(0, written));
    const liveView = new Float32Array(this.exports.memory.buffer, this.heightsPtr, count);
    const copy = new Float32Array(expected);
    copy.set(liveView);
    return copy;
  }

  /**
   * Writes unit instances into WASM scratch memory and returns a fresh Float32Array view
   * directly over WASM linear memory (valid until the next WASM call).
   */
  public readInstancesView(): { view: Float32Array; count: number } {
    const unitCount = this.exports.bf_unit_count(this.handle);
    if (unitCount <= 0) {
      return { view: new Float32Array(0), count: 0 };
    }

    this.ensureInstanceCapacity(unitCount);
    const maxFloats = this.instancesCapacityUnits * INSTANCE_STRIDE_FLOATS;
    const writtenUnits = this.exports.bf_write_instances(this.handle, this.instancesPtr, maxFloats);
    const count = Math.min(this.instancesCapacityUnits, Math.max(0, writtenUnits));
    const view = new Float32Array(
      this.exports.memory.buffer,
      this.instancesPtr,
      count * INSTANCE_STRIDE_FLOATS,
    );
    return { view, count };
  }

  public destroy(): void {
    if (this.heightsPtr !== 0) {
      this.exports.blood_free(this.heightsPtr, this.heightsBytes);
      this.heightsPtr = 0;
      this.heightsBytes = 0;
    }
    if (this.instancesPtr !== 0) {
      this.exports.blood_free(this.instancesPtr, this.instancesBytes);
      this.instancesPtr = 0;
      this.instancesBytes = 0;
      this.instancesCapacityUnits = 0;
    }
    if (this.handle !== 0n) {
      this.exports.bf_destroy(this.handle);
      this.handle = 0n;
    }
  }
}
