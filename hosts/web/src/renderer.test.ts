// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
// @ts-ignore -- as is node:fs
import { readFileSync } from 'node:fs';
import { FakeGpu } from './fake_gpu';
import { loadMeshoptDecoder } from './gltf_compression';
import { RagdollManager } from './ragdoll';
import { type PbrMeshAsset, parseGlbPbrAsset } from './gltf_pbr';
import { buildBoulderMesh } from './meshes';
import { type RigPreset, generateRiggedPresetGlb } from './rigging';
import { type StaticPropBatch, type StaticPropInstance, WebGpuRenderer, withoutMeshedStructures } from './renderer';
import { UnitInterpolator } from './unit_interp';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const eye = new Float32Array([0, 20, 20]);
const NO_LINES = new Float32Array(0);

let gpu: FakeGpu;
let restore: () => void;
let canvas: HTMLCanvasElement;
let renderer: WebGpuRenderer;
let lost: string[];

beforeEach(async () => {
  gpu = new FakeGpu();
  ({ canvas, restore } = gpu.install());
  lost = [];
  renderer = await WebGpuRenderer.create(canvas, undefined, (message) => lost.push(message));
});

afterEach(() => restore());

function units(count: number, x = 0): Float32Array {
  const data = new Float32Array(count * RENDER_UNIT_STRIDE_FLOATS);
  for (let i = 0; i < count; i++) {
    data.set([x + i, 0, 0, 0, 2, 2, 3, 1, 1, 0, 0, 0, 1, 1, 1, (i + 1) << 8, 0, 0, 0, 0], i * RENDER_UNIT_STRIDE_FLOATS);
  }
  return data;
}

function rigged(preset: RigPreset): PbrMeshAsset {
  return parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb(preset)).buffer);
}

function props(count: number, meshId = 1): StaticPropInstance[] {
  return Array.from({ length: count }, (_, i) => ({ meshId, x: i, y: 0, z: 0 }));
}

let frame = 0;
function render(): void {
  renderer.render(identity, identity, eye, ++frame / 60);
}

test('only a unit with a skeleton and no turret bone can turn all of itself', async () => {
  await renderer.registerPbrAsset(16, rigged('humanoid'));
  await renderer.registerPbrAsset(17, rigged('tank'));
  expect(renderer.turnsWholeBody(16)).toBe(true);
  expect(renderer.turnsWholeBody(17)).toBe(false);
  // A code with no mesh of its own draws as mesh 0, which is one of the engine's unrigged ones.
  expect(renderer.turnsWholeBody(40)).toBe(false);
});

