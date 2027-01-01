// The GPU side of the particles: bakes the smoke and fire shapes, moves and sorts the particles in
// compute passes, and draws them. `VisualParticleSystem` decides what to spawn.

import { GPU_MAX_PARTICLES, GPU_PARTICLE_FLOATS, type GpuParticleFrame } from './particles';
import { particleBakeCode, particlesCode } from './shaders';

const PARTICLE_BYTES = GPU_PARTICLE_FLOATS * 4;
/** `ParticleParams` in particles_compute.wgsl. */
const PARAMS_BYTES = 144;
const MOVE_WORKGROUP = 64;
/** Entries one workgroup sorts on its own: `LOCAL` in particles_compute.wgsl. */
export const SORT_LOCAL = 256;
const MAX_SORT_LOG2 = Math.ceil(Math.log2(GPU_MAX_PARTICLES));
const UNIFORM_ALIGN = 256;
const DRAW_ARGS_BYTES = 16;
/** Scene pixels to one of the particle layer, each way: `LAYER_SCALE` in tactical.wgsl. */
const PARTICLE_LAYER_SCALE = 2;

// The puff atlas, as in particles_bake.wgsl
const PUFF_CELL = 128;
const PUFF_DEPTH = 64;
const PUFF_COLUMNS = 4;
const PUFF_ROWS = 2;
const PUFF_MIPS = 5;

/** Size of the sort for `slots` ring slots: a power of two, and at least one workgroup's worth. */
export function sortSize(slots: number): number {
  return Math.max(SORT_LOCAL, 2 ** Math.ceil(Math.log2(Math.max(1, slots))));
}

export type SortStep = { kind: 'sortBlocks' | 'mergeBlocks' } | { kind: 'mirrored' | 'straight'; size: number };

/** The passes of a bitonic sort of `count` entries, which must come from `sortSize`. */
export function sortSteps(count: number): SortStep[] {
  const steps: SortStep[] = [{ kind: 'sortBlocks' }];
  for (let size = SORT_LOCAL * 2; size <= count; size *= 2) {
    steps.push({ kind: 'mirrored', size });
    for (let inner = size / 2; inner > SORT_LOCAL; inner /= 2) steps.push({ kind: 'straight', size: inner });
    steps.push({ kind: 'mergeBlocks' });
  }
  return steps;
}

type ComputeEntry = 'particles_cs' | 'sort_blocks_cs' | 'merge_blocks_cs' | 'merge_mirrored_cs' | 'merge_straight_cs';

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

/** Layout of the group the VFX and particle pipelines read: scene depth, puff atlas, particle ring. */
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

/** How particles blend within their layer: colour premultiplied, alpha the share of the scene they cover. */
export const PARTICLE_LAYER_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** Vertex buffers of `particle_vs`: a quad corner, and the sorted ring slot each instance draws. */
export const PARTICLE_VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
  { arrayStride: 8, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
  { arrayStride: 8, stepMode: 'instance', attributes: [{ shaderLocation: 1, offset: 4, format: 'uint32' }] },
];

export class ParticleGpu {
  private readonly ring: GPUBuffer;
  private readonly order: GPUBuffer;
  private readonly drawArgs: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly paramsData = new ArrayBuffer(PARAMS_BYTES);
  private readonly paramsF32 = new Float32Array(this.paramsData);
  private readonly paramsU32 = new Uint32Array(this.paramsData);
  private readonly bindGroup: GPUBindGroup;
  private readonly blockSizes: GPUBindGroup;
  private readonly sampler: GPUSampler;
  /** The sort's passes by size, worked out once each. */
  private readonly stepsBySize = new Map<number, SortStep[]>();
  private layer: GPUTexture | null = null;
  private layerGroup: GPUBindGroup | null = null;
  /** Part of the layer the scene covers; the last pixel may stick out of an odd-sized one. */
  private layerView: readonly [number, number] = [1, 1];
  private slotCount = 0;
  private pendingDt = 0;
  private wind: readonly [number, number] = [1.1, 0.45];

