// The GPU side of the particles: bakes the smoke and fire shapes, moves and sorts the particles in
// compute passes, and draws them. `VisualParticleSystem` decides what to spawn.

import { MAX_PARTICLE_STYLES, MAX_PARTICLE_TEXTURES, PARTICLE_STYLE_FLOATS, particleTextureSlot } from './particle_styles';
import { GPU_MAX_PARTICLES, GPU_PARTICLE_FLOATS, MAX_GPU_RIBBONS, MAX_RIBBONS, MAX_RIBBON_LEADERS, type GpuParticleFrame } from './particles';
import { particleBakeCode, particlesCode } from './shaders';

const PARTICLE_BYTES = GPU_PARTICLE_FLOATS * 4;
/** `ParticleParams` in particles_compute.wgsl. */
const PARAMS_BYTES = 176;
/** Particles born on the GPU that can be alive at once, on top of the host's. Fewer on the lower presets. */
export const MAX_BORN = GPU_MAX_PARTICLES / 4;
const FIRST_BORN = GPU_MAX_PARTICLES + MAX_RIBBON_LEADERS;
/** Where hot air starts in the draw order, and how much of it: `MAX_IN_VIEW` and `MAX_HEAT` in particles_compute.wgsl. */
export const MAX_IN_VIEW = GPU_MAX_PARTICLES;
const MAX_HEAT = 4096;
/** `Ribbon` in particles_compute.wgsl: 2 vec4 and 30 points. */
const RIBBON_BYTES = 512;
const RIBBON_PIECES = 29;
/** `Births`: 4 counters, of which the first is for one frame, and 4096 of 48 bytes. */
const BIRTHS_BYTES = 16 + 4096 * 48;
const MOVE_WORKGROUP = 64;
/** Entries one workgroup sorts on its own: `LOCAL` in particles_compute.wgsl. */
export const SORT_LOCAL = 256;
const MAX_SORT_LOG2 = Math.ceil(Math.log2(GPU_MAX_PARTICLES));
const UNIFORM_ALIGN = 256;
/**
 * Particles are drawn near to far in batches, which start here in the sorted order. Between two of them
 * the layer's depth closes where it is already solid. As in particles_compute.wgsl.
 */
export const PARTICLE_BATCH_STARTS = [0, 512, 1536, 4096, 12288, 36864] as const;
/** `ParticleDraws`: how many are in view, how much hot air, then a draw for each batch and one for hot air. */
const COUNTS_BYTES = 8;
const DRAWS_BYTES = COUNTS_BYTES + (PARTICLE_BATCH_STARTS.length + 1) * 16;
export const HEAT_FORMAT: GPUTextureFormat = 'rg16float';
const LAYER_DEPTH_FORMAT = 'depth32float';
const STYLE_BYTES = PARTICLE_STYLE_FLOATS * 4;
/** Dispatch arguments for each block size of the sort, then for the births: `sortArgs` in particles_compute.wgsl. */
const SORT_ARGS_BYTES = 132;
const SPAWN_ARGS_AT = 120;
/** Pictures for sprites are kept at this size, with mips down to 8. */
export const PARTICLE_TEXTURE_SIZE = 512;
const TEXTURE_MIPS = 7;

// The puff atlas, as in particles_bake.wgsl
const PUFF_CELL = 128;
const PUFF_DEPTH = 64;
const PUFF_COLUMNS = 4;
const PUFF_ROWS = 2;
const PUFF_MIPS = 5;

/**
 * Scene pixels to one of the particle layer, each way. Particles cover each other many times over, so
 * they are drawn at half the scene's resolution, and at less on screens too sharp to show it.
 */
export function particleLayerScale(sceneHeight: number): number {
  return Math.max(2, Math.round(sceneHeight / 540));
}

/** Size of the sort for `slots` ring slots: a power of two, and at least one workgroup's worth. */
export function sortSize(slots: number): number {
  return Math.max(SORT_LOCAL, 2 ** Math.ceil(Math.log2(Math.max(1, slots))));
}

/** `level` is the size of the blocks that are in order after it: it can be left out when fewer are in use. */
export type SortStep = { level: number } & ({ kind: 'sortBlocks' | 'mergeBlocks' } | { kind: 'mirrored' | 'straight'; size: number });

/** The passes of a bitonic sort of `count` entries, which must come from `sortSize`. */
export function sortSteps(count: number): SortStep[] {
  const steps: SortStep[] = [{ kind: 'sortBlocks', level: SORT_LOCAL }];
  for (let size = SORT_LOCAL * 2; size <= count; size *= 2) {
    steps.push({ kind: 'mirrored', size, level: size });
    for (let inner = size / 2; inner > SORT_LOCAL; inner /= 2) steps.push({ kind: 'straight', size: inner, level: size });
    steps.push({ kind: 'mergeBlocks', level: size });
  }
  return steps;
}