describe('buffers across sizes', () => {
  test('units draw at 1, 4 and past the first buffer', () => {
    for (const [version, count] of [1, 4, 700, 4, 1500].entries()) {
      renderer.uploadUnitsAndOverlays(units(count), count, NO_LINES, 0, undefined, undefined, null, version);
      render();
    }
  });

  test('order lines draw at any count, and upload only when a new tick arrives', () => {
    const { queue } = renderer.getDevice();
    const write = queue.writeBuffer.bind(queue) as (...args: unknown[]) => undefined;
    let uploads = 0;
    queue.writeBuffer = (buffer: GPUBuffer, ...rest: unknown[]) => {
      if (buffer.label === 'Order Line Buffer') uploads++;
      return write(buffer, ...rest);
    };
    for (const [version, count] of [1, 4, 5000, 4].entries()) {
      const lines = new Float32Array(count * 10);
      for (let drawn = 0; drawn < 3; drawn++) {
        renderer.uploadUnitsAndOverlays(units(4), 4, lines, count, undefined, undefined, null, version);
        render();
      }
      expect(uploads).toBe(version + 1);
    }
  });

  test('static props draw at 1, 4 and past the first buffer', () => {
    renderer.registerStaticPropMesh(1, buildBoulderMesh());
    for (const count of [1, 4, 200, 4]) {
      renderer.setStaticProps(props(count));
      render();
    }
  });

  test('a prop goes when its obstacle falls, and its rubble comes', () => {
    renderer.registerStaticPropMesh(1, buildBoulderMesh());
    renderer.registerStaticPropMesh(2, buildBoulderMesh());
    const house = { ...props(1)[0]!, meshId: 1, obstacle: 0 };
    const rubble = { ...house, meshId: 2, afterFall: true };
    const drawn = (): number[] => (renderer as unknown as { staticPropBatches: StaticPropBatch[] }).staticPropBatches.map((b) => b.meshId);
    renderer.uploadObstacles(new Float32Array([0, 0, 0, 4, 4, 4, 0, 0]));
    renderer.setStaticProps([house, rubble]);
    expect(drawn()).toEqual([1]);
    expect(renderer.obstacleProps(0)).toEqual([house]);
    renderer.uploadObstacles(new Float32Array(8));
    expect(drawn()).toEqual([2]);
    render();
  });

  test('a blast fells a breakable prop, draws its stump, and a reset stands it up', () => {
    renderer.registerStaticPropMesh(1, buildBoulderMesh());
    renderer.registerStaticPropMesh(2, buildBoulderMesh());
    const stump = { meshId: 2, x: 1, y: 0, z: 0 };
    renderer.setStaticProps([...props(3, 1), { meshId: 1, x: 1, y: 0, z: 0, breakable: { stump } }]);
    for (let i = 0; i < 300; i++) renderer.stepProps(1 / 60, i === 0 ? [{ x: 0, y: 0, z: 0, radius: 5 }] : [], () => 0);
    expect(renderer.getBrokenPropCounts()).toEqual({ broken: 1, falling: 0 });
    render();
    renderer.setStaticProps(props(1, 1));
    render();
    renderer.resetProps();
    expect(renderer.getBrokenPropCounts().broken).toBe(0);
    render();
  });

  test('wrecks draw at 1, 4 and past the first buffer', () => {
    for (const count of [1, 4, 200, 4]) {
      renderer.setWrecks(props(count, 0));
      render();
    }
  });

  test('a growing static prop buffer leaves the wreck buffer alone', () => {
    renderer.registerStaticPropMesh(1, buildBoulderMesh());
    renderer.setWrecks(props(4, 0));
    renderer.setStaticProps(props(1));
    renderer.setStaticProps(props(200));
    render();
    renderer.setWrecks(props(4, 0));
    render();
  });

  test('destroy releases the wreck and static prop buffers', () => {
    renderer.registerStaticPropMesh(1, buildBoulderMesh());
    renderer.setWrecks(props(4, 0));
    renderer.setStaticProps(props(4));
    renderer.destroy();
    expect(gpu.live('Instance Buffer')).toEqual([]);
  });
});

