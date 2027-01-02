// Painted ground: which of up to 8 ground layers shows where, as bytes in a grid over the map. It is for
// looks only and never reaches the simulation. No DOM or GPU access: the renderer reads the grid from
// here (see `ground_paint_gpu.ts`), and layer pictures are loaded by a function it passes in.

export const MAX_GROUND_LAYERS = 8;
/** Metres a texel of paint covers. Maps too large for that get coarser ones, see `MAX_PAINT_SIDE`. */
export const PAINT_TEXEL_METRES = 1;
/** Texels along one side at most: 4096 x 4096 is 128 MB of weights. */
export const MAX_PAINT_SIDE = 4096;

const SAVE_MAGIC = [0x42, 0x46, 0x47, 0x50]; // "BFGP"
const SAVE_VERSION = 1;
const SAVE_HEADER_BYTES = 4 + 1 + 4 * 5 + 1;

export type GroundColor = readonly [number, number, number];

export interface GroundLayer {
  /** What `paint` and saved paint know the layer by. */
  name: string;
  /** The colour picture, by URL or as file bytes (PNG, JPEG...). Without one the layer is `color`. */
  albedo?: string | Uint8Array;
  /** glTF-style normal map (green up). */
  normal?: string | Uint8Array;
  /** Roughness in the green channel, as in a glTF metallic-roughness map; a grey picture works too. */
  roughness?: string | Uint8Array;
  /** Plain colour in sRGB, 0..1, shown with the engine's own detail. Ignored with `albedo`. */
  color?: GroundColor;
  /** Metres one copy of the pictures covers. */
  tileSize?: number;
  /** Multiplies the colour, 0..1 per channel. */
  tint?: GroundColor;
  /** Roughness without a roughness picture, 0 (mirror) to 1 (matte). */
  roughnessValue?: number;
  /** How much of the natural ground's small bumps stay under this layer, 0..1. */
  bumps?: number;
  /** The engine's detail on a plain colour: size of its patches in metres, how strongly they show, and how deep the grit is. */
  detail?: { grain?: number; contrast?: number; relief?: number };
}

/** Plain-colour layers, so that painting works with no art at all. */
export const DEFAULT_GROUND_LAYERS: readonly GroundLayer[] = [
  { name: 'grass', color: [0.28, 0.36, 0.21], roughnessValue: 0.9, detail: { grain: 1.1, contrast: 0.26, relief: 0.35 } },
  { name: 'dirt', color: [0.35, 0.27, 0.20], roughnessValue: 0.93, detail: { grain: 1.4, contrast: 0.22, relief: 0.45 } },
  { name: 'sand', color: [0.56, 0.48, 0.34], roughnessValue: 0.88, bumps: 0.5, detail: { grain: 2.2, contrast: 0.12, relief: 0.25 } },
  { name: 'rock', color: [0.38, 0.38, 0.39], roughnessValue: 0.72, detail: { grain: 1.8, contrast: 0.30, relief: 0.7 } },
  { name: 'road', color: [0.24, 0.24, 0.25], roughnessValue: 0.8, bumps: 0.12, detail: { grain: 2.5, contrast: 0.10, relief: 0.12 } },
  { name: 'snow', color: [0.78, 0.81, 0.86], roughnessValue: 0.62, bumps: 0.35, detail: { grain: 2.4, contrast: 0.07, relief: 0.2 } },
  { name: 'mud', color: [0.23, 0.17, 0.12], roughnessValue: 0.38, detail: { grain: 1.6, contrast: 0.22, relief: 0.3 } },
  { name: 'concrete', color: [0.49, 0.48, 0.46], roughnessValue: 0.76, bumps: 0.08, detail: { grain: 2.0, contrast: 0.10, relief: 0.06 } },
];

/** Where the map lies, in world metres. */
export interface GroundMap {
  originX: number;
  originZ: number;
  width: number;
  depth: number;
}

