#!/usr/bin/env bun
// Renders the web host's real renderer headlessly on Dawn and fails on any WebGPU validation error.
// Covers every graphics preset, live switches between them, resizes, render scales, terrain edits, props,
// GPU culling of up to 10,000 units, whose counts it checks against a CPU reference, and the order in
// which the GPU draws particles. Also where ribbons lie, what the GPU spawns by itself, what hot air bends and
// how textured units are coloured, lit and lean, that their gloss does not sparkle, and that MSAA keeps thin parts whole.
// Also lights, the time of day and the weather, and at the end water, bridges and tunnels.
// Draws a compressed model (meshopt, KTX2) beside its original, and uploads KTX2 textures in every format.
//
// Dawn is not a project dependency (the binary is large and needs a GPU). To run:
//   ./scripts/build-wasm.sh && (cd hosts/web && bun install)
//   ./scripts/build-wasm.sh examples/crossing_fixture target/crossing.wasm
//   (cd tools && bun install)   # the mesh and texture encoders
//   mkdir -p /tmp/dawn && (cd /tmp/dawn && bun add webgpu)
//   BF_DAWN=/tmp/dawn/node_modules/webgpu bun scripts/webgpu-smoke.ts [captureDir]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const dawnPath = process.env.BF_DAWN;
if (!dawnPath) {
  console.error('Set BF_DAWN to an installed `webgpu` npm package (see the header of this script).');
  process.exit(2);
}
const captureDir = process.argv[2];
const web = resolve(import.meta.dir, '../hosts/web');

Bun.plugin({
  name: 'vite-raw',
  setup(build) {
    build.onResolve({ filter: /\.wgsl\?raw$/ }, (args) => ({
      path: resolve(args.importer, '..', args.path.replace(/\?raw$/, '')),
      namespace: 'raw',
    }));
    build.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({
      contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))}`,
      loader: 'js',
    }));
  },
});

const { create, globals } = await import(resolve(dawnPath, 'index.js'));
Object.assign(globalThis, globals);
Object.defineProperty(globalThis, 'navigator', { value: { gpu: create([]) }, configurable: true });
Object.assign(globalThis, { window: { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} } });

// Text is drawn on a 2D canvas, which Bun has none of. `bun add @napi-rs/canvas` next to `webgpu` gives
// real letters; without it every character is a box, which proves the same passes.
const napi = await import(resolve(dawnPath, '../@napi-rs/canvas/index.js')).catch(() => null);
const boxContext = {
  measureText: (text: string) => ({ width: 30 * text.length, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 28 * text.length, actualBoundingBoxAscent: 34, actualBoundingBoxDescent: 0 }),
  fillText() {},
  getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
};
Object.assign(globalThis, {
  OffscreenCanvas: class {
    constructor(width: number, height: number) {
      return napi ? napi.createCanvas(width, height) : ({ width, height, getContext: () => boxContext } as never);
    }
  },
});

const { WebGpuRenderer } = await import(join(web, 'src/renderer.ts'));
const { TacticalCamera } = await import(join(web, 'src/camera.ts'));
const { VisualParticleSystem } = await import(join(web, 'src/particles.ts'));
const { WasmSim, RENDER_UNIT_STRIDE_FLOATS } = await import(join(web, 'src/wasm.ts'));
const { parseGlbPbrAsset } = await import(join(web, 'src/gltf_pbr.ts'));
const { generateRiggedPresetGlb } = await import(join(web, 'src/rigging.ts'));
const { decodeLayers } = await import(join(web, 'src/layers.ts'));
const { DEFAULT_GROUND_LAYERS } = await import(join(web, 'src/ground_paint.ts'));
const { bridgeLevelAt, buildDeckScene, markTunnelUnits, pickBridge } = await import(join(web, 'src/decks.ts'));
const { RENDER_SCALE_MODES, DynamicScaleController } = await import(join(web, 'src/quality.ts'));

const size = { width: 1280, height: 720 };
let device: GPUDevice;
let target: GPUTexture | null = null;
const canvas = {
  width: 1,
  height: 1,
  addEventListener() {},
  removeEventListener() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, ...size }),
  getContext: () => ({
    configure: (config: { device: GPUDevice }) => { device = config.device; },
    getCurrentTexture: () => {
      if (target?.width !== canvas.width || target.height !== canvas.height) {
        target?.destroy();
        target = device.createTexture({
          size: { width: canvas.width, height: canvas.height },
          format: navigator.gpu.getPreferredCanvasFormat(),
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
      }
      return target;
    },
  }),
};

const errors: string[] = [];
const renderer = await WebGpuRenderer.create(canvas as unknown as HTMLCanvasElement, (msg: string) => errors.push(msg));

const wasm = readFileSync(join(web, 'public/bloodfront_sim.wasm'));
globalThis.fetch = (async () => new Response(wasm)) as unknown as typeof fetch;
const sim = await WasmSim.load('sim.wasm');
const stats = renderer.initTerrainChunks(sim, sim.readHeights());
const camera = new TacticalCamera(canvas as unknown as HTMLCanvasElement);
camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
const particles = new VisualParticleSystem();

let time = 0;
/** Units to draw instead of the simulation's. */
let crowd: Float32Array | null = null;
function renderFrames(count: number): void {
  for (let i = 0; i < count; i++) {
    const dt = 1 / 30;
    time += dt;
    sim.stepFast(1);
    sim.stepVfx(dt);
    if (i % 4 === 0) particles.spawnExplosionBurst(stats.centerX + i, stats.centerY, stats.centerZ);
    const { aspect } = renderer.resize();
    camera.update(dt, aspect);
    renderer.syncDirtyTerrainChunks(sim);
    renderer.uploadObstacles(sim.readObstacles());
    const units = crowd ? { data: crowd, count: crowd.length / RENDER_UNIT_STRIDE_FLOATS } : sim.readRenderUnits();
    renderer.uploadUnitsAndOverlays(units.data, units.count, new Float32Array(0), 0);
    const vfx = sim.readVfx();
    // One of every kind, so that each branch of `vfx_fs` runs even in a quiet battle
    const extra = [0, 1, 2, 3, 4, 5, 6].flatMap((kind) => {
      const x = stats.centerX - 18 + kind * 6;
      const isRibbon = kind === 0 || kind > 4;
      return [x, stats.centerY + 1, stats.centerZ, x, stats.centerY + (isRibbon ? 12 : 1), stats.centerZ + 2, 1, 0.6, 0.25, 0.8, isRibbon ? 0.4 : 2.5, kind];
    });
    renderer.uploadVfx(new Float32Array([...vfx.data.subarray(0, vfx.count * 12), ...extra]), vfx.count + 7);
    particles.reactToSimVfx(new Float32Array(0), 0, dt);
    renderer.uploadParticles(particles.takeGpuFrame());
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
  }
}

/** Only the particles that are there move on: no battle, no explosions. */
function renderFramesQuietly(count: number, dt = 1 / 30): void {
  for (let i = 0; i < count; i++) {
    renderer.uploadVfx(new Float32Array(0), 0);
    camera.update(dt, renderer.resize().aspect);
    particles.reactToSimVfx(new Float32Array(0), 0, dt);
    renderer.uploadParticles(particles.takeGpuFrame());
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
  }
}

async function readPixels(): Promise<{ width: number; height: number; rgb: Uint8Array }> {
  const { width, height } = target!;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture: target! }, { buffer, bytesPerRow }, { width, height });
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(buffer.getMappedRange());
  const isBgra = target!.format.startsWith('bgra');
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) rgb[(y * width + x) * 3 + c] = src[y * bytesPerRow + x * 4 + (isBgra ? 2 - c : c)]!;
    }
  }
  buffer.destroy();
  return { width, height, rgb };
}

function encodePng({ width, height, rgb }: { width: number; height: number; rgb: Uint8Array }): Buffer {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array(0)),
  ]);
}

let failed = false;
async function check(label: string): Promise<void> {
  await device.queue.onSubmittedWorkDone();
  const image = await readPixels();
  // Validation errors arrive as events, which need a turn of the event loop
  await new Promise((done) => setTimeout(done, 20));
  let sum = 0;
  let squares = 0;
  for (const v of image.rgb) {
    sum += v;
    squares += v * v;
  }
  const mean = sum / image.rgb.length;
  const deviation = Math.sqrt(squares / image.rgb.length - mean * mean);
  const ok = errors.length === 0 && deviation > 4;
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${renderer.getFrameStats().drawCalls} draws, mean ${mean.toFixed(1)}, deviation ${deviation.toFixed(1)}`);
  for (const message of errors.splice(0)) console.error(`     ${message}`);
  if (captureDir) writeFileSync(join(captureDir, `${label.replace(/\W+/g, '-')}.png`), encodePng(image));
}

for (const quality of ['high', 'medium', 'low', 'high', 'low', 'medium', 'high'] as const) {
  renderer.setGraphicsQuality(quality);
  renderFrames(12);
  await check(`preset ${quality}`);
}
Object.assign(size, { width: 801, height: 455 });
renderFrames(3);
await check('odd-sized viewport');

sim.addObstacle(stats.centerX + 12, stats.centerZ, 6, 4, 6);
renderer.setWaterEnabled(true, stats.minHeight + (stats.maxHeight - stats.minHeight) * 0.3);
renderer.initTerrainChunks(sim, sim.readHeights());
renderFrames(3);
await check('flooded terrain and a new obstacle');

renderer.setEnvironmentPropsEnabled(false);
renderFrames(2);
await check('props hidden');
renderer.setEnvironmentPropsEnabled(true);
renderer.uploadCustomProps(new Float32Array([stats.centerX, stats.centerY, stats.centerZ, 0, 3, 3, 3, 0.5]), new Float32Array(0));
renderFrames(2);
await check('custom props');

function assert(ok: boolean, label: string): void {
  failed ||= !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
}

{
  // A game's own marks: rings and lines on the overlay, domes and triangles that blend over the scene.
  const [x, y, z] = [stats.centerX, stats.centerY + 2, stats.centerZ];
  renderer.shapes.dome([x, y, z], 14, [0.2, 0.8, 1], 0.35);
  renderer.shapes.ring([x, y + 0.5, z], 20, [1, 0.85, 0.2], 1);
  renderer.shapes.triangle([x - 30, y + 1, z], [x - 18, y + 1, z + 12], [x - 18, y + 1, z - 12], [1, 0.2, 0.3], 0.6);
  renderer.shapes.line([x - 24, y + 1, z], [x + 24, y + 12, z], [0.4, 1, 0.4]);
  renderFrames(2);
  await check('a game\'s own shapes');
  renderer.shapes.clear();
}

{
  const { CollapseManager } = await import(join(web, 'src/collapse.ts'));
  const collapses = new CollapseManager(renderer);
  const [x, y, z] = [stats.centerX, stats.centerY, stats.centerZ];
  const box = new Float32Array([x, y + 3, z, 12, 6, 12, 0.4, -1]);
  const blast = new Float32Array([x, y, z, x, y, z, 1, 0.6, 0.3, 1, 1.4, 2]);
  collapses.noteStructures(box);
  collapses.noteStructures(new Float32Array(0));
  for (let i = 0; i < 40; i++) {
    renderer.setDebris(collapses.step(1 / 30, blast, 1, () => y, particles));
    renderFrames(1);
  }
  await check('a building collapsing');
  assert(collapses.count > 8, 'a destroyed building breaks into pieces');
  renderer.setDebris([]);
}

{
  // Painted ground: the default layers in every slot, drawn with and without the detail of the higher presets
  const before = await (async () => { renderFramesQuietly(2); await device.queue.onSubmittedWorkDone(); return (await readPixels()).rgb; })();
  const ground = renderer.groundPaint;
  ground.fill('grass');
  ground.layers.forEach((layer: { name: string }, i: number) => ground.paint({ x: stats.centerX - 28 + i * 8, z: stats.centerZ, radius: 9, layer: layer.name }));
  for (const quality of ['low', 'high'] as const) {
    renderer.setGraphicsQuality(quality);
    renderFrames(3);
    await check(`painted ground, ${quality}`);
  }
  renderFramesQuietly(2);
  await device.queue.onSubmittedWorkDone();
  const painted = (await readPixels()).rgb;
  assert(painted.reduce((n, v, i) => n + Number(Math.abs(v - before[i]!) > 8), 0) > painted.length * 0.1, 'paint shows on the terrain');
  ground.fill(null);
  renderFrames(2);
  await check('paint taken off again');
}

/** The height of the simulation's ground as it is now. */
function heightReader(): (x: number, z: number) => number {
  const heights = sim.readHeights().slice();
  const columns = Math.round(sim.worldWidth / sim.cellSize) + 1;
  return (x, z) => {
    const [gx, gz] = [(x - sim.originX) / sim.cellSize, (z - sim.originZ) / sim.cellSize];
    const [ix, iz] = [Math.floor(gx), Math.floor(gz)];
    const [fx, fz] = [gx - ix, gz - iz];
    const at = (dx: number, dz: number): number => heights[(iz + dz) * columns + ix + dx]!;
    return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fz) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fz;
  };
}

