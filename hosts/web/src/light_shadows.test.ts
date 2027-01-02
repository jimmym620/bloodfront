// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { FakeGpu } from './fake_gpu';
import { type ShadowCandidate, ShadowSlots, lightView } from './light_shadows';
import type { LightSpec } from './lights';
import { WebGpuRenderer } from './renderer';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

const light = (changes: Partial<LightSpec> = {}): LightSpec => ({
  position: [0, 5, 0], color: [1, 0.6, 0.3], intensity: 5, radius: 19, castShadow: true, ...changes,
});

const candidates = (scores: Record<string, number>): ShadowCandidate[] =>
  Object.entries(scores).map(([key, score], index) => ({ key, index, score }));

describe('which lights cast', () => {
  const holding = (slots: ShadowSlots): (string | null)[] => slots.slots.map((s) => s.key as string | null);

  test('the highest scores, up to the budget, and none without a score', () => {
    const slots = new ShadowSlots();
    slots.update(candidates({ dim: 1, bright: 9, middle: 4, off: 0 }), 2, 0, true);
    expect(holding(slots)).toEqual(['bright', 'middle']);
    expect(slots.slots.map((s) => [s.index, s.strength])).toEqual([[1, 1], [2, 1]]);
    slots.update(candidates({ off: 0 }), 2, 0.1);
    expect(slots.active).toBe(false);
  });

  test('a light only a little brighter does not take a place', () => {
    const slots = new ShadowSlots();
    slots.update(candidates({ a: 5 }), 1, 0, true);
    slots.update(candidates({ a: 5, b: 6 }), 1, 0.1);
    expect(holding(slots)).toEqual(['a']);
  });

  test('a light that takes a place waits for the other to fade out, then fades in', () => {
    const slots = new ShadowSlots();
    slots.update(candidates({ a: 5 }), 1, 0, true);
    const both = candidates({ a: 5, b: 50 });
    const seen: [string | null, number][] = [];
    for (let i = 0; i < 9; i++) {
      slots.update(both, 1, 0.1);
      seen.push([slots.slots[0]!.key as string, Math.round(slots.slots[0]!.strength * 100) / 100]);
    }
    expect(seen).toEqual([
      ['a', 0.75], ['a', 0.5], ['a', 0.25], ['b', 0.25], ['b', 0.5], ['b', 0.75], ['b', 1], ['b', 1], ['b', 1],
    ]);
  });

  test('a removed light frees its place at once, and one of an effect starts in full', () => {
    const slots = new ShadowSlots();
    slots.update(candidates({ a: 5 }), 1, 0, true);
    slots.update([{ key: 'blast', index: 3, score: 1, instant: true }], 1, 0.016);
    expect(slots.slots[0]).toEqual({ key: 'blast', index: 3, strength: 1 });
  });
});

describe('where a light looks from', () => {
  test('a point light looks down, wide enough for the ground it reaches', () => {
    const view = lightView(light({ position: [0, 12, 0], radius: 15 }), 2);
    expect(view.forward).toEqual([0, -1, 0]);
    // 10 m above ground that it reaches 11.2 m around
    expect(view.tanHalf).toBeCloseTo(Math.sqrt(125) / 10, 5);
  });

  test('a low one casts from higher up', () => {
    const view = lightView(light({ position: [0, 1, 0], radius: 20 }), 0);
    expect(view.origin[1]).toBeCloseTo(6, 5);
  });

  test('a spotlight looks along its cone', () => {
    const view = lightView(light({ cone: { direction: [2, 0, 0], angle: 0.5 } }), 0);
    expect(view.forward).toEqual([1, 0, 0]);
    expect(view.tanHalf).toBeCloseTo(Math.tan(0.5), 5);
    expect(view.origin).toEqual([0, 5, 0]);
  });
});

describe('what the renderer draws for them', () => {
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const eye = new Float32Array([0, 20, 20]);
  let gpu: FakeGpu;
  let restore: () => void;
  let renderer: WebGpuRenderer;
  let frame: number;

  beforeEach(async () => {
    gpu = new FakeGpu();
    let canvas: HTMLCanvasElement;
    ({ canvas, restore } = gpu.install());
    renderer = await WebGpuRenderer.create(canvas);
    frame = 0;
  });

  afterEach(() => restore());

  /** Layers drawn in each of `frames` frames. */
  const draw = (frames: number): number[] =>
    Array.from({ length: frames }, () => {
      renderer.render(identity, identity, eye, ++frame / 60);
      return renderer['lampShadows'].tilesDrawn;
    });

  const unitAt = (x: number): void => {
    const data = new Float32Array(RENDER_UNIT_STRIDE_FLOATS);
    data.set([x, 0, 0, 0, 2, 2, 3, 1, 1, 0, 0, 0, 1, 1, 1, 1 << 8, 0, 0, 0, 0]);
    renderer.uploadUnitsAndOverlays(data, 1, new Float32Array(0), 0, undefined, undefined, null, frame + 1);
  };

  test('nothing, not even an atlas, without a light that asks or a preset that allows it', () => {
    renderer.addLight(light({ castShadow: false }));
    expect(draw(3)).toEqual([0, 0, 0]);
    renderer.addLight(light());
    renderer.setGraphicsQuality('low');
    expect(draw(3)).toEqual([0, 0, 0]);
    expect(gpu.live('Lamp Shadow Atlas (1x1x1)')).toHaveLength(1);
    expect(gpu.live('Lamp Shadow Unit')).toHaveLength(0);
    renderer.setGraphicsQuality('high');
    draw(1);
    renderer.setGraphicsQuality('low');
    draw(1);
    expect(gpu.live('Lamp Shadow Atlas').map((t) => t.label)).toEqual(['Lamp Shadow Atlas (1x1x1)']);
  });

  test('a still light keeps its layer until it or what it shows changes', () => {
    const lamp = renderer.addLight(light());
    expect(draw(4)).toEqual([1, 0, 0, 0]);
    lamp.set({ intensity: 2 });
    expect(draw(2)).toEqual([0, 0]);
    lamp.set({ position: [1, 5, 0] });
    expect(draw(2)).toEqual([1, 0]);
    renderer.setStaticProps([{ meshId: 1, x: 500, y: 0, z: 0 }]);
    expect(draw(2)).toEqual([1, 0]);
    renderer.setGraphicsQuality('medium');
    expect(draw(2)).toEqual([1, 0]);
    lamp.remove();
    expect(draw(2)).toEqual([0, 0]);
  });

  test('with a unit in its reach it is drawn 30 times a second', () => {
    renderer.addLight(light());
    draw(2);
    unitAt(3);
    expect(draw(60).reduce((a, b) => a + b)).toBe(30);
    unitAt(300);
    // Once more without it, or its shadow would stay
    expect(draw(2).reduce((a, b) => a + b)).toBe(1);
    expect(draw(3)).toEqual([0, 0, 0]);
  });

  test('with units about all of them, two lights are drawn in a frame, in turns', () => {
    for (let i = 0; i < 6; i++) renderer.addLight(light({ position: [i, 5, 0] }));
    unitAt(3);
    expect(draw(1)).toEqual([6]);
    draw(5);
    expect(draw(9)).toEqual([2, 2, 2, 2, 2, 2, 2, 2, 2]);
  });

  test('no more lights cast than the preset allows', () => {
    for (let i = 0; i < 9; i++) renderer.addLight(light({ position: [i, 5, 0] }));
    expect(draw(2)).toEqual([6, 0]);
    renderer.setGraphicsQuality('medium');
    expect(draw(2)).toEqual([2, 0]);
  });
});