/** A rectangle of world metres, `x0 <= x1`, `z0 <= z1`. */
export interface GroundArea {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface GroundBrush {
  x: number;
  z: number;
  radius: number;
  /** How far one call moves the ground to the layer, 0..1. */
  strength?: number;
  /** Share of the radius over which the brush fades out, 0 (hard edge) to 1. */
  falloff?: number;
}

/** A rectangle of texels, ends excluded. */
export interface TexelRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** The paint of one rectangle, to put back with `restore`. */
export interface GroundSnapshot extends TexelRect {
  /** Which map and layers it was taken from. */
  readonly key: string;
  /** Eight weights a texel. */
  data: Uint8Array;
}

/** Loads the pictures of `layers`. What it returns is kept for the renderer and freed by it. */
export type GroundArtLoader = (layers: readonly GroundLayer[]) => Promise<unknown>;

function checkLayers(layers: readonly GroundLayer[]): void {
  if (layers.length < 1 || layers.length > MAX_GROUND_LAYERS) {
    throw new Error(`A ground has 1 to ${MAX_GROUND_LAYERS} layers, not ${layers.length}.`);
  }
  const names = new Set<string>();
  for (const { name, tileSize } of layers) {
    const bytes = new TextEncoder().encode(name ?? '').length;
    if (bytes < 1 || bytes > 255 || names.has(name)) throw new Error(`Ground layer names must be unique and not empty: "${name}".`);
    if (tileSize !== undefined && !(tileSize > 0)) throw new Error(`Ground layer "${name}" needs a tile size above 0.`);
    names.add(name);
  }
}

/** Layers painted on the ground, for looks only: `game.ground`. */
export class GroundPaint {
  /** Weights of layers 0 to 3 and of 4 to 7, four bytes a texel; the rest of 255 is natural ground. */
  public planes: [Uint8Array, Uint8Array] = [new Uint8Array(0), new Uint8Array(0)];
  /** Texels across and down. */
  public width = 0;
  public depth = 0;
  public texel = PAINT_TEXEL_METRES;
  public map: GroundMap | null = null;
  public layers: readonly GroundLayer[] = DEFAULT_GROUND_LAYERS;
  /** What `loadArt` returned for `layers`, until the renderer takes it. */
  public art: unknown = null;
  /** Go up when the grid or the layers are replaced. */
  public mapVersion = 0;
  public layersVersion = 0;

  private paintedTexels = 0;
  private dirty: TexelRect | null = null;
  private wantedLayers = 0;

  constructor(private readonly loadArt: GroundArtLoader | null = null, private readonly freeArt: (art: unknown) => void = () => {}) {}

  /** Whether any paint shows. */
  public get active(): boolean {
    return this.paintedTexels > 0;
  }

  /** The renderer calls this with each terrain it is given. Paint stays for the same ground and is dropped for another. */
  public setMap(map: GroundMap): void {
    const old = this.map;
    if (old && old.originX === map.originX && old.originZ === map.originZ && old.width === map.width && old.depth === map.depth) return;
    if (this.active) console.warn('[Bloodfront] The map changed its size or place: its ground paint is dropped.');
    this.map = { ...map };
    this.texel = Math.max(PAINT_TEXEL_METRES, map.width / MAX_PAINT_SIDE, map.depth / MAX_PAINT_SIDE);
    this.width = Math.max(1, Math.ceil(map.width / this.texel - 1e-6));
    this.depth = Math.max(1, Math.ceil(map.depth / this.texel - 1e-6));
    this.planes = [new Uint8Array(this.width * this.depth * 4), new Uint8Array(this.width * this.depth * 4)];
    this.paintedTexels = 0;
    this.dirty = null;
    this.mapVersion++;
  }

  /**
   * Replaces the layers. Paint follows its layer by name, and paint of a layer that is gone is dropped.
   * Await this before painting with the new names.
   */
  public async setLayers(layers: readonly GroundLayer[]): Promise<void> {
    checkLayers(layers);
    const wanted = ++this.wantedLayers;
    const copy = layers.map((layer) => ({ ...layer }));
    const art = this.loadArt ? await this.loadArt(copy) : null;
    // A later call has taken over while the pictures were loading
    if (wanted !== this.wantedLayers) {
      this.freeArt(art);
      return;
    }
    const from = this.layers.map((layer) => copy.findIndex((next) => next.name === layer.name));
    if (from.some((to, i) => to !== i)) this.moveChannels(from);
    this.freeArt(this.art);
    this.layers = copy;
    this.art = art;
    this.layersVersion++;
  }

  /** Blends `layer`, a name or an index, over the ground under the brush. */
  public paint(brush: GroundBrush & { layer: string | number }): void {
    const layer = this.indexOf(brush.layer);
    this.stroke(brush, (weights, amount) => {
      let others = 0;
      for (let i = 0; i < MAX_GROUND_LAYERS; i++) {
        if (i === layer) continue;
        weights[i] = Math.floor(weights[i]! * (1 - amount));
        others += weights[i]!;
      }
      weights[layer] = Math.max(0, Math.min(255 - others, Math.ceil(weights[layer]! + (255 - weights[layer]!) * amount)));
    });
  }