// ---------------------------------------------------------------------------------------------------
// Scorch marks and shockwave rings on uneven ground
// ---------------------------------------------------------------------------------------------------
{
  const [X, Z] = [stats.centerX - 24, stats.centerZ + 20];
  Object.assign(size, { width: 1280, height: 720 });
  renderer.setWaterEnabled(false, 0);
  sim.sculptTerrain(X, Z, 12, 9, 0);
  renderer.syncDirtyTerrainChunks(sim);
  const height = heightReader();
  camera.focusWorld(X, height(X, Z), Z, 30);
  for (let i = 0; i < 60; i++) camera.update(1 / 30, renderer.resize().aspect);
  const [towardsX, towardsZ] = [camera.eye[0]! - X, camera.eye[2]! - Z].map((v, _, all) => v / Math.hypot(...all)) as [number, number];
  for (const [name, x, z] of [['the side of a hill', X + 6, Z + 3], ['the top of a hill', X, Z], ['a slope facing the camera', X + towardsX * 4, Z + towardsZ * 4]] as const) {
    const radius = 6;
    // From steeply above, a slope facing the camera reaches furthest down the picture
    const steep = name === 'a slope facing the camera';
    (camera as unknown as { desired: { pitch: number } }).desired.pitch = steep ? 1.1 : 0.64;
    camera.focusWorld(x, height(x, z), z, 30);
    for (let i = 0; i < 60; i++) camera.update(1 / 30, renderer.resize().aspect);
    const draw = async (marks: number[]): Promise<Uint8Array> => {
      for (let i = 0; i < 4; i++) {
        renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
        renderer.uploadVfx(new Float32Array(marks), marks.length / 12);
        renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
      }
      return (await readPixels()).rgb;
    };
    const bare = await draw([]);
    const marked = await draw([x, height(x, z) + 0.06, z, 0, 0.7, 0, 9, 0, 9, 1, radius, 7]);
    await check(`scorch mark on ${name}`);
    const ring = await draw([x, height(x, z) + 0.06, z, x, height(x, z), z, 1, 1, 1, 1, radius, 3]);
    await check(`shockwave ring on ${name}`);
    const counts = { mark: [0, 0], ring: [0, 0] };
    const count = (what: [number, number], picture: Uint8Array, at: number): void => {
      what[0]++;
      if (Math.abs(picture[at]! - bare[at]!) + Math.abs(picture[at + 1]! - bare[at + 1]!) + Math.abs(picture[at + 2]! - bare[at + 2]!) > 30) what[1]++;
    };
    for (let py = 0; py < size.height; py += 3) {
      for (let px = 0; px < size.width; px += 3) {
        const { origin, dir } = camera.ndcToRay((px + 0.5) / size.width * 2 - 1, 1 - (py + 0.5) / size.height * 2);
        let t = 0;
        while (t < 200 && origin[1] + dir[1] * t > height(origin[0] + dir[0] * t, origin[2] + dir[2] * t)) t += 0.05;
        const away = Math.hypot(origin[0] + dir[0] * t - x, origin[2] + dir[2] * t - z) / radius;
        const level = Math.abs(origin[1] + dir[1] * t - height(x, z)) / radius;
        const at = (py * size.width + px) * 3;
        if (away <= 0.45) count(counts.mark as [number, number], marked, at);
        if (away > 0.88 && away < 0.97 && level < 0.52) count(counts.ring as [number, number], ring, at);
      }
    }
    for (const [what, [inside, painted]] of [['scorch mark', counts.mark], ['shockwave ring', counts.ring]] as const) {
      assert(inside! > 200 && painted! > inside! * 0.995, `${what} on ${name}: ${painted} of ${inside} sampled pixels painted`);
    }
  }
  renderer.setWaterEnabled(true, stats.minHeight + (stats.maxHeight - stats.minHeight) * 0.3);
  camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
}

// ---------------------------------------------------------------------------------------------------
// Render scale
// ---------------------------------------------------------------------------------------------------
for (const [width, height] of [[1280, 720], [801, 455], [1, 1]] as const) {
  Object.assign(size, { width, height });
  for (const quality of ['low', 'medium', 'high'] as const) {
    renderer.setGraphicsQuality(quality);
    for (const mode of [...RENDER_SCALE_MODES.slice(1), '100'] as const) {
      const controller = new DynamicScaleController(mode);
      const scale = controller.getScale();
      renderer.setRenderScale(scale, controller.getMsaa());
      renderFrames(2);
      const scene = renderer.getRenderResolution();
      const label = `${quality} at ${mode}% of ${width}x${height}: scene ${scene.width}x${scene.height}`;
      if (width > 1) await check(label);
      else await device.queue.onSubmittedWorkDone();
      const expected = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
      const sizesOk = canvas.width === width && canvas.height === height && scene.width === expected[0] && scene.height === expected[1];
      if (!sizesOk) assert(false, `${label}: wrong sizes`);
      if (scene.msaa !== (quality === 'high' && scale === 1)) assert(false, `${label}: MSAA is ${scene.msaa ? 'on' : 'off'}`);
    }
  }
}
Object.assign(size, { width: 1280, height: 720 });
renderFrames(1);

// ---------------------------------------------------------------------------------------------------
// GPU culling
// ---------------------------------------------------------------------------------------------------

/** A skinned three-material unit with authored LODs: LOD1 keeps two of the materials, LOD2 is static. */
async function registerMultiMaterialUnit(meshCode: number): Promise<void> {
  const base = parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('humanoid')).buffer);
  const withMaterials = (indexCount: number, materials: number): typeof base => {
    const share = Math.floor(indexCount / materials / 3) * 3;
    return {
      ...base,
      indices: base.indices.slice(0, share * materials),
      submeshes: Array.from({ length: materials }, (_, i) => ({
        firstIndex: i * share,
        indexCount: share,
        materialIndex: i,
        material: { ...base.material, baseColorFactor: [i === 0 ? 0.9 : 0.1, i === 1 ? 0.9 : 0.1, i === 2 ? 0.9 : 0.1, 1] },
      })),
    };
  };
  const total = base.indices.length;
  const lod2 = { ...withMaterials(total / 4, 1), skins: [], skinning: undefined };
  await renderer.registerPbrAsset(meshCode, withMaterials(total, 3), { lod1: withMaterials(total / 2, 2), lod2 });
}

/** `count` units of every mesh on a grid reaching well past the edges of the view. */
function makeCrowd(count: number, spacing: number, meshCodes: readonly number[]): Float32Array {
  const side = Math.ceil(Math.sqrt(count));
  const data = new Float32Array(count * RENDER_UNIT_STRIDE_FLOATS);
  for (let i = 0; i < count; i++) {
    const x = stats.centerX + ((i % side) - side / 2) * spacing;
    const z = stats.centerZ + (Math.floor(i / side) - side / 2) * spacing;
    data.set([
      x, stats.centerY, z, i * 0.7, 1.2, 1.4, 1.8, (i % 11) / 10, (i % 3) / 2, 0.6, 1 - (i % 5) / 4, meshCodes[i % meshCodes.length]!,
      0.9, 0.7, 0.2, (i % 256) & ~3, i * 0.3, (i % 7) / 6, i % 4, (i % 9) / 8,
    ], i * RENDER_UNIT_STRIDE_FLOATS);
  }
  data[15] = 1; // one selection ring
  return data;
}

async function readU32(source: GPUBuffer, bytes: number): Promise<Uint32Array> {
  const buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, buffer, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const out = new Uint32Array(buffer.getMappedRange().slice(0));
  buffer.destroy();
  return out;
}

/** Units in view by `mesh * 3 + LOD`, and how many are too close to a plane or LOD distance to call. */
function referenceCull(data: Float32Array): { buckets: Map<number, number>; visible: number; unsure: number } {
  const m = camera.viewProj as Float32Array;
  const row = (r: number): number[] => [0, 1, 2, 3].map((c) => m[c * 4 + r]!);
  const [x, y, z, w] = [row(0), row(1), row(2), row(3)] as [number[], number[], number[], number[]];
  const combine = (a: number[], sign: number): number[] => w.map((v, i) => v + sign * a[i]!);
  const planes = [combine(x, 1), combine(x, -1), combine(y, 1), combine(y, -1), z, combine(z, -1)].map((p) => {
    const length = Math.hypot(p[0]!, p[1]!, p[2]!);
    return p.map((v) => v / length);
  });
  const { lod0Dist, lod1Dist } = renderer.getLodDistances();
  const buckets = new Map<number, number>();
  let visible = 0;
  let unsure = 0;
  for (let at = 0; at < data.length; at += RENDER_UNIT_STRIDE_FLOATS) {
    const [ux, uy, uz, , sx, sy, sz] = data.subarray(at, at + 7) as unknown as number[];
    const radius = Math.max(sx!, sy!, sz!) * 1.45 + 2.5;
    const margin = Math.min(...planes.map((p) => p[0]! * ux! + p[1]! * (uy! + sy! * 0.5) + p[2]! * uz! + p[3]! + radius));
    const dist = Math.hypot(ux! - camera.eye[0]!, uy! - camera.eye[1]!, uz! - camera.eye[2]!);
    if (Math.min(Math.abs(margin), Math.abs(dist - lod0Dist), Math.abs(dist - lod1Dist)) < 0.01) unsure++;
    if (margin < 0) continue;
    visible++;
    const key = data[at + 11]! * 3 + (dist > lod1Dist ? 2 : dist > lod0Dist ? 1 : 0);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  return { buckets, visible, unsure };
}

/** Compares the counters and every indirect draw of the last frame with the CPU reference. */
async function checkCulling(label: string, data: Float32Array): Promise<void> {
  const inner = renderer as unknown as {
    indirectArgsBuffer: GPUBuffer;
    cullStatsBuffer: GPUBuffer;
    unitPlan: { drawCount: number; buckets: Record<'camera' | 'near' | 'far', Array<{ meshCode: number; tier: number; firstDraw: number; drawCount: number }>> };
  };
  // A burst of frames fills the readback ring, which then skips the last ones: draw one more on its own
  await new Promise((done) => setTimeout(done, 20));
  renderFrames(1);
  const total = data.length / RENDER_UNIT_STRIDE_FLOATS;
  const expected = referenceCull(data);
  const args = await readU32(inner.indirectArgsBuffer, inner.unitPlan.drawCount * 20);
  const [visible, culled] = await readU32(inner.cullStatsBuffer, 8);
  const instances = (b: { firstDraw: number; drawCount: number }): number[] =>
    Array.from({ length: b.drawCount }, (_, i) => args[(b.firstDraw + i) * 5 + 1]!);

  let wrong = 0;
  let drawn = 0;
  for (const bucket of inner.unitPlan.buckets.camera) {
    const counts = instances(bucket);
    drawn += counts[0]!;
    wrong += Math.abs(counts[0]! - (expected.buckets.get(bucket.meshCode * 3 + bucket.tier) ?? 0));
    if (new Set(counts).size !== 1) wrong += total; // materials of one LOD must draw the same units
  }
  const casters = (['near', 'far'] as const).map((v) => inner.unitPlan.buckets[v].reduce((n, b) => n + instances(b)[0]!, 0));
  // The HUD's counters arrive on their own a few frames later
  await new Promise((done) => setTimeout(done, 20));
  const hud = renderer.getFrameStats();
  assert(visible! + culled! === total && drawn === visible, `${label}: ${visible} visible + ${culled} culled = ${total}`);
  assert(wrong <= expected.unsure * 2, `${label}: LOD buckets match the CPU reference (off by ${wrong}, ${expected.unsure} borderline)`);
  assert(hud.visibleUnits === visible && hud.culledUnits === culled, `${label}: readback ring delivers the same counts`);
  assert(casters.every((n) => n > 0 && n <= total), `${label}: ${casters[0]} near and ${casters[1]} far shadow casters`);
}

await registerMultiMaterialUnit(20);
const meshCodes = [0, 1, 2, 3, 4, 20];
for (const quality of ['low', 'medium', 'high'] as const) {
  renderer.setGraphicsQuality(quality);
  for (const [count, spacing] of [[1000, 4], [10000, 2.4]] as const) {
    crowd = makeCrowd(count, spacing, meshCodes);
    renderFrames(3);
    await check(`${count} units, ${quality}`);
    await checkCulling(`${count} units, ${quality}`, crowd);
  }
}

// A close-up, where the skinned LOD0 with all three materials fills the view
crowd = makeCrowd(400, 3, [20]);
camera.focusWorld(stats.centerX, stats.centerY, stats.centerZ, 18);
renderFrames(40);
await check('multi-material close-up');
await checkCulling('multi-material close-up', crowd);

crowd = new Float32Array(0);
renderFrames(3);
await check('no units');
await new Promise((done) => setTimeout(done, 20));
const none = renderer.getFrameStats();
assert(none.visibleUnits === 0 && none.culledUnits === 0, 'no units: counters read zero');
crowd = makeCrowd(1, 1, [20]);
renderFrames(2);
await check('a single unit after none');

// ---------------------------------------------------------------------------------------------------
// Infantry aiming away from where they stopped: the body turns, which no turret bone does for them
// ---------------------------------------------------------------------------------------------------
{
  const { BodyAim } = await import(join(web, 'src/body_aim.ts'));
  await renderer.registerPbrAsset(21, parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('humanoid')).buffer));
  assert(renderer.turnsWholeBody(21), 'a humanoid can turn all of itself');
  // Three units in a row with their hulls one way (yaw 0) and their aim a quarter turn from it
  const squad = new Float32Array(3 * RENDER_UNIT_STRIDE_FLOATS);
  for (let i = 0; i < 3; i++) {
    squad.set([
      stats.centerX + (i - 1) * 8, stats.centerY + 3, stats.centerZ, 0, 6, 6, 6, 1, 0.3, 0.6, 1, 21,
      0.9, 0.7, 0.2, (i + 1) << 8, Math.PI / 2, 0, 0, 0,
    ], i * RENDER_UNIT_STRIDE_FLOATS);
  }
  camera.focusWorld(stats.centerX, stats.centerY + 6, stats.centerZ, 26);
  crowd = squad;
  renderFrames(40);
  await check('infantry as they stopped');
  const before = (await readPixels()).rgb;
  crowd = squad.slice();
  new BodyAim().apply(crowd, 3, RENDER_UNIT_STRIDE_FLOATS, 1, (mesh: number) => renderer.turnsWholeBody(mesh));
  renderFrames(2);
  await check('infantry facing their aim');
  const after = (await readPixels()).rgb;
  assert(after.some((v, i) => Math.abs(v - before[i]!) > 40), 'standing infantry turn towards their aim');
  crowd = null;
}

