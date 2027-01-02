// Screen-space reflections: last frame's picture and depth, and the camera they were drawn with.
// The reflection block of `engine/render/shaders/tactical.wgsl` marches through them, in `@group(3)`
// of the terrain and water pipelines.

/** 0: no reflections, 1: on water, 2: on water and on the puddles of wet ground. */
export type ReflectionLevel = 0 | 1 | 2;

/** Steps of the march and halvings after a hit, per level. */
const MARCH: Readonly<Record<ReflectionLevel, readonly [number, number]>> = { 0: [0, 0], 1: [16, 4], 2: [40, 5] };
/** Farthest a ray is followed, in metres. */
const MAX_DISTANCE = 120;

/** A camera that jumps farther, turns more or zooms more than this in one frame has cut to another view. */
const CUT_METRES = 12;
const CUT_COS = Math.cos((20 * Math.PI) / 180);
const CUT_ZOOM = 1.2;

/** `Reflections` in tactical.wgsl: a matrix and two `vec4`. */
const UNIFORM_FLOATS = 24;

interface View {
  viewProj: Float32Array;
  eye: Float32Array;
  /** P10 and P14 of the projection, as `writeProjectionTerms` recovers them. */
  terms: Float32Array;
}

const emptyView = (): View => ({ viewProj: new Float32Array(16), eye: new Float32Array(3), terms: new Float32Array(2) });

/** Row `r` of a column-major matrix, without its translation. */
const row = (m: Float32Array, r: number): [number, number, number] => [m[r]!, m[r + 4]!, m[r + 8]!];

function isCut(from: View, to: View): boolean {
  const moved = Math.hypot(to.eye[0]! - from.eye[0]!, to.eye[1]! - from.eye[1]!, to.eye[2]! - from.eye[2]!);
  if (moved > CUT_METRES) return true;
  // The last row of a perspective view-projection is the way the camera looks
  const a = row(from.viewProj, 3);
  const b = row(to.viewProj, 3);
  const length = Math.hypot(...a) * Math.hypot(...b);
  if (length > 0 && (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / length < CUT_COS) return true;
  // The length of the second is the focal length
  const zoom = Math.hypot(...row(to.viewProj, 1)) / (Math.hypot(...row(from.viewProj, 1)) || 1);
  return zoom > CUT_ZOOM || zoom < 1 / CUT_ZOOM;
}

interface History {
  width: number;
  height: number;
  color: GPUTexture;
  depth: GPUTexture;
  bindGroup: GPUBindGroup;
}

export class Reflections {
  public readonly layout: GPUBindGroupLayout;
  private readonly uniform: GPUBuffer;
  private readonly sampler: GPUSampler;
  private readonly fallback: { color: GPUTexture; depth: GPUTexture; bindGroup: GPUBindGroup };
  private history: History | null = null;
  /** The camera of the picture in `history`, and of the one being drawn. */
  private last = emptyView();
  private next = emptyView();
  private captured = false;
  private usable = false;
  private level: ReflectionLevel = 0;
  private readonly data = new Float32Array(UNIFORM_FLOATS);

  constructor(private readonly device: GPUDevice) {
    this.layout = device.createBindGroupLayout({
      label: 'Reflection BGL',
      entries: [
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    this.uniform = device.createBuffer({
      label: 'Reflection Uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ label: 'Reflection Sampler', magFilter: 'linear', minFilter: 'linear' });
    const color = this.makeTexture('Reflection Fallback Color', 'rgba16float', 1, 1);
    const depth = this.makeTexture('Reflection Fallback Depth', 'depth24plus', 1, 1);
    this.fallback = { color, depth, bindGroup: this.makeBindGroup(color, depth) };
  }

  /** For `@group(3)` of the pipelines that reflect, from `prepare` until the next one. */
  public get bindGroup(): GPUBindGroup {
    return this.usable ? this.history!.bindGroup : this.fallback.bindGroup;
  }

  /** Forgets the picture of the last frame, which no longer shows how things are. */
  public invalidate(): void {
    this.captured = false;
  }

  /**
   * Before the scene is drawn, `width` x `height` pixels, with this camera. The first frame, one after a
   * change of size or level and one after a camera cut reflect only the sky.
   */
  public prepare(level: ReflectionLevel, viewProj: Float32Array, eye: ArrayLike<number>, p10: number, p14: number, width: number, height: number): void {
    if (level !== this.level) this.invalidate();
    const wasOff = this.level === 0;
    this.level = level;
    this.usable = false;
    if (level === 0) {
      this.release();
      if (!wasOff) this.write();
      return;
    }
    if (this.history?.width !== width || this.history.height !== height) {
      this.release();
      const color = this.makeTexture('Reflection History Color', 'rgba16float', width, height);
      const depth = this.makeTexture('Reflection History Depth', 'depth24plus', width, height);
      this.history = { width, height, color, depth, bindGroup: this.makeBindGroup(color, depth) };
    }
    this.next.viewProj.set(viewProj);
    this.next.eye.set([eye[0]!, eye[1]!, eye[2]!]);
    this.next.terms.set([p10, p14]);
    this.usable = this.captured && !isCut(this.last, this.next);
    this.write();
  }

  /** After the scene and its effects are drawn: keeps them for the next frame. Nothing while off. */
  public capture(encoder: GPUCommandEncoder, color: GPUTexture, depth: GPUTexture): void {
    const history = this.history;
    if (!history) return;
    const size = { width: history.width, height: history.height };
    encoder.copyTextureToTexture({ texture: color }, { texture: history.color }, size);
    encoder.copyTextureToTexture({ texture: depth }, { texture: history.depth }, size);
    [this.last, this.next] = [this.next, this.last];
    this.captured = true;
  }

  public destroy(): void {
    this.release();
    this.fallback.color.destroy();
    this.fallback.depth.destroy();
    this.uniform.destroy();
  }

  private write(): void {
    this.data.set(this.last.viewProj, 0);
    this.data.set(this.last.terms, 16);
    this.data[18] = this.usable ? this.level : 0;
    this.data[19] = MAX_DISTANCE;
    this.data.set(MARCH[this.level], 20);
    this.device.queue.writeBuffer(this.uniform, 0, this.data);
  }

  private release(): void {
    this.history?.color.destroy();
    this.history?.depth.destroy();
    this.history = null;
    this.captured = false;
  }

  private makeTexture(label: string, format: GPUTextureFormat, width: number, height: number): GPUTexture {
    return this.device.createTexture({
      label,
      size: { width, height },
      format,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  private makeBindGroup(color: GPUTexture, depth: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Reflection BG',
      layout: this.layout,
      entries: [
        { binding: 3, resource: { buffer: this.uniform } },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: color.createView() },
        { binding: 6, resource: depth.createView() },
      ],
    });
  }
}