describe('MSAA', () => {
  const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
  const isOn = (): boolean => {
    renderer.resize();
    render();
    return renderer.getRenderResolution().msaa;
  };

  test('comes on once its pipelines are ready, only at full resolution on the high preset', async () => {
    renderer.setRenderScale(1);
    await settle();
    expect(isOn()).toBe(true);
    renderer.setRenderScale(1, false);
    expect(isOn()).toBe(false);
    renderer.setRenderScale(1);
    expect(isOn()).toBe(true);
    renderer.setRenderScale(0.9);
    expect(isOn()).toBe(false);
    renderer.setRenderScale(1);
    renderer.setGraphicsQuality('medium');
    expect(isOn()).toBe(false);
    renderer.setGraphicsQuality('high');
    expect(isOn()).toBe(true);
  });

  test('if its pipelines fail, the scene is drawn without it', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const device = renderer.getDevice();
    const create = device.createRenderPipelineAsync.bind(device);
    device.createRenderPipelineAsync = async (desc) => {
      if (desc.multisample?.count === 4) throw new Error('out of memory');
      return create(desc);
    };
    renderer = await WebGpuRenderer.create(canvas);
    renderer.resize();
    await settle();
    expect(isOn()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('screen-space reflections', () => {
  let copies: number;
  /** What the shader was last told to reflect: 0 nothing, else the preset's level. */
  let mode: number;

  beforeEach(() => {
    copies = 0;
    mode = -1;
    const device = renderer.getDevice();
    const { queue } = device;
    const write = queue.writeBuffer.bind(queue) as (...args: unknown[]) => undefined;
    queue.writeBuffer = (buffer: GPUBuffer, offset: number, data: BufferSource | SharedArrayBuffer) => {
      if (buffer.label === 'Reflection Uniforms') mode = (data as Float32Array)[2]!;
      return write(buffer, offset, data);
    };
    const encoder = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (desc) => {
      const made = encoder(desc);
      const pass = made.beginRenderPass.bind(made);
      made.beginRenderPass = (of) => {
        if (of.label === 'Reflection History') copies++;
        return pass(of);
      };
      return made;
    };
    // A basin under the theme's water
    renderer.setWaterEnabled(true, 1);
  });

  /** A camera at `x` that looks along -z. */
  function view(x = 0, turn = 0): void {
    const viewProj = Float32Array.from([1, 0, 0, Math.sin(turn), 0, 1, 0, 0, 0, 0, -1, -Math.cos(turn), 0, 0, 0, 10]);
    renderer.render(viewProj, identity, new Float32Array([x, 20, 20]), ++frame / 60);
  }

  test('the first frame shows the sky, the next the frame before it', () => {
    view();
    expect(mode).toBe(0);
    expect(copies).toBe(1);
    view();
    expect(mode).toBe(2);
    view(1, 0.05);
    expect(mode).toBe(2);
  });

  test('a camera that jumps or swings round starts over', () => {
    view();
    view(200);
    expect(mode).toBe(0);
    view(200);
    expect(mode).toBe(2);
    view(200, 2);
    expect(mode).toBe(0);
  });

  test('with nothing in view that reflects, nothing is kept', () => {
    renderer.setWaterEnabled(false);
    view();
    view();
    expect(mode).toBe(0);
    expect(copies).toBe(0);
  });

  test('a new size starts over, with textures of that size', () => {
    view();
    view();
    renderer.setRenderScale(0.5);
    view();
    expect(mode).toBe(0);
    const history = gpu.live('Reflection History') as unknown as { height: number }[];
    // Half of the scene's 100
    expect(history.map((t) => t.height)).toEqual([50]);
    view();
    expect(mode).toBe(2);
  });

  test('off keeps and copies nothing, and another preset starts over', () => {
    view();
    view();
    renderer.setGraphicsQuality('low');
    copies = 0;
    view();
    view();
    expect(mode).toBe(0);
    expect(copies).toBe(0);
    expect(gpu.live('Reflection History')).toEqual([]);
    renderer.setGraphicsQuality('medium');
    view();
    expect(mode).toBe(0);
    view();
    expect(mode).toBe(1);
    renderer.setGraphicsQuality('ultra');
    view();
    expect(mode).toBe(0);
    view();
    expect(mode).toBe(3);
  });

  test('destroy releases every texture and buffer of theirs', () => {
    view();
    renderer.destroy();
    expect(gpu.live('Reflection')).toEqual([]);
  });
});

describe('static prop PBR registration', () => {
  /** Every decode waits until the test lets it through. */
  let decodes: Array<() => void>;
  let realDecode: unknown;

  beforeEach(() => {
    decodes = [];
    realDecode = (globalThis as Record<string, unknown>).createImageBitmap;
    (globalThis as Record<string, unknown>).createImageBitmap = () =>
      new Promise((resolve) => decodes.push(() => resolve({ width: 1, height: 1, close: () => {} })));
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).createImageBitmap = realDecode;
  });

  function asset(): PbrMeshAsset {
    const mesh = buildBoulderMesh();
    return {
      vertices: mesh.vertices,
      indices: mesh.indices,
      material: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 1,
        emissiveFactor: [0, 0, 0],
        albedoImageBytes: new Uint8Array([1]),
      },
      animations: [],
      hasUvs: true,
      skins: [],
      nodeCount: 1,
    };
  }

  const liveMeshes = () => gpu.live('Static Prop PBR 7').length;
  const liveTextures = () => gpu.live('glTF PBR Texture').length;

  test('the old mesh stays drawn while its replacement loads', async () => {
    const first = renderer.registerStaticPropPbrAsset(7, asset());
    decodes.shift()!();
    await first;
    renderer.setStaticProps(props(1, 7));
    const second = renderer.registerStaticPropPbrAsset(7, asset());
    render();
    decodes.shift()!();
    await second;
    render();
    expect([liveMeshes(), liveTextures()]).toEqual([2, 1]);
  });

  test('of overlapping registrations the latest wins and the other is released', async () => {
    const first = renderer.registerStaticPropPbrAsset(7, asset());
    const second = renderer.registerStaticPropPbrAsset(7, asset());
    const [finishFirst, finishSecond] = decodes;
    finishSecond!();
    await second;
    finishFirst!();
    await first;
    renderer.setStaticProps(props(1, 7));
    render();
    // One vertex and one index buffer, one texture.
    expect([liveMeshes(), liveTextures()]).toEqual([2, 1]);
  });

  test('a registration still loading at destroy is released', async () => {
    const pending = renderer.registerStaticPropPbrAsset(7, asset());
    renderer.destroy();
    decodes.shift()!();
    await pending;
    expect([liveMeshes(), liveTextures()]).toEqual([0, 0]);
  });
});

describe('structure boxes', () => {
  // A terrain box, then structures of def 0 and def 1.
  const boxes = new Float32Array([
    0, 0, 0, 1, 1, 1, 0, 0,
    4, 0, 0, 1, 1, 1, 0, -1,
    8, 0, 0, 1, 1, 1, 0, -2,
  ]);
  const xs = (data: Float32Array) => Array.from({ length: data.length / 8 }, (_, i) => data[i * 8]);

  test('only structures with a mesh are dropped', () => {
    expect(xs(withoutMeshedStructures(boxes, (def) => def === 0))).toEqual([0, 8]);
    expect(withoutMeshedStructures(boxes, () => false)).toBe(boxes);
  });

  test('a structure draws its box until its def has a registered mesh', () => {
    const drawn = () => (renderer as unknown as { obstacleCount: number }).obstacleCount;
    renderer.uploadObstacles(boxes);
    expect(drawn()).toBe(3);
    renderer.setStructureMeshMap({ 1: { meshId: 9 } });
    expect(drawn()).toBe(3);
    renderer.registerStaticPropMesh(9, buildBoulderMesh());
    expect(drawn()).toBe(2);
    renderer.setStructureMeshMap({});
    expect(drawn()).toBe(3);
    render();
  });
});

describe('collapsed buildings', () => {
  const box = new Float32Array([4, 2, 0, 8, 4, 8, 0, -2]);
  const all = (source: number, pieces: number) => Array.from({ length: pieces }, (_, piece) => ({ meshId: source, piece, x: 0, y: 0, z: 0 }));

  test('a building breaks into pieces of the mesh it is drawn with, once per mesh', () => {
    const boxed = renderer.breakStructure(box)!;
    expect([boxed.source, boxed.y, boxed.pieces.length > 8]).toEqual([-1, 0, true]);
    renderer.registerStaticPropMesh(9, buildBoulderMesh());
    renderer.setStructureMeshMap({ 1: { meshId: 9, scale: [6, 6, 6] } });
    const meshed = renderer.breakStructure(box)!;
    expect([meshed.source, meshed.scale]).toEqual([9, [6, 6, 6]]);
    renderer.breakStructure(box);
    expect(gpu.live('Broken Mesh 9 VB').length).toBe(1);
    renderer.setDebris([...all(-1, boxed.pieces.length), ...all(9, meshed.pieces.length)]);
    const drawn = () => {
      render();
      return renderer.getFrameStats().drawCalls;
    };
    const many = drawn();
    renderer.setDebris([]);
    expect(many - drawn()).toBeGreaterThanOrEqual(boxed.pieces.length + meshed.pieces.length);
  });

  test('a building the game draws as its own prop breaks as it looked last, also once the prop is gone', () => {
    renderer.registerStaticPropMesh(9, buildBoulderMesh());
    const prop = { meshId: 9, x: 4, y: 1, z: 0.2, yaw: 0.7, sx: 5, sy: 4, sz: 5, primary: [1, 0, 0], accent: [0, 1, 0], emissiveBoost: 2 } as const;
    renderer.setStaticProps([{ ...prop, primary: [1, 0, 0], accent: [0, 1, 0] }]);
    renderer.setStructureMeshMap({ 1: { meshId: 9, scale: [6, 6, 6] } });
    renderer.setStaticProps([]);
    const { yaw, scale, primary, accent, emissiveBoost, y } = renderer.breakStructure(box)!;
    expect([yaw, y, emissiveBoost]).toEqual([0.7, 1, 2]);
    expect([scale, primary, accent]).toEqual([[5, 4, 5], [1, 0, 0], [0, 1, 0]]);
  });

  test('another mesh under the same id is broken anew, and nothing outlives the renderer', () => {
    renderer.registerStaticPropMesh(9, buildBoulderMesh());
    renderer.setStructureMeshMap({ 1: { meshId: 9 } });
    const { source, pieces } = renderer.breakStructure(box)!;
    renderer.setDebris(all(source, pieces.length));
    renderer.registerStaticPropMesh(9, buildBoulderMesh());
    expect(gpu.live('Broken Mesh').length).toBe(0);
    render();
    renderer.breakStructure(box);
    renderer.destroy();
    expect(gpu.live('Broken Mesh').length + gpu.live('Debris').length).toBe(0);
  });
});

describe('device loss', () => {
  test('is reported', async () => {
    gpu.loseDevice('driver reset');
    await Promise.resolve();
    expect(lost).toEqual(['driver reset']);
  });

  test('is not reported when the renderer destroys its own device', async () => {
    renderer.destroy();
    await Promise.resolve();
    expect([gpu.deviceDestroyed, lost]).toEqual([true, []]);
  });
});

describe('interpolated unit uploads', () => {
  test('a late tick does not repack the units', () => {
    const interp = new UnitInterpolator();
    const before = units(4);
    const after = units(4, 1);
    interp.ingest(before, 4, 20, 1, 0, 33);
    interp.ingest(after, 4, 20, 2, 33, 33);
    const draw = (now: number, version: number) => {
      const view = interp.packView(interp.alpha(now, false));
      renderer.uploadUnitsAndOverlays(after, 4, NO_LINES, 0, undefined, undefined, view, version);
      render();
    };
    draw(40, 1);
    draw(50, 1);
    expect(renderer.unitBufferUploads).toBe(1);
    // The next tick is late: alpha reaches 1 and stays there.
    draw(500, 1);
    draw(516, 1);
    expect(renderer.unitBufferUploads).toBe(1);
    draw(530, 2);
    expect(renderer.unitBufferUploads).toBe(2);
  });

  test('previous poses that appear for the same packet are uploaded', () => {
    const data = units(4);
    const interp = new UnitInterpolator();
    renderer.uploadUnitsAndOverlays(data, 4, NO_LINES, 0, undefined, undefined, null, 1);
    interp.ingest(units(4), 4, 20, 1, 0, 33);
    interp.ingest(data, 4, 20, 2, 33, 33);
    renderer.uploadUnitsAndOverlays(data, 4, NO_LINES, 0, undefined, undefined, interp.packView(0.5), 1);
    expect(renderer.unitBufferUploads).toBe(2);
  });
});

describe('lights, time of day and weather', () => {
  test('draw with more lights than there is room for, and with none', () => {
    const handles = Array.from({ length: 2000 }, (_, i) => renderer.addLight({ position: [i % 40, 1, i / 40], color: [1, 1, 1], intensity: 2, radius: 12 }));
    for (const quality of ['low', 'high'] as const) {
      renderer.setGraphicsQuality(quality);
      render();
    }
    for (const handle of handles) handle.remove();
    render();
  });

  test('lamps that stand still are uploaded once, not every frame', () => {
    const { queue } = renderer.getDevice();
    const write = queue.writeBuffer.bind(queue) as (...args: unknown[]) => undefined;
    let uploads = 0;
    queue.writeBuffer = (buffer: GPUBuffer, ...rest: unknown[]) => {
      if (buffer.label === 'Point Lights') uploads++;
      return write(buffer, ...rest);
    };
    const lamp = renderer.addLight({ position: [0, 2, 0], color: [1, 1, 1], intensity: 2, radius: 8 });
    for (let i = 0; i < 5; i++) {
      renderer.uploadVfx(new Float32Array(0), 0);
      render();
    }
    expect(uploads).toBe(1);
    lamp.set({ intensity: 3 });
    render();
    expect(uploads).toBe(2);
  });

  test('a creeping sun does not redraw the far shadows every frame', () => {
    const { queue } = renderer.getDevice();
    const write = queue.writeBuffer.bind(queue) as (...args: unknown[]) => undefined;
    let farRedraws = 0;
    queue.writeBuffer = (buffer: GPUBuffer, ...rest: unknown[]) => {
      if (buffer.label === 'Shadow Far Cascade Uniforms') farRedraws++;
      return write(buffer, ...rest);
    };
    for (let i = 0; i < 120; i++) {
      // A day of ten minutes, at 60 frames a second
      renderer.setTimeOfDay(9 + i / 1500);
      render();
    }
    // Two seconds at the 30 Hz of moving units, and a step of the sun or two
    expect(farRedraws).toBeGreaterThan(30);
    expect(farRedraws).toBeLessThan(66);
  });

  test('draw rain, snow and a flash', () => {
    renderer.setTimeOfDay(0);
    renderer.setWeather({ rain: 1, snow: 1, fog: 0.5, wind: [3, 1] }, 0.1);
    renderer.flash(1);
    for (let i = 0; i < 12; i++) render();
    expect(renderer.getWeather()).toMatchObject({ rain: 1, snow: 1 });
    renderer.setTimeOfDay(null);
  });
});

test('a dead soldier with a skeleton is drawn as a ragdoll, in the scene and in the shadows', async () => {
  await loadMeshoptDecoder();
  const file = readFileSync(new URL('../../../examples/showcase/page/public/assets/units/soldier_lod0.glb', import.meta.url));
  await renderer.registerPbrAsset(16, parseGlbPbrAsset(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer));
  const ragdolls = new RagdollManager((unit) => renderer.ragdollPose(unit));
  ragdolls.setLimits(4, 100);
  ragdolls.step(1 / 60, () => 0);
  const died = { meshId: 16, tag: 1, flags: 8, hpFrac: 1, recoil: 0, x: 0, y: 0, z: 0, yaw: 0, sx: 2, sy: 2, sz: 2, r: 1, g: 0, b: 0, ar: 1, ag: 1, ab: 1, leanX: 0, leanZ: 0 };
  expect(ragdolls.spawn(died, { x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, wx: 1, wy: 0, wz: 0 } as never, 10, 2)).toBe(true);
  // A mesh with no skeleton is turned down
  expect(ragdolls.spawn({ ...died, meshId: 1 }, {} as never, 10, 2)).toBe(false);
  renderer.setRagdolls(ragdolls);
  await Promise.resolve();
  const draws = spyOn(renderer as unknown as { drawWrecks(pass: unknown, isShadow: boolean): number }, 'drawWrecks');
  render();
  expect(draws.mock.results.every((r: { value: unknown }) => (r.value as number) > 0)).toBe(true);
  expect(draws.mock.results.length).toBeGreaterThan(1);
  ragdolls.clear();
  renderer.setRagdolls(ragdolls);
  draws.mockClear();
  render();
  expect(draws.mock.results.every((r: { value: unknown }) => r.value === 0)).toBe(true);
});

test('a change of preset gives the picture the buffers that preset needs, and no more', () => {
  const inside = renderer as unknown as { ssaoTexture: unknown; bloom: unknown; sunPass: { view: unknown } };
  const has = (): boolean[] => [inside.ssaoTexture, inside.bloom, inside.sunPass.view].map(Boolean);
  renderer.setGraphicsQuality('high');
  renderer.resize();
  render();
  expect(has()).toEqual([true, true, true]);
  // Straight to medium, which has bloom and occlusion but would be black under a sun pass nobody draws
  renderer.setGraphicsQuality('medium');
  renderer.resize();
  render();
  expect(has()).toEqual([true, true, false]);
  renderer.setGraphicsQuality('low');
  renderer.resize();
  render();
  expect(has()).toEqual([false, false, false]);
  renderer.setProfileOverrides({ low: { shaftSteps: 4 } });
  renderer.resize();
  render();
  expect(has()).toEqual([false, false, true]);
  expect(lost).toEqual([]);
});