// ---------------------------------------------------------------------------------------------------
// Particle order
// ---------------------------------------------------------------------------------------------------
const { PARTICLE_BATCH_STARTS, PARTICLE_TEXTURE_SIZE } = await import(join(web, 'src/particle_gpu.ts'));
camera.focusWorld(stats.centerX, stats.centerY, stats.centerZ, 60);
renderFrames(40);
const fromEye = (at: ArrayLike<number>): number => Math.hypot(at[0]! - camera.eye[0]!, at[1]! - camera.eye[1]!, at[2]! - camera.eye[2]!);
for (const bursts of [0, 2, 40, 400]) {
  particles.clear();
  for (let i = 0; i < bursts; i++) {
    particles.spawnExplosionBurst(stats.centerX + Math.sin(i) * 60, stats.centerY, stats.centerZ + Math.cos(i * 1.7) * 60, 1, false);
  }
  renderFrames(1);
  const { order, draws, ring, ribbons } = (renderer as unknown as { particleGpu: Record<'order' | 'draws' | 'ring' | 'ribbons', GPUBuffer> }).particleGpu;
  const [drawn, , ...batches] = (await readU32(draws, draws.size)) as unknown as [number, number, ...number[]];
  // Each batch takes up where the one before ends: full but for the last one in use
  const shared = PARTICLE_BATCH_STARTS.every((start, k) =>
    batches[k * 4 + 1] === Math.max(0, Math.min(drawn, PARTICLE_BATCH_STARTS[k + 1] ?? Infinity) - start));
  const entries = await readU32(order, Math.max(1, drawn) * 8);
  const ribbonPoints = new Float32Array((await readU32(ribbons, ribbons.size)).buffer);
  const slots = new Float32Array((await readU32(ring, ring.size)).buffer);
  const distances = Array.from({ length: drawn }, (_, i) => {
    const entry = entries[i * 2 + 1]!;
    if (entry < 0x80000000) return fromEye(slots.subarray(entry * 16, entry * 16 + 3));
    // A piece of ribbon, by its middle
    const first = ((entry & 0x7fffffff) >> 5) * 128 + 8;
    const [a, b] = [entry & 31, ((entry & 31) + 1) % 30].map((n) => ribbonPoints.subarray(first + n * 4, first + n * 4 + 3));
    return fromEye(a!.map((v, k) => (v + b![k]!) / 2));
  });
  const nearToFar = distances.every((d, i) => i === 0 || d >= distances[i - 1]! - 1e-3);
  const unique = new Set(Array.from({ length: drawn }, (_, i) => entries[i * 2 + 1]!)).size === drawn;
  const alive = particles.getCounts().particles;
  assert(nearToFar && unique && shared && (bursts === 0 || drawn > 0), `${alive} particles: ${drawn} in view, each drawn once from near to far`);
}
await check('particles');

// Particles behind solid smoke are skipped: the picture must be as if they were not
{
  const gpu = (renderer as unknown as { particleGpu: { encodeLayer(encoder: GPUCommandEncoder, lent: { solid: GPURenderPipeline; depth: GPURenderPipeline }): number } }).particleGpu;
  camera.focusWorld(stats.centerX, stats.centerY, stats.centerZ, 22);
  renderFrames(40);
  particles.clear();
  // Hot air behind solid smoke is skipped too, which shows: it would bend the smoke in front of it
  const { explosion } = particles.getEffects();
  particles.setEffects({ explosion: explosion.filter((layer: { look: string }) => layer.look !== 'heat') });
  for (let i = 0; i < 300; i++) particles.spawnExplosionBurst(stats.centerX + Math.sin(i) * 12, stats.centerY, stats.centerZ + Math.cos(i * 1.7) * 12, 1, false);
  renderFrames(14);
  const again = async (): Promise<Uint8Array> => {
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };
  const skipping = await again();
  const encodeLayer = gpu.encodeLayer.bind(gpu);
  // Writes the scene's depth again in place of closing it where the smoke is solid
  gpu.encodeLayer = (encoder, lent) => encodeLayer(encoder, { ...lent, solid: lent.depth });
  const all = await again();
  gpu.encodeLayer = encodeLayer;
  let apart = 0;
  for (let i = 0; i < all.length; i++) apart += Math.abs(all[i]! - skipping[i]!);
  apart /= all.length;
  assert(apart > 0 && apart < 1, `skipping what solid smoke hides changes the picture by ${apart.toFixed(2)} of 255`);
  particles.setEffects({ explosion });
  particles.clear();
  await check('flashes without particles');
  camera.focusWorld(stats.centerX, stats.centerY, stats.centerZ, 60);
  renderFrames(40);
}

// Every look and way to collide, a game's own pictures, and where the terrain stops particles
const gpuParticles = (renderer as unknown as { particleGpu: { ring: GPUBuffer; registerTexture(name: string, picture: Uint8Array): void } }).particleGpu;
const picture = new Uint8Array(PARTICLE_TEXTURE_SIZE ** 2 * 4).fill(255);
for (const name of ['one', 'two', 'three']) gpuParticles.registerTexture(name, picture); // the third needs more room
particles.clear();
const common = { count: 60, spread: 20, size: [0.3, 0.3], life: [9, 9], gravity: 20, drag: 0.1 } as const;
const looks = ['streak', 'spark', 'glow', 'smoke', 'fire', 'debris', 'sprite', 'heat'] as const;
const collisions = ['bounce', 'slide', 'none'] as const;
particles.emit(looks.flatMap((look) => collisions.map((collide) => ({ ...common, look, collide, wind: 0, turbulence: 0 }))), stats.centerX, stats.maxHeight + 4, stats.centerZ);
particles.emit([
  { ...common, look: 'sprite', texture: 'three', lit: true, frames: { columns: 4, rows: 4, fps: 12 }, facing: 'ground' },
  { ...common, look: 'sprite', texture: 'one', blend: 'add', facing: 'flight', stretch: 0.1 },
  { ...common, look: 'sprite', texture: 'nobody registered this' },
  { ...common, look: 'smoke', collide: 'die', count: 500 },
], stats.centerX, stats.maxHeight + 4, stats.centerZ);
renderFrames(90);
await check('every particle look');
{
  const raw = await readU32(gpuParticles.ring, 64 * (looks.length * 180 + 680));
  const ring = new Float32Array(raw.buffer);
  const heights = sim.readHeights();
  const groundAt = (x: number, z: number): number => {
    const gx = (x - sim.originX) / sim.cellSize;
    const gz = (z - sim.originZ) / sim.cellSize;
    const at = (i: number, k: number): number => heights[Math.min(sim.gridDepth - 1, k) * sim.gridWidth + Math.min(sim.gridWidth - 1, i)]!;
    const [i, k] = [Math.floor(gx), Math.floor(gz)];
    const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
    return mix(mix(at(i, k), at(i + 1, k), gx - i), mix(at(i, k + 1), at(i + 1, k + 1), gx - i), gz - k);
  };
  let under = 0;
  let fell = 0;
  for (let i = 0; i < looks.length * 180; i++) {
    const [x, y, z] = ring.subarray(i * 16, i * 16 + 3) as unknown as [number, number, number];
    const isBelow = y < groundAt(x, z) - 0.05;
    if (Math.floor(i / 60) % 3 === 2) fell += Number(isBelow);
    else under += Number(isBelow);
  }
  const died = Array.from({ length: 500 }, (_, i) => ring[(looks.length * 180 + 180 + i) * 16 + 7]!).filter((life) => life === 0).length;
  assert(under === 0 && fell === looks.length * 60, `terrain stops particles that collide (${under} got through) and no others (${fell} fell)`);
  assert(died === 500, `particles that end on the ground did (${died} of 500)`);
}

// ---------------------------------------------------------------------------------------------------
// Ribbons, effects set off on the GPU, and hot air
// ---------------------------------------------------------------------------------------------------
{
  const gpu = (renderer as unknown as { particleGpu: Record<'order' | 'draws' | 'ring' | 'ribbons' | 'births', GPUBuffer> }).particleGpu;
  const plain = { size: [0.2, 0.2], gravity: 0, drag: 0, wind: 0, turbulence: 0 } as const;
  const [X, Y, Z] = [stats.centerX, stats.maxHeight + 3, stats.centerZ];
  const pieces = async (): Promise<number> => {
    const [drawn] = await readU32(gpu.draws, 4);
    const entries = await readU32(gpu.order, Math.max(1, drawn!) * 8);
    return Array.from({ length: drawn! }, (_, i) => entries[i * 2 + 1]!).filter((entry) => entry >= 0x80000000).length;
  };
  const wayAt = (t: number): readonly [number, number, number] => [X + Math.cos(t) * 8, Y + Math.sin(t * 2), Z + Math.sin(t) * 8];

  // A ribbon of a second behind an emitter on its rounds, longer than it stays
  particles.clear();
  camera.focusWorld(X, stats.centerY, Z, 50);
  renderFramesQuietly(40);
  const flyer = particles.play([{ ...plain, look: 'ribbon', count: 1, life: [1, 1], lit: true }], ...wayAt(0));
  for (let i = 1; i <= 75; i++) {
    flyer.moveTo(...wayAt(i / 30));
    renderFramesQuietly(1);
  }
  await check('a ribbon behind an emitter');
  const ribbon = new Float32Array((await readU32(gpu.ribbons, 512)).buffer);
  let off = 0;
  for (let n = 0; n < 30; n++) {
    const [x, y, z] = ribbon.subarray(8 + n * 4, 11 + n * 4) as unknown as [number, number, number];
    const nearest = Math.min(...Array.from({ length: 751 }, (_, k) => {
      const [wx, wy, wz] = wayAt(k / 300);
      return Math.hypot(x - wx, y - wy, z - wz);
    }));
    off = Math.max(off, nearest);
  }
  const whole = await pieces();
  // 28 cover its whole life; the one after that may be out of sight by then
  assert(off < 0.05 && whole >= 28 && whole <= 29, `a ribbon lies along the way its emitter took (within ${off.toFixed(3)} m, ${whole} pieces)`);
  flyer.stop();
  renderFramesQuietly(15);
  const fading = await pieces();
  renderFramesQuietly(20);
  assert(fading > 10 && fading < 20 && (await pieces()) === 0, `it fades when that stops: ${fading} pieces after half its life, then none`);

  // Each of 200 that fall leaves 3 on the ground. Each of 50 in the air becomes 2, and each of those 4.
  const bornBefore = (await readU32(gpu.births, 16))[1]!;
  particles.emit([
    { ...plain, look: 'debris', count: 200, spread: 10, life: [9, 9], gravity: 30, collide: 'die', onHit: [{ ...plain, look: 'smoke', count: 3, life: [5, 5] }] },
    {
      ...plain, look: 'spark', count: 50, height: [9, 9], life: [0.3, 0.3], trail: [{ ...plain, look: 'ribbon', count: 1, life: [0.5, 0.5] }],
      onEnd: [{
        ...plain, look: 'spark', count: 2, outward: [3, 3], life: [0.3, 0.3], trail: [{ ...plain, look: 'ribbon', count: 1, life: [0.5, 0.5], blend: 'add' }],
        onEnd: [{ ...plain, look: 'glow', count: 4, life: [5, 5] }],
      }],
    },
  ], X, Y, Z);
  renderFramesQuietly(60);
  await check('effects set off on the GPU');
  const born = (await readU32(gpu.births, 16))[1]! - bornBefore;
  const slots = new Float32Array((await readU32(gpu.ring, gpu.ring.size)).buffer).subarray((131072 + 256) * 16);
  const alive = Array.from({ length: slots.length / 16 }, (_, i) => slots.subarray(i * 16, i * 16 + 16)).filter((p) => p[7]! > 0);
  const onGround = alive.filter((p) => p[13] === 8 && p[1]! < stats.maxHeight + 0.5).length;
  const inAir = alive.filter((p) => p[13] === 2 && p[1]! > stats.maxHeight + 9).length;
  assert(born === 200 * 3 + 50 * 2 + 50 * 2 * 4 && onGround === 600 && inAir === 400, `the GPU spawned ${born} particles: ${onGround} where others hit the ground, ${inAir} where others ended`);

  // Hot air bends the picture where it is, and nowhere else
  particles.clear();
  camera.focusWorld(X, stats.centerY, Z, 30);
  renderFramesQuietly(40);
  const picture = async (): Promise<Uint8Array> => {
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };
  const still = await picture();
  particles.emit([{ ...plain, look: 'heat', count: 4, size: [3, 3], life: [9, 9], opacityCurve: [[0, 1]] }], X, stats.centerY + 7, Z);
  renderFramesQuietly(1, 0);
  const bent = await picture();
  let inside = 0;
  let outside = 0;
  for (let i = 0; i < still.length; i++) {
    const x = (i / 3 | 0) % size.width;
    const isFar = Math.min(x, size.width - x) < 200;
    if (isFar) outside = Math.max(outside, Math.abs(still[i]! - bent[i]!));
    else inside = Math.max(inside, Math.abs(still[i]! - bent[i]!));
  }
  await check('hot air');
  assert(inside > 20 && outside === 0, `hot air moves the picture behind it (by up to ${inside} of 255) and nothing else (${outside})`);
  renderer.setGraphicsQuality('low');
  renderFramesQuietly(2);
  await check('hot air on the low preset');
  renderer.setGraphicsQuality('high');
  particles.clear();
}

