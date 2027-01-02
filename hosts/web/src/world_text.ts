// Text in the world: names over units, damage numbers, labels on the map. One draw call over the finished
// picture (`world_text.wgsl`), with glyphs from `glyph_atlas.ts`. Labels keep their records on the GPU,
// so a frame only writes which glyphs to draw, and popups move and fade on the GPU by themselves.

import { textCode } from './shaders';
import { ATLAS_WIDTH, EM_PIXELS, GlyphAtlas, type Rasterize, SPREAD, splitText } from './glyph_atlas';
import type { ShapeColor, ShapePoint } from './shapes';

export interface TextStyle {
  /** Height of the font, in `sizeIn`. 14 pixels by default. */
  size?: number;
  /** `'pixels'` (CSS pixels, the default) keeps its size on screen; `'metres'` shrinks with distance. */
  sizeIn?: 'metres' | 'pixels';
  color?: ShapeColor;
  /** The outline's colour, or `false` for none. Dark by default. */
  outline?: ShapeColor | false;
  /** Metres from the camera beyond which it is not drawn. */
  maxDistance?: number;
  /** What terrain, units and buildings in front of its anchor do to it. */
  occluded?: 'hide' | 'fade' | 'show';
  /** A CSS font family list. Load web fonts first: a glyph is drawn once and kept. */
  font?: string;
  /** A CSS font weight. */
  weight?: string | number;
}

export interface LabelOptions extends TextStyle {
  /** A place in the world; `unit` instead follows a unit. */
  at?: ShapePoint;
  /** A unit's entity id, as `sim.selectedIds` and the HUD give it. */
  unit?: bigint;
  /** Metres from `at` or from the unit's place. A unit label without one stands just over the unit. */
  offset?: ShapePoint;
}

export interface PopupOptions extends TextStyle {
  at: ShapePoint;
  /** Metres it rises over its life. */
  rise?: number;
  seconds?: number;
  /** Size over its life, as up to four or more evenly spaced factors: `[0.6, 1.4, 1, 1]` pops up and settles. */
  scale?: readonly number[];
}

export interface TextHandle {
  /** Changes the text, and the options given; the others stay. */
  set(text: string, options?: LabelOptions): void;
  remove(): void;
}

/** What the renderer knows about a frame. */
export interface TextView {
  viewProj: Float32Array;
  eye: ArrayLike<number>;
  width: number;
  height: number;
  pixelRatio: number;
  time: number;
  /** `writeProjectionTerms`: P00, P11, P10, P14. */
  projection: ArrayLike<number>;
  interpAlpha: number;
  depth: GPUTexture;
  units: GPUBuffer;
  prevUnits: GPUBuffer;
}

const LABEL_FLOATS = 20;
const GLYPH_FLOATS = 12;
/** Glyphs are stored in blocks of this many, so that freed text leaves no gaps that cannot be reused. */
const BLOCK = 8;
const FRAME_FLOATS = 24;
const FILL = 0x80000000;
const NO_UNIT = 0xffffffff;
const FLAG_METRES = 1;
const FLAG_FADE = 2;
const FLAG_HIDE = 4;
const FLAG_POPUP = 8;
const FLAG_HIDDEN = 16;
const FLAG_OVER_UNIT = 32;
/** Room under the baseline, in ems, so that descenders stay above the anchor. */
const BASELINE = 0.25;
const DISTANCE_BUCKETS = 256;
const SLOT_TAGS = 1 << 16;
const MOST_LAYOUTS = 4096;
const DEFAULT_COLOR: ShapeColor = [1, 1, 1];
const DEFAULT_OUTLINE: ShapeColor = [0.05, 0.06, 0.08];

/** The glyph quads of one line: rect in ems and uv in atlas pixels, 8 floats a glyph. */
interface Layout {
  quads: Float32Array;
  count: number;
}

interface Entry {
  record: number;
  /** Blocks of glyph records; only the first `ceil(glyphs / BLOCK)` are in use. */
  blocks: number[];
  glyphs: number;
  outlined: boolean;
  hidden: boolean;
  x: number;
  y: number;
  z: number;
  maxDistance: number;
  /** Slot tag of the unit it follows, or 0. */
  tag: number;
  /** Popups: how long they live, and when they began; NaN until the next frame. */
  seconds: number;
  start: number;
  /** In its list, for removal in one step. */
  at: number;
  /** Counts the entry's releases, so that the handle of a removed label does nothing. */
  generation: number;
}