type ComputeEntry = 'particles_cs' | 'ribbons_cs' | 'prepare_cs' | 'spawn_cs' | 'sort_blocks_cs' | 'merge_blocks_cs' | 'merge_mirrored_cs' | 'merge_straight_cs';

const SORT_ENTRIES: Readonly<Record<SortStep['kind'], ComputeEntry>> = {
  sortBlocks: 'sort_blocks_cs',
  mergeBlocks: 'merge_blocks_cs',
  mirrored: 'merge_mirrored_cs',
  straight: 'merge_straight_cs',
};

async function compile(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
  if (errors.length > 0) {
    throw new Error(`WGSL compilation failed:\n${errors.map((m) => `${label} L${m.lineNum}:${m.linePos} ${m.message}`).join('\n')}`);
  }
  return module;
}

/** Layout of the group the VFX and particle pipelines read: scene depth, puff atlas, particles, their styles, sprite pictures, ribbons. */
export function createVfxBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  const { VERTEX, FRAGMENT } = GPUShaderStage;
  return device.createBindGroupLayout({
    label: 'VFX Depth + Particle BGL',
    entries: [
      { binding: 0, visibility: VERTEX | FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 4, visibility: VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 7, visibility: VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
}

/** Layout of the group `particle_layer_fs` reads: the finished particle layer. */
export function createParticleLayerLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'Particle Layer BGL',
    entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }],
  });
}

/**
 * How particles blend within their layer: each under what is there already. Colour is premultiplied,
 * alpha is the share of the scene they cover.
 */
export const PARTICLE_LAYER_BLEND: GPUBlendState = {
  color: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one', operation: 'add' },
};
/** The same for light that covers nothing. */
export const PARTICLE_LAYER_ADD: GPUBlendState = {
  color: PARTICLE_LAYER_BLEND.color,
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};
/** Hot air adds up. */
export const HEAT_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
/** What is drawn into the layer stays in front of the layer's depth. */
export const PARTICLE_LAYER_TEST: GPUDepthStencilState = { format: LAYER_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' };
/** For the passes that write that depth. */
export const PARTICLE_LAYER_DEPTH: GPUDepthStencilState = { format: LAYER_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'always' };

/** Pipelines and buffers the renderer lends for `encodeLayer`. */
export interface ParticleLayerDraw {
  frameGroup: GPUBindGroup;
  /** `layer_depth_fs` */
  depth: GPURenderPipeline;
  /** `layer_solid_fs` */
  solid: GPURenderPipeline;
  /** `particle_fs` */
  particle: GPURenderPipeline;
  /** `heat_fs`, or null to leave hot air out */
  heat: GPURenderPipeline | null;
  /** `vfx_fs`, for flashes on the ground under the particles */
  flash: GPURenderPipeline;
  /** Two triangles, as `vfx_vs` reads them. */
  quad: GPUBuffer;
  flashes: GPUBuffer;
  flashCount: number;
}

/** Vertex buffer of `particle_vs`: the sorted ring slot each instance draws, as a strip of four corners. */
export const PARTICLE_VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
  { arrayStride: 8, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 4, format: 'uint32' }] },
];

export class ParticleGpu {
  private readonly ring: GPUBuffer;
  private readonly order: GPUBuffer;
  private readonly draws: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly paramsData = new ArrayBuffer(PARAMS_BYTES);
  private readonly paramsF32 = new Float32Array(this.paramsData);
  private readonly paramsU32 = new Uint32Array(this.paramsData);
  private readonly styles: GPUBuffer;
  private readonly sortArgs: GPUBuffer;
  private readonly births: GPUBuffer;
  private readonly ribbons: GPUBuffer;
  private readonly argsGroup: GPUBindGroup;
  private bindGroup: GPUBindGroup;
  private terrain: GPUTexture;
  private terrainCells: readonly [number, number] = [0, 0];
  private terrainOrigin: readonly [number, number, number] = [0, 0, 1];
  private pictures: GPUTexture;
  private sceneDepth: GPUTextureView | null = null;
  private sceneGroup: GPUBindGroup | null = null;
  private readonly blockSizes: GPUBindGroup;
  private readonly sampler: GPUSampler;
  /** The sort's passes by size, worked out once each. */
  private readonly stepsBySize = new Map<number, SortStep[]>();
  private layer: GPUTexture | null = null;
  private layerDepth: GPUTexture | null = null;
  private heatMap: GPUTexture | null = null;
  private layerGroup: GPUBindGroup | null = null;
  /** As `sceneGroup`, with the layer's depth for the scene's. */
  private layerSceneGroup: GPUBindGroup | null = null;
  /** Part of the layer the scene covers; the last pixel may stick out of an odd-sized one. */
  private layerView: readonly [number, number] = [1, 1];
  private slotCount = 0;
  /** Entries the draw order may hold in this frame. */
  private mostDrawn = 0;
  private pendingDt = 0;
  private leaderCount = 0;
  private ribbonCount = 0;
  private bornSlots = 0;
  private hasBirths = false;
  private hasHeat = false;
  /** `GpuParticleFrame.epoch` of what the GPU's own slots hold. */
  private epoch = 0;
  private wantedEpoch = 0;
  private frame = 0;
  /** Seconds the particles have moved for, since the last epoch. */
  private clock = 0;
  private wind: readonly [number, number] = [1.1, 0.45];