// ---------------------------------------------------------------------------------------------------
// Textured units: their own colours on every part, and normal maps that lean the right way
// ---------------------------------------------------------------------------------------------------
{
  type Rgb = readonly [number, number, number];
  // Dawn has no image decoder, so the "image files" here are raw RGBA pixels of a square
  Object.assign(globalThis, {
    createImageBitmap: async (file: Blob) => {
      const pixels = new Uint8Array(await file.arrayBuffer());
      const side = Math.sqrt(pixels.length / 4);
      return { width: side, height: side, pixels, close() {} };
    },
  });
  device.queue.copyExternalImageToTexture = ({ source }, { texture }) => {
    const { pixels, width } = source as unknown as { pixels: Uint8Array<ArrayBuffer>; width: number };
    device.queue.writeTexture({ texture }, pixels, { bytesPerRow: width * 4 }, { width, height: width });
  };
  const image = (rgb: Rgb, alpha = 255): Uint8Array => Uint8Array.from({ length: 16 }, (_, i) => (i % 4 === 3 ? alpha : rgb[i % 4]!));
  const normalImage = (n: Rgb): Uint8Array => image([n[0] * 127.5 + 127.5, n[1] * 127.5 + 127.5, n[2] * 127.5 + 127.5]);

  /** A level plate whose `u` runs along +x (or -x when `mirrored`) and `v` along +z. */
  interface Plate { part?: number; normal?: Rgb; mirrored?: boolean; albedo?: Rgb; normalMap?: Rgb; flatColor?: Rgb; alpha?: number; teamColor?: true | 'alpha' }
  const plateAsset = ({ part = 0, normal = [0, 1, 0], mirrored = false, albedo, normalMap, flatColor, alpha, teamColor }: Plate) => ({
    vertices: new Float32Array([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].flatMap(([x, z]) =>
      [x!, 0.25, z!, ...normal, mirrored ? 0.5 - x! : 0.5 + x!, 0.5 + z!, part])),
    indices: new Uint32Array([2, 1, 0, 3, 2, 0]),
    material: {
      baseColorFactor: [...(flatColor ?? [1, 1, 1]), 1], metallicFactor: 0, roughnessFactor: 0.6, emissiveFactor: [0, 0, 0],
      albedoImageBytes: albedo && image(albedo, alpha),
      teamColor,
      normalImageBytes: normalMap && normalImage(normalMap),
    },
    animations: [], hasUvs: true, skins: [], nodeCount: 1,
  });
  const RED: Rgb = [0.9, 0.1, 0.1];
  const BLUE: Rgb = [0.1, 0.2, 0.9];
  const at = [stats.centerX, stats.centerY + 12, stats.centerZ] as const;
  renderer.setGraphicsQuality('high');
  renderFramesQuietly(1);
  camera.focusWorld(...at, 24);
  for (let i = 0; i < 60; i++) camera.update(1 / 30, renderer.resize().aspect);

  /** The colour in the middle of the picture with one plate there, as a unit or as a static prop. */
  const colorOf = async (plate: Plate, team: Rgb, { asProp = false, firing = false } = {}): Promise<number[]> => {
    if (asProp) await renderer.registerStaticPropPbrAsset(30, plateAsset(plate) as never);
    else await renderer.registerPbrAsset(30, plateAsset(plate) as never);
    renderer.setStaticProps(asProp ? [{ meshId: 30, x: at[0], y: at[1], z: at[2], sx: 12, sy: 12, sz: 12, primary: [...team], accent: [0.9, 0.7, 0.2] }] : []);
    const unit = new Float32Array([...at, 0, 12, 12, 12, 1, ...team, 30, 0.9, 0.7, 0.2, firing ? 16 : 0, 0, 0, 0, 0]);
    renderer.uploadUnitsAndOverlays(unit, asProp ? 0 : 1, new Float32Array(0), 0);
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    await device.queue.onSubmittedWorkDone();
    const { width, height, rgb } = await readPixels();
    const sum = [0, 0, 0];
    for (let y = height / 2 - 10; y < height / 2 + 10; y++) {
      for (let x = width / 2 - 10; x < width / 2 + 10; x++) for (let c = 0; c < 3; c++) sum[c]! += rgb[(y * width + x) * 3 + c]!;
    }
    return sum.map((v) => v / 400);
  };
  const apart = (a: number[], b: number[]): number => Math.max(...a.map((v, c) => Math.abs(v - b[c]!)));

  for (const asProp of [false, true]) {
    const kind = asProp ? 'prop' : 'unit';
    for (const albedo of [[252, 252, 250], [120, 140, 90]] as const) {
      const plain = await colorOf({ albedo }, RED, { asProp });
      let worst = apart(plain, await colorOf({ albedo }, BLUE, { asProp }));
      for (const part of [1, 1.25, 2, 3]) worst = Math.max(worst, apart(plain, await colorOf({ albedo, part }, BLUE, { asProp, firing: true })));
      assert(worst < 1, `a textured ${kind} of colour ${albedo} looks the same on every team and part (off by ${worst.toFixed(1)}, at ${plain.map(Math.round)})`);
    }
    // Marked parts take the team's colour in the texture's brightness, the rest stays as it was painted
    const grey: Rgb = [200, 200, 200];
    const team = async (plate: Plate, color: Rgb) => colorOf({ albedo: grey, ...plate }, color, { asProp });
    const painted = await team({}, RED);
    for (const teamColor of [true, 'alpha'] as const) {
      const [red, blue] = [await team({ teamColor }, RED), await team({ teamColor }, BLUE)];
      assert(red[0]! > red[2]! + 40 && blue[2]! > blue[0]! + 40, `a ${kind} marked ${teamColor} takes its team's colour (red ${red.map(Math.round)}, blue ${blue.map(Math.round)})`);
      const dark = await team({ teamColor, albedo: [90, 90, 90] }, RED);
      assert(dark[0]! < red[0]! - 20, `and keeps the texture's shading (${dark.map(Math.round)} where it is darker)`);
    }
    for (const plate of [{ teamColor: 'alpha', alpha: 0 }, { alpha: 0 }] as const) {
      const off = Math.max(apart(painted, await team(plate, RED)), apart(painted, await team(plate, BLUE)));
      assert(off < 1, `${'teamColor' in plate ? 'where the mask is empty' : 'without the mark'} the alpha of a textured ${kind} changes nothing (off by ${off.toFixed(1)})`);
    }
    for (const part of [0, 1, 2]) {
      const change = apart(await colorOf({ part }, RED, { asProp }), await colorOf({ part }, BLUE, { asProp }));
      assert(change > 10, `part ${part} of an untextured ${kind} takes its team's colour (${change.toFixed(0)} apart)`);
    }
    // A normal map has to light a level plate as real geometry leaning that way is lit
    for (const mirrored of [false, true]) {
      for (const lean of [[0.5, 0, 0.866], [-0.5, 0, 0.866], [0, 0.5, 0.866], [0, -0.5, 0.866]] as const) {
        const towards = (sign: number): Rgb => [(mirrored ? -1 : 1) * sign * lean[0], lean[2], -sign * lean[1]];
        const albedo: Rgb = [120, 120, 120];
        const mapped = await colorOf({ albedo, mirrored, normalMap: lean }, RED, { asProp });
        const right = apart(mapped, await colorOf({ albedo, mirrored, normal: towards(1) }, RED, { asProp }));
        const wrong = apart(mapped, await colorOf({ albedo, mirrored, normal: towards(-1) }, RED, { asProp }));
        assert(right < 3 && wrong > right * 2, `a normal map leaning ${lean} on a ${mirrored ? 'mirrored ' : ''}${kind} is lit like geometry (off by ${right.toFixed(1)}, the other way ${wrong.toFixed(1)})`);
      }
    }
  }
  renderer.setStaticProps([]);
  // Far enough away that several engraved normals share a pixel: gloss must not sparkle as the unit moves
  const engraved = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    const tilt = [Math.sin(i * 12.9898) * 0.5, Math.sin(i * 78.233) * 0.5] as const;
    engraved.set([...tilt, Math.sqrt(1 - tilt[0] ** 2 - tilt[1] ** 2)].map((v) => v * 127.5 + 127.5), i * 4);
  }
  const plain = plateAsset({ albedo: [244, 196, 92] });
  const gold = { ...plain, material: { ...plain.material, normalImageBytes: engraved, metallicFactor: 0.92, roughnessFactor: 0.2 } };
  await renderer.registerPbrAsset(30, gold as never);
  const middle = async (shift: number): Promise<number[]> => {
    const unit = new Float32Array([at[0] + shift, at[1], at[2], 0, 2, 2, 2, 1, ...RED, 30, 0.9, 0.7, 0.2, 0, 0, 0, 0, 0]);
    renderer.uploadUnitsAndOverlays(unit, 1, new Float32Array(0), 0);
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    await device.queue.onSubmittedWorkDone();
    const { width, height, rgb } = await readPixels();
    return Array.from({ length: 400 }, (_, i) => rgb[((height / 2 - 20 + Math.floor(i / 20)) * width + width / 2 - 10 + (i % 20)) * 3 + 1]!);
  };
  // Mip levels alone would also keep still, but turn the gold dull: its normals average out to flat
  const before = await middle(0);
  const after = await middle(0.01);
  const sparkle = before.reduce((sum, v, i) => sum + Math.abs(v - after[i]!), 0) / before.length;
  const brightness = before.reduce((sum, v) => sum + v, 0) / before.length;
  assert(sparkle < 4 && brightness > 100, `engraved gold far away keeps still as it moves (${sparkle.toFixed(1)} of 255, brightness ${brightness.toFixed(0)})`);
  await check('textured units');

  // A pixel that is not a number becomes a black square in the bloom. Here every pixel faces
  // the camera as exactly as rounding allows. Part 1 is the one that does not bob with the engine
  const scan = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: `
    @group(0) @binding(0) var scene: texture_2d<f32>;
    @group(0) @binding(1) var<storage, read_write> broken: atomic<u32>;
    @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) at: vec3<u32>) {
      if (any(at.xy >= textureDimensions(scene))) { return; }
      let bits = bitcast<vec4<u32>>(textureLoad(scene, at.xy, 0)) & vec4<u32>(0x7f800000u);
      if (any(bits == vec4<u32>(0x7f800000u))) { atomicAdd(&broken, 1u); }
    }` }) } });
  const broken = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const facing = { vertices: [] as number[], indices: [] as number[] };
  const cells = 32;
  for (let i = 0; i <= cells; i++) {
    for (let j = 0; j <= cells; j++) {
      const [x, z] = [j / cells - 0.5, i / cells - 0.5];
      const toEye = [camera.eye[0]! - at[0] - x * 12, camera.eye[1]! - at[1], camera.eye[2]! - at[2] - z * 12] as const;
      const length = Math.hypot(...toEye);
      facing.vertices.push(x, 0, z, ...toEye.map((v) => v / length), 0, 0, 1);
      const k = i * (cells + 1) + j;
      if (i < cells && j < cells) facing.indices.push(k + cells + 1, k + 1, k, k + cells + 1, k + cells + 2, k + 1);
    }
  }
  renderer.registerUnitMesh(30, { vertices: new Float32Array(facing.vertices), indices: new Uint32Array(facing.indices) });
  for (let i = 0; i < 20; i++) {
    const unit = new Float32Array([at[0] + i * 1e-4, at[1], at[2], 0, 12, 12, 12, 1, ...RED, 30, 0.9, 0.7, 0.2, 0, 0, 0, 0, 0]);
    renderer.uploadUnitsAndOverlays(unit, 1, new Float32Array(0), 0);
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    const scene = (renderer as unknown as { hdrTexture: GPUTexture }).hdrTexture;
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(scan);
    pass.setBindGroup(0, device.createBindGroup({ layout: scan.getBindGroupLayout(0), entries: [{ binding: 0, resource: scene.createView() }, { binding: 1, resource: { buffer: broken } }] }));
    pass.dispatchWorkgroups(Math.ceil(scene.width / 8), Math.ceil(scene.height / 8));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  const [brokenPixels] = await readU32(broken, 4);
  assert(brokenPixels === 0, `a unit facing the camera has no broken pixels in 20 frames (${brokenPixels})`);
  await check('a unit facing the camera');

  // A leaning pole half a pixel wide falls between the middles of many pixels. MSAA must leave hardly any gaps there
  const [half, tall] = [0.0065, 3];
  const pole = { vertices: new Float32Array([[-half, 0], [half, 0], [half + 0.4, tall], [-half + 0.4, tall]].flatMap(([x, y]) => [x!, y!, 0, 0, 0, 1, 0, 0, 0])), indices: new Uint32Array([0, 1, 2, 0, 2, 3, 2, 1, 0, 3, 2, 0]) };
  renderer.registerStaticPropMesh(31, pole);
  renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
  const gapsWith = async (msaa: boolean): Promise<number> => {
    renderer.setRenderScale(1, msaa);
    const shots = [];
    for (const shown of [false, true]) {
      renderer.setStaticProps(shown ? [{ meshId: 31, x: at[0], y: at[1], z: at[2], sx: 1, sy: 1, sz: 1, yaw: Math.atan2(camera.eye[0]! - at[0], camera.eye[2]! - at[2]), primary: [1, 1, 1], accent: [1, 1, 1] }] : []);
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
      await device.queue.onSubmittedWorkDone();
      shots.push(await readPixels());
    }
    const [without, withPole] = shots as [Awaited<ReturnType<typeof readPixels>>, Awaited<ReturnType<typeof readPixels>>];
    const { width, height } = without;
    let gaps = 0;
    for (let y = height / 2 - 60; y < height / 2 - 20; y++) {
      let most = 0;
      for (let i = (y * width + width / 2 - 60) * 3; i < (y * width + width / 2 + 60) * 3; i++) most = Math.max(most, Math.abs(withPole.rgb[i]! - without.rgb[i]!));
      if (most < 12) gaps++;
    }
    return gaps / 40;
  };
  const [jagged, smooth] = [await gapsWith(false), await gapsWith(true)];
  assert(smooth < 0.15 && jagged > 0.3, `MSAA draws a pole half a pixel wide almost without gaps (${(smooth * 100).toFixed(0)}% of its height missing, ${(jagged * 100).toFixed(0)}% without MSAA)`);
  renderer.setStaticProps([]);
  await check('thin parts');

  // Models with a skeleton: the same shape at every distance, and a turret that aims by itself
  // -------------------------------------------------------------------------------------------------
  renderer.setRenderScale(1, false);
  interface Pose { yaw?: number; turret?: number; recoil?: number; flags?: number; lod?: 0 | 2; size?: readonly [number, number, number]; lean?: readonly [number, number]; mesh?: number }
  interface Outline { left: number; right: number; top: number; bottom: number; barrelX: number; barrelY: number; topX: number }
  /** The box around what a unit of mesh 32 changes in the picture and the middle of its yellow barrel, in pixels. */
  const outlineOf = async ({ yaw = 0, turret = 0, recoil = 0, flags = 0, lod = 0, size = [8, 8, 8], lean = [0, 0], mesh = 32 }: Pose): Promise<Outline> => {
    const units = new Float32Array([...at, yaw, ...size, 1, ...RED, mesh, 0.9, 0.7, 0.2, flags, turret, recoil, 0, 0, ...lean]);
    renderer.getLodDistances = () => (lod === 0 ? { lod0Dist: 1000, lod1Dist: 2000 } : { lod0Dist: 1, lod1Dist: 2 });
    const shots = [];
    for (const count of [0, 1]) {
      renderer.uploadUnitsAndOverlays(units, count, new Float32Array(0), 0);
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, 0);
      await device.queue.onSubmittedWorkDone();
      shots.push(await readPixels());
    }
    const [{ width, height, rgb: empty }, { rgb }] = shots as [Awaited<ReturnType<typeof readPixels>>, Awaited<ReturnType<typeof readPixels>>];
    const box = { left: width, right: 0, top: height, bottom: 0, barrelX: 0, barrelY: 0, topX: 0 };
    let barrel = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        if ([0, 1, 2].every((c) => Math.abs(rgb[i + c]! - empty[i + c]!) < 24)) continue;
        if (box.top > y) box.topX = x; // the left end of its highest row
        box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
        if (rgb[i]! < 130 || rgb[i + 1]! < 110 || rgb[i + 2]! > rgb[i + 1]! - 40) continue;
        box.barrelX += x; box.barrelY += y; barrel++;
      }
    }
    box.barrelX /= barrel; box.barrelY /= barrel;
    return box;
  };
  const say = ({ left, right, top, bottom }: Outline): string => `${right - left}x${bottom - top}`;
  const barrelApart = (a: Outline, b: Outline): number => Math.hypot(a.barrelX - b.barrelX, a.barrelY - b.barrelY);
  const glb = (preset: 'mech' | 'tank') => parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb(preset)).buffer);
  const mech = glb('mech');
  mech.animations = [];
  const narrow = [5, 8, 4] as const;
  for (const [label, lods] of [['its own far model', { lod2: glb('mech') }], ['the stand-in box', {}]] as const) {
    await renderer.registerPbrAsset(32, mech, lods);
    const [near, far] = [await outlineOf({ size: narrow }), await outlineOf({ size: narrow, lod: 2 })];
    const [wide, high] = [(far.right - far.left) / (near.right - near.left), (far.bottom - far.top) / (near.bottom - near.top)];
    assert(Math.abs(wide - 1) < 0.15 && Math.abs(high - 1) < 0.15, `a skinned unit with ${label} keeps its shape far away (${say(near)} near, ${say(far)} far)`);
  }

  // Leaning to the right of the picture: the top goes where the projection of a tipped pole puts it
  const project = (x: number, y: number, z: number): [number, number] => {
    const m = camera.viewProj;
    const clip = [0, 1, 3].map((r) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!);
    return [(clip[0]! / clip[2]! * 0.5 + 0.5) * size.width, (0.5 - clip[1]! / clip[2]! * 0.5) * size.height];
  };
  const [ex, ez] = [camera.eye[0]! - at[0], camera.eye[2]! - at[2]].map((v, _, all) => v / Math.hypot(...all)) as [number, number];
  renderer.registerUnitMesh(33, { vertices: new Float32Array([[-0.02, 0], [0.02, 0], [0.02, 1], [-0.02, 1]].flatMap(([x, y]) => [x!, y!, 0, 0, 0, 1, 0, 0, 1])), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
  // A bar that is all turret, on a unit three times as long as wide: aimed sideways it keeps its length
  {
    const bar = [[-0.1, -0.5], [-0.1, 0.5], [0.1, 0.5], [0.1, -0.5]].flatMap(([x, z]) => [x!, 0.5, z!, 0, 1, 0, 0, 1, 2]);
    renderer.registerUnitMesh(34, { vertices: new Float32Array(bar), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) });
    const long = { mesh: 34, size: [3, 3, 9] } as const;
    const [aimed, turnedWhole] = [await outlineOf({ ...long, turret: Math.PI / 2 }), await outlineOf({ ...long, yaw: Math.PI / 2, turret: Math.PI / 2 })];
    const off = Math.max(...(['left', 'right', 'top', 'bottom'] as const).map((k) => Math.abs(aimed[k] - turnedWhole[k])));
    assert(off < 4, `a turret on a long hull is not squashed when it aims sideways (${say(aimed)}, ${say(turnedWhole)} with the whole unit turned)`);
  }
  const thinMech = (): ReturnType<typeof glb> => {
    const thin = glb('mech');
    thin.animations = [];
    for (const list of [thin.vertices, thin.rawBindVertices!]) {
      for (let v = 0; v < list.length; v += 9) { list[v]! *= 0.03; list[v + 2]! *= 0.03; }
    }
    return thin;
  };
  await renderer.registerPbrAsset(32, thinMech(), { lod2: thinMech() });
  for (const [label, pose] of [['a rigid unit', { mesh: 33, yaw: Math.atan2(ex, ez) }], ['a skinned unit', { mesh: 32 }], ['its far model', { mesh: 32, lod: 2 }]] as const) {
    const [straight, leaning] = [await outlineOf(pose), await outlineOf({ ...pose, lean: [0.4 * ez, -0.4 * ex] })];
    const wantX = project(at[0] + 3.2 * ez, at[1] + 8 * Math.sqrt(0.84), at[2] - 3.2 * ex)[0] - project(at[0], at[1] + 8, at[2])[0];
    const movedX = leaning.topX - straight.topX;
    assert(Math.abs(movedX - wantX) < wantX * 0.25 && leaning.top > straight.top, `${label} leans with the slope (its top moves ${movedX} pixels, a pole's ${wantX.toFixed(0)})`);
  }

  // The walk clip lifts the hull, so the picture tells which clip plays; the others hold still
  const tank = glb('tank');
  const hull = tank.skins[0]!.joints[1]!;
  const rest = Array.from(tank.hierarchy!.restTranslations.subarray(hull * 3, hull * 3 + 3));
  const hold = (name: string, lift: number) => ({ name, duration: 1, tracks: [{ nodeIndex: hull, path: 'translation' as const, times: new Float32Array([0]), values: new Float32Array([rest[0]!, rest[1]! + lift, rest[2]!]) }] });
  tank.animations = [hold('idle', 0), hold('walk', 1), hold('fire', -0.3)];
  await renderer.registerPbrAsset(32, tank, { lod2: glb('tank') });
  const [ahead, aside] = [await outlineOf({}), await outlineOf({ turret: Math.PI / 2 })];
  const turned = await outlineOf({ yaw: Math.PI / 2, turret: Math.PI / 2 });
  const swing = barrelApart(ahead, aside);
  assert(swing > 60 && barrelApart(aside, turned) < 8, `a turret bone turns to the aim (the barrel moves ${swing.toFixed(0)} pixels, and is ${barrelApart(aside, turned).toFixed(0)} from where it is with the whole unit turned)`);
  const farAside = await outlineOf({ turret: Math.PI / 2, lod: 2 });
  assert(barrelApart(farAside, aside) < 8, `and its far model aims the same way (${barrelApart(farAside, aside).toFixed(0)} pixels apart)`);
  const [MOVING, FIRING] = [32, 16];
  const walking = await outlineOf({ turret: Math.PI / 2, flags: MOVING });
  const firing = await outlineOf({ turret: Math.PI / 2, flags: MOVING, recoil: 1 });
  const standing = await outlineOf({ turret: Math.PI / 2, flags: FIRING });
  assert(Math.abs(firing.bottom - walking.bottom) < 4 && standing.bottom > walking.bottom + 20, `it walks on while it fires (bottom at ${walking.bottom} walking, ${firing.bottom} walking and firing, ${standing.bottom} standing and firing)`);
  const kick = barrelApart(firing, walking);
  assert(kick > 4 && kick < swing / 3, `and its barrel recoils a little (${kick.toFixed(0)} pixels)`);
  renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
  await check('units with skeletons');
}