  /** Brings back the natural ground under the brush. */
  public erase(brush: GroundBrush): void {
    this.stroke(brush, (weights, amount) => {
      for (let i = 0; i < MAX_GROUND_LAYERS; i++) weights[i] = Math.floor(weights[i]! * (1 - amount));
    });
  }

  /** Paints the whole map with one layer, or with `null` brings back the natural ground everywhere. */
  public fill(layer: string | number | null): void {
    this.requireMap();
    const index = layer === null ? -1 : this.indexOf(layer);
    for (const plane of this.planes) plane.fill(0);
    if (index >= 0) {
      const plane = this.planes[index >> 2]!;
      for (let at = index & 3; at < plane.length; at += 4) plane[at] = 255;
    }
    this.paintedTexels = index >= 0 ? this.width * this.depth : 0;
    this.markDirty({ x0: 0, z0: 0, x1: this.width, z1: this.depth });
  }

  /** Whether any of the ground is painted with this layer. */
  public isUsed(layer: string): boolean {
    const i = this.layers.findIndex((l) => l.name === layer);
    if (i < 0) return false;
    const plane = this.planes[i >> 2]!;
    for (let at = i & 3; at < plane.length; at += 4) if (plane[at] !== 0) return true;
    return false;
  }

  /** What is painted at a world point, strongest first; the weights add up to 1 at most. Empty on natural ground. */
  public sample(x: number, z: number): Array<{ layer: string; weight: number }> {
    const map = this.map;
    if (!map || x < map.originX || z < map.originZ || x > map.originX + map.width || z > map.originZ + map.depth) return [];
    // Between the four nearest texel centres, as the GPU reads it
    const gx = Math.min(this.width - 1, Math.max(0, (x - map.originX) / this.texel - 0.5));
    const gz = Math.min(this.depth - 1, Math.max(0, (z - map.originZ) / this.texel - 0.5));
    const [ix, iz] = [Math.floor(gx), Math.floor(gz)];
    const [jx, jz] = [Math.min(ix + 1, this.width - 1), Math.min(iz + 1, this.depth - 1)];
    const [fx, fz] = [gx - ix, gz - iz];
    const found: Array<{ layer: string; weight: number }> = [];
    this.layers.forEach(({ name }, i) => {
      const plane = this.planes[i >> 2]!;
      const at = (cx: number, cz: number): number => plane[(cz * this.width + cx) * 4 + (i & 3)]!;
      const weight = ((at(ix, iz) * (1 - fx) + at(jx, iz) * fx) * (1 - fz) + (at(ix, jz) * (1 - fx) + at(jx, jz) * fx) * fz) / 255;
      if (weight > 0) found.push({ layer: name, weight });
    });
    return found.sort((a, b) => b.weight - a.weight);
  }

  /** The paint of the texels that touch `area`, e.g. a brush's square before it paints. */
  public snapshot(area?: GroundArea): GroundSnapshot {
    this.requireMap();
    const rect = area ? this.texelsOf(area) : { x0: 0, z0: 0, x1: this.width, z1: this.depth };
    const across = (rect.x1 - rect.x0) * 4;
    const data = new Uint8Array(across * (rect.z1 - rect.z0) * 2);
    let to = 0;
    for (const plane of this.planes) {
      for (let z = rect.z0; z < rect.z1; z++, to += across) {
        const from = (z * this.width + rect.x0) * 4;
        data.set(plane.subarray(from, from + across), to);
      }
    }
    return { ...rect, key: this.snapshotKey(), data };
  }

  public restore(snapshot: GroundSnapshot): void {
    this.requireMap();
    if (snapshot.key !== this.snapshotKey()) throw new Error('This ground snapshot was taken from another map or other layers.');
    const across = (snapshot.x1 - snapshot.x0) * 4;
    this.countPainted(snapshot, -1);
    let from = 0;
    for (const plane of this.planes) {
      for (let z = snapshot.z0; z < snapshot.z1; z++, from += across) {
        plane.set(snapshot.data.subarray(from, from + across), (z * this.width + snapshot.x0) * 4);
      }
    }
    this.countPainted(snapshot, 1);
    this.markDirty(snapshot);
  }

