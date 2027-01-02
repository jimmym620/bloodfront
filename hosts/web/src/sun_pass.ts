// Contact shadows and shafts of sunlight, at half the scene's resolution: `sun_pass.wgsl` says how. The
// composite darkens the scene by one and adds the other.

import type { GraphicsQualityProfile } from './quality';
import type { BiomeTheme, Rgb3 } from './theme';

/** Metres of mist that the shafts are followed through. */
const SHAFT_REACH = 320;
/** Of the light on a sunny place, never more than this goes: some of it always comes from around. */
const MOST_CONTACT = 0.72;
const FORMAT: GPUTextureFormat = 'rgba16float';

const luma = ([r, g, b]: Rgb3): number => r * 0.2126 + g * 0.7152 + b * 0.0722;

/**
 * Writes `SunPass.params`, and returns whether there is anything to draw. `shadows` is how dark the sun's
 * shadows are, 0 to 1.
 */
export function writeSunParams(out: Float32Array, theme: BiomeTheme, profile: Pick<GraphicsQualityProfile, 'contactShadows' | 'shaftSteps'>, shadows: number): boolean {
  const shafts = theme.mist ? (theme.mist.shafts ?? 1) : 0;
  const sun = luma(theme.sunRadiance) / Math.PI;
  const around = (luma(theme.skyZenith) + luma(theme.skyHorizon)) / 2 + luma(theme.groundBounce) / 4;
  out[0] = shafts > 0 && sun > 1e-3 ? profile.shaftSteps : 0;
  out[1] = SHAFT_REACH;
  out[2] = shafts;
  out[3] = profile.contactShadows ? Math.min((sun / Math.max(sun + around, 1e-4)) * shadows, MOST_CONTACT) : 0;
  return out[0] > 0 || out[3] > 0;
}

/** Whether the preset has either effect. */
export const sunPassWanted = (profile: Pick<GraphicsQualityProfile, 'contactShadows' | 'shaftSteps'>): boolean =>
  profile.contactShadows || profile.shaftSteps > 0;

export class SunPass {
  private readonly layout: GPUBindGroupLayout;
  private readonly params: GPUBuffer;
  private readonly data = new Float32Array(4);
  private raw: GPUTexture | null = null;
  private blurred: GPUTexture | null = null;
  private groups: readonly [GPUBindGroup, GPUBindGroup] | null = null;
  /** Whether `blurred` says that nothing is darkened and nothing added, as it must while there is nothing to draw. */
  private blank = false;

  private constructor(private readonly device: GPUDevice, layout: GPUBindGroupLayout, private readonly pipelines: readonly [GPURenderPipeline, GPURenderPipeline]) {
    this.layout = layout;
    this.params = device.createBuffer({ label: 'Sun Pass UB', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  public static async create(device: GPUDevice, module: GPUShaderModule, frameLayout: GPUBindGroupLayout): Promise<SunPass> {
    const layout = device.createBindGroupLayout({
      label: 'Sun Pass BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const pipeline = (label: string, entryPoint: string): Promise<GPURenderPipeline> =>
      device.createRenderPipelineAsync({
        label,
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, layout] }),
        vertex: { module, entryPoint: 'sun_vs' },
        fragment: { module, entryPoint, targets: [{ format: FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    return new SunPass(device, layout, await Promise.all([pipeline('Sun Pass Pipeline', 'sun_fs'), pipeline('Sun Pass Blur Pipeline', 'sun_blur_fs')]));
  }

  /** Makes the targets for a scene of `width` x `height`, or drops them if the preset has neither effect. `empty` is any texture. */
  public resize(depth: GPUTextureView, empty: GPUTextureView, width: number, height: number, profile: GraphicsQualityProfile): void {
    this.raw?.destroy();
    this.blurred?.destroy();
    this.raw = this.blurred = this.groups = null;
    this.blank = false;
    if (!sunPassWanted(profile)) return;
    const make = (label: string): GPUTexture =>
      this.device.createTexture({
        label,
        size: { width: Math.max(1, width >> 1), height: Math.max(1, height >> 1) },
        format: FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    const group = (source: GPUTextureView): GPUBindGroup =>
      this.device.createBindGroup({
        label: 'Sun Pass BG',
        layout: this.layout,
        entries: [
          { binding: 0, resource: depth },
          { binding: 1, resource: source },
          { binding: 2, resource: { buffer: this.params } },
        ],
      });
    this.raw = make('Sun Pass Raw');
    this.blurred = make('Sun Pass Blurred');
    this.groups = [group(empty), group(this.raw.createView())];
  }

  /** What the composite reads, or null when the preset has neither effect. */
  public get view(): GPUTextureView | null {
    return this.blurred?.createView() ?? null;
  }

  /** Draws both effects as the preset and the theme want them, and returns the draw calls. */
  public encode(encoder: GPUCommandEncoder, frame: GPUBindGroup, theme: BiomeTheme, profile: GraphicsQualityProfile, shadows: number): number {
    if (!this.groups) return 0;
    if (!writeSunParams(this.data, theme, profile, shadows)) {
      if (!this.blank) encoder.beginRenderPass({ label: 'Sun Pass Blank', colorAttachments: [this.attachment(this.blurred!)] }).end();
      this.blank = true;
      return 0;
    }
    this.blank = false;
    this.device.queue.writeBuffer(this.params, 0, this.data);
    for (const [i, target] of [this.raw!, this.blurred!].entries()) {
      const pass = encoder.beginRenderPass({
        label: i === 0 ? 'Contact Shadows + Sun Shafts' : 'Sun Pass Blur',
        colorAttachments: [this.attachment(target)],
      });
      pass.setPipeline(this.pipelines[i]!);
      pass.setBindGroup(0, frame);
      pass.setBindGroup(1, this.groups[i]!);
      pass.draw(3);
      pass.end();
    }
    return 2;
  }

  private attachment(target: GPUTexture): GPURenderPassColorAttachment {
    return { view: target.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' };
  }

  public destroy(): void {
    this.raw?.destroy();
    this.blurred?.destroy();
    this.params.destroy();
  }
}