// ---------------------------------------------------------------------------------------------------
// Feet on slopes: the boots of a walker standing across a hillside reach their ground
// ---------------------------------------------------------------------------------------------------
{
  Object.assign(size, { width: 1280, height: 720 });
  renderer.setGraphicsQuality('high');
  renderer.setRenderScale(1, true);
  renderer.setWaterEnabled(false, 0);
  renderer.setEnvironmentPropsEnabled(false);
  renderer.uploadObstacles(new Float32Array(0));
  const [X, Z] = [stats.centerX + 30, stats.centerZ - 24];
  sim.sculptTerrain(X, Z, 16, 4, 0);
  renderer.syncDirtyTerrainChunks(sim);
  const heights = sim.readHeights();
  // Height of the drawn ground, on the terrain's own two triangles a cell
  const ground = (x: number, z: number): number => {
    const [gx, gz] = [(x - sim.originX) / sim.cellSize, (z - sim.originZ) / sim.cellSize];
    const [ix, iz] = [Math.floor(gx), Math.floor(gz)];
    const [fx, fz] = [gx - ix, gz - iz];
    const at = (dx: number, dz: number): number => heights[(iz + dz) * sim.gridWidth + ix + dx]!;
    return fx + fz <= 1
      ? at(0, 0) + (at(1, 0) - at(0, 0)) * fx + (at(0, 1) - at(0, 0)) * fz
      : at(1, 1) + (at(0, 1) - at(1, 1)) * (1 - fx) + (at(1, 0) - at(1, 1)) * (1 - fz);
  };
  const [px, pz] = [X + 8, Z];
  const slope = [(ground(px + 1, pz) - ground(px - 1, pz)) / 2, (ground(px, pz + 1) - ground(px, pz - 1)) / 2] as const;
  const UNIT = 8;
  const MOVING = 32;
  const walker = () => parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('humanoid')).buffer);
  const unfitted = walker();
  unfitted.groundFeet = false;
  await renderer.registerPbrAsset(34, walker());
  await renderer.registerPbrAsset(35, unfitted);
  renderer.getLodDistances = () => ({ lod0Dist: 1000, lod1Dist: 2000 });

  // The camera's yaw as a heading on the ground, which the camera measures from where it likes
  const desired = (camera as unknown as { desired: { yaw: number; pitch: number } }).desired;
  const heading = (yaw: number): number => {
    desired.yaw = yaw;
    for (let i = 0; i < 90; i++) camera.update(1 / 30, renderer.resize().aspect);
    return Math.atan2(camera.eye[0]! - px, camera.eye[2]! - pz);
  };
  camera.focusWorld(px, ground(px, pz) + 2, pz, 18);
  desired.pitch = 0.24;
  const zero = heading(0);
  const turns = Math.sin(heading(1) - zero) > 0 ? 1 : -1;
  const lookFrom = (direction: number): void => {
    heading((direction - zero) * turns);
  };

  const project = (x: number, y: number, z: number): [number, number] => {
    const m = camera.viewProj;
    const clip = [0, 1, 3].map((r) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!);
    return [(clip[0]! / clip[2]! * 0.5 + 0.5) * size.width, (0.5 - clip[1]! / clip[2]! * 0.5) * size.height];
  };
  const draw = async (mesh: number, yaw: number, flags: number, count: number): Promise<Uint8Array> => {
    const unit = new Float32Array([px, ground(px, pz), pz, yaw, UNIT, UNIT, UNIT, 1, 0.75, 0.2, 0.15, mesh, 0.9, 0.7, 0.2, flags, yaw, 0, 0, 0, 0, 0]);
    renderer.uploadUnitsAndOverlays(unit, count, new Float32Array(0), 0);
    renderer.uploadVfx(new Float32Array(0), 0);
    for (let i = 0; i < 2; i++) renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };

  // Standing across the slope: the unit's right is uphill, and the camera looks at its front
  const across = Math.atan2(-slope[1], slope[0]);
  lookFrom(across);
  const boots = (() => {
    const asset = walker();
    const spans = asset.normScale!;
    const longest = Math.max(...spans);
    return [-1, 1].map((side) => {
      const sole = [];
      for (let v = 0; v < asset.vertices.length; v += 9) {
        if (asset.vertices[v + 1]! * spans[1] < 0.01 && Math.sign(asset.vertices[v]!) === side) sole.push(v);
      }
      // The middle of the front edge of the sole, in metres
      const front = Math.max(...sole.map((v) => asset.vertices[v + 2]!));
      const x = sole.reduce((sum, v) => sum + asset.vertices[v]!, 0) / sole.length;
      return [x * spans[0] / longest * UNIT, front * spans[2] / longest * UNIT] as const;
    });
  })();
  /** Pixels between each boot's lowest and the ground under it, positive where the boot floats. */
  const gaps = async (mesh: number, label: string): Promise<number[]> => {
    const empty = await draw(mesh, across, 0, 0);
    const shot = await draw(mesh, across, 0, 1);
    await check(label);
    return boots.map(([x, z]) => {
      const wx = px + x * Math.cos(across) + z * Math.sin(across);
      const wz = pz - x * Math.sin(across) + z * Math.cos(across);
      const [sx, sy] = project(wx, ground(wx, wz), wz);
      let lowest = 0;
      for (let y = Math.max(0, Math.round(sy) - 120); y < Math.min(size.height, sy + 40); y++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = (y * size.width + Math.round(sx) + dx) * 3;
          // The unit's own red, not its shadow
          if (shot[i]! - shot[i + 1]! > 12 && Math.abs(shot[i]! - empty[i]!) + Math.abs(shot[i + 1]! - empty[i + 1]!) > 24) lowest = y;
        }
      }
      return sy - lowest;
    });
  };
  const without = await gaps(35, 'a walker across a slope without foot fitting');
  const fitted = await gaps(34, 'a walker across a slope with its feet fitted');
  const text = (list: number[]): string => list.map((g) => g.toFixed(0)).join(' and ');
  // The idle clip holds both boots a little off the ground alike, so the two are held against each other
  const apart = (list: number[]): number => Math.abs(list[0]! - list[1]!);
  assert(apart(without) > 15 && apart(fitted) < 6 && Math.max(...fitted.map(Math.abs)) < 12,
    `feet reach a slope of ${Math.hypot(...slope).toFixed(2)}: boots ${text(fitted)} px from the ground, ${text(without)} px without fitting`);

  // Walking up and down the slope, seen from the side
  const uphill = Math.atan2(slope[0], slope[1]);
  lookFrom(uphill + Math.PI / 2);
  for (const [mesh, name] of [[35, 'without'], [34, 'with']] as const) {
    await draw(mesh, uphill, MOVING | (1 << 8), 1);
    await check(`a walker climbing seen from the side ${name} foot fitting`);
  }
  renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
  renderer.setEnvironmentPropsEnabled(true);
  camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
}

