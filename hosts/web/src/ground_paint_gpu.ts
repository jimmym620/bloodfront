// The GPU side of painted ground (`ground_paint.ts`): the weights as a texture, every layer's pictures
// as slices of two texture arrays, and the bind group of `terrain_painted_fs` in `tactical.wgsl`.

import { createGltfGpuTexture, fillMipLevels } from './gltf_pbr';
import { GroundPaint, MAX_GROUND_LAYERS, type GroundLayer } from './ground_paint';

/** Side of the pictures the engine draws for plain colours. */
const PLAIN_SIZE = 512;
/** Larger pictures are scaled down to this, as eight of them and their mips already take 90 MB. */
const MAX_LAYER_SIZE = 1024;
const DEFAULT_TILE_METRES = 4;
const DEFAULT_ROUGHNESS = 0.85;
/** `PaintUniforms` in the shader: two vectors, then two a layer. */
const UNIFORM_FLOATS = 8 + MAX_GROUND_LAYERS * 8;

/** The pictures a layer came with; a missing one is drawn or filled in. */
interface LayerArt {
  albedo?: GPUTexture;
  normal?: GPUTexture;
  roughness?: GPUTexture;
}

/** A picture from a URL or from file bytes, as a texture with all its mip levels. */
export async function loadPicture(
  device: GPUDevice,
  source: string | Uint8Array | undefined,
  format: GPUTextureFormat,
): Promise<GPUTexture | undefined> {
  if (source === undefined) return undefined;
  let bytes = source;
  if (typeof bytes === 'string') {
    const response = await fetch(bytes);
    if (!response.ok) throw new Error(`Picture ${bytes}: HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  return createGltfGpuTexture(device, bytes, undefined, format);
}

export async function loadGroundArt(device: GPUDevice, layers: readonly GroundLayer[]): Promise<LayerArt[]> {
  const load = (source: string | Uint8Array | undefined, format: GPUTextureFormat) => loadPicture(device, source, format);
  return Promise.all(layers.map(async (layer) => {
    const [albedo, normal, roughness] = await Promise.all([
      load(layer.albedo, 'rgba8unorm-srgb'),
      load(layer.normal, 'rgba8unorm'),
      load(layer.roughness, 'rgba8unorm'),
    ]);
    return { albedo, normal, roughness };
  }));
}

export function freeGroundArt(art: unknown): void {
  for (const layer of (art as LayerArt[] | null) ?? []) {
    layer.albedo?.destroy();
    layer.normal?.destroy();
    layer.roughness?.destroy();
  }
}

/** Value noise in -1..1 that repeats after `cells` lattice steps across the picture. */
function tiledNoise(size: number, cells: number, seed: number): Float32Array {
  const lattice = Float32Array.from({ length: cells * cells }, (_, i) => {
    const v = Math.sin((i + 1) * 127.1 + seed * 311.7) * 43758.5453;
    return (v - Math.floor(v)) * 2 - 1;
  });
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * cells;
    const iy = Math.floor(gy);
    const fy = (gy - iy) * (gy - iy) * (3 - 2 * (gy - iy));
    const top = iy * cells;
    const bottom = ((iy + 1) % cells) * cells;
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * cells;
      const ix = Math.floor(gx);
      const fx = (gx - ix) * (gx - ix) * (3 - 2 * (gx - ix));
      const next = (ix + 1) % cells;
      const a = lattice[top + ix]! + (lattice[top + next]! - lattice[top + ix]!) * fx;
      const b = lattice[bottom + ix]! + (lattice[bottom + next]! - lattice[bottom + ix]!) * fx;
      out[y * size + x] = a + (b - a) * fy;
    }
  }
  return out;
}

/**
 * The colour and normal pictures of a plain-colour layer: fine grit only. Anything large enough to be told
 * apart would show the tiling, so the shader draws the layer's patches in world space instead.
 */
export function plainLayerPictures(layer: GroundLayer, seed: number): { size: number; albedo: Uint8Array; normal: Uint8Array } {
  const size = PLAIN_SIZE;
  const tile = layer.tileSize ?? DEFAULT_TILE_METRES;
  const { contrast = 0.2, relief = 0.5 } = layer.detail ?? {};
  // Lumps a few centimetres across, and single-pixel grit
  const cells = Math.min(size / 4, Math.round(tile * 12));
  const lumps = tiledNoise(size, cells, seed);
  const clumps = tiledNoise(size, Math.max(2, Math.round(cells / 3)), seed + 11);
  const grit = tiledNoise(size, size / 2, seed + 23);
  const height = new Float32Array(size * size);
  let mean = 0;
  for (let i = 0; i < height.length; i++) {
    height[i] = lumps[i]! * 0.55 + clumps[i]! * 0.25 + grit[i]! * 0.35;
    mean += height[i]!;
  }
  mean /= height.length;
  const color = layer.color ?? [0.5, 0.5, 0.5];
  const albedo = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * size + x;
      // Around the mean, so that the layer is as bright as its colour says
      const shade = 1 + (height[at]! - mean) * (contrast * 1.2 + 0.12);
      for (let c = 0; c < 3; c++) albedo[at * 4 + c] = Math.round(Math.min(1, Math.max(0, color[c]! * shade)) * 255);
      albedo[at * 4 + 3] = 255;
      const dx = (height[y * size + ((x + 1) % size)]! - height[y * size + ((x + size - 1) % size)]!) * relief;
      const dy = (height[((y + 1) % size) * size + x]! - height[((y + size - 1) % size) * size + x]!) * relief;
      const length = Math.hypot(dx, dy, 1);
      // glTF normal maps have green up, against the picture's rows
      normal[at * 4] = Math.round((-dx / length) * 127 + 128);
      normal[at * 4 + 1] = Math.round((dy / length) * 127 + 128);
      normal[at * 4 + 2] = Math.round((1 / length) * 127 + 128);
      normal[at * 4 + 3] = 255;
    }
  }
  return { size, albedo, normal };
}

/** Copies pictures of any size and format into one slice of an array, through the GPU so that compressed ones work. */
const COPY_SHADER = /* wgsl */ `
@group(0) @binding(0) var linearRepeat: sampler;
@group(0) @binding(1) var first: texture_2d<f32>;
@group(0) @binding(2) var second: texture_2d<f32>;
struct VsOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return VsOut(vec4<f32>(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), p);
}
@fragment fn albedo_fs(in: VsOut) -> @location(0) vec4<f32> {
  return vec4<f32>(textureSample(first, linearRepeat, in.uv).rgb, 1.0);
}
// Normal x and y from the first, roughness from the second: one picture for the terrain to read
@fragment fn surface_fs(in: VsOut) -> @location(0) vec4<f32> {
  return vec4<f32>(textureSample(first, linearRepeat, in.uv).rg, textureSample(second, linearRepeat, in.uv).g, 1.0);
}`;

export function groundPaintLayout(device: GPUDevice): GPUBindGroupLayout {
  const array = { sampleType: 'float', viewDimension: '2d-array' } as const;
  return device.createBindGroupLayout({
    label: 'Ground Paint BGL',
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: array },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: array },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: array },
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

export class GroundPaintGpu {
  public readonly paint: GroundPaint;

  private weights: GPUTexture | null = null;
  private albedo: GPUTexture | null = null;
  private surface: GPUTexture | null = null;
  private uniforms: GPUBuffer | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private mapVersion = -1;
  private layersVersion = -1;
  private detail: boolean | null = null;

  constructor(private readonly device: GPUDevice, private readonly layout: GPUBindGroupLayout) {
    this.paint = new GroundPaint((layers) => loadGroundArt(device, layers), freeGroundArt);
  }

  /**
   * Brings the GPU up to the paint, uploading only what changed, and returns the bind group to draw the
   * terrain with, or `null` while nothing is painted. `detail` off samples less.
   */
  public sync(detail: boolean): GPUBindGroup | null {
    const paint = this.paint;
    if (!paint.active) return null;
    if (this.layersVersion !== paint.layersVersion) {
      this.buildLayers();
      this.layersVersion = paint.layersVersion;
      this.bindGroup = null;
      this.detail = null;
    }
    if (this.mapVersion !== paint.mapVersion) {
      this.weights?.destroy();
      this.weights = this.device.createTexture({
        label: 'Ground Paint Weights',
        size: { width: paint.width, height: paint.depth, depthOrArrayLayers: 2 },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.mapVersion = paint.mapVersion;
      this.bindGroup = null;
      this.detail = null;
      paint.takeDirty();
      this.upload({ x0: 0, z0: 0, x1: paint.width, z1: paint.depth });
    } else {
      const dirty = paint.takeDirty();
      if (dirty) this.upload(dirty);
    }
    if (this.detail !== detail) {
      this.writeUniforms(detail);
      this.detail = detail;
    }
    this.bindGroup ??= this.device.createBindGroup({
      label: 'Ground Paint BG',
      layout: this.layout,
      entries: [
        {
          binding: 0,
          resource: this.device.createSampler({
            addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 8,
          }),
        },
        { binding: 1, resource: this.weights!.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: this.albedo!.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.surface!.createView({ dimension: '2d-array' }) },
        { binding: 4, resource: { buffer: this.uniforms! } },
      ],
    });
    return this.bindGroup;
  }

  public destroy(): void {
    this.weights?.destroy();
    this.albedo?.destroy();
    this.surface?.destroy();
    this.uniforms?.destroy();
    freeGroundArt(this.paint.art);
    this.paint.art = null;
  }

  private upload(rect: { x0: number; z0: number; x1: number; z1: number }): void {
    const { width, depth, planes } = this.paint;
    planes.forEach((plane, slice) => {
      this.device.queue.writeTexture(
        { texture: this.weights!, origin: { x: rect.x0, y: rect.z0, z: slice } },
        plane as unknown as BufferSource,
        { offset: (rect.z0 * width + rect.x0) * 4, bytesPerRow: width * 4, rowsPerImage: depth },
        { width: rect.x1 - rect.x0, height: rect.z1 - rect.z0 },
      );
    });
  }

  private writeUniforms(detail: boolean): void {
    const { paint } = this;
    const map = paint.map!;
    const data = new Float32Array(UNIFORM_FLOATS);
    data.set([map.originX, map.originZ, 1 / (paint.width * paint.texel), 1 / (paint.depth * paint.texel), detail ? 1 : 0]);
    paint.layers.forEach((layer, i) => {
      // Patches belong to plain colours; a picture brings its own
      const plain = layer.albedo === undefined;
      data.set([...(layer.tint ?? [1, 1, 1]), 1 / (layer.tileSize ?? DEFAULT_TILE_METRES),
        layer.roughnessValue ?? DEFAULT_ROUGHNESS, layer.bumps ?? 1,
        1 / (layer.detail?.grain ?? 1.5), plain ? (layer.detail?.contrast ?? 0.2) : 0], 8 + i * 8);
    });
    this.uniforms ??= this.device.createBuffer({
      label: 'Ground Paint Uniforms',
      size: data.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.uniforms, 0, data);
  }

  private solid(pixel: readonly number[]): GPUTexture {
    return this.picture(1, Uint8Array.from(pixel), 'rgba8unorm');
  }

  private picture(size: number, pixels: Uint8Array, format: GPUTextureFormat): GPUTexture {
    const texture = this.device.createTexture({
      label: 'Ground Paint Picture',
      size: { width: size, height: size },
      format,
      mipLevelCount: Math.log2(size) + 1,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.device.queue.writeTexture({ texture }, pixels as unknown as BufferSource, { bytesPerRow: size * 4 }, { width: size, height: size });
    if (size > 1) fillMipLevels(this.device, texture);
    return texture;
  }

  private buildLayers(): void {
    const { device, paint } = this;
    const art = (paint.art as LayerArt[] | null) ?? paint.layers.map((): LayerArt => ({}));
    // The renderer takes the pictures over: they are in the arrays after this and can go
    paint.art = null;
    const largest = Math.max(PLAIN_SIZE, ...art.flatMap((a) => [a.albedo, a.normal, a.roughness].map((t) => t?.width ?? 0)));
    const size = Math.min(MAX_LAYER_SIZE, 2 ** Math.ceil(Math.log2(largest)));
    const array = (label: string, format: GPUTextureFormat): GPUTexture => device.createTexture({
      label,
      size: { width: size, height: size, depthOrArrayLayers: paint.layers.length },
      format,
      mipLevelCount: Math.log2(size) + 1,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.albedo?.destroy();
    this.surface?.destroy();
    this.albedo = array('Ground Paint Colours', 'rgba8unorm-srgb');
    this.surface = array('Ground Paint Surfaces', 'rgba8unorm');

    const module = device.createShaderModule({ label: 'Ground layer copy', code: COPY_SHADER });
    const sampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    const pipeline = (entryPoint: string, format: GPUTextureFormat): GPURenderPipeline => device.createRenderPipeline({
      label: `Ground layer copy ${entryPoint}`,
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint, targets: [{ format }] },
    });
    const copy = (to: GPUTexture, layer: number, used: GPURenderPipeline, sources: GPUTexture[]): void => {
      const encoder = device.createCommandEncoder({ label: 'Ground layer copy' });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: to.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: 0, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(used);
      pass.setBindGroup(0, device.createBindGroup({
        layout: used.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: sampler }, ...sources.map((source, i) => ({ binding: i + 1, resource: source.createView() }))],
      }));
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      fillMipLevels(device, to, layer);
    };
    const albedoPipeline = pipeline('albedo_fs', 'rgba8unorm-srgb');
    const surfacePipeline = pipeline('surface_fs', 'rgba8unorm');

    paint.layers.forEach((layer, i) => {
      const own = art[i]!;
      const drawn = own.albedo ? null : plainLayerPictures(layer, i + 1);
      const albedo = own.albedo ?? this.picture(drawn!.size, drawn!.albedo, 'rgba8unorm-srgb');
      const normal = own.normal ?? (drawn ? this.picture(drawn.size, drawn.normal, 'rgba8unorm') : this.solid([128, 128, 255, 255]));
      const roughness = own.roughness ?? this.solid([0, Math.round((layer.roughnessValue ?? DEFAULT_ROUGHNESS) * 255), 0, 255]);
      copy(this.albedo!, i, albedoPipeline, [albedo]);
      copy(this.surface!, i, surfacePipeline, [normal, roughness]);
      for (const source of [albedo, normal, roughness]) source.destroy();
    });
  }
}
