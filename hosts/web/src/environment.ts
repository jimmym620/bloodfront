// The sky as a cube map that surfaces reflect, drawn on the GPU by `environment.wgsl`: sharp for a mirror,
// blurred level by level for rougher surfaces, and last the light a matte surface gets. It is drawn again when
// the sky has changed enough, one face (or one halved level) a frame, and shown only once it is whole. Until the first
// one is whole, and on presets without it, `eval_sky_ibl` keeps its two-colour sky.

/** Texels along a face of the sharpest level; `ENV_SIZE` in `environment.wgsl`. */
export const ENVIRONMENT_SIZE = 128;
/** Levels: roughness 0, 0.25, 0.5, 0.75 and 1, then the light on a matte surface. `eval_sky_ibl` reads them by number. */
const LEVELS = 6;
const SAMPLES = [1, 32, 64, 64, 64, 128] as const;
/** The first step that blurs: before it, six faces are drawn and then halved, a level a step. */
const FIRST_BLUR = 6 + (LEVELS - 1);
/** Frames one drawing of the cube takes: after those, six faces of every level but the sharpest. */
export const ENVIRONMENT_STEPS = FIRST_BLUR + 6 * (LEVELS - 1);
const FORMAT: GPUTextureFormat = 'rgba16float';
/** A game's picture is shrunk to this, which is as fine as the cube. */
const PICTURE_WIDTH = 512;
const PICTURE_HEIGHT = 256;

export interface EnvironmentPictureOptions {
  /** Multiplies the picture's light, 1 if left out. */
  intensity?: number;
  /** Turns the picture about the vertical, in radians. */
  rotation?: number;
}

export interface HdrPicture {
  width: number;
  height: number;
  /** Linear light, three numbers per pixel, top row first. */
  data: Float32Array;
}

/** Whether `bytes` are a Radiance `.hdr` picture. */
export const isRadianceHdr = (bytes: Uint8Array): boolean => bytes[0] === 0x23 && bytes[1] === 0x3f;

/** Reads a Radiance RGBE (`.hdr`) picture of the usual orientation, rows from the top and from left to right. */
export function parseRadianceHdr(bytes: Uint8Array): HdrPicture {
  if (!isRadianceHdr(bytes)) throw new Error('Not a Radiance HDR picture: it does not start with "#?".');
  let at = 0;
  const line = (): string => {
    const end = bytes.indexOf(10, at);
    if (end < 0) throw new Error('Radiance HDR picture ends in its header.');
    const text = String.fromCharCode(...bytes.subarray(at, end));
    at = end + 1;
    return text.trim();
  };
  let exposure = 1;
  for (let text = line(); text !== ''; text = line()) {
    if (text.startsWith('FORMAT=') && text !== 'FORMAT=32-bit_rle_rgbe') throw new Error(`Radiance HDR: unsupported ${text}.`);
    if (text.startsWith('EXPOSURE=')) exposure *= Number(text.slice(9)) || 1;
  }
  const size = line();
  const match = /^-Y (\d+) \+X (\d+)$/.exec(size);
  if (!match) throw new Error(`Radiance HDR: unsupported size line "${size}".`);
  const height = Number(match[1]);
  const width = Number(match[2]);
  if (width < 1 || height < 1 || width > 16384 || height > 16384) throw new Error(`Radiance HDR: unsupported size ${width}x${height}.`);

  const next = (): number => {
    if (at >= bytes.length) throw new Error('Radiance HDR picture ends in its pixels.');
    return bytes[at++]!;
  };
  const data = new Float32Array(width * height * 3);
  const row = new Uint8Array(width * 4);
  for (let y = 0; y < height; y++) {
    const packed = width >= 8 && width < 32768 && bytes[at] === 2 && bytes[at + 1] === 2 && (bytes[at + 2]! << 8 | bytes[at + 3]!) === width;
    if (packed) {
      at += 4;
      // Each of the four bytes of a row's pixels by itself, in runs and stretches
      for (let channel = 0; channel < 4; channel++) {
        for (let x = 0; x < width;) {
          let count = next();
          const run = count > 128;
          if (run) count -= 128;
          if (count === 0 || x + count > width) throw new Error('Radiance HDR: a run leaves its row.');
          const value = run ? next() : 0;
          for (; count > 0; count--, x++) row[x * 4 + channel] = run ? value : next();
        }
      }
    } else {
      // Pixel by pixel, where 1 1 1 n repeats the pixel before it n times
      for (let x = 0, shift = 0; x < width;) {
        const pixel = [next(), next(), next(), next()];
        if (pixel[0] === 1 && pixel[1] === 1 && pixel[2] === 1) {
          const count = pixel[3]! * 2 ** shift;
          if (x === 0 || x + count > width) throw new Error('Radiance HDR: a run leaves its row.');
          for (let i = 0; i < count; i++, x++) row.copyWithin(x * 4, x * 4 - 4, x * 4);
          shift += 8;
        } else {
          row.set(pixel, x * 4);
          x++;
          shift = 0;
        }
      }
    }
    for (let x = 0; x < width; x++) {
      const e = row[x * 4 + 3]!;
      const scale = e === 0 ? 0 : 2 ** (e - 136) / exposure;
      for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = row[x * 4 + c]! * scale;
    }
  }
  return { width, height, data };
}