function packColor(color: ShapeColor): number {
  const byte = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return (byte(color[0]) | (byte(color[1]) << 8) | (byte(color[2]) << 16) | 0xff000000) >>> 0;
}

/** The slot tag of the unit with this entity id, whose low 32 bits are its slot (`unit_slot_tag` in `frame.blood`). */
export function unitTag(id: bigint): number {
  return (Number(id & 0xffffffffn) % (SLOT_TAGS - 1)) + 1;
}

/** `points` taken at the start, a third, two thirds and the end. */
function fourPoints(points: readonly number[]): [number, number, number, number] {
  const at = (t: number): number => {
    const x = t * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(x));
    return i < 0 ? (points[0] ?? 1) : points[i]! + (points[i + 1]! - points[i]!) * (x - i);
  };
  return [at(0), at(1 / 3), at(2 / 3), at(1)];
}

/** Names over units, damage numbers and labels on the map: `game.text`. */
export class WorldText {
  private readonly atlas: GlyphAtlas;
  private readonly layouts = new Map<string, Layout>();
  private records = new Float32Array(64 * LABEL_FLOATS);
  private recordWords = new Uint32Array(this.records.buffer);
  private glyphs = new Float32Array(64 * BLOCK * GLYPH_FLOATS);
  private glyphWords = new Uint32Array(this.glyphs.buffer);
  private order = new Uint32Array(1024);
  private readonly labels: Entry[] = [];
  private readonly popups: Entry[] = [];
  private readonly spare: Entry[] = [];
  private readonly freeBlocks: number[] = [];
  private recordCount = 0;
  private blockCount = 0;
  private unitLabels = 0;
  private unitsStale = false;
  private tagIndex: Int32Array | null = null;
  private tagPass: Uint32Array | null = null;
  private pass = 0;
  private sorted: Entry[] = [];
  private readonly bucketOf: number[] = [];
  private readonly buckets = new Int32Array(DISTANCE_BUCKETS + 1);
  private readonly frame = new Float32Array(FRAME_FLOATS);

  private recordsFrom = Infinity;
  private recordsTo = 0;
  private blocksFrom = Infinity;
  private blocksTo = 0;