// ---------------------------------------------------------------------------------------------------
// Text in the world: the colours asked for on any preset and render scale, hidden behind the ground,
// popups that end, and labels that follow units
// ---------------------------------------------------------------------------------------------------
{
  Object.assign(size, { width: 1280, height: 720 });
  renderer.setGraphicsQuality('high');
  renderer.setRenderScale(1, true);
  renderer.setEnvironmentPropsEnabled(false);
  const heights = sim.readHeights();
  const ground = (x: number, z: number): number =>
    heights[Math.round((z - sim.originZ) / sim.cellSize) * sim.gridWidth + Math.round((x - sim.originX) / sim.cellSize)]!;
  // The flattest dry place, so that nothing but what a check puts there is in front of anything
  let [X, Z, flattest] = [stats.centerX, stats.centerZ, Infinity];
  for (let x = stats.centerX - 50; x <= stats.centerX + 50; x += 10) {
    for (let z = stats.centerZ - 50; z <= stats.centerZ + 50; z += 10) {
      const near = [-30, -15, 0, 15, 30].flatMap((dx) => [-30, -15, 0, 15, 30, 45].map((dz) => ground(x + dx, z + dz)));
      const rough = Math.max(...near) - Math.min(...near);
      if (rough < flattest) [X, Z, flattest] = [x, z, rough];
    }
  }
  const y = ground(X, Z);
  const look = (distance: number, pitch = 0.4): void => {
    camera.focusWorld(X, y + 2, Z, distance);
    (camera as unknown as { desired: { pitch: number } }).desired.pitch = pitch;
    for (let i = 0; i < 90; i++) camera.update(1 / 30, renderer.resize().aspect);
  };
  const frame = async (): Promise<Uint8Array> => {
    renderFramesQuietly(1);
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };
  /** Pixels of exactly this colour, as bytes. */
  const count = (rgb: Uint8Array, [r, g, b]: readonly number[]): number => {
    let n = 0;
    for (let i = 0; i < rgb.length; i += 3) {
      if (Math.abs(rgb[i]! - r!) <= 2 && Math.abs(rgb[i + 1]! - g!) <= 2 && Math.abs(rgb[i + 2]! - b!) <= 2) n++;
    }
    return n;
  };
  const TEAL = [0, 255, 128] as const;
  const teal = [0, 1, 128 / 255] as const;
  const { text } = renderer;
  renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
  look(30);

  const title = text.label('Hill 204', { at: [X, y + 2, Z], size: 48, color: teal, occluded: 'show' });
  const seen: number[] = [];
  for (const [quality, scale] of [['high', 1], ['high', 0.5], ['low', 1]] as const) {
    renderer.setGraphicsQuality(quality);
    renderer.setRenderScale(scale, true);
    seen.push(count(await frame(), TEAL));
    await check(`text on ${quality} at render scale ${scale}`);
  }
  assert(seen[0]! > 100 && seen.every((n) => n === seen[0]), `text keeps its colour and edges on every preset and render scale: ${seen.join(', ')} pixels`);
  renderer.setGraphicsQuality('high');
  renderer.setRenderScale(1, true);

  title.set('Hill 204', { at: [X, y + 12, Z], occluded: 'hide' });
  const open = count(await frame(), TEAL);
  title.set('Hill 204', { at: [X, y - 6, Z], occluded: 'show' });
  const shown = count(await frame(), TEAL);
  title.set('Hill 204', { occluded: 'hide' });
  const hidden = count(await frame(), TEAL);
  assert(open > 100 && shown > 100 && hidden === 0,
    `terrain hides a label that asks for it: ${hidden} pixels under the ground, ${shown} through it, ${open} above it`);
  title.remove();

  text.popup('128', { at: [X, y + 2, Z], size: 48, color: teal, seconds: 1 });
  const begun = count(await frame(), TEAL);
  time += 2;
  const over = count(await frame(), TEAL);
  assert(begun > 50 && over === 0 && text.count === 0, `a popup is drawn and ends: ${begun} then ${over} pixels`);

  // A unit's label follows it. Slot 0's tag is 1.
  const at = (x: number): Float32Array => new Float32Array([x, ground(x, Z), Z, 0, 2, 2, 2, 1, 0.2, 0.2, 0.2, 0, 0.3, 0.3, 0.3, 1 << 8, 0, 0, 0, 0, 0, 0]);
  const name = text.label('Unit', { unit: 0n, size: 40, color: teal });
  const middle = async (x: number): Promise<number> => {
    renderer.uploadUnitsAndOverlays(at(x), 1, new Float32Array(0), 0);
    const rgb = await frame();
    let [sum, n] = [0, 0];
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i]! <= 2 && rgb[i + 1]! >= 253 && Math.abs(rgb[i + 2]! - 128) <= 2) {
        sum += (i / 3) % size.width;
        n++;
      }
    }
    return n > 0 ? sum / n : Number.NaN;
  };
  const [left, right] = [await middle(X - 4), await middle(X + 4)];
  assert(Math.abs(right - left) > 100, `a label follows its unit: ${left.toFixed(0)} then ${right.toFixed(0)} pixels across`);
  name.remove();

  // For the eye: names over walkers, damage numbers and places, near and far
  const names = ['Élodie Ünal', 'Δέλτα 2', 'Отряд «Ясень»', '第三小隊', 'فريق ألفا', 'gjpqy WAVE 0123'];
  const squad = new Float32Array(names.length * RENDER_UNIT_STRIDE_FLOATS);
  names.forEach((word, i) => {
    const [x, z] = [X - 10 + i * 4, Z + (i % 2) * 5 - 2];
    squad.set([x, ground(x, z), z, 0, 4, 4, 4, 1, 0.75, 0.2, 0.15, 34, 0.9, 0.7, 0.2, (i + 1) << 8, 0, 0, 0, 0, 0, 0], i * RENDER_UNIT_STRIDE_FLOATS);
    text.label(word, { unit: BigInt(i), size: 16 });
  });
  text.label('RIDGE LINE', { at: [X, y + 10, Z - 12], size: 2.5, sizeIn: 'metres', color: [1, 0.92, 0.6], occluded: 'show' });
  for (const [distance, label] of [[24, 'names and damage numbers near'], [90, 'names and damage numbers far']] as const) {
    look(distance, 0.9);
    for (let i = 0; i < 6; i++) {
      const crit = i % 3 === 0;
      text.popup(crit ? '-480!' : '-37', {
        at: [X - 10 + i * 4, ground(X - 10 + i * 4, Z) + 4, Z + 1], seconds: 2, rise: 1.5,
        size: crit ? 30 : 20, color: crit ? [1, 0.75, 0.1] : [1, 0.35, 0.3], scale: [0.5, 1.4, 1, 1],
      });
    }
    renderer.uploadUnitsAndOverlays(squad, names.length, new Float32Array(0), 0);
    renderFramesQuietly(1);
    time += 0.7;
    await frame();
    await check(label);
    time += 3;
  }
  text.clear();
  renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
  renderer.setEnvironmentPropsEnabled(true);
  camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
}