/** `picture` averaged down (or repeated up) to `width` x `height`. */
export function resizeHdr(picture: HdrPicture, width: number, height: number): HdrPicture {
  const data = new Float32Array(width * height * 3);
  const span = (i: number, to: number, from: number): [number, number] => {
    const start = Math.floor((i * from) / to);
    return [start, Math.max(start + 1, Math.floor(((i + 1) * from) / to))];
  };
  for (let y = 0; y < height; y++) {
    const [y0, y1] = span(y, height, picture.height);
    for (let x = 0; x < width; x++) {
      const [x0, x1] = span(x, width, picture.width);
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) sum += picture.data[(v * picture.width + u) * 3 + c]!;
        data[(y * width + x) * 3 + c] = sum / ((x1 - x0) * (y1 - y0));
      }
    }
  }
  return { width, height, data };
}

const floatBits = new Float32Array(1);
const intBits = new Uint32Array(floatBits.buffer);

/** A half float, for light that is never below 0; what is too bright or too faint for one is cut off. */
export function toHalf(value: number): number {
  floatBits[0] = Math.min(Math.max(value, 0), 65504) || 0;
  const bits = intBits[0]! + 0x1000;
  return bits < 0x38800000 ? 0 : (bits - 0x38000000) >>> 13;
}

/** Where in `FrameUniforms` what shows in the sky is, as floats: the sun's direction and the theme's sky colours. */
const SKY_FLOATS: readonly number[] = [
  68, 69, 70,
  // Sun, its warmth and the cover and shade of clouds, then zenith, horizon and ground
  116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 128, 129, 130, 132, 133, 134,
];
/** How far the clouds have moved, in metres (x, z). */
const DRIFT_FLOATS = [167, 171] as const;
const CLOUD_COVER = 119;
const REDRAW_DRIFT = 100;

/** Whether the sky in `now` differs enough from the one in `drawn` to draw it again. */
export function skyChanged(now: Float32Array, drawn: Float32Array): boolean {
  for (const i of SKY_FLOATS) {
    const a = now[i]!;
    const b = drawn[i]!;
    if (Math.abs(a - b) > 0.002 + 0.05 * Math.max(Math.abs(a), Math.abs(b))) return true;
  }
  return now[CLOUD_COVER]! > 0 && DRIFT_FLOATS.some((i) => Math.abs(now[i]! - drawn[i]!) > REDRAW_DRIFT);
}

interface Pipelines {
  frameLayout: GPUBindGroupLayout;
  faceLayout: GPUBindGroupLayout;
  filterLayout: GPUBindGroupLayout;
  sky: GPURenderPipeline;
  picture: GPURenderPipeline;
  halve: GPURenderPipeline;
  filter: GPURenderPipeline;
}

/** Everything made only on presets that draw the cube. */
interface Cube {
  /** The sky as it is, with its halved levels, which the blurring reads. */
  source: GPUTexture;
  /** One is shown while the other is drawn into. */
  outputs: [GPUTexture, GPUTexture];
  views: [GPUTextureView, GPUTextureView];
  uniforms: GPUBuffer;
  frame: GPUBindGroup;
  /** Per face, for drawing the source and for what reads the picture. */
  faceParams: GPUBuffer[];
  /** Per level from 1 on and face: halving the source, then blurring into an output. */
  halve: GPUBindGroup[];
  filter: GPUBindGroup[];
  params: GPUBuffer[];
}