  /**
   * The paint as a file: "BFGP", version, texel grid and place, layer names, then each layer's weights
   * run-length encoded as (count, value) byte pairs behind their byte length.
   */
  public save(): Uint8Array {
    const map = this.requireMap();
    const names = this.layers.map((layer) => new TextEncoder().encode(layer.name));
    const texels = this.width * this.depth;
    const streams = this.layers.map((_, i) => {
      const plane = this.planes[i >> 2]!;
      const runs: number[] = [];
      for (let at = 0; at < texels;) {
        const value = plane[at * 4 + (i & 3)]!;
        let count = 1;
        while (count < 255 && at + count < texels && plane[(at + count) * 4 + (i & 3)] === value) count++;
        runs.push(count, value);
        at += count;
      }
      return Uint8Array.from(runs);
    });
    const size = SAVE_HEADER_BYTES + names.reduce((sum, n) => sum + 1 + n.length, 0) + streams.reduce((sum, s) => sum + 4 + s.length, 0);
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    out.set(SAVE_MAGIC);
    out[4] = SAVE_VERSION;
    view.setUint32(5, this.width, true);
    view.setUint32(9, this.depth, true);
    view.setFloat32(13, map.originX, true);
    view.setFloat32(17, map.originZ, true);
    view.setFloat32(21, this.texel, true);
    out[25] = names.length;
    let at = SAVE_HEADER_BYTES;
    for (const name of names) {
      out[at++] = name.length;
      out.set(name, at);
      at += name.length;
    }
    for (const stream of streams) {
      view.setUint32(at, stream.length, true);
      out.set(stream, at + 4);
      at += 4 + stream.length;
    }
    return out;
  }

  /** Replaces all paint with a file of `save`. Throws, and changes nothing, if the file does not fit this map and its layers. */
  public load(bytes: Uint8Array): void {
    const map = this.requireMap();
    const fail = (why: string): never => {
      throw new Error(`Cannot load ground paint: ${why}`);
    };
    const need = (end: number): void => {
      if (end > bytes.length) fail('the file is cut short.');
    };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    need(SAVE_HEADER_BYTES);
    if (SAVE_MAGIC.some((b, i) => bytes[i] !== b)) fail('not a ground paint file.');
    if (bytes[4] !== SAVE_VERSION) fail(`version ${bytes[4]} is not supported.`);
    const [width, depth] = [view.getUint32(5, true), view.getUint32(9, true)];
    const [originX, originZ, texel] = [view.getFloat32(13, true), view.getFloat32(17, true), view.getFloat32(21, true)];
    if (width !== this.width || depth !== this.depth || originX !== Math.fround(map.originX) || originZ !== Math.fround(map.originZ) || texel !== Math.fround(this.texel)) {
      fail(`it is for a map of ${width} x ${depth} texels of ${texel} m at (${originX}, ${originZ}), `
        + `and this one has ${this.width} x ${this.depth} of ${this.texel} m at (${map.originX}, ${map.originZ}).`);
    }
    let at = SAVE_HEADER_BYTES;
    const names: string[] = [];
    for (let i = 0; i < bytes[25]!; i++) {
      need(at + 1);
      const length = bytes[at]!;
      need(at + 1 + length);
      names.push(new TextDecoder().decode(bytes.subarray(at + 1, at + 1 + length)));
      at += 1 + length;
    }
    const texels = width * depth;
    const planes: [Uint8Array, Uint8Array] = [new Uint8Array(texels * 4), new Uint8Array(texels * 4)];
    for (const name of names) {
      need(at + 4);
      const end = at + 4 + view.getUint32(at, true);
      need(end);
      const layer = this.layers.findIndex((l) => l.name === name);
      let texel = 0;
      for (at += 4; at + 1 < end; at += 2) {
        const [count, value] = [bytes[at]!, bytes[at + 1]!];
        if (texel + count > texels) fail(`layer "${name}" holds more texels than the map.`);
        if (value !== 0 && layer < 0) fail(`this ground has no layer "${name}".`);
        if (value !== 0) for (let i = texel; i < texel + count; i++) planes[layer >> 2]![i * 4 + (layer & 3)] = value;
        texel += count;
      }
      if (texel !== texels || at !== end) fail(`layer "${name}" does not fill the map.`);
    }
    if (at !== bytes.length) fail('the file is longer than it says.');
    this.planes = planes;
    this.paintedTexels = 0;
    const all = { x0: 0, z0: 0, x1: this.width, z1: this.depth };
    this.countPainted(all, 1);
    this.markDirty(all);
  }

  /** The texels changed since the last call. */
  public takeDirty(): TexelRect | null {
    const dirty = this.dirty;
    this.dirty = null;
    return dirty;
  }

  private requireMap(): GroundMap {
    if (!this.map) throw new Error('There is no map to paint yet.');
    return this.map;
  }

