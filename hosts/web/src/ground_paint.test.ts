// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { FakeGpu } from './fake_gpu';
import { DEFAULT_GROUND_LAYERS, GroundPaint, MAX_PAINT_SIDE } from './ground_paint';
import { plainLayerPictures } from './ground_paint_gpu';
import { WebGpuRenderer } from './renderer';

const MAP = { originX: -20, originZ: -10, width: 40, depth: 20 };

function painted(): GroundPaint {
  const ground = new GroundPaint();
  ground.setMap(MAP);
  return ground;
}

const total = (ground: GroundPaint, x: number, z: number): number => ground.sample(x, z).reduce((sum, s) => sum + s.weight, 0);

describe('painting', () => {
  test('has a texel a metre, coarser only for huge maps', () => {
    const ground = painted();
    expect([ground.width, ground.depth, ground.texel]).toEqual([40, 20, 1]);
    ground.setMap({ originX: 0, originZ: 0, width: MAX_PAINT_SIDE * 3, depth: 300 });
    expect([ground.width, ground.depth, ground.texel]).toEqual([MAX_PAINT_SIDE, 100, 3]);
  });

  test('a brush paints a layer under it and nowhere else', () => {
    const ground = painted();
    expect(ground.active).toBe(false);
    ground.paint({ x: 0, z: 0, radius: 4, layer: 'road', falloff: 0 });
    expect(ground.active).toBe(true);
    expect(ground.sample(0, 0)).toEqual([{ layer: 'road', weight: 1 }]);
    expect(ground.sample(6, 0)).toEqual([]);
    expect(ground.sample(500, 0)).toEqual([]);
    expect(['road', 'dirt', 'nothing'].map((layer) => ground.isUsed(layer))).toEqual([true, false, false]);
  });

  test('strength and falloff blend, and weights never pass 1', () => {
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 6, layer: 'grass', falloff: 0 });
    ground.paint({ x: 0, z: 0, radius: 6, layer: 'sand', strength: 0.5, falloff: 0 });
    const [first, second] = ground.sample(0.5, 0.5);
    expect(first!.weight + second!.weight).toBeCloseTo(1, 1);
    expect(second!.weight).toBeCloseTo(0.5, 1);
    for (let i = 0; i < 60; i++) ground.paint({ x: i % 5, z: 0, radius: 6, layer: i % 8, strength: 0.3, falloff: 1 });
    for (let x = -8; x <= 8; x += 0.5) expect(total(ground, x, 0.5)).toBeLessThanOrEqual(1);
    const edge = painted();
    edge.paint({ x: 0.5, z: 0.5, radius: 8, layer: 'rock', falloff: 1 });
    expect(total(edge, 2.5, 0.5)).toBeGreaterThan(total(edge, 5.5, 0.5));
  });

  test('repeated weak strokes reach the layer', () => {
    const ground = painted();
    for (let i = 0; i < 300; i++) ground.paint({ x: 0, z: 0, radius: 3, layer: 'mud', strength: 0.02 });
    expect(ground.sample(0, 0)[0]!.weight).toBe(1);
  });

  test('erasing everything leaves the map unpainted', () => {
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 4, layer: 'road' });
    ground.erase({ x: 0, z: 0, radius: 10, falloff: 0 });
    expect(ground.sample(0, 0)).toEqual([]);
    expect(ground.active).toBe(false);
    ground.fill('snow');
    expect(ground.sample(19, 9)).toEqual([{ layer: 'snow', weight: 1 }]);
    ground.fill(null);
    expect(ground.active).toBe(false);
  });

  test('reports what changed, once', () => {
    const ground = painted();
    expect(ground.takeDirty()).toBeNull();
    ground.paint({ x: -18, z: -8, radius: 1.5, layer: 'dirt' });
    expect(ground.takeDirty()).toEqual({ x0: 0, z0: 0, x1: 4, z1: 4 });
    expect(ground.takeDirty()).toBeNull();
  });

  test('a snapshot brings back a rectangle, as an undo does', () => {
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 3, layer: 'grass' });
    const before = ground.save();
    const area = { x0: -6, z0: -6, x1: 6, z1: 6 };
    const snapshot = ground.snapshot(area);
    expect(snapshot.data.length).toBe((snapshot.x1 - snapshot.x0) * (snapshot.z1 - snapshot.z0) * 8);
    ground.paint({ x: 1, z: 1, radius: 4, layer: 'concrete' });
    ground.restore(snapshot);
    expect(ground.save()).toEqual(before);
    expect(ground.active).toBe(true);
    const empty = painted();
    const blank = empty.snapshot(area);
    empty.paint({ x: 0, z: 0, radius: 3, layer: 'grass' });
    empty.restore(blank);
    expect(empty.active).toBe(false);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    ground.setMap({ ...MAP, depth: 30 });
    warn.mockRestore();
    expect(() => ground.restore(blank)).toThrow('another map');
  });

  test('the same ground keeps its paint, another drops it', () => {
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 3, layer: 'grass' });
    ground.setMap({ ...MAP });
    expect(ground.active).toBe(true);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    ground.setMap({ ...MAP, width: 60 });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(ground.active).toBe(false);
    expect(ground.width).toBe(60);
  });

  test('paint follows its layer by name into new layers', async () => {
    const ground = painted();
    ground.paint({ x: -5, z: 0, radius: 3, layer: 'road' });
    ground.paint({ x: 5, z: 0, radius: 3, layer: 'grass' });
    await ground.setLayers([{ name: 'lava' }, { name: 'road' }]);
    expect(ground.sample(-5, 0)).toEqual([{ layer: 'road', weight: 1 }]);
    expect(ground.sample(5, 0)).toEqual([]);
    expect(() => ground.paint({ x: 0, z: 0, radius: 1, layer: 'grass' })).toThrow('No ground layer');
  });

  test('refuses layer lists the shader cannot hold', async () => {
    const ground = painted();
    await expect(ground.setLayers([])).rejects.toThrow('1 to 8');
    await expect(ground.setLayers(Array.from({ length: 9 }, (_, i) => ({ name: `${i}` })))).rejects.toThrow('1 to 8');
    await expect(ground.setLayers([{ name: 'a' }, { name: 'a' }])).rejects.toThrow('unique');
    await expect(ground.setLayers([{ name: 'a', tileSize: 0 }])).rejects.toThrow('tile size');
    expect(ground.layers).toBe(DEFAULT_GROUND_LAYERS);
  });

  test('the last of two calls to set layers wins', async () => {
    const freed: unknown[] = [];
    const release: Array<() => void> = [];
    const ground = new GroundPaint(
      (layers) => new Promise((done) => release.push(() => done(layers[0]!.name))),
      (art) => freed.push(art),
    );
    const first = ground.setLayers([{ name: 'old' }]);
    const second = ground.setLayers([{ name: 'new' }]);
    release[1]!();
    release[0]!();
    await Promise.all([first, second]);
    expect(ground.layers.map((l) => l.name)).toEqual(['new']);
    expect(freed).toContain('old');
  });
});

