// @ts-ignore -- bun:test has no type declarations here
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeGpu } from './fake_gpu';
import { ATLAS_WIDTH, distanceField, GlyphAtlas, SPREAD, splitText, type Rasterize } from './glyph_atlas';
import { type TextView, unitTag, WorldText } from './world_text';

/** A solid box, 10 pixels a character, so that no canvas is needed. */
const boxes: Rasterize = (_font, text) => ({
  width: text === ' ' ? 0 : 10 * text.length,
  height: 20,
  alpha: new Uint8Array(text === ' ' ? 0 : 200 * text.length).fill(255),
  advance: 10 * text.length,
  left: 0,
  top: 20,
});

describe('glyph atlas', () => {
  test('a distance field is half way on the edge and fades to nothing `SPREAD` pixels out', () => {
    const size = 12;
    const field = distanceField({ width: size, height: size, alpha: new Uint8Array(size * size).fill(255) });
    const wide = size + 2 * SPREAD;
    const at = (x: number) => field[(SPREAD + size / 2) * wide + x]!;
    expect(at(0)).toBe(0);
    expect(at(SPREAD - 1)).toBeLessThan(128);
    expect(at(SPREAD)).toBeGreaterThan(128);
    expect(at(SPREAD + size / 2)).toBeGreaterThan(at(SPREAD));
  });

  test('splits by character as a reader counts them, and leaves a shaped script whole', () => {
    expect(splitText('e\u0301a')).toEqual(['e\u0301', 'a']);
    expect(splitText('\u0633\u0644\u0627\u0645')).toEqual(['\u0633\u0644\u0627\u0645']);
  });

  test('draws a character once and grows without losing what it has', () => {
    let drawn = 0;
    const atlas = new GlyphAtlas((font, text) => {
      drawn++;
      return boxes(font, text);
    });
    const first = atlas.glyph('f', 'a')!;
    expect(atlas.glyph('f', 'a')).toBe(first);
    expect(drawn).toBe(1);
    expect(atlas.takeDirtyRows()).toEqual({ from: 0, to: first.height });
    expect(atlas.takeDirtyRows()).toBeNull();
    const started = atlas.height;
    const middle = () => atlas.pixels[(first.y + first.height / 2) * ATLAS_WIDTH + first.x + first.width / 2];
    const before = middle();
    for (let i = 0; i < 300; i++) atlas.glyph('f', String.fromCodePoint(0x4e00 + i));
    expect(atlas.height).toBeGreaterThan(started);
    expect(middle()).toBe(before!);
  });
});

describe('world text', () => {
  const gpu = new FakeGpu();
  let restore: () => void;
  let device: GPUDevice;
  let depth: GPUTexture;
  let units: GPUBuffer;

  beforeAll(async () => {
    ({ restore } = gpu.install());
    device = await (await navigator.gpu.requestAdapter())!.requestDevice();
    depth = device.createTexture({ label: 'depth', size: { width: 1, height: 1 }, format: 'depth24plus', usage: 0 });
    units = device.createBuffer({ label: 'units', size: 48, usage: 0 });
  });
  afterAll(() => restore());

  /** A `WorldText` and what each of its frames drew: one entry a draw call, the glyph quads in it. */
  function setup() {
    const text = new WorldText(device, 'bgra8unorm', boxes);
    let order = new Uint32Array(0);
    const write = device.queue.writeBuffer.bind(device.queue);
    device.queue.writeBuffer = ((buffer: GPUBuffer & { label: string }, offset: number, data: ArrayBuffer, from?: number, size?: number) => {
      if (buffer.label === 'World Text Order') order = new Uint32Array(data.slice(from ?? 0, (from ?? 0) + size!));
      write(buffer, offset, data, from, size);
    }) as GPUQueue['writeBuffer'];
    const frame = (time: number): number[] => {
      const calls: number[] = [];
      const pass = { setPipeline() {}, setBindGroup() {}, draw: (_: number, n: number) => calls.push(n), end() {} };
      const view: TextView = {
        viewProj: new Float32Array(16), eye: [0, 0, 0], width: 320, height: 200, pixelRatio: 1,
        time, projection: [1, 1, 0, 1], interpAlpha: 1, depth, units, prevUnits: units,
      };
      text.draw(pass as unknown as GPURenderPassEncoder, view);
      return calls;
    };
    return { text, frame, order: () => [...order] };
  }

  test('draws all text in one call, outlines and faces, and nothing when there is none', () => {
    const { text, frame } = setup();
    expect(text.active).toBe(false);
    expect(frame(0)).toEqual([]);
    text.label('ab c', { at: [0, 0, 1] });
    text.label('de', { at: [0, 0, 2], outline: false });
    text.popup('12', { at: [0, 0, 3] });
    // 3 letters twice over, 2 once and 2 twice; a space draws nothing
    expect(frame(1)).toEqual([12]);
  });

  test('draws far labels before near ones, and none beyond their range', () => {
    const { text, frame, order } = setup();
    text.label('a', { at: [0, 0, 5], outline: false });
    const far = text.label('bcd', { at: [0, 0, 500], outline: false });
    const FILL = 0x80000000;
    expect(frame(0)).toEqual([4]);
    expect(order()).toEqual([8, 9, 10, 0].map((glyph) => (glyph | FILL) >>> 0));
    far.set('bcd', { maxDistance: 100 });
    expect(frame(0)).toEqual([1]);
  });

  test('a popup lasts its seconds from the first frame that draws it', () => {
    const { text, frame } = setup();
    text.popup('1', { at: [0, 0, 0], seconds: 2 });
    expect(frame(100)).toEqual([2]);
    expect(frame(101.9)).toEqual([2]);
    expect(frame(102.1)).toEqual([]);
    expect(text.count).toBe(0);
  });

  test("a unit's label shows while the unit is seen and goes when it dies", () => {
    const { text, frame } = setup();
    const id = (7n << 32n) | 41n;
    const label = text.label('ab', { unit: id });
    const stride = 24;
    const records = new Float32Array(2 * stride);
    records[stride + 15] = unitTag(id) << 8;
    expect(frame(0)).toEqual([]);
    text.trackUnits(records, 2, stride, true);
    expect(frame(0)).toEqual([4]);
    // Changing the words keeps it on its unit
    label.set('abc');
    expect(frame(0)).toEqual([6]);
    // Hidden by the fog
    text.trackUnits(records, 1, stride, true);
    expect(frame(0)).toEqual([]);
    text.trackUnits(records, 2, stride, true);
    expect(frame(0)).toEqual([6]);
    text.noteDeaths(new Uint32Array([unitTag(id)]));
    expect(text.count).toBe(0);
  });

  test('the handle of a removed label leaves the one that took its place alone', () => {
    const { text, frame } = setup();
    const old = text.label('a', { at: [0, 0, 1] });
    old.remove();
    text.label('bb', { at: [0, 0, 1] });
    old.set('cccc');
    old.remove();
    expect(text.count).toBe(1);
    expect(frame(0)).toEqual([4]);
  });
});
