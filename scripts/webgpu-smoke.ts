#!/usr/bin/env bun
// Renders the web host's real renderer headlessly on Dawn and fails on any WebGPU validation error.
// Covers every graphics preset, live switches between them, resizes, terrain edits and props.
//
// Dawn is not a project dependency (the binary is large and needs a GPU). To run:
//   ./scripts/build-wasm.sh && (cd hosts/web && bun install)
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

const { WebGpuRenderer } = await import(join(web, 'src/renderer.ts'));
const { TacticalCamera } = await import(join(web, 'src/camera.ts'));
const { VisualParticleSystem } = await import(join(web, 'src/particles.ts'));
const { WasmSim } = await import(join(web, 'src/wasm.ts'));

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
    const units = sim.readRenderUnits();
    renderer.uploadUnitsAndOverlays(units.data, units.count, new Float32Array(0), 0);
    const vfx = sim.readVfx();
    // One of every kind, so that each branch of `vfx_fs` runs even in a quiet battle
    const extra = [0, 1, 2, 3, 4, 5, 6].flatMap((kind) => {
      const x = stats.centerX - 18 + kind * 6;
      const isRibbon = kind === 0 || kind > 4;
      return [x, stats.centerY + 1, stats.centerZ, x, stats.centerY + (isRibbon ? 12 : 1), stats.centerZ + 2, 1, 0.6, 0.25, 0.8, isRibbon ? 0.4 : 2.5, kind];
    });
    renderer.uploadVfx(new Float32Array([...vfx.data.subarray(0, vfx.count * 12), ...extra]), vfx.count + 7);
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

renderer.destroy();
console.log(failed ? 'webgpu smoke FAILED' : 'webgpu smoke ok: no validation errors');
process.exit(failed ? 1 : 0);
