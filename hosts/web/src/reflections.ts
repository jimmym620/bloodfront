// Screen-space reflections: last frame's picture with its depth, and the camera it was drawn with.
// The reflection block of `engine/render/shaders/tactical.wgsl` marches through it, in `@group(3)`
// of the terrain and water pipelines. It is kept small, colour and metres of depth in one texture:
// copying the scene as it is cost over 1 ms on a high-density screen.

/** 0: no reflections, 1: on water, 2: on water with a finer march, 3: finer still, and on the puddles of wet ground. */
export type ReflectionLevel = 0 | 1 | 2 | 3;

/** Most steps of the march and halvings after a hit, per level. 16 miss only what is as thin as a railing. */
const MARCH: Readonly<Record<ReflectionLevel, readonly [number, number]>> = { 0: [0, 0], 1: [10, 4], 2: [16, 4], 3: [40, 5] };
/** Rows of the history about which its cost stops growing with the scene: it is at most half the scene's size. */
const HISTORY_ROWS = 540;
/** Scene pixels along a side for one pixel of the history. */
const shrink = (height: number): number => Math.max(2, Math.round(height / HISTORY_ROWS));
/** Farthest a ray is followed, in metres. */
const MAX_DISTANCE = 120;

/** A camera that jumps farther, turns more or zooms more than this in one frame has cut to another view. */
const CUT_METRES = 12;
const CUT_COS = Math.cos((20 * Math.PI) / 180);
const CUT_ZOOM = 1.2;

/** `Reflections` in tactical.wgsl: two `vec4` and a matrix. */
const UNIFORM_FLOATS = 24;

interface View {
  viewProj: Float32Array;
  eye: Float32Array;
}

const emptyView = (): View => ({ viewProj: new Float32Array(16), eye: new Float32Array(3) });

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
  /** Size of the scene it was made for. */
  width: number;
  height: number;
  texture: GPUTexture;
  bindGroup: GPUBindGroup;
}

export class Reflections {
  public readonly layout: GPUBindGroupLayout;
  private readonly uniform: GPUBuffer;
  private readonly sampler: GPUSampler;
  private readonly fallback: { texture: GPUTexture; bindGroup: GPUBindGroup };
  /** The pass that makes `history` of the scene, and what it reads, made once per scene texture. */
  private readonly copyLayout: GPUBindGroupLayout;
  private readonly copyPipeline: GPURenderPipeline;
  private source: { color: GPUTexture; bindGroup: GPUBindGroup } | null = null;
  private history: History | null = null;
  /** The camera of the picture in `history`, and of the one being drawn. */
  private last = emptyView();
  private next = emptyView();
  private captured = false;
  private usable = false;
  private level: ReflectionLevel = 0;
  private readonly data = new Float32Array(UNIFORM_FLOATS);

  /** `P10` and `P14` of this frame's projection, as `writeProjectionTerms` recovers them. */
  private readonly terms = new Float32Array(2);

  constructor(private readonly device: GPUDevice, shaderModule: GPUShaderModule) {
    this.layout = device.createBindGroupLayout({
      label: 'Reflection BGL',
      entries: [
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    this.copyLayout = device.createBindGroupLayout({
      label: 'Reflection Copy BGL',
      entries: [
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.copyPipeline = device.createRenderPipeline({
      label: 'Reflection Copy Pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.copyLayout] }),
      vertex: { module: shaderModule, entryPoint: 'reflection_copy_vs' },
      fragment: { module: shaderModule, entryPoint: 'reflection_copy_fs', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });
    this.uniform = device.createBuffer({
      label: 'Reflection Uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ label: 'Reflection Sampler', magFilter: 'linear', minFilter: 'linear' });
    const texture = this.makeTexture('Reflection Fallback', 1, 1);
    this.fallback = { texture, bindGroup: this.makeBindGroup(texture) };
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
      const by = shrink(height);
      const texture = this.makeTexture('Reflection History', Math.ceil(width / by), Math.ceil(height / by));
      this.history = { width, height, texture, bindGroup: this.makeBindGroup(texture) };
    }
    this.next.viewProj.set(viewProj);
    this.next.eye.set([eye[0]!, eye[1]!, eye[2]!]);
    this.terms.set([p10, p14]);
    this.usable = this.captured && !isCut(this.last, this.next);
    this.write();
  }

  /**
   * After the scene and its effects are drawn: keeps them for the next frame. Nothing while off, or when
   * `wanted` says that nothing in view reflects.
   */
  public capture(encoder: GPUCommandEncoder, color: GPUTexture, depth: GPUTexture, wanted: boolean): void {
    const history = this.history;
    if (!history || !wanted) {
      this.invalidate();
      return;
    }
    if (this.source?.color !== color) {
      const bindGroup = this.device.createBindGroup({
        label: 'Reflection Copy BG',
        layout: this.copyLayout,
        entries: [
          { binding: 9, resource: color.createView() },
          { binding: 10, resource: depth.createView() },
          { binding: 11, resource: { buffer: this.uniform } },
        ],
      });
      this.source = { color, bindGroup };
    }
    const pass = encoder.beginRenderPass({
      label: 'Reflection History',
      colorAttachments: [{ view: history.texture.createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.copyPipeline);
    pass.setBindGroup(0, this.source.bindGroup);
    pass.draw(3);
    pass.end();
    [this.last, this.next] = [this.next, this.last];
    this.captured = true;
  }

  public destroy(): void {
    this.release();
    this.fallback.texture.destroy();
    this.uniform.destroy();
  }

  private write(): void {
    this.data.set(this.terms, 0);
    this.data[2] = this.usable ? this.level : 0;
    this.data[3] = MAX_DISTANCE;
    this.data.set(MARCH[this.level], 4);
    this.data[6] = this.history ? shrink(this.history.height) : 2;
    this.data.set(this.last.viewProj, 8);
    this.device.queue.writeBuffer(this.uniform, 0, this.data);
  }

  private release(): void {
    this.history?.texture.destroy();
    this.history = null;
    this.captured = false;
  }

  private makeTexture(label: string, width: number, height: number): GPUTexture {
    return this.device.createTexture({
      label,
      size: { width, height },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  private makeBindGroup(texture: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Reflection BG',
      layout: this.layout,
      entries: [
        { binding: 3, resource: { buffer: this.uniform } },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: texture.createView() },
      ],
    });
  }
}
