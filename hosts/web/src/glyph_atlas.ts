// Distance field glyphs made at run time from any CSS font, for `world_text.ts`. The atlas grows as new
// characters are asked for. The browser draws them on a 2D canvas, so there are no font files, and it
// covers whatever the browser's fonts do. No GPU access.

/** Atlas pixels in an em, and how far the distance field reaches; `world_text.wgsl` shares both. */
export const EM_PIXELS = 48;
export const SPREAD = 8;
export const ATLAS_WIDTH = 1024;
const ATLAS_START_HEIGHT = 256;
const ATLAS_MAX_HEIGHT = 4096;

/** Scripts whose letters join or reorder, which only work when the browser shapes the whole line. */
const SHAPED_SCRIPTS = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0fff\u1000-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** One character, or one shaped line, as drawn at `EM_PIXELS`. */
export interface GlyphBitmap {
  width: number;
  height: number;
  /** Coverage, a byte a pixel, rows downwards. */
  alpha: Uint8Array;
  /** How far the pen moves on. */
  advance: number;
  /** From the pen to the bitmap's left edge, and from the baseline up to its top edge. */
  left: number;
  top: number;
}

/** Draws `text` in the CSS font `font`. */
export type Rasterize = (font: string, text: string) => GlyphBitmap;

/** Where a glyph is in the atlas, with its padding, and how it sits on the line. */
export interface AtlasGlyph {
  x: number;
  y: number;
  width: number;
  height: number;
  advance: number;
  left: number;
  top: number;
}

export function canvasRasterizer(): Rasterize {
  const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1);
  const context = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
  return (font, text) => {
    context.font = font;
    const size = context.measureText(text);
    const left = Math.ceil(size.actualBoundingBoxLeft);
    const top = Math.ceil(size.actualBoundingBoxAscent);
    const width = Math.max(0, left + Math.ceil(size.actualBoundingBoxRight));
    const height = Math.max(0, top + Math.ceil(size.actualBoundingBoxDescent));
    const alpha = new Uint8Array(width * height);
    if (alpha.length > 0) {
      canvas.width = width;
      canvas.height = height;
      // Resizing forgets the font
      context.font = font;
      context.fillStyle = '#fff';
      context.fillText(text, left, top);
      const pixels = context.getImageData(0, 0, width, height).data;
      for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3]!;
    }
    return { width, height, alpha, advance: size.width, left: -left, top };
  };
}

const FAR = 1e20;

/** Squared distance transform of one row or column (Felzenszwalb and Huttenlocher). */
function transform(grid: Float64Array, start: number, step: number, length: number, f: Float64Array, v: Int32Array, z: Float64Array): void {
  for (let q = 0; q < length; q++) f[q] = grid[start + q * step]!;
  let k = 0;
  v[0] = 0;
  z[0] = -FAR;
  z[1] = FAR;
  for (let q = 1; q < length; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < length; q++) {
    while (z[k + 1]! < q) k++;
    const d = q - v[k]!;
    grid[start + q * step] = d * d + f[v[k]!]!;
  }
}

/**
 * The distance field of a bitmap, padded by `SPREAD` on every side: 128 on the glyph's edge, higher
 * inside, and `SPREAD` pixels from the edge at either end. Partly covered pixels place the edge between
 * pixels, which keeps curves smooth when magnified.
 */