  private pipeline: GPURenderPipeline | null = null;
  private frameBuffer: GPUBuffer | null = null;
  private recordBuffer: GPUBuffer | null = null;
  private glyphBuffer: GPUBuffer | null = null;
  private orderBuffer: GPUBuffer | null = null;
  private atlasTexture: GPUTexture | null = null;
  private sampler: GPUSampler | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private boundTo: [GPUTexture, GPUBuffer, GPUBuffer] | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly format: GPUTextureFormat,
    rasterize: Rasterize | null = null,
  ) {
    this.atlas = new GlyphAtlas(rasterize);
  }

  /** Labels and popups alive. */
  public get count(): number {
    return this.labels.length + this.popups.length;
  }

  /** A line of text that stays until it is removed, or until its unit dies. */
  public label(text: string, options: LabelOptions): TextHandle {
    const entry = this.take(this.labels);
    const { generation } = entry;
    let kept = { ...options };
    this.write(entry, text, kept);
    return {
      set: (next, changes = {}) => {
        if (entry.generation !== generation) return;
        // A label moves from a unit to a place, or back
        if (changes.at) delete kept.unit;
        if (changes.unit !== undefined) delete kept.at;
        kept = { ...kept, ...changes };
        this.write(entry, next, kept);
      },
      remove: () => {
        if (entry.generation === generation) this.release(this.labels, entry);
      },
    };
  }

  /** A short-lived line that rises from `at` and fades, such as a damage number. */
  public popup(text: string, options: PopupOptions): void {
    const entry = this.take(this.popups);
    entry.seconds = Math.max(0.05, options.seconds ?? 1.2);
    entry.start = Number.NaN;
    this.write(entry, text, options, options);
  }

  /** Removes the labels of units that died, by the slot tags `sim.drainDeaths` gives. */
  public noteDeaths(tags: Uint32Array): void {
    if (this.unitLabels === 0 || tags.length === 0) return;
    for (let i = this.labels.length - 1; i >= 0; i--) {
      const entry = this.labels[i]!;
      if (entry.tag !== 0 && tags.includes(entry.tag)) this.release(this.labels, entry);
    }
  }

  /** Removes everything, as when another battle is loaded. */
  public clear(): void {
    for (const list of [this.labels, this.popups]) {
      while (list.length > 0) this.release(list, list[list.length - 1]!);
    }
  }

  /**
   * Finds the units that labels follow among the render units just uploaded. A unit that is not there,
   * hidden by the fog, hides its label. `changed` says that the units differ from the last call's.
   */
  public trackUnits(units: Float32Array, count: number, stride: number, changed: boolean): void {
    if (this.unitLabels === 0 || (!changed && !this.unitsStale)) return;
    this.unitsStale = false;
    const index = (this.tagIndex ??= new Int32Array(SLOT_TAGS));
    const seen = (this.tagPass ??= new Uint32Array(SLOT_TAGS));
    this.pass++;
    for (let i = 0; i < count; i++) {
      const tag = (Math.round(units[i * stride + 15]!) >>> 8) & 0xffff;
      index[tag] = i;
      seen[tag] = this.pass;
    }
    for (const entry of this.labels) {
      if (entry.tag === 0) continue;
      const found = seen[entry.tag] === this.pass;
      const unit = found ? index[entry.tag]! : NO_UNIT;
      const at = entry.record * LABEL_FLOATS;
      entry.hidden = !found;
      if (found) {
        entry.x = units[unit * stride]!;
        entry.y = units[unit * stride + 1]!;
        entry.z = units[unit * stride + 2]!;
      }
      const flags = (this.recordWords[at + 7]! & ~FLAG_HIDDEN) | (found ? 0 : FLAG_HIDDEN);
      if (this.recordWords[at + 3] !== unit >>> 0 || this.recordWords[at + 7] !== flags) {
        this.recordWords[at + 3] = unit;
        this.recordWords[at + 7] = flags;
        this.touchRecord(entry.record);
      }
    }
  }

  /**
   * Draws the text into `pass`, over the finished picture already in it. Returns the draw calls made.
   */
  public draw(pass: GPURenderPassEncoder, view: TextView): number {
    const drawn = this.prepare(view);
    if (drawn === 0) return 0;
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, this.bindGroup!);
    pass.draw(6, drawn);
    return 1;
  }

  /** Whether `draw` would draw anything; false costs nothing. */
  public get active(): boolean {
    return this.count > 0;
  }

  public destroy(): void {
    for (const buffer of [this.frameBuffer, this.recordBuffer, this.glyphBuffer, this.orderBuffer]) buffer?.destroy();
    this.atlasTexture?.destroy();
    this.frameBuffer = this.recordBuffer = this.glyphBuffer = this.orderBuffer = this.atlasTexture = null;
    this.bindGroup = null;
  }

  // -------------------------------------------------------------------------------------------------
  // Records
  // -------------------------------------------------------------------------------------------------

  private take(list: Entry[]): Entry {
    const entry = this.spare.pop() ?? {
      record: this.recordCount++, blocks: [], glyphs: 0, outlined: false, hidden: false, x: 0, y: 0, z: 0,
      maxDistance: 0, tag: 0, seconds: 0, start: 0, at: 0, generation: 0,
    };
    entry.at = list.length;
    list.push(entry);
    if ((entry.record + 1) * LABEL_FLOATS > this.records.length) {
      const grown = new Float32Array(this.records.length * 2);
      grown.set(this.records);
      this.records = grown;
      this.recordWords = new Uint32Array(grown.buffer);
    }
    return entry;
  }

  private release(list: Entry[], entry: Entry): void {
    const last = list.pop()!;
    if (last !== entry) {
      list[entry.at] = last;
      last.at = entry.at;
    }
    while (entry.blocks.length > 0) this.freeBlocks.push(entry.blocks.pop()!);
    if (entry.tag !== 0) this.unitLabels--;
    entry.tag = 0;
    entry.glyphs = 0;
    entry.generation++;
    this.spare.push(entry);
  }

  private write(entry: Entry, text: string, options: LabelOptions, popup?: PopupOptions): void {
    const layout = this.layout(text, options.font ?? 'system-ui, sans-serif', options.weight ?? 600);
    const at = entry.record * LABEL_FLOATS;
    const record = this.records;
    const words = this.recordWords;
    const metres = options.sizeIn === 'metres';
    const occluded = options.occluded ?? (options.unit === undefined && !popup ? 'fade' : 'show');

    const tag = options.unit === undefined ? 0 : unitTag(options.unit);
    // New text over the same unit stays where it is; one for another unit hides until that is found
    const follows = tag !== 0 && tag === entry.tag;
    const unit = follows ? words[at + 3]! : NO_UNIT;
    const [x, y, z] = options.at ?? [0, 0, 0];
    if (entry.tag !== 0) this.unitLabels--;
    entry.tag = tag;
    if (tag !== 0) this.unitLabels++;
    if (!follows) {
      entry.x = x;
      entry.y = y;
      entry.z = z;
      entry.hidden = tag !== 0;
      if (tag !== 0) this.unitsStale = true;
    }
    entry.maxDistance = options.maxDistance ?? 1e9;
    entry.outlined = options.outline !== false;

    let flags = (metres ? FLAG_METRES : 0) | (occluded === 'fade' ? FLAG_FADE : occluded === 'hide' ? FLAG_HIDE : 0);
    if (popup) flags |= FLAG_POPUP;
    if (tag !== 0) flags |= (entry.hidden ? FLAG_HIDDEN : 0) | (options.offset ? 0 : FLAG_OVER_UNIT);
    record[at] = x;
    record[at + 1] = y;
    record[at + 2] = z;
    words[at + 3] = unit;
    words[at + 4] = packColor(options.color ?? DEFAULT_COLOR);
    words[at + 5] = packColor(options.outline || DEFAULT_OUTLINE);
    record[at + 6] = options.size ?? (metres ? 0.6 : 14);
    words[at + 7] = flags;
    record[at + 8] = entry.maxDistance;
    record[at + 9] = 0;
    record[at + 10] = popup ? entry.seconds : 1;
    record[at + 11] = popup?.rise ?? 2;
    record.set(fourPoints(popup?.scale ?? [1]), at + 12);
    record.set(options.offset ?? [0, 0, 0], at + 16);
    this.touchRecord(entry.record);
    this.writeGlyphs(entry, layout);
  }

  private writeGlyphs(entry: Entry, layout: Layout): void {
    const needed = Math.ceil(layout.count / BLOCK);
    while (entry.blocks.length > needed) this.freeBlocks.push(entry.blocks.pop()!);
    while (entry.blocks.length < needed) entry.blocks.push(this.freeBlocks.pop() ?? this.blockCount++);
    if (this.blockCount * BLOCK * GLYPH_FLOATS > this.glyphs.length) {
      const grown = new Float32Array(Math.max(this.glyphs.length * 2, this.blockCount * BLOCK * GLYPH_FLOATS));
      grown.set(this.glyphs);
      this.glyphs = grown;
      this.glyphWords = new Uint32Array(grown.buffer);
    }
    entry.glyphs = layout.count;
    for (let i = 0; i < layout.count; i++) {
      const at = (entry.blocks[(i / BLOCK) | 0]! * BLOCK + (i % BLOCK)) * GLYPH_FLOATS;
      for (let k = 0; k < 8; k++) this.glyphs[at + k] = layout.quads[i * 8 + k]!;
      this.glyphWords[at + 8] = entry.record;
    }
    for (const block of entry.blocks) {
      this.blocksFrom = Math.min(this.blocksFrom, block);
      this.blocksTo = Math.max(this.blocksTo, block + 1);
    }
  }

  private touchRecord(record: number): void {
    this.recordsFrom = Math.min(this.recordsFrom, record);
    this.recordsTo = Math.max(this.recordsTo, record + 1);
  }

  /** The glyph quads of a line, centred on its anchor, which is `BASELINE` below the baseline. */
  private layout(text: string, family: string, weight: string | number): Layout {
    const font = `${weight} ${EM_PIXELS}px ${family}`;
    const key = `${font}\0${text}`;
    const known = this.layouts.get(key);
    if (known) return known;
    const parts = splitText(text);
    const quads = new Float32Array(parts.length * 8);
    let count = 0;
    let pen = 0;
    for (const part of parts) {
      const glyph = this.atlas.glyph(font, part);
      if (!glyph) continue;
      if (glyph.width > 0) {
        quads.set([
          (pen + glyph.left - SPREAD) / EM_PIXELS,
          (glyph.top + SPREAD - glyph.height) / EM_PIXELS + BASELINE,
          glyph.width / EM_PIXELS,
          glyph.height / EM_PIXELS,
          glyph.x,
          glyph.y,
          glyph.width,
          glyph.height,
        ], count++ * 8);
      }
      pen += glyph.advance;
    }
    for (let i = 0; i < count; i++) quads[i * 8] = quads[i * 8]! - pen / 2 / EM_PIXELS;
    const layout = { quads, count };
    if (this.layouts.size >= MOST_LAYOUTS) this.layouts.clear();
    this.layouts.set(key, layout);
    return layout;
  }

  // -------------------------------------------------------------------------------------------------
  // A frame
  // -------------------------------------------------------------------------------------------------

  /** Ends the popups whose time is up and starts the ones just made. */
  private tick(time: number): void {
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const entry = this.popups[i]!;
      if (Number.isNaN(entry.start)) {
        entry.start = time;
        this.records[entry.record * LABEL_FLOATS + 9] = time;
        this.touchRecord(entry.record);
      } else if (time - entry.start >= entry.seconds) {
        this.release(this.popups, entry);
      }
    }
  }

  /** Writes which glyphs to draw, far labels first, each label's outlines before its faces. */
  private writeOrder(eye: ArrayLike<number>): number {
    const { labels, popups, buckets, bucketOf } = this;
    let most = 0;
    for (const entry of labels) most += entry.glyphs * 2;
    for (const entry of popups) most += entry.glyphs * 2;
    if (most > this.order.length) this.order = new Uint32Array(most * 2);

    // A counting sort by the logarithm of the distance, which is as fine as overlaps need
    buckets.fill(0);
    for (let i = 0; i < labels.length; i++) {
      const entry = labels[i]!;
      const away = Math.hypot(entry.x - eye[0]!, entry.y - eye[1]!, entry.z - eye[2]!);
      // Its offset and interpolation can bring it a little nearer than its last known place
      const shown = !entry.hidden && away < entry.maxDistance + 20;
      const bucket = shown ? Math.min(DISTANCE_BUCKETS - 1, Math.floor(Math.log2(1 + away) * 24)) : -1;
      bucketOf[i] = bucket;
      if (bucket >= 0) buckets[DISTANCE_BUCKETS - 1 - bucket]!++;
    }
    let total = 0;
    for (let b = 0; b < DISTANCE_BUCKETS; b++) {
      const held = buckets[b]!;
      buckets[b] = total;
      total += held;
    }
    const sorted = this.sorted;
    for (let i = 0; i < labels.length; i++) {
      const bucket = bucketOf[i]!;
      if (bucket >= 0) sorted[buckets[DISTANCE_BUCKETS - 1 - bucket]!++] = labels[i]!;
    }

    let n = 0;
    for (let i = 0; i < total; i++) n = this.pushGlyphs(sorted[i]!, n);
    for (const entry of popups) n = this.pushGlyphs(entry, n);
    return n;
  }

  private pushGlyphs(entry: Entry, n: number): number {
    const order = this.order;
    for (let fill = entry.outlined ? 0 : 1; fill < 2; fill++) {
      const bit = fill === 1 ? FILL : 0;
      for (let i = 0; i < entry.glyphs; i++) order[n++] = ((entry.blocks[(i / BLOCK) | 0]! * BLOCK + (i % BLOCK)) | bit) >>> 0;
    }
    return n;
  }

  /** Brings the GPU's copies up to date and returns how many glyphs to draw. */
  private prepare(view: TextView): number {
    if (this.count === 0) return 0;
    this.tick(view.time);
    const drawn = this.writeOrder(view.eye);
    if (drawn === 0) return 0;
    this.createPipeline();
    const { device } = this;
    const queue = device.queue;

    const recordBytes = this.records.byteLength;
    if (!this.recordBuffer || this.recordBuffer.size < recordBytes) {
      this.recordBuffer = this.grow(this.recordBuffer, 'World Text Labels', recordBytes);
      this.recordsFrom = 0;
      this.recordsTo = this.recordCount;
    }
    if (!this.glyphBuffer || this.glyphBuffer.size < this.glyphs.byteLength) {
      this.glyphBuffer = this.grow(this.glyphBuffer, 'World Text Glyphs', this.glyphs.byteLength);
      this.blocksFrom = 0;
      this.blocksTo = this.blockCount;
    }
    if (!this.orderBuffer || this.orderBuffer.size < this.order.byteLength) {
      this.orderBuffer = this.grow(this.orderBuffer, 'World Text Order', this.order.byteLength);
    }
    if (this.recordsTo > this.recordsFrom) {
      const bytes = LABEL_FLOATS * 4;
      queue.writeBuffer(this.recordBuffer, this.recordsFrom * bytes, this.records.buffer, this.recordsFrom * bytes, (this.recordsTo - this.recordsFrom) * bytes);
      this.recordsFrom = Infinity;
      this.recordsTo = 0;
    }
    if (this.blocksTo > this.blocksFrom) {
      const bytes = BLOCK * GLYPH_FLOATS * 4;
      queue.writeBuffer(this.glyphBuffer, this.blocksFrom * bytes, this.glyphs.buffer, this.blocksFrom * bytes, (this.blocksTo - this.blocksFrom) * bytes);
      this.blocksFrom = Infinity;
      this.blocksTo = 0;
    }
    queue.writeBuffer(this.orderBuffer, 0, this.order.buffer, 0, drawn * 4);
    this.uploadAtlas();

    const frame = this.frame;
    frame.set(view.viewProj, 0);
    frame[16] = view.width;
    frame[17] = view.height;
    frame[18] = view.pixelRatio;
    frame[19] = view.time;
    frame[20] = view.projection[1]!;
    frame[21] = view.projection[2]!;
    frame[22] = view.projection[3]!;
    frame[23] = view.interpAlpha;
    queue.writeBuffer(this.frameBuffer!, 0, frame.buffer, 0, frame.byteLength);

    const [depth, units, prevUnits] = this.boundTo ?? [];
    if (!this.bindGroup || depth !== view.depth || units !== view.units || prevUnits !== view.prevUnits) {
      this.boundTo = [view.depth, view.units, view.prevUnits];
      this.bindGroup = device.createBindGroup({
        label: 'World Text BG',
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [
          { buffer: this.frameBuffer! }, { buffer: this.recordBuffer }, { buffer: this.glyphBuffer }, { buffer: this.orderBuffer },
          this.atlasTexture!.createView(), this.sampler!, view.depth.createView(), { buffer: view.units }, { buffer: view.prevUnits },
        ].map((resource, binding) => ({ binding, resource })),
      });
    }
    return drawn;
  }

  private grow(old: GPUBuffer | null, label: string, size: number): GPUBuffer {
    old?.destroy();
    this.bindGroup = null;
    return this.device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  private uploadAtlas(): void {
    let rows = this.atlas.takeDirtyRows();
    const { height, pixels } = this.atlas;
    if (!this.atlasTexture || this.atlasTexture.height !== height) {
      this.atlasTexture?.destroy();
      this.bindGroup = null;
      this.atlasTexture = this.device.createTexture({
        label: 'Glyph Atlas',
        size: { width: ATLAS_WIDTH, height },
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      rows = { from: 0, to: height };
    }
    if (!rows) return;
    this.device.queue.writeTexture(
      { texture: this.atlasTexture, origin: { x: 0, y: rows.from } },
      pixels as unknown as BufferSource,
      { offset: rows.from * ATLAS_WIDTH, bytesPerRow: ATLAS_WIDTH },
      { width: ATLAS_WIDTH, height: rows.to - rows.from },
    );
  }

  private createPipeline(): void {
    if (this.pipeline) return;
    const { device } = this;
    const module = device.createShaderModule({ label: 'World Text', code: textCode });
    this.pipeline = device.createRenderPipeline({
      label: 'World Text',
      layout: 'auto',
      vertex: { module, entryPoint: 'text_vs' },
      fragment: {
        module,
        entryPoint: 'text_fs',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          },
        }],
      },
    });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.frameBuffer = device.createBuffer({
      label: 'World Text Frame',
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }
}
