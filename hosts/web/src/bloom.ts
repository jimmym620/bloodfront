// Bloom: what is brighter than the screen can show spills over its surroundings. The bright parts are halved
// in size over and over from a quarter on, each time a little blurred, and then added back up from the smallest to the largest.
// That makes a glow with a bright middle that reaches far, for less than one wide blur costs.

/** Sizes the glow is made of. Each reaches twice as far as the one before. */
const MOST_LEVELS = 5;
/** Pixels of the smallest one's shorter side. */
const LEAST_SIDE = 6;
const FORMAT: GPUTextureFormat = 'rgba16float';

export interface BloomPipelines {
  layout: GPUBindGroupLayout;
  first: GPURenderPipeline;
  down: GPURenderPipeline;
  up: GPURenderPipeline;
}

/** Sizes of the levels for a scene of `width` x `height`, largest first. */
export function bloomLevels(width: number, height: number): readonly (readonly [number, number])[] {
  const levels: [number, number][] = [];
  let [w, h] = [Math.max(1, width >> 2), Math.max(1, height >> 2)];
  while (levels.length < MOST_LEVELS && (levels.length === 0 || Math.min(w, h) >= LEAST_SIDE)) {
    levels.push([w, h]);
    [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)];
  }
  return levels;
}

export async function createBloomPipelines(device: GPUDevice, module: GPUShaderModule): Promise<BloomPipelines> {
  const layout = device.createBindGroupLayout({
    label: 'Bloom BGL',
    entries: [
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const add: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
  const pipeline = (label: string, entryPoint: string, blend?: GPUBlendState): Promise<GPURenderPipeline> =>
    device.createRenderPipelineAsync({
      label,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'fullscreen_vs' },
      fragment: { module, entryPoint, targets: [{ format: FORMAT, blend }] },
      primitive: { topology: 'triangle-list' },
    });
  const [first, down, up] = await Promise.all([
    pipeline('Bloom Extract Pipeline', 'bloom_first_fs'),
    pipeline('Bloom Down Pipeline', 'bloom_down_fs'),
    pipeline('Bloom Up Pipeline', 'bloom_up_fs', { color: add, alpha: add }),
  ]);
  return { layout, first, down, up };
}

/** The levels for one size of the scene. */
export class Bloom {
  private readonly texture: GPUTexture;
  private readonly views: readonly GPUTextureView[];
  private readonly fromScene: GPUBindGroup;
  private readonly fromLevel: readonly GPUBindGroup[];
  /** The finished glow, at a quarter of the scene's resolution. */
  public readonly view: GPUTextureView;

  constructor(device: GPUDevice, private readonly pipelines: BloomPipelines, sampler: GPUSampler, scene: GPUTexture, width: number, height: number) {
    const levels = bloomLevels(width, height);
    this.texture = device.createTexture({
      label: 'Bloom',
      size: { width: levels[0]![0], height: levels[0]![1] },
      mipLevelCount: levels.length,
      format: FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.views = levels.map((_, level) => this.texture.createView({ baseMipLevel: level, mipLevelCount: 1 }));
    this.view = this.views[0]!;
    const group = (source: GPUTextureView): GPUBindGroup =>
      device.createBindGroup({ label: 'Bloom BG', layout: pipelines.layout, entries: [{ binding: 1, resource: sampler }, { binding: 2, resource: source }] });
    this.fromScene = group(scene.createView());
    this.fromLevel = this.views.map(group);
  }

  /** Draws the glow of the scene, and returns the draw calls. */
  public encode(encoder: GPUCommandEncoder): number {
    const draw = (label: string, pipeline: GPURenderPipeline, source: GPUBindGroup, level: number, loadOp: GPULoadOp): void => {
      const pass = encoder.beginRenderPass({
        label,
        colorAttachments: [{ view: this.views[level]!, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp, storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, source);
      pass.draw(3);
      pass.end();
    };
    draw('Bloom Extract', this.pipelines.first, this.fromScene, 0, 'clear');
    for (let i = 1; i < this.views.length; i++) draw('Bloom Down', this.pipelines.down, this.fromLevel[i - 1]!, i, 'clear');
    for (let i = this.views.length - 1; i > 0; i--) draw('Bloom Up', this.pipelines.up, this.fromLevel[i]!, i - 1, 'load');
    return this.views.length * 2 - 1;
  }

  public destroy(): void {
    this.texture.destroy();
  }
}