export function distanceField({ width, height, alpha }: Pick<GlyphBitmap, 'width' | 'height' | 'alpha'>): Uint8Array {
  const w = width + 2 * SPREAD;
  const h = height + 2 * SPREAD;
  const outside = new Float64Array(w * h).fill(FAR);
  const inside = new Float64Array(w * h);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = alpha[y * width + x]! / 255;
      if (a === 0) continue;
      const i = (y + SPREAD) * w + x + SPREAD;
      outside[i] = Math.max(0, 0.5 - a) ** 2;
      inside[i] = a === 1 ? FAR : Math.max(0, a - 0.5) ** 2;
    }
  }
  const longest = Math.max(w, h);
  const f = new Float64Array(longest);
  const v = new Int32Array(longest);
  const z = new Float64Array(longest + 1);
  for (const grid of [outside, inside]) {
    for (let x = 0; x < w; x++) transform(grid, x, w, h, f, v, z);
    for (let y = 0; y < h; y++) transform(grid, y * w, 1, w, f, v, z);
  }
  const field = new Uint8Array(w * h);
  for (let i = 0; i < field.length; i++) {
    const distance = Math.sqrt(outside[i]!) - Math.sqrt(inside[i]!);
    field[i] = Math.round(255 * Math.min(1, Math.max(0, 0.5 - distance / (2 * SPREAD))));
  }
  return field;
}

/** The characters a line is laid out from, or the whole line for a script that has to be shaped. */
export function splitText(text: string): string[] {
  if (SHAPED_SCRIPTS.test(text)) return [text];
  if (typeof Intl.Segmenter !== 'function') return Array.from(text);
  return Array.from(new Intl.Segmenter().segment(text), (s) => s.segment);
}

export class GlyphAtlas {
  public height = ATLAS_START_HEIGHT;
  public pixels = new Uint8Array(ATLAS_WIDTH * ATLAS_START_HEIGHT);
  /** Rows written since `takeDirtyRows`. */
  private dirtyFrom = Infinity;
  private dirtyTo = 0;
  private readonly glyphs = new Map<string, AtlasGlyph | null>();
  private x = 0;
  private y = 0;
  private rowHeight = 0;

  constructor(private rasterize: Rasterize | null = null) {}

  /** The glyph of `text` in `font`, added on first use. Null once the atlas is full or for a line too wide for it. */
  public glyph(font: string, text: string): AtlasGlyph | null {
    const key = `${font}\0${text}`;
    let glyph = this.glyphs.get(key);
    if (glyph === undefined) {
      glyph = this.add(font, text);
      this.glyphs.set(key, glyph);
    }
    return glyph;
  }

  public takeDirtyRows(): { from: number; to: number } | null {
    if (this.dirtyTo === 0) return null;
    const rows = { from: this.dirtyFrom, to: this.dirtyTo };
    this.dirtyFrom = Infinity;
    this.dirtyTo = 0;
    return rows;
  }

  private add(font: string, text: string): AtlasGlyph | null {
    this.rasterize ??= canvasRasterizer();
    const bitmap = this.rasterize(font, text);
    const { advance, left, top } = bitmap;
    // A space has nothing to draw
    if (bitmap.width === 0 || bitmap.height === 0) return { x: 0, y: 0, width: 0, height: 0, advance, left, top };
    const width = bitmap.width + 2 * SPREAD;
    const height = bitmap.height + 2 * SPREAD;
    if (width > ATLAS_WIDTH) return null;
    if (this.x + width > ATLAS_WIDTH) {
      this.x = 0;
      this.y += this.rowHeight;
      this.rowHeight = 0;
    }
    while (this.y + height > this.height) {
      if (this.height >= ATLAS_MAX_HEIGHT) return null;
      this.height *= 2;
      const grown = new Uint8Array(ATLAS_WIDTH * this.height);
      grown.set(this.pixels);
      this.pixels = grown;
    }
    const field = distanceField(bitmap);
    for (let row = 0; row < height; row++) {
      this.pixels.set(field.subarray(row * width, (row + 1) * width), (this.y + row) * ATLAS_WIDTH + this.x);
    }
    const glyph = { x: this.x, y: this.y, width, height, advance, left, top };
    this.dirtyFrom = Math.min(this.dirtyFrom, this.y);
    this.dirtyTo = Math.max(this.dirtyTo, this.y + height);
    this.x += width;
    this.rowHeight = Math.max(this.rowHeight, height);
    return glyph;
  }
}