// ---------------------------------------------------------------------------------------------------
// Lights, time of day and weather
// ---------------------------------------------------------------------------------------------------
{
  Object.assign(size, { width: 1280, height: 720 });
  renderer.setRenderScale(1, true);
  renderer.setGraphicsQuality('high');
  // Dry ground, which shows what weather does to it
  renderer.setWaterEnabled(false, 0);
  renderer.setGridMode(2);
  renderer.setStaticProps([]);
  renderer.setEnvironmentPropsEnabled(false);
  const [X, Y, Z] = [stats.centerX, stats.centerY, stats.centerZ];
  const ground = sim.readHeights();
  const columns = Math.round(sim.worldWidth / sim.cellSize) + 1;
  const height = (x: number, z: number): number =>
    ground[Math.round((z - sim.originZ) / sim.cellSize) * columns + Math.round((x - sim.originX) / sim.cellSize)] ?? Y;
  // Two teams facing each other, and a bunker between them
  const army = new Float32Array(48 * RENDER_UNIT_STRIDE_FLOATS);
  for (let i = 0; i < 48; i++) {
    const red = i >= 24;
    const x = X + (red ? 10 : -10) + (red ? 1 : -1) * Math.floor((i % 24) / 6) * 4.5;
    const z = Z + ((i % 6) - 2.5) * 4.5;
    army.set([x, height(x, z), z, red ? -Math.PI / 2 : Math.PI / 2, 2.4, 2.4, 3.2, 1, ...(red ? [0.92, 0.24, 0.2] : [0.2, 0.52, 0.95]), i % 5, ...(red ? [1, 0.62, 0.42] : [0.55, 0.85, 1]), 0, red ? -Math.PI / 2 : Math.PI / 2, 0, 0, 0], i * RENDER_UNIT_STRIDE_FLOATS);
  }
  sim.addObstacle(X, Z - 16, 7, 5, 7);
  camera.focusWorld(X, Y, Z, 48);
  let clock = 100;
  const draw = async (frames = 3, vfx = new Float32Array(0)): Promise<Uint8Array> => {
    for (let i = 0; i < frames; i++) {
      clock += 1 / 30;
      camera.update(1 / 30, renderer.resize().aspect);
      renderer.uploadObstacles(sim.readObstacles());
      renderer.uploadUnitsAndOverlays(army, 48, new Float32Array(0), 0);
      renderer.uploadVfx(vfx, vfx.length / 12);
      particles.reactToSimVfx(new Float32Array(0), 0, 1 / 30);
      renderer.uploadParticles(particles.takeGpuFrame());
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, clock);
    }
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };
  // Nothing of the battle before should be left burning, and the camera should have settled
  for (let i = 0; i < 400; i++) renderFramesQuietly(1, 0.1);
  await draw(60);
  renderer.render(camera.viewProj, camera.invViewProj, camera.eye, clock);
  await device.queue.onSubmittedWorkDone();
  /** Mean difference per channel, and brightness. */
  const differs = (a: Uint8Array, b: Uint8Array): number => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
  const brightness = (a: Uint8Array): number => a.reduce((sum, v) => sum + v, 0) / a.length;
  // The same moment again, so that only what changed differs
  const again = async (): Promise<Uint8Array> => {
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, clock);
    await device.queue.onSubmittedWorkDone();
    return (await readPixels()).rgb;
  };
  const plain = await again();

  const lamp = renderer.addLight({ position: [X, height(X, Z) + 4, Z], color: [1, 0.6, 0.25], intensity: 12, radius: 16 });
  const lit = await again();
  lamp.set({ cone: { direction: [1, -0.6, 0], angle: 0.5 } });
  const spot = await again();
  assert(differs(lit, plain) > 0.15 && differs(spot, plain) > 0.005 && differs(spot, plain) < differs(lit, plain) * 0.7, `a light brightens its surroundings, and a cone less of them (${differs(lit, plain).toFixed(2)}, ${differs(spot, plain).toFixed(2)})`);
  lamp.remove();
  assert(differs(await again(), plain) === 0, 'a removed light leaves no trace');

  renderer.setTimeOfDay(12);
  await draw(2);
  await check('noon');
  renderer.setTimeOfDay(17.6);
  await draw(2);
  await check('dusk');
  renderer.setTimeOfDay(0);
  const night = await draw(2);
  await check('night');
  assert(brightness(night) > 14 && brightness(night) < brightness(plain) * 0.8, `night is darker than the theme's day, not black (${brightness(night).toFixed(0)} against ${brightness(plain).toFixed(0)})`);
  const lamps = Array.from({ length: 200 }, (_, i) => {
    const x = X + ((i % 20) - 9.5) * 7 + Math.sin(i * 7.3) * 2;
    const z = Z + (Math.floor(i / 20) - 4.5) * 9 + Math.cos(i * 4.1) * 2;
    const warm = i % 3 !== 0;
    return renderer.addLight({
      position: [x, height(x, z) + 3, z],
      color: warm ? [1, 0.58, 0.22] : [0.35, 0.65, 1],
      intensity: 7,
      radius: 9,
      cone: i % 8 === 0 ? { direction: [0.4, -1, 0.2], angle: 0.6 } : undefined,
    });
  });
  await draw(2);
  await check('night with 200 lights');
  for (const handle of lamps) handle.remove();

  renderer.setTimeOfDay(null);
  renderer.setWeather({ rain: 1, wetness: 1, wind: [6, 2] });
  await draw(30);
  await check('rain on wet ground');
  renderer.setWeather({ rain: 0, wetness: 0, snow: 1, snowCover: 1, wind: [2, 1] });
  await draw(30);
  await check('snow');
  renderer.setWeather({ snow: 0, snowCover: 0, fog: 0.8, wind: [0, 0] });
  await draw(2);
  await check('fog');
  renderer.setWeather({ fog: 0 });
  await draw(2);
  const calm = await again();
  renderer.flash(1.5, [0.4, 1, 0.2]);
  const flashed = await again();
  assert(brightness(flashed) > brightness(calm) * 1.15, `lightning lights the scene (${brightness(calm).toFixed(0)} to ${brightness(flashed).toFixed(0)})`);
  await draw(30);
  assert(differs(await again(), calm) < 1.5, 'and is gone again');

  // Weather blends over the time it is given
  renderer.setWeather({ snowCover: 1 }, 2);
  await draw(30);
  const halfway = renderer.getWeather().snowCover;
  assert(halfway > 0.4 && halfway < 0.6, `weather blends over the time given (snow cover ${halfway.toFixed(2)} after half of it)`);
  renderer.setWeather({ snowCover: 0 });
  renderer.setGridMode(0);
}

// ---------------------------------------------------------------------------------------------------
// Backend facts behind the design: what `firstInstance` of an indirect draw does
// ---------------------------------------------------------------------------------------------------
async function probeFirstInstance(features: GPUFeatureName[]): Promise<number[]> {
  const adapter = (await navigator.gpu.requestAdapter())!;
  const probe = await adapter.requestDevice({ requiredFeatures: features });
  const code = `
    struct Out { @builtin(position) pos: vec4<f32>, @location(0) @interpolate(flat) id: u32 }
    @vertex fn vs(@builtin(instance_index) i: u32) -> Out {
      return Out(vec4<f32>((f32(i) + 0.5) / 4.0 - 1.0, 0.0, 0.0, 1.0), i);
    }
    @fragment fn fs(in: Out) -> @location(0) vec4<u32> { return vec4<u32>(in.id + 1u); }`;
  const module = probe.createShaderModule({ code });
  const pipeline = probe.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'r8uint' }] },
    primitive: { topology: 'point-list' },
  });
  const upload = (values: number[], usage: number): GPUBuffer => {
    const buffer = probe.createBuffer({ size: values.length * 4, usage: usage | GPUBufferUsage.COPY_DST });
    probe.queue.writeBuffer(buffer, 0, new Uint32Array(values));
    return buffer;
  };
  const texture = probe.createTexture({ size: [8, 1], format: 'r8uint', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const out = probe.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = probe.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }],
  });
  pass.setPipeline(pipeline);
  pass.setIndexBuffer(upload([0], GPUBufferUsage.INDEX), 'uint32');
  pass.drawIndexedIndirect(upload([1, 3, 0, 0, 4], GPUBufferUsage.INDIRECT), 0);
  pass.end();
  encoder.copyTextureToBuffer({ texture }, { buffer: out, bytesPerRow: 256 }, [8, 1]);
  probe.queue.submit([encoder.finish()]);
  await out.mapAsync(GPUMapMode.READ);
  const pixels = Array.from(new Uint8Array(out.getMappedRange(), 0, 8));
  probe.destroy();
  return pixels;
}
const withFeature = await probeFirstInstance(['indirect-first-instance']);
assert(withFeature.join() === '0,0,0,0,5,6,7,0', `firstInstance 4 with its feature: instance_index starts at 4 (${withFeature})`);
// Without the feature the draw is skipped, which is why the renderer binds bucket slices by offset
const withoutFeature = await probeFirstInstance([]);
assert(withoutFeature.every((v) => v === 0), `firstInstance 4 without its feature: nothing is drawn (${withoutFeature})`);

// ---------------------------------------------------------------------------------------------------
// Compressed models
// ---------------------------------------------------------------------------------------------------
{
  const { fixture, pixels, bumps, bumpsTwoChannel, markTwoChannel, roughness, SIDE, albedo } = await import('../tools/compress-fixtures.ts');
  const { compressGlb, encodeKtx2 } = await import('../tools/compress-glb.ts');
  const { loadGlbPbrAsset, createGltfGpuTexture } = await import(join(web, 'src/gltf_pbr.ts'));

  const plain: Uint8Array = await fixture('tank', false);
  const load = (bytes: Uint8Array) => loadGlbPbrAsset(Uint8Array.from(bytes).buffer);
  /** `asset` with other images on all its materials. */
  const withImages = (asset: { material: object; submeshes: { material: object }[] }, images: object) => ({
    ...asset,
    material: { ...asset.material, ...images },
    submeshes: asset.submeshes.map((s) => ({ ...s, material: { ...s.material, ...images } })),
  });
  // The stand-in image decoder above takes raw pixels, so the original's PNGs are given as those
  const original = withImages(await load(plain), { albedoImageBytes: pixels(albedo), normalImageBytes: pixels(bumps), metallicRoughnessImageBytes: pixels(roughness) });
  const compressed = await load((await compressGlb(plain)).bytes);

  renderer.setEnvironmentPropsEnabled(false);
  particles.clear();
  // Above every hill, so that nothing of it is hidden
  const above = stats.maxHeight + 2;
  camera.focusWorld(stats.centerX, above, stats.centerZ, 8);
  const unit = makeCrowd(1, 1, [40]);
  unit.set([stats.centerX, above, stats.centerZ], 0);
  unit[15] = 0;
  const draw = async (asset: unknown, label: string): Promise<Uint8Array> => {
    await renderer.registerPbrAsset(40, asset);
    renderer.uploadVfx(new Float32Array(0), 0);
    renderer.uploadUnitsAndOverlays(unit, 1, new Float32Array(0), 0);
    // A few frames at one instant, for the camera and the shadows to settle
    for (let i = 0; i < 40; i++) {
      camera.update(1 / 30, renderer.resize().aspect);
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    }
    await check(label);
    return (await readPixels()).rgb;
  };
  /** Mean difference over the pixels that `model` changed from the empty view, and how many those are. */
  const apart = (a: Uint8Array, b: Uint8Array, empty: Uint8Array): { mean: number; pixels: number } => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < a.length; i += 3) {
      if (a[i] === empty[i] && a[i + 1] === empty[i + 1] && a[i + 2] === empty[i + 2]) continue;
      sum += Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
      count++;
    }
    return { mean: sum / (count * 3), pixels: count };
  };

  renderer.uploadUnitsAndOverlays(unit, 0, new Float32Array(0), 0);
  for (let i = 0; i < 40; i++) {
    camera.update(1 / 30, renderer.resize().aspect);
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
  }
  await device.queue.onSubmittedWorkDone();
  const empty = (await readPixels()).rgb;
  const before = await draw(original, 'uncompressed model');
  const after = await draw(compressed, 'compressed model');
  const same = apart(before, after, empty);
  assert(same.pixels > 2000 && same.mean < 4, `a compressed model looks like its original: ${same.mean.toFixed(2)} of 255 over ${same.pixels} pixels`);
  // How much the normal map counts, so that the limits here mean something
  const flat = await draw(withImages(original, { normalImageBytes: undefined }), 'without its normal map');
  const missing = apart(before, flat, empty);
  const normals = markTwoChannel(await encodeKtx2(pixels(bumpsTwoChannel), SIDE, SIDE, { color: false, normal: true }));
  const twoChannel = await draw(withImages(original, { normalImageBytes: normals }), 'two-channel normal map');
  const rebuilt = apart(before, twoChannel, empty);
  assert(rebuilt.mean < missing.mean / 3, `a two-channel normal map reads like the three-channel one: ${rebuilt.mean.toFixed(2)} of 255, against ${missing.mean.toFixed(2)} without it`);

  // Painted ground takes compressed pictures too
  const ground = renderer.groundPaint;
  const paintWith = async (picture: Uint8Array, normal: Uint8Array): Promise<Uint8Array> => {
    await ground.setLayers([{ name: 'picture', albedo: picture, normal }]);
    ground.fill('picture');
    return draw(original, 'ground painted with a picture');
  };
  const paintedPlain = await paintWith(pixels(albedo), pixels(bumps));
  const paintedCompressed = await paintWith(await encodeKtx2(pixels(albedo), SIDE, SIDE, { color: true }), normals);
  const painted = apart(paintedPlain, paintedCompressed, before);
  assert(painted.pixels > 2000 && painted.mean < 4, `compressed ground pictures look like their originals: ${painted.mean.toFixed(2)} of 255 over ${painted.pixels} pixels`);
  ground.fill(null);
  await ground.setLayers(DEFAULT_GROUND_LAYERS);
  renderer.setEnvironmentPropsEnabled(true);

  // Every format the transcoder can be asked for, on a device that has only that one
  const wide = await encodeKtx2(new Uint8Array(pixels(albedo).subarray(0, SIDE * 64 * 4)), SIDE, 64, { color: true });
  const adapter = (await navigator.gpu.requestAdapter())!;
  for (const feature of ['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2', null] as const) {
    if (feature && !adapter.features.has(feature)) continue;
    const other = await (await navigator.gpu.requestAdapter())!.requestDevice({ requiredFeatures: feature ? [feature] : [] });
    other.pushErrorScope('validation');
    const textures = [await createGltfGpuTexture(other, wide, 'image/ktx2', 'rgba8unorm-srgb'), await createGltfGpuTexture(other, normals, 'image/ktx2', 'rgba8unorm')];
    await other.queue.onSubmittedWorkDone();
    const error = await other.popErrorScope();
    assert(!error, `KTX2 upload with ${feature ?? 'no compression'}: ${textures.map((t) => t.format).join(', ')}${error ? ` ${error.message}` : ''}`);
    other.destroy();
  }
}