describe('saved paint', () => {
  function busy(): GroundPaint {
    const ground = painted();
    ground.fill('grass');
    ground.paint({ x: 3, z: 2, radius: 7, layer: 'road', falloff: 1 });
    ground.paint({ x: -9, z: -1, radius: 5, layer: 'concrete', strength: 0.4 });
    return ground;
  }

  test('loads what was saved, and compresses it', () => {
    const ground = busy();
    const bytes = ground.save();
    expect(bytes.length).toBeLessThan(ground.width * ground.depth * 3);
    const other = painted();
    other.load(bytes);
    expect(other.planes).toEqual(ground.planes);
    expect(other.active).toBe(true);
    const bare = painted();
    expect(bare.save().length).toBeLessThan(200);
  });

  test('maps saved layers to the present ones by name', async () => {
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 3, layer: 'road' });
    const bytes = ground.save();
    const other = painted();
    await other.setLayers([{ name: 'road' }]);
    other.load(bytes);
    expect(other.sample(0, 0)).toEqual([{ layer: 'road', weight: 1 }]);
    await other.setLayers([{ name: 'moss' }]);
    expect(() => other.load(bytes)).toThrow('no layer "road"');
  });

  test('refuses another map, and damaged files, without changing anything', () => {
    const bytes = busy().save();
    const other = painted();
    other.setMap({ ...MAP, originX: 0 });
    expect(() => other.load(bytes)).toThrow('map of 40 x 20');
    const ground = painted();
    ground.paint({ x: 0, z: 0, radius: 3, layer: 'sand' });
    const before = ground.save();
    for (const [damaged, why] of [
      [new Uint8Array(0), 'cut short'],
      [bytes.slice(0, bytes.length - 1), 'cut short'],
      [new Uint8Array([...bytes, 0]), 'longer'],
      [new Uint8Array([1, ...bytes.slice(1)]), 'not a ground paint'],
      [Object.assign(bytes.slice(), { 4: 9 }), 'version 9'],
    ] as const) {
      expect(() => ground.load(damaged)).toThrow(why);
    }
    expect(ground.save()).toEqual(before);
  });
});

describe('plain layers', () => {
  test('are drawn the same every time, at the brightness of their colour', () => {
    const [grass] = DEFAULT_GROUND_LAYERS;
    const { albedo, normal, size } = plainLayerPictures(grass!, 1);
    expect(plainLayerPictures(grass!, 1).albedo).toEqual(albedo);
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let i = 0; i < size * size; i++) sum += albedo[i * 4 + c]!;
      expect(sum / size / size / 255).toBeCloseTo(grass!.color![c]!, 2);
    }
    let up = 0;
    for (let i = 0; i < size * size; i++) up += normal[i * 4 + 2]!;
    expect(up / size / size).toBeGreaterThan(220);
  });
});

describe('the renderer', () => {
  let gpu: FakeGpu;
  let restore: () => void;
  let renderer: WebGpuRenderer;

  beforeEach(async () => {
    gpu = new FakeGpu();
    const installed = gpu.install();
    restore = installed.restore;
    renderer = await WebGpuRenderer.create(installed.canvas);
    renderer.groundPaint.setMap(MAP);
  });

  afterEach(() => restore());

  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const render = (): void => renderer.render(identity, identity, new Float32Array([0, 20, 20]), 1);

  test('makes nothing for a map without paint, and lets go of what it made', () => {
    render();
    expect(gpu.live('Ground Paint')).toEqual([]);
    renderer.groundPaint.paint({ x: 0, z: 0, radius: 4, layer: 'road' });
    render();
    render();
    expect(gpu.live('Ground Paint Weights').length).toBe(1);
    expect(gpu.live('Ground Paint Colours').length).toBe(1);
    expect(gpu.live('Ground Paint Picture')).toEqual([]);
    renderer.destroy();
    expect(gpu.live('Ground Paint')).toEqual([]);
  });

  test('uploads only the texels a stroke changed', () => {
    renderer.groundPaint.fill('grass');
    render();
    const { queue } = renderer.getDevice();
    const sizes: unknown[] = [];
    queue.writeTexture = ((_to: unknown, _data: unknown, _layout: unknown, size: unknown) => void sizes.push(size)) as typeof queue.writeTexture;
    renderer.groundPaint.paint({ x: 0, z: 0, radius: 2, layer: 'road' });
    render();
    expect(sizes).toEqual([{ width: 4, height: 4 }, { width: 4, height: 4 }]);
  });
});