export class EnvironmentMap {
  private cube: Cube | null = null;
  private readonly none: GPUTexture;
  private readonly noneView: GPUTextureView;
  private clouds: { view: GPUTextureView; sampler: GPUSampler } | null = null;
  private picture: { texture: GPUTexture; intensity: number; rotation: number } | null = null;
  private pictureRequest = 0;
  private faces: GPUBindGroup[] = [];
  /** The output shown, or -1 while none is whole. */
  private shown = -1;
  /** The next step of the drawing under way, or -1 when none is. */
  private step = -1;
  private stale = true;
  private readonly drawn: Float32Array;

  private constructor(private readonly device: GPUDevice, private readonly pipelines: Pipelines, private readonly uniformBytes: number) {
    this.drawn = new Float32Array(uniformBytes / 4);
    this.none = device.createTexture({
      label: 'No Environment',
      size: { width: 1, height: 1, depthOrArrayLayers: 6 },
      format: FORMAT,
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.noneView = this.none.createView({ dimension: 'cube' });
  }

  /** `module` holds `tactical.wgsl` and `environment.wgsl`; `uniformBytes` is the size of `FrameUniforms`. */
  public static async create(device: GPUDevice, module: GPUShaderModule, uniformBytes: number): Promise<EnvironmentMap> {
    const visibility = GPUShaderStage.FRAGMENT;
    const frameLayout = device.createBindGroupLayout({
      label: 'Environment Sky BGL',
      entries: [
        { binding: 0, visibility, buffer: { type: 'uniform' } },
        { binding: 7, visibility, texture: { sampleType: 'float' } },
        { binding: 8, visibility, sampler: { type: 'filtering' } },
      ],
    });
    const uniform: GPUBindGroupLayoutEntry = { binding: 0, visibility, buffer: { type: 'uniform' } };
    const faceLayout = device.createBindGroupLayout({
      label: 'Environment Face BGL',
      entries: [uniform, { binding: 2, visibility, texture: { sampleType: 'float' } }],
    });
    const filterLayout = device.createBindGroupLayout({
      label: 'Environment Filter BGL',
      entries: [uniform, { binding: 1, visibility, texture: { sampleType: 'float', viewDimension: 'cube' } }],
    });
    const pipeline = (entryPoint: string, layout: GPUBindGroupLayout): Promise<GPURenderPipeline> =>
      device.createRenderPipelineAsync({
        label: `Environment ${entryPoint}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, layout] }),
        vertex: { module, entryPoint: 'env_vs' },
        fragment: { module, entryPoint, targets: [{ format: FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    const [sky, picture, halve, filter] = await Promise.all([
      pipeline('env_sky_fs', faceLayout),
      pipeline('env_picture_fs', faceLayout),
      pipeline('env_halve_fs', filterLayout),
      pipeline('env_filter_fs', filterLayout),
    ]);
    return new EnvironmentMap(device, { frameLayout, faceLayout, filterLayout, sky, picture, halve, filter }, uniformBytes);
  }

  /** Gives the clouds the sky is drawn with. */
  public attach(cloudView: GPUTextureView, cloudSampler: GPUSampler): void {
    this.clouds = { view: cloudView, sampler: cloudSampler };
  }

  /** What `eval_sky_ibl` is to read: the cube once it is whole, else a single texel that says there is none. */
  public get view(): GPUTextureView {
    return this.cube && this.shown >= 0 ? this.cube.views[this.shown]! : this.noneView;
  }

  /**
   * Lights surfaces with a picture of the game's own in place of the sky, on presets that draw the cube:
   * equirectangular, a Radiance `.hdr` or any image the browser reads, as its bytes or a URL. `null` goes back to
   * the sky. Of several calls the last one wins.
   */
  public async setPicture(source: string | Uint8Array | null, options: EnvironmentPictureOptions = {}): Promise<void> {
    const request = ++this.pictureRequest;
    const texture = source === null ? null : await this.loadPicture(source);
    if (request !== this.pictureRequest) {
      texture?.destroy();
      return;
    }
    this.picture?.texture.destroy();
    this.picture = texture && { texture, intensity: options.intensity ?? 1, rotation: options.rotation ?? 0 };
    this.faces = [];
    this.stale = true;
    this.step = -1;
  }

  private async loadPicture(source: string | Uint8Array): Promise<GPUTexture> {
    let bytes = source;
    if (typeof bytes === 'string') {
      const response = await fetch(bytes);
      if (!response.ok) throw new Error(`Picture ${bytes}: HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    }
    const size = { width: PICTURE_WIDTH, height: PICTURE_HEIGHT };
    const make = (format: GPUTextureFormat, usage: number): GPUTexture =>
      this.device.createTexture({ label: 'Environment Picture', size, format, usage: usage | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    if (isRadianceHdr(bytes)) {
      const { data } = resizeHdr(parseRadianceHdr(bytes), PICTURE_WIDTH, PICTURE_HEIGHT);
      const halves = new Uint16Array(PICTURE_WIDTH * PICTURE_HEIGHT * 4);
      for (let i = 0; i < halves.length; i++) halves[i] = i % 4 === 3 ? toHalf(1) : toHalf(data[(i >> 2) * 3 + (i % 4)]!);
      const texture = make(FORMAT, 0);
      this.device.queue.writeTexture({ texture }, halves, { bytesPerRow: PICTURE_WIDTH * 8 }, size);
      return texture;
    }
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { resizeWidth: PICTURE_WIDTH, resizeHeight: PICTURE_HEIGHT, resizeQuality: 'high' });
    const texture = make('rgba8unorm-srgb', GPUTextureUsage.RENDER_ATTACHMENT);
    this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, size);
    bitmap.close();
    return texture;
  }

  /**
   * Draws the next part of the cube, if there is one to draw, and returns the draw calls. `sky` holds this frame's
   * `FrameUniforms`; `hold` starts no new drawing, for a flash of lightning that will be gone before it is done.
   * Afterwards `view` may have changed.
   */
  public update(encoder: GPUCommandEncoder, sky: Float32Array, enabled: boolean, hold: boolean): number {
    if (!enabled || !this.clouds) {
      this.release();
      return 0;
    }
    const cube = (this.cube ??= this.makeCube(this.clouds));
    if (this.step < 0) {
      if (hold || (!this.stale && (this.picture !== null || !skyChanged(sky, this.drawn)))) return 0;
      this.begin(cube, sky);
    }
    const back = this.shown === 0 ? 1 : 0;
    const draws = this.encodeStep(encoder, cube, this.step, cube.outputs[back]!);
    if (++this.step === ENVIRONMENT_STEPS) {
      this.shown = back;
      this.step = -1;
    }
    return draws;
  }

  /** Takes the sky as it is now, so that all steps of one drawing show the same. */
  private begin(cube: Cube, sky: Float32Array): void {
    this.drawn.set(sky.subarray(0, this.drawn.length));
    // Seen from the middle of the map, a little above the ground
    const uniforms = this.drawn.slice();
    uniforms.set([0, 5, 0], 64);
    this.device.queue.writeBuffer(cube.uniforms, 0, uniforms);
    const turn = this.picture ? [this.picture.rotation, this.picture.intensity] : [0, 0];
    for (const [face, buffer] of cube.faceParams.entries()) {
      this.device.queue.writeBuffer(buffer, 0, new Float32Array([face, 0, 0, 0, turn[0]!, turn[1]!, 0, 0]));
    }
    if (this.faces.length === 0) {
      // Drawing the sky reads no picture, but the binding has to hold one
      const picture = this.picture?.texture.createView() ?? this.none.createView({ dimension: '2d', arrayLayerCount: 1 });
      this.faces = cube.faceParams.map((buffer) =>
        this.device.createBindGroup({
          label: 'Environment Face BG',
          layout: this.pipelines.faceLayout,
          entries: [{ binding: 0, resource: { buffer } }, { binding: 2, resource: picture }],
        }),
      );
    }
    this.stale = false;
    this.step = 0;
  }

  private encodeStep(encoder: GPUCommandEncoder, cube: Cube, step: number, output: GPUTexture): number {
    const draw = (target: GPUTexture, face: number, level: number, pipeline: GPURenderPipeline, group: GPUBindGroup): void => {
      const pass = encoder.beginRenderPass({
        label: 'Environment Cube',
        colorAttachments: [{
          view: target.createView({ dimension: '2d', baseArrayLayer: face, arrayLayerCount: 1, baseMipLevel: level, mipLevelCount: 1 }),
          loadOp: 'clear',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          storeOp: 'store',
        }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, cube.frame);
      pass.setBindGroup(1, group);
      pass.draw(3);
      pass.end();
    };
    if (step < 6) {
      draw(cube.source, step, 0, this.picture ? this.pipelines.picture : this.pipelines.sky, this.faces[step]!);
      // A mirror needs no blurring: the sharpest level is the source itself
      const origin = { x: 0, y: 0, z: step };
      encoder.copyTextureToTexture({ texture: cube.source, origin }, { texture: output, origin }, { width: ENVIRONMENT_SIZE, height: ENVIRONMENT_SIZE });
      return 1;
    }
    if (step < FIRST_BLUR) {
      const level = step - 5;
      for (let face = 0; face < 6; face++) draw(cube.source, face, level, this.pipelines.halve, cube.halve[(level - 1) * 6 + face]!);
      return 6;
    }
    const i = step - FIRST_BLUR;
    draw(output, i % 6, 1 + Math.floor(i / 6), this.pipelines.filter, cube.filter[i]!);
    return 1;
  }

  private makeCube(clouds: { view: GPUTextureView; sampler: GPUSampler }): Cube {
    const { device, pipelines } = this;
    const texture = (label: string, usage: number): GPUTexture =>
      device.createTexture({
        label,
        size: { width: ENVIRONMENT_SIZE, height: ENVIRONMENT_SIZE, depthOrArrayLayers: 6 },
        mipLevelCount: LEVELS,
        format: FORMAT,
        usage: usage | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
    const buffer = (label: string, size: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const source = texture('Environment Source', GPUTextureUsage.COPY_SRC);
    const outputs: [GPUTexture, GPUTexture] = [texture('Environment A', GPUTextureUsage.COPY_DST), texture('Environment B', GPUTextureUsage.COPY_DST)];
    const uniforms = buffer('Environment Sky UB', this.uniformBytes);

    const params: GPUBuffer[] = [];
    const halve: GPUBindGroup[] = [];
    const filter: GPUBindGroup[] = [];
    const all = source.createView({ dimension: 'cube' });
    const filterGroup = (face: number, roughness: number, samples: number, view: GPUTextureView): GPUBindGroup => {
      const data = buffer('Environment Filter UB', 32);
      device.queue.writeBuffer(data, 0, new Float32Array([face, roughness, samples, 0, 0, 0, 0, 0]));
      params.push(data);
      return device.createBindGroup({
        label: 'Environment Filter BG',
        layout: pipelines.filterLayout,
        entries: [{ binding: 0, resource: { buffer: data } }, { binding: 1, resource: view }],
      });
    };
    for (let level = 1; level < LEVELS; level++) {
      const above = source.createView({ dimension: 'cube', baseMipLevel: level - 1, mipLevelCount: 1 });
      const roughness = level === LEVELS - 1 ? -1 : level / (LEVELS - 2);
      for (let face = 0; face < 6; face++) {
        halve.push(filterGroup(face, 0, 1, above));
        filter.push(filterGroup(face, roughness, SAMPLES[level]!, all));
      }
    }
    return {
      source,
      outputs,
      views: [outputs[0].createView({ dimension: 'cube' }), outputs[1].createView({ dimension: 'cube' })],
      uniforms,
      frame: device.createBindGroup({
        label: 'Environment Sky BG',
        layout: pipelines.frameLayout,
        entries: [
          { binding: 0, resource: { buffer: uniforms } },
          { binding: 7, resource: clouds.view },
          { binding: 8, resource: clouds.sampler },
        ],
      }),
      faceParams: Array.from({ length: 6 }, () => buffer('Environment Face UB', 32)),
      halve,
      filter,
      params,
    };
  }

  private release(): void {
    const { cube } = this;
    if (!cube) return;
    this.cube = null;
    this.faces = [];
    this.shown = -1;
    this.step = -1;
    this.stale = true;
    for (const texture of [cube.source, ...cube.outputs]) texture.destroy();
    for (const buffer of [cube.uniforms, ...cube.faceParams, ...cube.params]) buffer.destroy();
  }

  public destroy(): void {
    this.pictureRequest++;
    this.release();
    this.picture?.texture.destroy();
    this.picture = null;
    this.none.destroy();
  }
}