// ---------------------------------------------------------------------------------------------------
// Painted pictures on steep ground
// ---------------------------------------------------------------------------------------------------
{
  // A hill 20 m high over 10 m, whose flanks are steeper than 60 degrees
  const [X, Z, radius, rise] = [stats.centerX, stats.centerZ, 10, 20];
  sim.sculptTerrain(X, Z, radius, rise, 0);
  renderer.syncDirtyTerrainChunks(sim);
  const heightAt = heightReader();
  renderer.setWaterEnabled(false, 0);
  renderer.setEnvironmentPropsEnabled(false);
  renderer.setGridMode(2);
  const ground = renderer.groundPaint;
  // Stripes across the picture, one bright and one dark every 2 m
  const side = 64;
  const stripes = Uint8Array.from({ length: side * side * 4 }, (_, i) => (i % 4 === 3 || i < side * side * 2 ? 255 : 20));
  await ground.setLayers([{ name: 'stripes', albedo: stripes, tileSize: 2 }]);
  ground.fill('stripes');
  for (const [name, yaw, ux, uz] of [['+x', Math.PI / 2, 1, 0], ['+z', 0, 0, 1]] as const) {
    for (const quality of ['low', 'high'] as const) {
      renderer.setGraphicsQuality(quality);
      Object.assign((camera as unknown as { desired: object }).desired, { yaw, pitch: 0.3 });
      camera.focusWorld(X + ux * 6, heightAt(X + ux * 6, Z + uz * 6), Z + uz * 6, 30);
      for (let i = 0; i < 60; i++) camera.update(1 / 30, renderer.resize().aspect);
      for (let i = 0; i < 4; i++) {
        renderer.uploadUnitsAndOverlays(new Float32Array(0), 0, new Float32Array(0), 0);
        renderer.uploadVfx(new Float32Array(0), 0);
        renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
      }
      await check(`painted cliff facing ${name}, ${quality}`);
      const { width, height, rgb } = await readPixels();
      const m = camera.viewProj;
      // Bright to dark changes down the middle of the flank
      const shades = Array.from({ length: 400 }, (_, i) => {
        const out = radius * (0.35 + 0.45 * (i / 399));
        const p = [X + ux * out, heightAt(X + ux * out, Z + uz * out), Z + uz * out];
        const clip = [0, 1, 3].map((row) => m[row]! * p[0]! + m[4 + row]! * p[1]! + m[8 + row]! * p[2]! + m[12 + row]!);
        const px = Math.floor((clip[0]! / clip[2]! * 0.5 + 0.5) * width);
        const py = Math.floor((0.5 - clip[1]! / clip[2]! * 0.5) * height);
        return rgb[(py * width + px) * 3 + 1]!;
      });
      const [low, high] = [Math.min(...shades), Math.max(...shades)];
      let changes = 0;
      let bright: boolean | null = null;
      for (const shade of shades) {
        if (shade > low + (high - low) * 0.35 && shade < low + (high - low) * 0.65) continue;
        const now = shade > (low + high) / 2;
        if (bright !== null && now !== bright) changes++;
        bright = now;
      }
      assert(high - low > 20 && changes >= 7, `pictures keep their size down a cliff facing ${name}, ${quality}: ${changes} changes of stripe down the flank`);
    }
  }
  ground.fill(null);
  await ground.setLayers(DEFAULT_GROUND_LAYERS);
  renderer.setGridMode(0);
  renderer.setEnvironmentPropsEnabled(true);
  sim.sculptTerrain(X, Z, radius, -rise, 0);
  renderer.syncDirtyTerrainChunks(sim);
}

// ---------------------------------------------------------------------------------------------------
// Cost per frame, high preset
// ---------------------------------------------------------------------------------------------------
const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
camera.update(1, renderer.resize().aspect);
for (const count of [1000, 10000]) {
  crowd = makeCrowd(count, 2.4, meshCodes);
  const cpu: number[] = [];
  const frame: number[] = [];
  for (let i = 0; i < 90; i++) {
    const start = performance.now();
    renderer.uploadUnitsAndOverlays(crowd, count, new Float32Array(0), 0);
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    const encoded = performance.now();
    await device.queue.onSubmittedWorkDone();
    if (i < 30) continue; // let the JIT and the GPU clock settle
    cpu.push(encoded - start);
    frame.push(performance.now() - start);
  }
  const gpu = renderer.getGpuFrameMs();
  console.log(`     ${count} units: CPU ${median(cpu).toFixed(2)} ms, frame ${median(frame).toFixed(2)} ms, GPU timer ${gpu === null ? 'n/a' : `${gpu.toFixed(2)} ms`}`);
}
assert(errors.length === 0, `no late validation errors${errors.length ? `: ${errors.join('\n')}` : ''}`);

// ---------------------------------------------------------------------------------------------------
// What lies over and under the ground: examples/crossing_fixture
// ---------------------------------------------------------------------------------------------------
{
  const crossing = readFileSync(resolve(import.meta.dir, '../target/crossing.wasm'));
  globalThis.fetch = (async () => new Response(crossing)) as unknown as typeof fetch;
  const map = await WasmSim.load('crossing.wasm');
  const layers = decodeLayers(map.readLayers()!);
  assert(Math.abs(layers.water! + 0.4) < 1e-6, `the simulation's water reaches the host (${layers.water})`);
  Object.assign(size, { width: 1280, height: 720 });
  renderer.setGraphicsQuality('high');
  renderer.setSimulatedWater(layers.water);
  const field = renderer.initTerrainChunks(map, map.readHeights());
  renderer.uploadObstacles(map.readObstacles());
  const heights = map.readHeights();
  const heightAt = (x: number, z: number): number => {
    const at = (v: number, origin: number, count: number): number => Math.min(Math.max(Math.round((v - origin) / map.cellSize), 0), count - 1);
    return heights[at(z, map.originZ, map.gridDepth) * map.gridWidth + at(x, map.originX, map.gridWidth)]!;
  };
  assert(layers.decks.length === 4, `three bridge decks and a tunnel reach the host (${layers.decks.length})`);
  renderer.setDecks(buildDeckScene(layers.decks, heightAt));
  camera.configureBounds(field.centerX, field.centerY, field.centerZ, field.spanX, field.spanZ);
  camera.setHeightSampler((x: number, z: number) => Math.max(heightAt(x, z), layers.water!));
  camera.setOverhead((origin: [number, number, number], dir: [number, number, number]) => pickBridge(layers.decks, origin, dir));
  const look = async (label: string, x: number, y: number, z: number, distance: number, yaw: number, pitch: number): Promise<void> => {
    Object.assign((camera as unknown as { desired: object }).desired, { yaw, pitch });
    camera.focusWorld(x, y, z, distance);
    for (let i = 0; i < 90; i++) camera.update(1 / 30, renderer.resize().aspect);
    for (let i = 0; i < 4; i++) {
      const units = map.readRenderUnits();
      renderer.shapes.clear();
      markTunnelUnits(renderer.shapes, layers.decks, units.data, units.count, RENDER_UNIT_STRIDE_FLOATS, camera);
      renderer.uploadUnitsAndOverlays(units.data, units.count, new Float32Array(0), 0);
      renderer.uploadVfx(new Float32Array(0), 0);
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time);
    }
    await check(label);
  };
  map.stepFast(150);
  await look('crossing the river', 0, 0, 0, 110, 0.7, 0.75);
  await look('boats afloat', 0, -1, 45, 30, 0.9, 0.4);
  await look('the ford', -6, 0, -52, 40, 0.3, 0.5);

  // Bridges and tunnels: a click on the bridge means the bridge, one beside it the water below
  const over = camera.raycastGround([0, 60, 0], [0, -1, 0]);
  const beside = camera.raycastGround([0, 60, 6], [0, -1, 0]);
  assert(bridgeLevelAt(layers.decks, over) === 2 && bridgeLevelAt(layers.decks, beside) === 0, 'a ray lands on the bridge, and on the water beside it');
  const tank = map.spawnUnit(0, 0, -40, 0, Math.PI / 2);
  map.orderMoveUnits([tank], over[0], over[2], false, undefined, 2);
  const boat = map.spawnUnit(3, 0, 2, 14, Math.PI);
  map.stepFast(200);
  // One of the other side's tanks waits in the tunnel: only its own player sees that
  map.setPlayerFaction(1);
  await look('a marked unit in the tunnel', 40, 6, 44, 60, -0.9, 0.7);
  assert(renderer.shapes.triangles.count === 6, 'a unit in the tunnel is marked for its own player');
  map.setPlayerFaction(0);
  await look('no unit in the tunnel', 40, 6, 44, 60, -0.9, 0.7);
  assert(renderer.shapes.triangles.count === 0, 'and not for the other');
  map.stepFast(220);
  map.orderMoveUnits([boat], 2, 1, false);
  map.stepFast(160);
  await look('a boat under a tank on the bridge', 0, 2, 0, 38, 0.9, 0.35);
  await look('the whole bridge', 0, 2, 0, 75, 0.5, 0.5);
  await look('where the ramp meets the ground', -35, 1, 0, 22, -0.9, 0.35);
  await look('a tunnel portal', 30, 2, 44, 26, -1.1, 0.35);
  renderer.setWeather({ snow: 0.3, snowCover: 1 });
  await look('the bridge in snow', -8, 2, 0, 48, 0.9, 0.5);
  renderer.setWeather({ snow: 0, snowCover: 0, rain: 1, wetness: 1 });
  await look('the bridge in rain', -8, 2, 0, 48, 0.9, 0.5);
  renderer.setWeather({ rain: 0, wetness: 0 });

  // The span and the west ramp come down: off the decks, with an explosion on each, as the simulation
  // tells of it
  const { CollapseManager } = await import(join(web, 'src/collapse.ts'));
  const collapses = new CollapseManager(renderer);
  collapses.noteBridges(buildDeckScene(layers.decks, heightAt).spans);
  particles.clear();
  await look('before the bridge falls', -10, 2, 0, 48, 0.5, 0.4);
  const without = buildDeckScene(layers.decks.map((d, k) => (k < 2 ? { ...d, standing: false } : d)), heightAt);
  renderer.setDecks(without);
  collapses.noteBridges(without.spans);
  const blast = new Float32Array(layers.decks.slice(0, 2).flatMap(({ from, to }) => {
    const [x, y, z] = [0, 1, 2].map((a) => (from[a]! + to[a]!) / 2) as [number, number, number];
    return [x, y, z, x, y + 2, z, 1, 0.6, 0.3, 1, 4, 2];
  }));
  let seconds = 0;
  for (const [label, until] of [['the bridge breaking', 0.5], ['the bridge coming down', 1.4], ['the wreckage of the bridge', 6]] as const) {
    for (; seconds < until; seconds += 1 / 30) {
      const vfx = seconds === 0 ? blast : new Float32Array(0);
      renderer.setDebris(collapses.step(1 / 30, vfx, vfx.length / 12, heightAt, particles, undefined, layers.water));
      particles.reactToSimVfx(vfx, vfx.length / 12, 1 / 30, heightAt);
      const merged = particles.mergeWithSimVfx(vfx, vfx.length / 12, 1);
      renderer.uploadVfx(merged.data, merged.count);
      renderer.uploadParticles(particles.takeGpuFrame());
      renderer.render(camera.viewProj, camera.invViewProj, camera.eye, time += 1 / 30);
    }
    await check(label);
  }
  assert(collapses.count > 10, `a fallen bridge leaves wreckage (${collapses.count} pieces)`);
  renderer.setDebris([]);
}

renderer.destroy();
console.log(failed ? 'webgpu smoke FAILED' : 'webgpu smoke ok: no validation errors');
process.exit(failed ? 1 : 0);