  private indexOf(layer: string | number): number {
    const index = typeof layer === 'number' ? layer : this.layers.findIndex((l) => l.name === layer);
    if (!this.layers[index]) throw new Error(`No ground layer ${JSON.stringify(layer)}.`);
    return index;
  }

  private snapshotKey(): string {
    return `${this.mapVersion}:${this.layers.map((l) => l.name).join('\n')}`;
  }

  private texelsOf(area: GroundArea): TexelRect {
    const map = this.requireMap();
    const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));
    return {
      x0: clamp(Math.floor((area.x0 - map.originX) / this.texel), this.width),
      z0: clamp(Math.floor((area.z0 - map.originZ) / this.texel), this.depth),
      x1: clamp(Math.ceil((area.x1 - map.originX) / this.texel), this.width),
      z1: clamp(Math.ceil((area.z1 - map.originZ) / this.texel), this.depth),
    };
  }

  /** Lets `blend` change the weights of each texel whose centre is under the brush. */
  private stroke(brush: GroundBrush, blend: (weights: number[], amount: number) => void): void {
    const map = this.requireMap();
    const { x, z, radius } = brush;
    const strength = Math.min(1, Math.max(0, brush.strength ?? 1));
    const falloff = Math.min(1, Math.max(0, brush.falloff ?? 0.25));
    if (![x, z, radius, strength, falloff].every(Number.isFinite) || radius <= 0 || strength === 0) return;
    const rect = this.texelsOf({ x0: x - radius, z0: z - radius, x1: x + radius, z1: z + radius });
    const weights = new Array<number>(MAX_GROUND_LAYERS);
    const [low, high] = this.planes;
    for (let tz = rect.z0; tz < rect.z1; tz++) {
      for (let tx = rect.x0; tx < rect.x1; tx++) {
        const away = Math.hypot(map.originX + (tx + 0.5) * this.texel - x, map.originZ + (tz + 0.5) * this.texel - z) / radius;
        if (away > 1) continue;
        const t = falloff > 0 ? Math.max(0, (away - (1 - falloff)) / falloff) : 0;
        const amount = strength * (1 - t * t * (3 - 2 * t));
        if (amount <= 0) continue;
        const at = (tz * this.width + tx) * 4;
        let before = 0;
        for (let c = 0; c < 4; c++) {
          weights[c] = low[at + c]!;
          weights[c + 4] = high[at + c]!;
          before += weights[c]! + weights[c + 4]!;
        }
        blend(weights, amount);
        let after = 0;
        for (let c = 0; c < 4; c++) {
          low[at + c] = weights[c]!;
          high[at + c] = weights[c + 4]!;
          after += weights[c]! + weights[c + 4]!;
        }
        this.paintedTexels += Number(after > 0) - Number(before > 0);
      }
    }
    this.markDirty(rect);
  }

  private countPainted(rect: TexelRect, sign: 1 | -1): void {
    const [low, high] = this.planes;
    for (let z = rect.z0; z < rect.z1; z++) {
      for (let at = (z * this.width + rect.x0) * 4; at < (z * this.width + rect.x1) * 4; at += 4) {
        if (low[at]! | low[at + 1]! | low[at + 2]! | low[at + 3]! | high[at]! | high[at + 1]! | high[at + 2]! | high[at + 3]!) {
          this.paintedTexels += sign;
        }
      }
    }
  }

  /** Puts each layer's weights where its index now is; `to[i]` below 0 drops them. */
  private moveChannels(to: readonly number[]): void {
    const old = this.planes;
    const texels = this.width * this.depth;
    const planes: [Uint8Array, Uint8Array] = [new Uint8Array(texels * 4), new Uint8Array(texels * 4)];
    to.forEach((next, i) => {
      if (next < 0) return;
      for (let t = 0; t < texels; t++) planes[next >> 2]![t * 4 + (next & 3)] = old[i >> 2]![t * 4 + (i & 3)]!;
    });
    this.planes = planes;
    this.paintedTexels = 0;
    const all = { x0: 0, z0: 0, x1: this.width, z1: this.depth };
    this.countPainted(all, 1);
    this.markDirty(all);
  }

  private markDirty(rect: TexelRect): void {
    if (rect.x1 <= rect.x0 || rect.z1 <= rect.z0) return;
    const d = this.dirty;
    this.dirty = d
      ? { x0: Math.min(d.x0, rect.x0), z0: Math.min(d.z0, rect.z0), x1: Math.max(d.x1, rect.x1), z1: Math.max(d.z1, rect.z1) }
      : { x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1 };
  }
}