  private constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: Readonly<Record<ComputeEntry, GPUComputePipeline>>,
    layout: GPUBindGroupLayout,
    blockLayout: GPUBindGroupLayout,
    private readonly puffs: readonly [GPUTexture, GPUTexture],
    private readonly layerLayout: GPUBindGroupLayout,
  ) {
    const { STORAGE, VERTEX, INDIRECT, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const buffer = (label: string, size: number, usage: number): GPUBuffer => device.createBuffer({ label, size, usage });
    this.ring = buffer('GPU Particle Ring', GPU_MAX_PARTICLES * PARTICLE_BYTES, STORAGE | COPY_DST | COPY_SRC);
    // COPY_SRC lets `scripts/webgpu-smoke.ts` check the order and the count
    this.order = buffer('Particle Draw Order', 2 ** MAX_SORT_LOG2 * 8, STORAGE | VERTEX | COPY_SRC);
    this.drawArgs = buffer('Particle Draw Args', DRAW_ARGS_BYTES, STORAGE | INDIRECT | COPY_DST | COPY_SRC);
    this.params = buffer('Particle Compute UB', PARAMS_BYTES, UNIFORM | COPY_DST);
    this.bindGroup = device.createBindGroup({
      label: 'Particle Compute BG',
      layout,
      entries: [this.params, this.ring, this.order, this.drawArgs].map((b, binding) => ({ binding, resource: { buffer: b } })),
    });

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

  /** `layerLayout` comes from `createParticleLayerLayout`. */
  public static async create(device: GPUDevice, layerLayout: GPUBindGroupLayout): Promise<ParticleGpu> {
    const [module, puffs] = await Promise.all([
      compile(device, 'particles_compute.wgsl', particlesCode),
      bakePuffs(device),
    ]);
    const { COMPUTE } = GPUShaderStage;
    const layout = device.createBindGroupLayout({
      label: 'Particle Compute BGL',
      entries: (['uniform', 'storage', 'storage', 'storage'] as const).map((type, binding) => ({ binding, visibility: COMPUTE, buffer: { type } })),
    });
    const blockLayout = device.createBindGroupLayout({
      label: 'Particle Sort Block Size BGL',
      entries: [{ binding: 0, visibility: COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } }],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout, blockLayout] });
    const pipeline = (entryPoint: ComputeEntry): Promise<GPUComputePipeline> =>
      device.createComputePipelineAsync({ label: `Particles ${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint } });
    const [move, sortBlocks, mergeBlocks, mirrored, straight] = await Promise.all([
      pipeline('particles_cs'), pipeline('sort_blocks_cs'), pipeline('merge_blocks_cs'), pipeline('merge_mirrored_cs'), pipeline('merge_straight_cs'),
    ]);
    return new ParticleGpu(device, {
      particles_cs: move, sort_blocks_cs: sortBlocks, merge_blocks_cs: mergeBlocks, merge_mirrored_cs: mirrored, merge_straight_cs: straight,
    }, layout, blockLayout, puffs, layerLayout);
  }

  /** Makes the particle layer for a new scene size. Returns the group of `createVfxBindGroupLayout`. */
  public resize(layout: GPUBindGroupLayout, sceneDepth: GPUTextureView, sceneWidth: number, sceneHeight: number): GPUBindGroup {
    this.layer?.destroy();
    this.layerView = [sceneWidth / PARTICLE_LAYER_SCALE, sceneHeight / PARTICLE_LAYER_SCALE];
    this.layer = this.device.createTexture({
      label: 'Particle Layer',
      size: { width: Math.ceil(this.layerView[0]), height: Math.ceil(this.layerView[1]) },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.layerGroup = this.device.createBindGroup({
      label: 'Particle Layer BG',
      layout: this.layerLayout,
      entries: [{ binding: 0, resource: this.layer.createView() }],
    });
    return this.device.createBindGroup({
      label: 'VFX Depth + Particle BG',
      layout,
      entries: [
        { binding: 0, resource: sceneDepth },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: this.puffs[0].createView() },
        { binding: 3, resource: this.puffs[1].createView() },
        { binding: 4, resource: { buffer: this.ring } },
      ],
    });
  }

  /** Wind over the ground in m/s, which carries smoke and embers. */
  public setWind(x: number, z: number): void {
    this.wind = [x, z];
  }

  /** Forgets slots past `maxParticles`, when a graphics preset lowers the limit. */
  public limitSlots(maxParticles: number): void {
    this.slotCount = Math.min(this.slotCount, maxParticles);
  }

  /** Whether any slot may hold a live particle. */
  public get active(): boolean {
    return this.slotCount > 0;
  }

  /** Uploads only the particles spawned since the last frame. */
  public upload(frame: GpuParticleFrame, maxParticles: number): void {
    this.slotCount = Math.min(frame.slotCount, maxParticles);
    this.pendingDt += frame.dt;
    const beforeWrap = Math.min(frame.spawnCount, frame.capacity - frame.spawnStart);
    this.writeSlots(frame.data, frame.spawnStart, beforeWrap);
    this.writeSlots(frame.data, 0, frame.spawnCount - beforeWrap);
  }

  private writeSlots(ring: Float32Array, firstSlot: number, count: number): void {
    if (count <= 0) return;
    const at = firstSlot * PARTICLE_BYTES;
    this.device.queue.writeBuffer(this.ring, at, ring.buffer, ring.byteOffset + at, count * PARTICLE_BYTES);
  }

  /** Moves the particles on, and puts those in view in order from far to near. */
  public encodeSimulation(encoder: GPUCommandEncoder, frustumPlanes: Float32Array, eye: ArrayLike<number>, timeSec: number): void {
    const dt = this.pendingDt;
    this.pendingDt = 0;
    if (this.slotCount === 0) return;
    const count = sortSize(this.slotCount);
    this.paramsF32.set(frustumPlanes, 0);
    this.paramsF32.set([eye[0] ?? 0, eye[1] ?? 0, eye[2] ?? 0, dt, this.wind[0], this.wind[1], timeSec, 0], 24);
    this.paramsU32.set([this.slotCount, count], 32);
    this.device.queue.writeBuffer(this.params, 0, this.paramsData);
    this.device.queue.writeBuffer(this.drawArgs, 0, new Uint32Array([6, 0, 0, 0]));

    let steps = this.stepsBySize.get(count);
    if (!steps) {
      steps = sortSteps(count);
      this.stepsBySize.set(count, steps);
    }
    const pass = encoder.beginComputePass({ label: 'GPU Particle Simulation + Sort' });
    pass.setBindGroup(0, this.bindGroup);
    pass.setBindGroup(1, this.blockSizes, [0]);
    pass.setPipeline(this.pipelines.particles_cs);
    pass.dispatchWorkgroups(count / MOVE_WORKGROUP);
    for (const step of steps) {
      pass.setPipeline(this.pipelines[SORT_ENTRIES[step.kind]]);
      if ('size' in step) pass.setBindGroup(1, this.blockSizes, [Math.log2(step.size) * UNIFORM_ALIGN]);
      pass.dispatchWorkgroups(count / SORT_LOCAL);
    }
    pass.end();
  }

  /** The particle layer, to lay over the scene once it is drawn. */
  public get layerBindGroup(): GPUBindGroup | null {
    return this.layerGroup;
  }

  /** Starts the pass that draws the particles on their own. Needs `resize` first. */
  public beginLayer(encoder: GPUCommandEncoder): GPURenderPassEncoder {
    const pass = encoder.beginRenderPass({
      label: 'Particle Layer Pass',
      colorAttachments: [{ view: this.layer!.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setViewport(0, 0, this.layerView[0], this.layerView[1], 0, 1);
    return pass;
  }

  /** Draws the particles in view. The caller has set the pipeline, both bind groups and the quad. */
  public draw(pass: GPURenderPassEncoder): void {
    pass.setVertexBuffer(1, this.order);
    pass.drawIndirect(this.drawArgs, 0);
  }

  public destroy(): void {
    this.layer?.destroy();
    for (const resource of [this.ring, this.order, this.drawArgs, this.params, ...this.puffs]) resource.destroy();
  }
}

/** Bakes the puff atlas on the GPU, once per device. */
async function bakePuffs(device: GPUDevice): Promise<[GPUTexture, GPUTexture]> {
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
  for (const texture of textures) {
    for (let mipLevel = 1; mipLevel < PUFF_MIPS; mipLevel++) {
      const pass = encoder.beginComputePass({ label: 'Puff Mips' });
      pass.setPipeline(mip);
      pass.setBindGroup(0, device.createBindGroup({
        layout: mip.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: level(texture, mipLevel - 1) }, { binding: 1, resource: level(texture, mipLevel) }],
      }));
      pass.dispatchWorkgroups(Math.ceil((side * PUFF_COLUMNS) / 2 ** mipLevel), Math.ceil((side * PUFF_ROWS) / 2 ** mipLevel));
      pass.end();
    }
  }
  device.queue.submit([encoder.finish()]);
  // Freed once the submitted work is done with them
  for (const buffer of [cloud, light, variantIds]) buffer.destroy();
  return textures;
}