  private constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: Readonly<Record<ComputeEntry, GPUComputePipeline>>,
    private readonly layout: GPUBindGroupLayout,
    blockLayout: GPUBindGroupLayout,
    argsLayout: GPUBindGroupLayout,
    private readonly mipPipeline: GPUComputePipeline,
    private readonly sceneLayout: GPUBindGroupLayout,
    private readonly puffs: readonly [GPUTexture, GPUTexture],
    private readonly layerLayout: GPUBindGroupLayout,
  ) {
    const { STORAGE, VERTEX, INDIRECT, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const buffer = (label: string, size: number, usage: number): GPUBuffer => device.createBuffer({ label, size, usage });
    this.ring = buffer('GPU Particle Ring', (FIRST_BORN + MAX_BORN) * PARTICLE_BYTES, STORAGE | COPY_DST | COPY_SRC);
    // COPY_SRC lets `scripts/webgpu-smoke.ts` check the order and the count
    this.order = buffer('Particle Draw Order', (MAX_IN_VIEW + MAX_HEAT) * 8, STORAGE | VERTEX | COPY_DST | COPY_SRC);
    this.draws = buffer('Particle Draws', DRAWS_BYTES, STORAGE | INDIRECT | COPY_DST | COPY_SRC);
    this.params = buffer('Particle Compute UB', PARAMS_BYTES, UNIFORM | COPY_DST);
    this.styles = buffer('Particle Styles', MAX_PARTICLE_STYLES * STYLE_BYTES, STORAGE | COPY_DST);
    this.sortArgs = buffer('Particle Sort Args', SORT_ARGS_BYTES, STORAGE | INDIRECT);
    this.births = buffer('Particle Births', BIRTHS_BYTES, STORAGE | COPY_DST | COPY_SRC);
    this.ribbons = buffer('Particle Ribbons', (MAX_RIBBONS + MAX_GPU_RIBBONS) * RIBBON_BYTES, STORAGE | COPY_DST | COPY_SRC);
    this.argsGroup = device.createBindGroup({
      label: 'Particle Args BG',
      layout: argsLayout,
      entries: [this.draws, this.sortArgs].map((b, binding) => ({ binding, resource: { buffer: b } })),
    });
    this.terrain = this.createTerrain(1, 1);
    this.bindGroup = this.createComputeGroup();
    this.pictures = this.createPictures(1);

    // One power of two in each aligned slot, picked by a dynamic offset
    const sizes = new Uint32Array(((MAX_SORT_LOG2 + 1) * UNIFORM_ALIGN) / 4);
    for (let log2 = 0; log2 <= MAX_SORT_LOG2; log2++) sizes[(log2 * UNIFORM_ALIGN) / 4] = 2 ** log2;
    const sizeBuffer = buffer('Particle Sort Block Sizes', sizes.byteLength, UNIFORM | COPY_DST);
    device.queue.writeBuffer(sizeBuffer, 0, sizes);
    this.blockSizes = device.createBindGroup({
      label: 'Particle Sort Block Size BG',
      layout: blockLayout,
      entries: [{ binding: 0, resource: { buffer: sizeBuffer, size: 16 } }],
    });
    this.sampler = device.createSampler({ label: 'Puff Sampler', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  }

  /** The layouts come from `createVfxBindGroupLayout` and `createParticleLayerLayout`. */
  public static async create(device: GPUDevice, sceneLayout: GPUBindGroupLayout, layerLayout: GPUBindGroupLayout): Promise<ParticleGpu> {
    const [module, { puffs, mip }] = await Promise.all([
      compile(device, 'particles_compute.wgsl', particlesCode),
      bakePuffs(device),
    ]);
    const { COMPUTE } = GPUShaderStage;
    const layout = device.createBindGroupLayout({
      label: 'Particle Compute BGL',
      entries: [
        ...(['uniform', 'storage', 'storage', 'read-only-storage'] as const).map((type, binding) => ({ binding, visibility: COMPUTE, buffer: { type } })),
        { binding: 4, visibility: COMPUTE, texture: { sampleType: 'unfilterable-float' as const } },
        ...[5, 6].map((binding) => ({ binding, visibility: COMPUTE, buffer: { type: 'storage' as const } })),
      ],
    });
    const blockLayout = device.createBindGroupLayout({
      label: 'Particle Sort Block Size BGL',
      entries: [{ binding: 0, visibility: COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } }],
    });
    // Only the passes before the sort may bind these: it reads them as its dispatch arguments, as `spawn_cs` does
    const argsLayout = device.createBindGroupLayout({
      label: 'Particle Args BGL',
      entries: [0, 1].map((binding) => ({ binding, visibility: COMPUTE, buffer: { type: 'storage' as const } })),
    });
    const sortLayout = device.createPipelineLayout({ bindGroupLayouts: [layout, blockLayout] });
    const moveLayout = device.createPipelineLayout({ bindGroupLayouts: [layout, blockLayout, argsLayout] });
    const pipeline = (entryPoint: ComputeEntry, own = sortLayout): Promise<GPUComputePipeline> =>
      device.createComputePipelineAsync({ label: `Particles ${entryPoint}`, layout: own, compute: { module, entryPoint } });
    const [move, ribbons, prepare, spawn, sortBlocks, mergeBlocks, mirrored, straight] = await Promise.all([
      pipeline('particles_cs', moveLayout), pipeline('ribbons_cs', moveLayout), pipeline('prepare_cs', moveLayout), pipeline('spawn_cs'), pipeline('sort_blocks_cs'), pipeline('merge_blocks_cs'), pipeline('merge_mirrored_cs'), pipeline('merge_straight_cs'),
    ]);
    return new ParticleGpu(device, {
      particles_cs: move, ribbons_cs: ribbons, prepare_cs: prepare, spawn_cs: spawn, sort_blocks_cs: sortBlocks, merge_blocks_cs: mergeBlocks, merge_mirrored_cs: mirrored, merge_straight_cs: straight,
    }, layout, blockLayout, argsLayout, mip, sceneLayout, puffs, layerLayout);
  }

  /** Makes the particle layer for a new scene size. */
  public resize(sceneDepth: GPUTextureView, sceneWidth: number, sceneHeight: number): void {
    this.layer?.destroy();
    this.layerDepth?.destroy();
    this.heatMap?.destroy();
    const scale = particleLayerScale(sceneHeight);
    this.layerView = [sceneWidth / scale, sceneHeight / scale];
    this.layer = this.device.createTexture({
      label: 'Particle Layer',
      size: { width: Math.ceil(this.layerView[0]), height: Math.ceil(this.layerView[1]) },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.layerDepth = this.device.createTexture({
      label: 'Particle Layer Depth',
      size: { width: this.layer.width, height: this.layer.height },
      format: LAYER_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.heatMap = this.device.createTexture({
      label: 'Heat Map',
      size: { width: this.layer.width, height: this.layer.height },
      format: HEAT_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.layerGroup = this.device.createBindGroup({
      label: 'Particle Layer BG',
      layout: this.layerLayout,
      entries: [{ binding: 0, resource: this.layer.createView() }],
    });
    this.sceneDepth = sceneDepth;
    this.createSceneGroups();
  }

  private createSceneGroups(): void {
    if (!this.sceneDepth || !this.layerDepth) return;
    this.sceneGroup = this.createSceneGroup(this.sceneDepth);
    this.layerSceneGroup = this.createSceneGroup(this.layerDepth.createView());
  }

  private createSceneGroup(sceneDepth: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'VFX Depth + Particle BG',
      layout: this.sceneLayout,
      entries: [
        { binding: 0, resource: sceneDepth },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.puffs[0].createView() },
        { binding: 3, resource: this.puffs[1].createView() },
        { binding: 4, resource: { buffer: this.ring } },
        { binding: 5, resource: { buffer: this.styles } },
        { binding: 6, resource: this.pictures.createView({ dimension: '2d-array' }) },
        { binding: 7, resource: { buffer: this.ribbons } },
      ],
    });
  }

  /** What the VFX and particle pipelines read, the group of `createVfxBindGroupLayout`. Needs `resize` first. */
  public get sceneBindGroup(): GPUBindGroup | null {
    return this.sceneGroup;
  }

  private createComputeGroup(): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Particle Compute BG',
      layout: this.layout,
      entries: [
        ...[this.params, this.ring, this.order, this.styles].map((buffer, binding) => ({ binding, resource: { buffer } })),
        { binding: 4, resource: this.terrain.createView() },
        { binding: 5, resource: { buffer: this.births } },
        { binding: 6, resource: { buffer: this.ribbons } },
      ],
    });
  }

  private createTerrain(width: number, height: number): GPUTexture {
    return this.device.createTexture({
      label: 'Particle Terrain Heights',
      size: { width, height },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  /** The terrain particles collide with: one height for each corner of its cells, row by row. */
  public setTerrain(heights: Float32Array, width: number, depth: number, cellSize: number, originX: number, originZ: number): void {
    if (this.terrain.width !== width || this.terrain.height !== depth) {
      this.terrain.destroy();
      this.terrain = this.createTerrain(width, depth);
      this.bindGroup = this.createComputeGroup();
    }
    this.terrainCells = [width - 1, depth - 1];
    this.terrainOrigin = [originX, originZ, 1 / cellSize];
    this.device.queue.writeTexture({ texture: this.terrain }, heights as unknown as BufferSource, { bytesPerRow: width * 4, rowsPerImage: depth }, { width, height: depth });
  }

  /** Heights given to `setTerrain`, one texel for each. A terrain of another size makes a new texture. */
  public getTerrain(): GPUTexture {
    return this.terrain;
  }

  private createPictures(layers: number): GPUTexture {
    const { TEXTURE_BINDING, STORAGE_BINDING, COPY_DST, COPY_SRC, RENDER_ATTACHMENT } = GPUTextureUsage;
    return this.device.createTexture({
      label: 'Particle Pictures',
      // At least two layers: a texture of one is not taken for an array everywhere
      size: { width: PARTICLE_TEXTURE_SIZE, height: PARTICLE_TEXTURE_SIZE, depthOrArrayLayers: Math.max(2, layers) },
      format: 'rgba8unorm',
      mipLevelCount: TEXTURE_MIPS,
      usage: TEXTURE_BINDING | STORAGE_BINDING | COPY_DST | COPY_SRC | RENDER_ATTACHMENT,
    });
  }

  /**
   * Stores a picture or flipbook for `texture` in a particle layer, replacing one of the same name.
   * It must be `PARTICLE_TEXTURE_SIZE` pixels square.
   */
  public registerTexture(name: string, picture: GPUCopyExternalImageSource | Uint8Array): void {
    const slot = particleTextureSlot(name);
    if (slot >= this.pictures.depthOrArrayLayers) {
      const grown = this.createPictures(Math.min(MAX_PARTICLE_TEXTURES, Math.max(slot + 1, this.pictures.depthOrArrayLayers * 2)));
      const encoder = this.device.createCommandEncoder({ label: 'Particle Pictures Growth' });
      for (let mipLevel = 0; mipLevel < TEXTURE_MIPS; mipLevel++) {
        const side = PARTICLE_TEXTURE_SIZE >> mipLevel;
        encoder.copyTextureToTexture({ texture: this.pictures, mipLevel }, { texture: grown, mipLevel }, [side, side, this.pictures.depthOrArrayLayers]);
      }
      this.device.queue.submit([encoder.finish()]);
      this.pictures.destroy();
      this.pictures = grown;
      this.createSceneGroups();
    }
    const to = { texture: this.pictures, origin: [0, 0, slot] };
    if (picture instanceof Uint8Array) {
      this.device.queue.writeTexture(to, picture as unknown as BufferSource, { bytesPerRow: PARTICLE_TEXTURE_SIZE * 4, rowsPerImage: PARTICLE_TEXTURE_SIZE }, [PARTICLE_TEXTURE_SIZE, PARTICLE_TEXTURE_SIZE]);
    } else {
      this.device.queue.copyExternalImageToTexture({ source: picture }, to, [PARTICLE_TEXTURE_SIZE, PARTICLE_TEXTURE_SIZE]);
    }
    const encoder = this.device.createCommandEncoder({ label: 'Particle Picture Mips' });
    encodeMips(this.device, encoder, this.mipPipeline, this.pictures, TEXTURE_MIPS, PARTICLE_TEXTURE_SIZE, PARTICLE_TEXTURE_SIZE, slot);
    this.device.queue.submit([encoder.finish()]);
  }

  /** Wind over the ground in m/s, which carries smoke and embers. */
  public setWind(x: number, z: number): void {
    this.wind = [x, z];
  }

  /** Forgets slots past `maxParticles`, when a graphics preset lowers the limit. */
  public limitSlots(maxParticles: number): void {
    this.slotCount = Math.min(this.slotCount, maxParticles);
  }

  /** Whether there may be anything to move or draw. */
  public get active(): boolean {
    return this.slotCount > 0 || this.leaderCount > 0 || this.ribbonCount > 0 || this.hasBirths;
  }

  /** How far hot air bends the view, in shares of the screen. Filled by `encodeLayer` while `bendsView`. */
  public get heatView(): GPUTextureView | null {
    return this.heatMap?.createView() ?? null;
  }

  public get bendsView(): boolean {
    return this.hasHeat;
  }

  /** Uploads only the particles spawned since the last frame. */
  public upload(frame: GpuParticleFrame, maxParticles: number): void {
    this.slotCount = Math.min(frame.slotCount, maxParticles);
    this.pendingDt += frame.dt;
    this.leaderCount = frame.leaderCount;
    this.ribbonCount = frame.ribbonCount;
    this.hasBirths = frame.births;
    this.hasHeat = frame.heat;
    this.wantedEpoch = frame.epoch;
    this.bornSlots = Math.floor(maxParticles / 4);
    if (frame.leaderCount > 0) {
      this.device.queue.writeBuffer(this.ring, GPU_MAX_PARTICLES * PARTICLE_BYTES, frame.leaders.buffer, frame.leaders.byteOffset, frame.leaderCount * PARTICLE_BYTES);
    }
    const beforeWrap = Math.min(frame.spawnCount, frame.capacity - frame.spawnStart);
    this.writeSlots(frame.data, frame.spawnStart, beforeWrap);
    this.writeSlots(frame.data, 0, frame.spawnCount - beforeWrap);
    if (frame.stylesTo > frame.stylesFrom) {
      const at = frame.stylesFrom * STYLE_BYTES;
      this.device.queue.writeBuffer(this.styles, at, frame.styles.buffer, frame.styles.byteOffset + at, (frame.stylesTo - frame.stylesFrom) * STYLE_BYTES);
    }
  }

  private writeSlots(ring: Float32Array, firstSlot: number, count: number): void {
    if (count <= 0) return;
    const at = firstSlot * PARTICLE_BYTES;
    this.device.queue.writeBuffer(this.ring, at, ring.buffer, ring.byteOffset + at, count * PARTICLE_BYTES);
  }

  /** Empties the slots the host never writes. */
  private clearOwn(encoder: GPUCommandEncoder): void {
    encoder.clearBuffer(this.ring, FIRST_BORN * PARTICLE_BYTES);
    encoder.clearBuffer(this.ribbons);
    this.epoch = this.wantedEpoch;
    this.clock = 0;
  }

  /** Moves the particles on, and puts those in view in order from near to far. */
  public encodeSimulation(encoder: GPUCommandEncoder, frustumPlanes: Float32Array, eye: ArrayLike<number>, timeSec: number): void {
    const dt = this.pendingDt;
    this.pendingDt = 0;
    if (!this.active) return;
    if (this.epoch !== this.wantedEpoch) this.clearOwn(encoder);
    this.clock += dt;
    this.frame = (this.frame + 1) >>> 0;
    const ringGroups = Math.ceil(this.slotCount / MOVE_WORKGROUP);
    const ownSlots = this.hasBirths ? MAX_RIBBON_LEADERS + this.bornSlots : this.leaderCount;
    const ribbons = this.ribbonCount + (this.hasBirths ? MAX_GPU_RIBBONS : 0);
    const count = Math.min(MAX_IN_VIEW, sortSize(this.slotCount + ownSlots + ribbons * RIBBON_PIECES));
    this.mostDrawn = this.slotCount + ownSlots + ribbons * RIBBON_PIECES;
    this.paramsF32.set(frustumPlanes, 0);
    this.paramsF32.set([eye[0] ?? 0, eye[1] ?? 0, eye[2] ?? 0, dt, this.wind[0], this.wind[1], timeSec, this.clock], 24);
    this.paramsU32.set([this.slotCount, this.frame, ...this.terrainCells], 32);
    this.paramsF32.set(this.terrainOrigin, 36);
    this.paramsU32.set([ringGroups * MOVE_WORKGROUP, ownSlots, this.bornSlots, this.ribbonCount], 40);
    this.device.queue.writeBuffer(this.params, 0, this.paramsData);

    let steps = this.stepsBySize.get(count);
    if (!steps) {
      steps = sortSteps(count);
      this.stepsBySize.set(count, steps);
    }
    encoder.clearBuffer(this.draws, 0, COUNTS_BYTES);
    encoder.clearBuffer(this.births, 0, 4);
    encoder.clearBuffer(this.order, 0, count * 8);
    const pass = encoder.beginComputePass({ label: 'GPU Particle Simulation + Sort' });
    pass.setBindGroup(0, this.bindGroup);
    pass.setBindGroup(1, this.blockSizes, [0]);
    pass.setBindGroup(2, this.argsGroup);
    const moveGroups = ringGroups + Math.ceil(ownSlots / MOVE_WORKGROUP);
    if (moveGroups > 0) {
      pass.setPipeline(this.pipelines.particles_cs);
      pass.dispatchWorkgroups(moveGroups);
    }
    if (ribbons > 0) {
      pass.setPipeline(this.pipelines.ribbons_cs);
      pass.dispatchWorkgroups(ribbons);
    }
    pass.setPipeline(this.pipelines.prepare_cs);
    pass.dispatchWorkgroups(1);
    if (this.hasBirths) {
      pass.setPipeline(this.pipelines.spawn_cs);
      pass.dispatchWorkgroupsIndirect(this.sortArgs, SPAWN_ARGS_AT);
    }
    for (const step of steps) {
      pass.setPipeline(this.pipelines[SORT_ENTRIES[step.kind]]);
      if ('size' in step) pass.setBindGroup(1, this.blockSizes, [Math.log2(step.size) * UNIFORM_ALIGN]);
      pass.dispatchWorkgroupsIndirect(this.sortArgs, Math.log2(step.level / SORT_LOCAL) * 12);
    }
    pass.end();
  }

  /** The particle layer, to lay over the scene once it is drawn. */
  public get layerBindGroup(): GPUBindGroup | null {
    return this.layerGroup;
  }

  /**
   * Draws the particles in view, and the flashes under them, into the layer. Returns the draw calls.
   * Needs `resize` first.
   */
  public encodeLayer(encoder: GPUCommandEncoder, lent: ParticleLayerDraw): number {
    const color = this.layer!.createView();
    const depth = this.layerDepth!.createView();
    let drawCalls = 0;
    const begin = (label: string, attachments: Omit<GPURenderPassDescriptor, 'label'>, sceneGroup: GPUBindGroup): GPURenderPassEncoder => {
      const pass = encoder.beginRenderPass({ label, ...attachments });
      pass.setViewport(0, 0, this.layerView[0], this.layerView[1], 0, 1);
      pass.setBindGroup(0, lent.frameGroup);
      pass.setBindGroup(1, sceneGroup);
      return pass;
    };
    const writeDepth = (label: string, pipeline: GPURenderPipeline, depthLoadOp: GPULoadOp): void => {
      const pass = begin(label, {
        colorAttachments: [],
        depthStencilAttachment: { view: depth, depthLoadOp, depthStoreOp: 'store', depthClearValue: 1 },
      }, this.sceneGroup!);
      pass.setBindGroup(2, this.layerGroup);
      pass.setPipeline(pipeline);
      pass.draw(3);
      pass.end();
      drawCalls++;
    };

    writeDepth('Particle Layer Depth', lent.depth, 'clear');
    const isActive = this.active;
    const batches = Math.max(1, PARTICLE_BATCH_STARTS.filter((start) => start < this.mostDrawn).length);
    for (let k = 0; k < batches; k++) {
      if (k > 0) writeDepth('Particle Layer Solid', lent.solid, 'load');
      const pass = begin('Particle Layer Pass', {
        colorAttachments: [{ view: color, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: k === 0 ? 'clear' : 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: depth, depthReadOnly: true },
      }, this.layerSceneGroup!);
      if (isActive) {
        pass.setPipeline(lent.particle);
        pass.setVertexBuffer(0, this.order, PARTICLE_BATCH_STARTS[k]! * 8);
        pass.drawIndirect(this.draws, COUNTS_BYTES + k * 16);
        drawCalls++;
      }
      if (k === batches - 1 && lent.flashCount > 0) {
        pass.setPipeline(lent.flash);
        pass.setVertexBuffer(0, lent.quad);
        pass.setVertexBuffer(1, lent.flashes);
        pass.draw(6, lent.flashCount);
        drawCalls++;
      }
      pass.end();
    }
    if (this.hasHeat && lent.heat) {
      const pass = begin('Heat Map', {
        colorAttachments: [{ view: this.heatMap!.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: depth, depthReadOnly: true },
      }, this.layerSceneGroup!);
      pass.setPipeline(lent.heat);
      pass.setVertexBuffer(0, this.order, MAX_IN_VIEW * 8);
      pass.drawIndirect(this.draws, COUNTS_BYTES + PARTICLE_BATCH_STARTS.length * 16);
      pass.end();
      drawCalls++;
    }
    return drawCalls;
  }

  public destroy(): void {
    this.layer?.destroy();
    this.layerDepth?.destroy();
    this.heatMap?.destroy();
    for (const resource of [
      this.ring, this.order, this.draws, this.params, this.styles, this.sortArgs, this.births, this.ribbons, this.terrain, this.pictures, ...this.puffs,
    ]) resource.destroy();
  }
}

/** Fills the smaller levels of an `rgba8unorm` texture, each from the one before. */
function encodeMips(
  device: GPUDevice, encoder: GPUCommandEncoder, pipeline: GPUComputePipeline,
  texture: GPUTexture, levels: number, width: number, height: number, baseArrayLayer = 0,
): void {
  const level = (baseMipLevel: number): GPUTextureView => texture.createView({ dimension: '2d', baseMipLevel, mipLevelCount: 1, baseArrayLayer, arrayLayerCount: 1 });
  for (let mipLevel = 1; mipLevel < levels; mipLevel++) {
    const pass = encoder.beginComputePass({ label: 'Particle Mips' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: level(mipLevel - 1) }, { binding: 1, resource: level(mipLevel) }],
    }));
    pass.dispatchWorkgroups(Math.ceil(width / 8 / 2 ** mipLevel), Math.ceil(height / 8 / 2 ** mipLevel));
    pass.end();
  }
}

/** Bakes the puff atlas on the GPU, once per device. Also returns the pipeline that makes mips. */
async function bakePuffs(device: GPUDevice): Promise<{ puffs: [GPUTexture, GPUTexture]; mip: GPUComputePipeline }> {
  const module = await compile(device, 'particles_bake.wgsl', particleBakeCode);
  const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage;
  const voxels = PUFF_CELL * PUFF_CELL * PUFF_DEPTH;
  const variants = PUFF_COLUMNS * PUFF_ROWS;
  const cloud = device.createBuffer({ label: 'Puff Bake Cloud', size: voxels * 8, usage: STORAGE });
  const light = device.createBuffer({ label: 'Puff Bake Light', size: voxels * 6 * 4, usage: STORAGE });
  const variantIds = device.createBuffer({ label: 'Puff Bake Variants', size: variants * UNIFORM_ALIGN, usage: UNIFORM | COPY_DST });
  for (let v = 0; v < variants; v++) device.queue.writeBuffer(variantIds, v * UNIFORM_ALIGN, new Uint32Array([v]));
  const atlas = (label: string): GPUTexture => device.createTexture({
    label,
    size: { width: PUFF_CELL * PUFF_COLUMNS, height: PUFF_CELL * PUFF_ROWS },
    format: 'rgba8unorm',
    mipLevelCount: PUFF_MIPS,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
  });
  const textures: [GPUTexture, GPUTexture] = [atlas('Puff Atlas A'), atlas('Puff Atlas B')];

  const { COMPUTE } = GPUShaderStage;
  const layout = device.createBindGroupLayout({
    label: 'Puff Bake BGL',
    entries: [
      { binding: 0, visibility: COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 1, visibility: COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: COMPUTE, storageTexture: { access: 'write-only', format: 'rgba8unorm' } },
      { binding: 4, visibility: COMPUTE, storageTexture: { access: 'write-only', format: 'rgba8unorm' } },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipeline = (entryPoint: string, own: GPUPipelineLayout | 'auto' = pipelineLayout): Promise<GPUComputePipeline> =>
    device.createComputePipelineAsync({ label: `Puff Bake ${entryPoint}`, layout: own, compute: { module, entryPoint } });
  const [fill, lightX, lightY, lightZ, flatten, mip] = await Promise.all([
    pipeline('cloud_cs'), pipeline('light_x_cs'), pipeline('light_y_cs'), pipeline('light_z_cs'), pipeline('flatten_cs'), pipeline('mip_cs', 'auto'),
  ]);

  const level = (texture: GPUTexture, baseMipLevel: number): GPUTextureView => texture.createView({ baseMipLevel, mipLevelCount: 1 });
  const bindGroup = device.createBindGroup({
    label: 'Puff Bake BG',
    layout,
    entries: [
      { binding: 0, resource: { buffer: variantIds, size: 16 } },
      { binding: 1, resource: { buffer: cloud } },
      { binding: 2, resource: { buffer: light } },
      { binding: 3, resource: level(textures[0], 0) },
      { binding: 4, resource: level(textures[1], 0) },
    ],
  });
  const side = PUFF_CELL / 8;
  for (let v = 0; v < variants; v++) {
    // One submission each, so that no single one holds up the browser for long
    const encoder = device.createCommandEncoder({ label: 'Puff Bake' });
    const pass = encoder.beginComputePass({ label: 'Puff Bake' });
    pass.setBindGroup(0, bindGroup, [v * UNIFORM_ALIGN]);
    pass.setPipeline(fill);
    pass.dispatchWorkgroups(PUFF_CELL / 4, PUFF_CELL / 4, PUFF_DEPTH / 4);
    for (const step of [lightX, lightY, lightZ, flatten]) {
      pass.setPipeline(step);
      pass.dispatchWorkgroups(side, side);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  const encoder = device.createCommandEncoder({ label: 'Puff Mips' });
  for (const texture of textures) encodeMips(device, encoder, mip, texture, PUFF_MIPS, PUFF_CELL * PUFF_COLUMNS, PUFF_CELL * PUFF_ROWS);
  device.queue.submit([encoder.finish()]);
  // Freed once the submitted work is done with them
  for (const buffer of [cloud, light, variantIds]) buffer.destroy();
  return { puffs: textures, mip };
}
