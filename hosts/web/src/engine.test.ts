// @ts-ignore -- as bun:test below
import { readFileSync } from 'node:fs';
// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterEach, describe, expect, test } from 'bun:test';
import { AssetManager, manifestUrlForMesh } from './assets';
import {
  BENCHMARK_STAGES,
  type BenchmarkReport,
  BenchmarkRunner,
  type BenchmarkSample,
  type BenchmarkStageResult,
  compareBenchmarkReports,
  computeBenchmarkScore,
  formatBenchmarkMarkdown,
  formatDelta,
  parseBenchmarkReportJson,
  summarizeSamples,
} from './benchmark';
import { TacticalCamera } from './camera';
import { POSE_BANKS, resolveCanonicalClipIndices, resolveTurretMode, resolveUnitClip, selectUnitAnimation } from './clips';
import { partIdForName, setRecoilTravel } from './parts';
import {
  CULL_FLAG_SKIP_FAR,
  INDIRECT_ARGS_WORDS,
  PACKED_PREV_BYTES,
  PACKED_PREV_WORDS,
  PACKED_UNIT_BYTES,
  PACKED_UNIT_WORDS,
  type PlannedMesh,
  UnitDrawPlan,
  UnitPacker,
  selectShadowLodTier,
} from './gpu_cull';
import { createSkinningScratch, evaluateSkinnedVertices, parseGlbPbrAsset, sampleAnimationClip } from './gltf_pbr';
import {
  formatKeyCode,
  formatResourceCosts,
  resolveBuildDefs,
  factionHex,
  resolveHudStance,
  resolveStructureRecipes,
  stampUnitBlips,
} from './hud';
import { InputActionMap } from './input';
import {
  UNIT_VERTEX_FLOATS,
  type UnitMeshGeometry,
  buildBoulderMesh,
  buildFoliageTuftMesh,
  buildFortificationMesh,
} from './meshes';
import {
  LockstepClient,
  type CommittedNetCommand,
  base64ToBytes,
  bytesToBase64,
} from './net';
import {
  MAX_DECALS,
  blastShake,
  GPU_MAX_PARTICLES,
  MAX_EVENT_SPAWNS_PER_FRAME,
  MAX_PARTICLES,
  VFX_DROP_TRAIL,
  VFX_EXPLOSION,
  VFX_FIRE,
  VFX_KIND_DECAL,
  VFX_MUZZLE,
  VFX_SKY_BEAM,
  VFX_SMOKE,
  VFX_TRACER,
  VFX_TRAVEL_UNIT,
  MAX_GPU_RIBBONS,
  MAX_RIBBONS,
  MAX_RIBBON_LEADERS,
  VisualParticleSystem,
} from './particles';
import { DEFAULT_PARTICLE_EFFECTS, parseParticleEffect, type ParticleEffect, type ParticleLayer } from './particle_effects';
import { PRESETS, effectFromJson, effectSeconds, effectToJson } from './particle_editor';
import { CURVE_SAMPLES, MAX_PARTICLE_STYLES, PARTICLE_STYLE_FLOATS, ParticleStyleTable, packParticleStyle, sampleCurve } from './particle_styles';
import { MAX_IN_VIEW, PARTICLE_BATCH_STARTS, SORT_LOCAL, particleLayerScale, sortSize, sortSteps } from './particle_gpu';
import {
  EMPTY_TICK_PROFILE,
  RuntimeProfiler,
  attributeLagCause,
  decodeTickProfile,
} from './profiler';
import {
  PROP_INSTANCE_FLOATS,
  type PropField,
  SCATTER_BOULDERS,
  SCATTER_FOLIAGE,
  groundProps,
  sampleFieldHeight,
  scatterEnvironmentProps,
  topAt,
} from './props';
import {
  ByteReader,
  ByteWriter,
  type FrameRequest,
  NATIVE_CMD,
  NATIVE_QUERY,
  type NativeInvoke,
  SimClient,
  type SimWorkerLike,
  decodeFrame,
  decodeInit,
  encodeInit,
  encodeTick,
  planSteps,
} from './sim_client';
import {
  GRAPHICS_QUALITIES,
  GRAPHICS_QUALITY_PROFILES,
  GRAPHICS_QUALITY_STORAGE_KEY,
  DynamicScaleController,
  RENDER_SCALE_MODES,
  formatRenderScale,
  loadGraphicsQuality,
  loadRenderScaleMode,
  lodStretch,
  saveGraphicsQuality,
  saveRenderScaleMode,
  scaledSceneSize,
} from './quality';
import {
  STATIC_PROP_INSTANCE_FLOATS,
  alignLodToBase,
  bakeMaterialTexels,
  decalVertexCount,
  CONTACT_INDICES,
  evaluatePoseBanks,
  matchSubmeshes,
  packStaticPropInstances,
  partitionObstaclesByVariant,
  structuresToStaticProps,
  writeProjectionTerms,
  nearShadowRadius,
} from './renderer';
import {
  BIOME_THEMES,
  SHADER_ABI_VERSION,
  THEME_UNIFORM_FLOATS,
  THEME_UNIFORM_OFFSET,
  isBiomeThemeName,
  resolveBiomeTheme,
  writeThemeUniforms,
} from './theme';
import { autoRigAsset, exportRiggedGlb, generateRiggedPresetGlb } from './rigging';
import { FrameBufferPool, SimHost, type FramePacket, type TickRequest, type WorkerRequest, collectTransferables, serveSim } from './sim_worker';
import { startUpdater } from './updater';
import {
  type HudSnapshot,
  RENDER_UNIT_STRIDE_FLOATS,
  type RtsHud,
  VFX_STRIDE_FLOATS,
  type WasmSim,
} from './wasm';
import { UnitInterpolator, lerpAngle, unitSlotTag } from './unit_interp';
import * as sdk from './sdk';
import { MAX_WRECKS, WreckManager } from './wrecks';

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/** Programmatically builds a minimal valid skinned & animated glTF 2.0 `.glb` binary in memory. */
function buildTestSkinnedAnimatedGlb(): ArrayBuffer {
  // 3 vertices (1 triangle), 2 joints (node 0 = root, node 1 = child), 1 mesh node (node 2)
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0, 1,
  ]);
  // Vertex 0 & 1 bound to joint 0, vertex 2 bound to joint 1
  const joints = new Uint8Array([
    0, 0, 0, 0,
    0, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  const weights = new Float32Array([
    1, 0, 0, 0,
    1, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  const indices = new Uint16Array([0, 1, 2]);

  // 2 identity inverseBindMatrices (2 * 16 floats)
  const ibms = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);

  // Animation keyframes: t = [0, 1], joint 1 translates from [0,0,0] -> [2,0,0]
  const animTimes = new Float32Array([0, 1]);
  const animTrans = new Float32Array([
    0, 0, 0,
    2, 0, 0,
  ]);
  const animRot = new Float32Array([
    0, 0, 0, 1,
    0, 0.70710677, 0, 0.70710677,
  ]);

  const chunks: Array<{ bytes: Uint8Array; byteOffset: number; byteLength: number }> = [];
  let offset = 0;
  const pushChunk = (arr: ArrayBufferView): number => {
    const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    const alignedOffset = pad4(offset);
    chunks.push({ bytes: view, byteOffset: alignedOffset, byteLength: view.byteLength });
    offset = alignedOffset + view.byteLength;
    return chunks.length - 1;
  };

  const bvPos = pushChunk(positions);
  const bvNorm = pushChunk(normals);
  const bvUv = pushChunk(uvs);
  const bvJoints = pushChunk(joints);
  const bvWeights = pushChunk(weights);
  const bvIdx = pushChunk(indices);
  const bvIbm = pushChunk(ibms);
  const bvTimes = pushChunk(animTimes);
  const bvTrans = pushChunk(animTrans);
  const bvRot = pushChunk(animRot);

  const binLen = pad4(offset);
  const binBytes = new Uint8Array(binLen);
  for (const c of chunks) {
    binBytes.set(c.bytes, c.byteOffset);
  }

  const doc = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 2] }],
    nodes: [
      { children: [1] },
      { translation: [0, 0, 0] },
      { mesh: 0, skin: 0 },
    ],
    skins: [
      {
        joints: [0, 1],
        inverseBindMatrices: 6,
      },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
              JOINTS_0: 3,
              WEIGHTS_0: 4,
            },
            indices: 5,
            mode: 4,
          },
        ],
      },
    ],
    animations: [
      {
        name: 'slide_and_turn',
        samplers: [
          { input: 7, output: 8 },
          { input: 7, output: 9 },
        ],
        channels: [
          { sampler: 0, target: { node: 1, path: 'translation' } },
          { sampler: 1, target: { node: 0, path: 'rotation' } },
        ],
      },
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews: chunks.map((c) => ({
      buffer: 0,
      byteOffset: c.byteOffset,
      byteLength: c.byteLength,
    })),
    accessors: [
      { bufferView: bvPos, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: bvNorm, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: bvUv, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: bvJoints, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: bvWeights, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: bvIdx, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: bvIbm, componentType: 5126, count: 2, type: 'MAT4' },
      { bufferView: bvTimes, componentType: 5126, count: 2, type: 'SCALAR' },
      { bufferView: bvTrans, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: bvRot, componentType: 5126, count: 2, type: 'VEC4' },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(doc));
  const jsonPaddedLen = pad4(jsonRaw.byteLength);
  const jsonChunk = new Uint8Array(jsonPaddedLen);
  jsonChunk.fill(0x20); // JSON chunk padded with ASCII spaces per glTF 2.0 spec
  jsonChunk.set(jsonRaw, 0);

  const totalBytes = 12 + 8 + jsonPaddedLen + 8 + binLen;
  const out = new ArrayBuffer(totalBytes);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);

  // GLB Header
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true); // version 2
  dv.setUint32(8, totalBytes, true);

  // JSON Chunk
  dv.setUint32(12, jsonPaddedLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  u8.set(jsonChunk, 20);

  // BIN Chunk
  const binHeaderOff = 20 + jsonPaddedLen;
  dv.setUint32(binHeaderOff, binLen, true);
  dv.setUint32(binHeaderOff + 4, 0x004e4942, true); // 'BIN\0'
  u8.set(binBytes, binHeaderOff + 8);

  return out;
}

function makeMockCanvas(): HTMLCanvasElement {
  return {
    addEventListener: () => {},
    removeEventListener: () => {},
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => false,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: 1280,
      height: 720,
      right: 1280,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
});

describe('1. VFX constants parity & VisualParticleSystem', () => {
  test('exports non-colliding VFX kind constants (DROP_TRAIL=5, SKY_BEAM=6, DECAL=7)', () => {
    expect(VFX_DROP_TRAIL).toBe(5);
    expect(VFX_SKY_BEAM).toBe(6);
    expect(VFX_KIND_DECAL).toBe(7);
    expect(new Set([VFX_DROP_TRAIL, VFX_SKY_BEAM, VFX_KIND_DECAL]).size).toBe(3);
  });

  test('routes DROP_TRAIL (5), SKY_BEAM (6), and EXPLOSION (2) without colliding with DECAL (7), and wraps ring buffers', () => {
    const ps = new VisualParticleSystem();

    // Feed a drop trail (kind 5): spawns plasma sparks, NEVER decals
    const dropVfx = new Float32Array(VFX_STRIDE_FLOATS);
    dropVfx[1] = 20;
    dropVfx[4] = 10;
    dropVfx[9] = 0.95; // alpha
    dropVfx[10] = 2.0; // radius
    dropVfx[11] = VFX_DROP_TRAIL;
    for (let i = 0; i < 20; i++) {
      ps.reactToSimVfx(dropVfx, 1, 0.016);
    }
    expect(ps.getCounts().particles).toBeGreaterThan(0);
    expect(ps.getCounts().decals).toBe(0);

    // Feed sky beams (kind 6): spawns ion sparks, NEVER decals
    ps.clear();
    const beamVfx = new Float32Array(VFX_STRIDE_FLOATS);
    beamVfx[0] = 12;
    beamVfx[1] = 1;
    beamVfx[2] = -8;
    beamVfx[3] = 12;
    beamVfx[4] = 40;
    beamVfx[5] = -8;
    beamVfx[9] = 0.95;
    beamVfx[10] = 3.0;
    beamVfx[11] = VFX_SKY_BEAM;
    for (let i = 0; i < 30; i++) {
      ps.reactToSimVfx(beamVfx, 1, 0.016);
    }
    expect(ps.getCounts().particles).toBeGreaterThan(0);
    expect(ps.getCounts().decals).toBe(0);

    // Feed ground-level explosion (kind 2): spawns particles AND persistent decals (kind === 7)
    ps.clear();
    const expVfx = new Float32Array(VFX_STRIDE_FLOATS);
    expVfx[0] = 6;
    expVfx[1] = 1;
    expVfx[2] = -4;
    expVfx[9] = 0.95;
    expVfx[10] = 3.0;
    expVfx[11] = 2; // VFX_EXPLOSION
    for (let i = 0; i < 20; i++) {
      ps.reactToSimVfx(expVfx, 1, 0.016, () => 1.0);
    }
    expect(ps.getCounts().particles).toBeGreaterThan(0);
    expect(ps.getCounts().decals).toBeGreaterThan(0);

    const merged = ps.mergeWithSimVfx(beamVfx, 1);
    // Particles are drawn from the GPU ring, so only sim VFX and decals are merged.
    expect(merged.count).toBe(1 + ps.getCounts().decals);
    // First entry preserves sim VFX (kind 6), last entry is decal (kind 7)
    expect(merged.data[11]).toBe(VFX_SKY_BEAM);
    expect(merged.data[(merged.count - 1) * VFX_STRIDE_FLOATS + 11]).toBe(VFX_KIND_DECAL);

    // Decal ring buffer wraps cleanly at MAX_DECALS
    ps.clear();
    for (let i = 0; i < MAX_DECALS + 40; i++) {
      ps.spawnDecal(i * 2, 0, 0, 1.5);
    }
    expect(ps.getCounts().decals).toBe(MAX_DECALS);
    // One on top of another renews it
    ps.clear();
    ps.spawnDecal(0, 0, 0, 2, 0.04, 0.03, 0.03, 0.85, 30);
    ps.reactToSimVfx(new Float32Array(0), 0, 29);
    ps.spawnDecal(1, 0, 0.5, 3, 0.04, 0.03, 0.03, 0.85, 30);
    ps.spawnDecal(5, 0, 0, 2, 0.04, 0.03, 0.03, 0.85, 30);
    ps.reactToSimVfx(new Float32Array(0), 0, 2);
    expect(ps.getCounts().decals).toBe(2);

    // Particle pool caps cleanly at MAX_PARTICLES and ages out
    for (let i = 0; i < MAX_PARTICLES + 200; i++) {
      ps.spawnTracer(0, 1, 0, 10, 0, 0, 1, 1, 1, 0.1, 0.2);
    }
    expect(ps.getCounts().particles).toBe(MAX_PARTICLES);
    ps.reactToSimVfx(new Float32Array(0), 0, 0.5);
    expect(ps.getCounts().particles).toBe(0);
  });

  test('stages only newly spawned particles for the GPU, wrapping around the ring', () => {
    const ps = new VisualParticleSystem();
    const tracer = (life: number): void => ps.spawnTracer(1, 2, 3, 4, 5, 6, 1, 0.5, 0, 0.1, life);

    for (let i = 0; i < 10; i++) tracer(1);
    let frame = ps.takeGpuFrame();
    expect([frame.spawnStart, frame.spawnCount, frame.slotCount, frame.liveCount]).toEqual([0, 10, 10, 10]);
    expect(Array.from(frame.data.subarray(0, 8))).toEqual([1, 2, 3, 0, 4, 5, 6, 1]);
    expect(new Uint32Array(frame.data.buffer)[12]).toBe(0xff0080ff); // little-endian rgba8

    // Nothing new: no upload, but the GPU still gets the time step.
    ps.reactToSimVfx(new Float32Array(0), 0, 0.25);
    frame = ps.takeGpuFrame();
    expect([frame.spawnCount, frame.liveCount, frame.dt]).toEqual([0, 10, 0.25]);
    expect(ps.takeGpuFrame().dt).toBe(0);

    // Fill up to 4 slots short of the end, then spawn across the wrap.
    for (let i = 10; i < GPU_MAX_PARTICLES - 4; i++) tracer(1);
    ps.takeGpuFrame();
    for (let i = 0; i < 9; i++) tracer(2);
    frame = ps.takeGpuFrame();
    expect([frame.spawnStart, frame.spawnCount]).toEqual([GPU_MAX_PARTICLES - 4, 9]);
    expect([frame.slotCount, frame.liveCount]).toEqual([GPU_MAX_PARTICLES, GPU_MAX_PARTICLES]);

    // The short-lived particles expire first; replaced ones were not counted twice.
    ps.reactToSimVfx(new Float32Array(0), 0, 1.1);
    expect(ps.getCounts().particles).toBe(9);
    ps.reactToSimVfx(new Float32Array(0), 0, 1.0);
    expect(ps.takeGpuFrame().slotCount).toBe(0);
  });

  test('bounds the particles one frame of heavy combat can spawn', () => {
    const ps = new VisualParticleSystem();
    const count = 4000;
    const vfx = new Float32Array(count * VFX_STRIDE_FLOATS);
    for (let i = 0; i < count; i++) {
      const o = i * VFX_STRIDE_FLOATS;
      vfx[o] = vfx[o + 3] = i * 20; // apart, or they would be one explosion and crowd each other
      vfx[o + 9] = 0.95;
      vfx[o + 10] = 3;
      vfx[o + 11] = 2; // VFX_EXPLOSION
    }
    ps.reactToSimVfx(vfx, count, 0.016);
    const { spawnCount } = ps.takeGpuFrame();
    expect(spawnCount).toBeGreaterThanOrEqual(MAX_EVENT_SPAWNS_PER_FRAME);
    expect(spawnCount).toBeLessThan(MAX_EVENT_SPAWNS_PER_FRAME + 64); // at most one burst over
    // The ones that found no room play in the next frame
    ps.reactToSimVfx(vfx, count, 0.016);
    expect(ps.takeGpuFrame().spawnCount).toBeGreaterThanOrEqual(MAX_EVENT_SPAWNS_PER_FRAME);
  });

  /** An explosion of 3.5 m, or another kind, at `x`. */
  const vfxAt = (x: number, kind = 2): Float32Array =>
    new Float32Array([x, 1, 0, x, 3, 0, 1, 0.6, 0.2, 0.95, 1.225, kind]);
  const spawnedKinds = (ps: VisualParticleSystem): number[] => {
    const frame = ps.takeGpuFrame();
    return Array.from({ length: frame.spawnCount }, (_, i) => frame.data[((frame.spawnStart + i) % frame.capacity) * 16 + 13]!);
  };

  test('plays an explosion once, whatever the frame rate', () => {
    for (const fps of [20, 60, 240]) {
      const ps = new VisualParticleSystem({ explosion: [{ look: 'smoke', count: 5, size: [1, 1], life: [1, 1], gravity: 0, drag: 0 }] });
      const vfx = vfxAt(5);
      let spawned = 0;
      for (let i = 0; i < fps * 0.3; i++) {
        vfx[1] = 1 + i / fps; // the blast rises while it lasts
        ps.reactToSimVfx(vfx, 1, 1 / fps);
        spawned += ps.takeGpuFrame().spawnCount;
      }
      // All layers but the tails of the burning chunks, which go on
      expect(spawned).toBe(5);
      // Gone and back again is another explosion
      ps.reactToSimVfx(vfx, 0, 1 / fps);
      ps.reactToSimVfx(vfx, 1, 1 / fps);
      expect(ps.takeGpuFrame().spawnCount).toBeGreaterThan(0);
    }
  });

  test('sheds trails by time, not by frame', () => {
    const perSecond = (fps: number): number => {
      const ps = new VisualParticleSystem();
      let spawned = 0;
      for (let i = 0; i < fps * 4; i++) {
        ps.reactToSimVfx(vfxAt(0, VFX_SKY_BEAM), 1, 1 / fps);
        spawned += ps.takeGpuFrame().spawnCount;
      }
      return spawned / 4;
    };
    expect(Math.abs(perSecond(30) / perSecond(240) - 1)).toBeLessThan(0.15);
  });

  test('a game replaces the effects it wants to, and keeps the others', () => {
    const ps = new VisualParticleSystem({
      explosion: [{ look: 'streak', count: 3, size: [1, 1], life: [1, 1], gravity: 0, drag: 0 }],
    });
    ps.reactToSimVfx(vfxAt(0), 1, 0.016);
    expect(spawnedKinds(ps)).toEqual([VFX_TRACER, VFX_TRACER, VFX_TRACER]);
    ps.reactToSimVfx(vfxAt(0, VFX_MUZZLE), 1, 0.016);
    expect(spawnedKinds(ps).length).toBeGreaterThan(0);
  });

  test('spends fewer, larger puffs on distant explosions', () => {
    const burst = (viewerX: number): { puffs: number; size: number } => {
      const ps = new VisualParticleSystem();
      ps.reactToSimVfx(vfxAt(0), 1, 0.016, undefined, [viewerX, 0, 0]);
      const { data, spawnCount } = ps.takeGpuFrame();
      const sizes = Array.from({ length: spawnCount }, (_, i) => data.subarray(i * 16, i * 16 + 16))
        .filter((p) => p[13] === VFX_FIRE)
        .map((p) => p[9]!);
      return { puffs: sizes.length, size: sizes[0]! };
    };
    const near = burst(40);
    const far = burst(280);
    expect(far.puffs).toBeLessThan(near.puffs / 2);
    expect(far.size).toBeGreaterThan(near.size * 1.5);
  });

  test('explosions crowded together leave less smoke each, until the place has cleared', () => {
    const ps = new VisualParticleSystem();
    const smoke = (x: number): number => {
      let n = 0;
      for (let i = 0; i < 8; i++) {
        ps.spawnExplosionBurst(x, 0, 0, 1, false);
        n += spawnedKinds(ps).filter((kind) => kind === VFX_SMOKE).length;
      }
      return n;
    };
    const first = smoke(0);
    expect(smoke(0)).toBeLessThan(first * 0.7);
    expect(Math.abs(smoke(500) - first)).toBeLessThan(first * 0.25); // elsewhere there is none yet
    ps.reactToSimVfx(new Float32Array(0), 0, 10);
    expect(Math.abs(smoke(0) - first)).toBeLessThan(first * 0.25);
  });

  const layer = (fields: Partial<ParticleLayer> = {}): ParticleLayer => ({ look: 'glow', count: 0, size: [1, 1], life: [1, 1], gravity: 0, drag: 0, ...fields });
  const nothing = new Float32Array(0);

  test('an emitter spawns its rate at any frame rate, without gaps when it moves, until stopped', () => {
    for (const fps of [15, 60, 200]) {
      const ps = new VisualParticleSystem();
      const emitter = ps.play([layer({ rate: 100, count: 7 })], 0, 0, 0);
      expect(ps.takeGpuFrame().spawnCount).toBe(7);
      const xs: number[] = [];
      for (let i = 1; i <= fps; i++) {
        emitter.moveTo((i / fps) * 50, 0, 0);
        ps.reactToSimVfx(nothing, 0, 1 / fps);
        const { data, spawnStart, spawnCount } = ps.takeGpuFrame();
        for (let k = 0; k < spawnCount; k++) xs.push(data[(spawnStart + k) * 16]!);
      }
      expect(Math.abs(xs.length - 100)).toBeLessThanOrEqual(1);
      xs.sort((a, b) => a - b);
      const gaps = xs.slice(1).map((x, i) => x - xs[i]!);
      expect(Math.max(...gaps)).toBeLessThan(2.5); // 0.5 m apart on average
      emitter.stop();
      ps.reactToSimVfx(nothing, 0, 0.5);
      expect(ps.takeGpuFrame().spawnCount).toBe(0);
    }
  });

  test('an emitter ends by itself after `seconds`, and with the battle', () => {
    const ps = new VisualParticleSystem();
    const timed = ps.play([layer({ rate: 60 })], 0, 0, 0, { seconds: 0.5 });
    let spawned = 0;
    for (let i = 0; i < 60; i++) {
      ps.reactToSimVfx(nothing, 0, 1 / 60);
      spawned += ps.takeGpuFrame().spawnCount;
    }
    expect(timed.playing).toBe(false);
    expect(Math.abs(spawned - 30)).toBeLessThanOrEqual(1);
    const endless = ps.play([layer({ rate: 60 })], 0, 0, 0);
    ps.clear();
    expect(endless.playing).toBe(false);
  });

  test('bounds what emitters spawn in one frame', () => {
    const ps = new VisualParticleSystem();
    for (let i = 0; i < 20; i++) ps.play([layer({ rate: 20000 })], i, 0, 0);
    ps.reactToSimVfx(nothing, 0, 1);
    expect(ps.takeGpuFrame().spawnCount).toBeLessThanOrEqual(8192);
  });

  test('a layer with a trail leaves it along its flight and stops at the ground', () => {
    const ps = new VisualParticleSystem();
    const effect: ParticleEffect = [layer({ look: 'debris', count: 1, life: [2, 2], rise: [10, 10], gravity: 20, collide: 'die', trail: [layer({ look: 'smoke', rate: 60 })] })];
    ps.emit(effect, 0, 5, 0);
    ps.takeGpuFrame();
    const ys: number[] = [];
    for (let i = 0; i < 120; i++) {
      ps.reactToSimVfx(nothing, 0, 1 / 60, () => 5);
      const { data, spawnStart, spawnCount } = ps.takeGpuFrame();
      for (let k = 0; k < spawnCount; k++) ys.push(data[(spawnStart + k) * 16 + 1]!);
    }
    expect(Math.max(...ys)).toBeGreaterThan(7); // 2.5 m up and back in one second
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(4.99);
    expect(ys.length).toBeGreaterThan(50);
    expect(ys.length).toBeLessThan(66);
  });

  test('starts particles in the shape, and sends them along the cone', () => {
    const burst = (fields: Partial<ParticleLayer>): number[][] => {
      const ps = new VisualParticleSystem();
      ps.emit([layer({ count: 400, ...fields })], 0, 0, 0, { dir: [0, 0, 1] });
      const { data } = ps.takeGpuFrame();
      return Array.from({ length: 400 }, (_, i) => Array.from(data.subarray(i * 16, i * 16 + 8)));
    };
    for (const p of burst({ shape: 'ring', spread: 3 })) expect(Math.hypot(p[0]!, p[2]!)).toBeCloseTo(3, 4);
    const ball = burst({ shape: 'ball', spread: 3 });
    for (const p of ball) expect(Math.hypot(p[0]!, p[1]!, p[2]!)).toBeLessThanOrEqual(3.001);
    expect(ball.some((p) => p[1]! < -1.5) && ball.some((p) => p[1]! > 1.5)).toBe(true);
    const aimed = burst({ forward: [10, 10], cone: 20 }).map((p) => p[6]! / 10);
    expect(Math.min(...aimed)).toBeGreaterThanOrEqual(Math.cos((20 * Math.PI) / 180) - 1e-4);
    expect(Math.min(...aimed)).toBeLessThan(0.97);
    // Waiting particles have an age below 0
    for (const p of burst({ delay: [0.5, 1] })) expect(p[3]!).toBeLessThanOrEqual(-0.5);
  });

  test('bakes curves into the style table and reuses the rows of layers long gone', () => {
    const out = new Float32Array(PARTICLE_STYLE_FLOATS);
    packParticleStyle(layer({ sizeCurve: [[0, 0], [0.5, 1], [1, 0]], colorCurve: [[0, 1, 0, 0], [1, 0, 0, 1]], opacityCurve: [[0, 1]], collide: 'slide' }), out, 0);
    expect(out[3]).toBe(2);
    expect(out[20]).toBe(0);
    expect(out[20 + 7]!).toBeGreaterThan(0.9);
    expect(out[20 + CURVE_SAMPLES - 1]).toBeCloseTo(0, 5);
    expect(Array.from(out.subarray(36, 40))).toEqual([1, 0, 0, 1]);
    expect(Array.from(out.subarray(96, 100))).toEqual([0, 0, 1, 1]);
    // Fire is out after 0.45 of its life, or after the share the layer gives
    packParticleStyle(layer({ look: 'fire' }), out, 0);
    expect(1.035 / out[17]!).toBeCloseTo(0.45, 5);
    packParticleStyle(layer({ look: 'fire', burn: 0.9 }), out, 0);
    expect(1.035 / out[17]!).toBeCloseTo(0.9, 5);
    expect(sampleCurve([[0.2, 3], [0.2, 5]], 0.2)).toBe(3);
    expect(sampleCurve([[0.2, 3], [0.6, 5]], 0.9)).toBe(5);

    const table = new ParticleStyleTable();
    const layers = Array.from({ length: MAX_PARTICLE_STYLES }, () => layer());
    layers.forEach((l, i) => table.rowOf(l, i === 40 ? 1 : 100 + i));
    expect(table.takeDirty()).toEqual([0, MAX_PARTICLE_STYLES]);
    expect(table.rowOf(layers[7]!, 5)).toBe(7);
    expect(table.takeDirty()).toEqual([0, 0]);
    expect(table.rowOf(layer(), 200)).toBe(40);
    expect(table.takeDirty()).toEqual([40, 41]);
  });

  test('reads effects back from JSON and says what is wrong with a bad one', () => {
    for (const [name, effect] of Object.entries(DEFAULT_PARTICLE_EFFECTS)) {
      expect(effectFromJson(effectToJson(name, effect))).toEqual({ name, effect });
      expect(effectSeconds(effect)).toBeGreaterThan(0);
    }
    const bad = (fields: object, message: RegExp): void => expect(() => parseParticleEffect([{ ...layer(), ...fields }])).toThrow(message);
    bad({ look: 'lava' }, /\[0\]\.look must be one of/);
    bad({ life: [0, 1] }, /life must be a number from 0\.02 to 30/);
    bad({ size: 1 }, /size must be 2 numbers/);
    bad({ rate: 1e9 }, /rate must be a number/);
    bad({ drag: null }, /drag must be a number/);
    bad({ sizeCurve: [[0.5, 1], [0.2, 1]] }, /in order/);
    bad({ trail: [layer({ trail: [] })] }, /cannot have a trail of its own/);
    bad({ colour: [1, 1, 1] }, /not a field/);
    bad({ toString: 1 }, /toString is not a field/);
    expect(() => parseParticleEffect([{ look: 'glow' }])).toThrow(/count is missing/);
    expect(() => parseParticleEffect({})).toThrow(/must be a list/);
  });

  test('accepts effects within effects, and says which are not possible', () => {
    const ribbon = layer({ look: 'ribbon' });
    const nest = (levels: number): ParticleLayer => layer(levels > 0 ? { onEnd: [nest(levels - 1)] } : {});
    for (const good of [{ trail: [ribbon, layer()], onHit: [layer({ trail: [ribbon] })] }, { onEnd: [nest(2)] }]) {
      const effect = [layer(good)];
      expect(parseParticleEffect(JSON.parse(JSON.stringify(effect)))).toEqual(effect);
    }
    for (const effect of [...Object.values(DEFAULT_PARTICLE_EFFECTS), ...Object.values(PRESETS)]) expect(parseParticleEffect(effect)).toEqual(effect);
    const bad = (fields: object, message: RegExp): void => expect(() => parseParticleEffect([{ ...layer(), ...fields }])).toThrow(message);
    bad({ trail: [ribbon, ribbon] }, /effect\[0\]\.trail has more than one ribbon/);
    bad({ onHit: [layer({ trail: [layer()] })] }, /onHit\[0\]\.trail: in onHit and onEnd it can only be a ribbon/);
    bad({ onEnd: [nest(3)] }, /more than 3 effects deep/);
  });

  test('links the styles of effects within effects, also after their rows went to others', () => {
    const table = new ParticleStyleTable();
    const parts = [layer({ count: 2 }), layer({ count: 3, trail: [layer({ look: 'ribbon', life: [7, 7] })] })];
    const parent = layer({ onHit: parts, onEnd: [layer({ count: 5 })] });
    const field = (row: number, at: number): number => table.data[row * PARTICLE_STYLE_FLOATS + at]!;
    const check = (row: number): void => {
      const first = field(row, 100);
      const second = field(first, 102);
      expect([field(first, 104), field(second, 104), field(second, 102), field(field(row, 101), 104)]).toEqual([2, 3, -1, 5]);
      expect(field(field(second, 18), 117)).toBe(7);
      expect(field(row, 18)).toBe(-1);
    };
    check(table.rowOf(parent, 1));
    // The parent's row stays in use while those of its parts are needed by others
    for (let i = 0; i < MAX_PARTICLE_STYLES * 2; i++) {
      table.rowOf(layer(), 100 + i);
      if (i % 50 === 0) check(table.rowOf(parent, 100 + i));
    }
    // Alone, the same layer is not part of a list
    expect(field(table.rowOf(parts[0]!, 9999), 102)).toBe(-1);
  });

  test('keeps the GPU at work until what it spawned itself is gone', () => {
    const ps = new VisualParticleSystem();
    const step = (dt: number) => {
      ps.reactToSimVfx(new Float32Array(0), 0, dt);
      return ps.takeGpuFrame();
    };
    ps.emit([layer({ count: 1, life: [0.5, 0.5], onEnd: [layer({ count: 9, life: [1, 1], onEnd: [layer({ look: 'heat', count: 1, life: [1, 1] })] })] })], 0, 0, 0);
    const first = step(0.1);
    expect([first.births, first.heat]).toEqual([true, true]);
    const { epoch } = first;
    step(1.5);
    expect(ps.getCounts().particles).toBe(0);
    expect([step(0.5).births, step(0).epoch]).toEqual([true, epoch]);
    step(0.6);
    expect([step(0).births, step(0).heat, step(0).epoch]).toEqual([false, false, epoch + 1]);
  });

  test('leads a ribbon behind an emitter, and lets it fade when that stops', () => {
    const ps = new VisualParticleSystem();
    const step = (dt: number) => {
      ps.reactToSimVfx(new Float32Array(0), 0, dt);
      return ps.takeGpuFrame();
    };
    const flyer = ps.play([layer({ look: 'ribbon', life: [2, 2] })], 1, 2, 3);
    expect(ps.getCounts().particles).toBe(0);
    let at = [1, 2, 3];
    let age = 0;
    for (let i = 1; i <= 5; i++) {
      flyer.moveTo(1 + i, 2, 3 - i * i);
      const frame = step(0.1);
      expect([frame.leaderCount, frame.ribbonCount]).toEqual([1, 1]);
      const [x, y, z, a, vx, vy, vz] = frame.leaders as unknown as [number, number, number, number, number, number, number];
      expect([x, y, z].map((v) => Math.round(v * 1e3) / 1e3)).toEqual(at);
      expect(a).toBeCloseTo(age, 5);
      // The GPU moves it, and so draws the way in between
      at = [x + vx * 0.1, y + vy * 0.1, z + vz * 0.1].map((v) => Math.round(v * 1e3) / 1e3);
      expect(at).toEqual([1 + i, 2, 3 - i * i]);
      age += 0.1;
    }
    flyer.stop();
    const ended = step(0.1);
    expect([ended.leaderCount, ended.leaders[7]]).toEqual([1, 0]);
    expect([step(1).leaderCount, step(0).ribbonCount]).toEqual([0, 1]);
    step(1.2);
    expect(step(0).ribbonCount).toBe(0);
  });

  test('the shaders keep as many particles and ribbons as the host', () => {
    const code = readFileSync(new URL('../../../engine/render/shaders/particles_compute.wgsl', import.meta.url), 'utf8');
    const constant = (name: string): number => Number(new RegExp(`const ${name}: u32 = (\\d+)u`).exec(code)![1]);
    expect([constant('RING_SLOTS'), constant('LEADER_SLOTS'), constant('HOST_RIBBONS'), constant('BORN_RIBBONS'), constant('MAX_IN_VIEW')])
      .toEqual([GPU_MAX_PARTICLES, MAX_RIBBON_LEADERS, MAX_RIBBONS, MAX_GPU_RIBBONS, MAX_IN_VIEW]);
  });

  test('the shader splits the particles into the batches the host draws', () => {
    const particlesCode = readFileSync(new URL('../../../engine/render/shaders/particles_compute.wgsl', import.meta.url), 'utf8');
    const starts = /BATCH_STARTS = array<u32, BATCHES \+ 1u>\(([^)]*)\)/.exec(particlesCode)![1]!.split(', ').map((n) => parseInt(n));
    expect(starts.slice(0, -1)).toEqual([...PARTICLE_BATCH_STARTS]);
    expect(Number(/BATCHES: u32 = (\d+)u/.exec(particlesCode)![1])).toBe(PARTICLE_BATCH_STARTS.length);
    expect([720, 1080, 1440, 2160].map(particleLayerScale)).toEqual([2, 2, 3, 4]);
  });

  test('the GPU sort puts any number of particles in order', () => {
    expect([sortSize(1), sortSize(256), sortSize(257), sortSize(GPU_MAX_PARTICLES)]).toEqual([256, 256, 512, GPU_MAX_PARTICLES]);
    for (const count of [256, 512, 4096]) {
      const keys = Array.from({ length: count }, (_, i) => Math.imul(i + 1, 0x9e3779b1) >>> 20);
      const sorted = [...keys].sort((a, b) => a - b);
      const swap = (a: number, b: number): void => {
        if (keys[a]! > keys[b]!) [keys[a], keys[b]] = [keys[b]!, keys[a]!];
      };
      // The same pairs as in particles_compute.wgsl; a whole block is sorted within one workgroup
      for (const step of sortSteps(count)) {
        if (!('size' in step)) {
          for (let at = 0; at < count; at += SORT_LOCAL) {
            const block = keys.slice(at, at + SORT_LOCAL).sort((a, b) => a - b);
            keys.splice(at, SORT_LOCAL, ...block);
          }
          continue;
        }
        const half = step.size / 2;
        for (let n = 0; n < count / 2; n++) {
          const start = Math.floor(n / half) * step.size;
          const i = n % half;
          if (step.kind === 'mirrored') swap(start + i, start + step.size - 1 - i);
          else swap(start + i, start + i + half);
        }
      }
      expect(keys).toEqual(sorted);
    }
  });
});

describe('2. gltf_pbr.ts: GLB parsing, animation sampling & vertex skinning', () => {
  test('parses skinned/animated GLB, samples TRS clip, and evaluates skinned vertices', () => {
    const glb = buildTestSkinnedAnimatedGlb();
    const asset = parseGlbPbrAsset(glb);

    expect(asset.vertices.length).toBe(3 * 9);
    expect(Array.from(asset.indices)).toEqual([0, 1, 2]);
    expect(asset.hasUvs).toBe(true);
    expect(asset.skins.length).toBe(1);
    expect(asset.skins[0]!.joints).toEqual([0, 1]);
    expect(asset.skinning).toBeDefined();
    expect(asset.skinning!.joints.length).toBe(3 * 4);
    expect(asset.skinning!.weights.length).toBe(3 * 4);
    expect(asset.animations.length).toBe(1);
    expect(asset.animations[0]!.name).toBe('slide_and_turn');
    expect(asset.animations[0]!.duration).toBeCloseTo(1.0, 5);

    // Sample clip at t = 0.5 -> joint 1 translates to [1, 0, 0]
    const sampled = sampleAnimationClip(asset.animations[0]!, 0.5);
    const joint1 = sampled.get(1);
    expect(joint1).toBeDefined();
    expect(joint1!.translation[0]).toBeCloseTo(1.0, 4);
    expect(joint1!.matrix[12]).toBeCloseTo(1.0, 4);

    // Verify evaluateSkinnedVertices deforms vertex 2 (bound to joint 1) at t = 0.5
    const outVerts = new Float32Array(asset.vertices.length);
    const dst = evaluateSkinnedVertices(asset, 0.5, outVerts);
    // Vertex 2 (index 2, offset 18) is bound to joint 1 which shifted by +1.0 on X
    expect(dst[18]).toBeGreaterThan(asset.vertices[18]! + 0.5);
  });
});

describe('3. AssetManager: dedupe, refcounting, manifest resolution & fallback', () => {
  test('deduplicates concurrent in-flight fetches and manages refcounts & eviction', async () => {
    const glbBytes = buildTestSkinnedAnimatedGlb();
    let fetchCalls = 0;

    globalThis.fetch = (async () => {
      fetchCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(glbBytes.slice(0), { status: 200 });
    }) as unknown as typeof fetch;

    const mgr = new AssetManager();
    const [a, b, c] = await Promise.all([
      mgr.acquireMesh('/models/unit.glb'),
      mgr.acquireMesh('/models/unit.glb'),
      mgr.acquireMesh('/models/unit.glb'),
    ]);

    expect(fetchCalls).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a.isFallback).toBe(false);
    expect(mgr.getRefCount('/models/unit.glb', 'mesh')).toBe(3);

    expect(mgr.release('/models/unit.glb', 'mesh')).toBe(2);
    expect(mgr.evictUnused()).toBe(0);
    expect(mgr.release('/models/unit.glb', 'mesh')).toBe(1);
    expect(mgr.release('/models/unit.glb', 'mesh')).toBe(0);
    expect(mgr.evictUnused()).toBe(1);
    expect(mgr.getStats().cached).toBe(0);
  });

  test('resolves JSON manifest LOD entries and falls back to procedural mesh on failed fetch', async () => {
    globalThis.fetch = (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;

    const mgr = new AssetManager();
    await mgr.loadManifest({
      version: 1,
      baseUrl: '/assets/units',
      assets: {
        heavy_tank: {
          uri: 'tank_lod0.glb',
          kind: 'mesh',
          fallbackKind: 0,
          lod: {
            lod0: 'tank_lod0.glb',
            lod1: 'tank_lod1.glb',
            lod2: 'tank_lod2.glb',
            distances: [60, 140],
          },
        },
      },
    });

    expect(mgr.resolveUri('heavy_tank', 0).uri).toBe('/assets/units/tank_lod0.glb');
    expect(mgr.resolveUri('heavy_tank', 1).uri).toBe('/assets/units/tank_lod1.glb');
    expect(mgr.resolveUri('heavy_tank', 2).uri).toBe('/assets/units/tank_lod2.glb');

    const fallbackMesh = await mgr.acquireMesh('heavy_tank', 1);
    expect(fallbackMesh.isFallback).toBe(true);
    expect(fallbackMesh.vertices.length).toBeGreaterThan(0);
    expect(fallbackMesh.indices.length).toBeGreaterThan(0);
  });

  test('acquireMeshLodSet loads 3-tier LODs from a fetched manifest by key or LOD0 URI', async () => {
    const glb = buildTestSkinnedAnimatedGlb();
    const requested: string[] = [];
    let missing = '';
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      if (url.endsWith('manifest.json')) {
        return Response.json({
          version: 1,
          assets: {
            turtle: {
              uri: 'turtle_lod0.glb',
              kind: 'mesh',
              lod: { lod0: 'turtle_lod0.glb', lod1: 'turtle_lod1.glb', lod2: 'turtle_lod2.glb', distances: [75, 165] },
              fallbackKind: 1,
            },
          },
        });
      }
      return url === missing ? new Response('', { status: 404 }) : new Response(glb.slice(0));
    }) as unknown as typeof fetch;

    const uri = '/models/turtle_lod0.glb';
    expect(manifestUrlForMesh(uri)).toBe('/models/manifest.json');
    expect(manifestUrlForMesh('turtle')).toBe('manifest.json');
    expect(manifestUrlForMesh('/models/plain.glb')).toBeNull();

    const mgr = new AssetManager();
    await mgr.loadManifest(manifestUrlForMesh(uri)!);
    const byKey = await mgr.acquireMeshLodSet('turtle');
    expect(requested.slice(1).sort()).toEqual([0, 1, 2].map((n) => `/models/turtle_lod${n}.glb`));
    expect([byKey.lod0, byKey.lod1, byKey.lod2].map((m) => m?.isFallback)).toEqual([false, false, false]);

    // The LOD0 URI finds the same entry and the same cached meshes.
    const byUri = await mgr.acquireMeshLodSet(uri);
    expect(byUri.lod2).toBe(byKey.lod2!);
    expect(mgr.getRefCount('turtle', 'mesh', 2)).toBe(2);

    // Without a manifest entry only LOD0 loads, and a missing tier is dropped instead of faked.
    const plain = await mgr.acquireMeshLodSet('/models/plain.glb', 2);
    expect([plain.lod1, plain.lod2]).toEqual([undefined, undefined]);
    missing = '/models/turtle_lod1.glb';
    const fresh = new AssetManager();
    await fresh.loadManifest('/models/manifest.json');
    const partial = await fresh.acquireMeshLodSet('turtle');
    expect(partial.lod0.isFallback).toBe(false);
    expect(partial.lod1).toBeUndefined();
    expect(partial.lod2).toBeDefined();
    expect(fresh.getRefCount('turtle', 'mesh', 1)).toBe(0);
  });

  test('sharp shadows reach further as the camera backs off', () => {
    for (const close of [0, 14, 60]) expect(nearShadowRadius(close, 260)).toBe(38);
    let last = 38;
    for (let distance = 62; distance < 400; distance += 2) {
      const radius = nearShadowRadius(distance, 260);
      expect(radius).toBeGreaterThanOrEqual(Math.min(distance * 0.62, 260) - 1e-6);
      expect(radius).toBeLessThanOrEqual(Math.min(distance * 0.62 * 1.2, 260) + 1e-6);
      expect(radius).toBeGreaterThanOrEqual(last);
      last = radius;
    }
    // A camera that backs off slowly changes them a few times, not in every frame
    expect(new Set(Array.from({ length: 200 }, (_, i) => nearShadowRadius(60 + i, 260))).size).toBeLessThan(10);
  });

  test('renderer helpers keep LODs aligned with LOD0 and pick light shadow casters', () => {
    const skinned = parseGlbPbrAsset(buildTestSkinnedAnimatedGlb());
    const base = { ...skinned, normOffset: [0, 0, 0] as [number, number, number], normScale: [2, 4, 1] as [number, number, number] };
    const lod = {
      ...skinned,
      vertices: new Float32Array([0.5, 1, 0.5, 0, 1, 0, 0, 0, 0]),
      indices: new Uint32Array([0, 0, 0]),
      normOffset: [0, 0, 0] as [number, number, number],
      normScale: [1, 2, 1] as [number, number, number],
    };
    // The model-space corner (0.5, 2, 0.5): uniform scale under a skinned base, unit box under a static one.
    expect(Array.from(alignLodToBase(base, lod).vertices.slice(0, 3))).toEqual([0.125, 0.5, 0.125]);
    expect(Array.from(alignLodToBase({ ...base, skins: [] }, lod).vertices.slice(0, 3))).toEqual([0.25, 0.5, 0.5]);

    expect(selectShadowLodTier('far', 0, 30000, 3600, true)).toBe(2);
    expect(selectShadowLodTier('far', 0, 30000, 3600, false)).toBe(1);
    expect(selectShadowLodTier('far', 2, 30000, 3600, false)).toBe(2);
    expect(selectShadowLodTier('near', 0, 30000, 3600, true)).toBe(1);
    expect(selectShadowLodTier('near', 0, 6000, 3600, true)).toBe(0);
    expect(selectShadowLodTier('near', 0, 30000, 30000, false)).toBe(0);
    expect(selectShadowLodTier('near', 2, 30000, 3600, true)).toBe(2);
  });
});

describe('4. InputActionMap: defaults, rebind, matches & JSON round-trip', () => {
  test('supports default bindings, rebinding, matching, and exportJson/importJson round-trip', () => {
    const map = new InputActionMap({ storageKey: null });

    expect(map.matches('panUp', { code: 'KeyW' })).toBe(true);
    expect(map.matches('panUp', { code: 'ArrowUp' })).toBe(true);
    expect(map.matches('orbitLeft', { code: 'KeyQ' })).toBe(true);
    expect(map.matches('pause', { code: 'Space' })).toBe(true);

    map.rebind('panUp', ['KeyI']);
    map.rebind('orbitRight', 'KeyP');
    expect(map.matches('panUp', { code: 'KeyI' })).toBe(true);
    expect(map.matches('panUp', { code: 'KeyW' })).toBe(false);
    expect(map.matches('orbitRight', { code: 'KeyP' })).toBe(true);

    const exported = map.exportJson();
    const restored = new InputActionMap({ storageKey: null });
    expect(restored.importJson(exported)).toBe(true);
    expect(restored.matches('panUp', { code: 'KeyI' })).toBe(true);
    expect(restored.matches('panUp', { code: 'KeyW' })).toBe(false);
    expect(restored.matches('orbitRight', { code: 'KeyP' })).toBe(true);

    expect(restored.importJson('{not valid json')).toBe(false);
  });
});

describe('5. TacticalCamera: InputActionMap integration & trauma decay', () => {
  test('honors rebound InputActionMap pan/orbit keys and decays addTrauma over time', () => {
    const map = new InputActionMap({ storageKey: null });
    map.rebind('panUp', 'KeyI');
    map.rebind('orbitRight', 'KeyP');

    const cam = new TacticalCamera(makeMockCanvas(), map);
    cam.update(0.016, 16 / 9);
    const startPose = cam.getPose();

    // Old default KeyW should NOT pan once rebound to KeyI
    cam.onKeyDown({ code: 'KeyW' } as KeyboardEvent);
    cam.update(0.1, 16 / 9);
    cam.onKeyUp({ code: 'KeyW' } as KeyboardEvent);
    const afterOldKey = cam.getPose();
    expect(afterOldKey.targetX).toBeCloseTo(startPose.targetX, 4);
    expect(afterOldKey.targetZ).toBeCloseTo(startPose.targetZ, 4);

    // Rebound KeyI SHOULD pan
    cam.onKeyDown({ code: 'KeyI' } as KeyboardEvent);
    cam.update(0.1, 16 / 9);
    cam.onKeyUp({ code: 'KeyI' } as KeyboardEvent);
    const afterReboundPan = cam.getPose();
    const panDist = Math.hypot(
      afterReboundPan.targetX - startPose.targetX,
      afterReboundPan.targetZ - startPose.targetZ,
    );
    expect(panDist).toBeGreaterThan(0.5);

    // Rebound KeyP SHOULD orbit yaw positively
    cam.onKeyDown({ code: 'KeyP' } as KeyboardEvent);
    cam.update(0.1, 16 / 9);
    cam.onKeyUp({ code: 'KeyP' } as KeyboardEvent);
    expect(cam.getPose().yaw).toBeGreaterThan(afterReboundPan.yaw);

    // addTrauma adds shake and decays quadratically down to 0
    cam.addTrauma(0.6);
    expect(cam.getTrauma()).toBeCloseTo(0.6, 5);
    const eyeBefore = Float32Array.from(cam.eye);
    cam.update(0.05, 16 / 9);
    expect(cam.getTrauma()).toBeLessThan(0.6);
    expect(cam.getTrauma()).toBeGreaterThan(0);
    const shakeDelta = Math.hypot(
      cam.eye[0]! - eyeBefore[0]!,
      cam.eye[1]! - eyeBefore[1]!,
      cam.eye[2]! - eyeBefore[2]!,
    );
    expect(shakeDelta).toBeGreaterThan(0);

    for (let i = 0; i < 10; i++) cam.update(0.1, 16 / 9);
    expect(cam.getTrauma()).toBe(0);

    cam.destroy();
  });

  test('a blast shakes the camera as much at any frame rate', () => {
    const vfx = (kind: number, alpha: number, radius: number): number[] => [0, 0, 0, 0, 1, 0, 1, 1, 1, alpha, radius, kind];
    const shake = (...effects: number[][]): number => blastShake(new Float32Array(effects.flat()), effects.length, [0, 0, 0]);
    expect(shake()).toBe(0);
    // Too small, faded, and not a blast at all
    expect(shake(vfx(VFX_EXPLOSION, 0.9, 1.5), vfx(VFX_EXPLOSION, 0.8, 4), vfx(VFX_SKY_BEAM, 0.8, 1), vfx(VFX_TRACER, 1, 4))).toBe(0);
    expect(shake(vfx(VFX_EXPLOSION, 0.9, 2))).toBeGreaterThan(0);
    expect(shake(vfx(VFX_EXPLOSION, 0.9, 2), vfx(VFX_EXPLOSION, 0.9, 9))).toBe(shake(vfx(VFX_EXPLOSION, 0.9, 2)));
    expect(shake(vfx(VFX_EXPLOSION, 0.9, 2), vfx(VFX_SKY_BEAM, 0.9, 1))).toBeGreaterThan(shake(vfx(VFX_EXPLOSION, 0.9, 2)));

    const after = (fps: number): number => {
      const cam = new TacticalCamera(makeMockCanvas());
      for (let i = 0; i < fps / 30; i++) {
        cam.addBlast(shake(vfx(VFX_EXPLOSION, 0.9, 2)), 1 / fps);
        cam.update(1 / fps, 16 / 9);
      }
      const trauma = cam.getTrauma();
      cam.destroy();
      return trauma;
    };
    expect(after(30)).toBeGreaterThan(0.3);
    expect(after(60)).toBeCloseTo(after(30), 1);
    expect(after(240)).toBeCloseTo(after(30), 1);
  });

  test('the camera gets used to a barrage, and kicks again after a quiet spell', () => {
    const BLAST = 21;
    const BEAM = 33;
    const cam = new TacticalCamera(makeMockCanvas());
    /** The strongest shake over `seconds` of blasts that are fresh for 3 of every `every` frames. */
    const peak = (seconds: number, every: number, perSec = BLAST): number => {
      let most = 0;
      for (let i = 0; i < seconds * 60; i++) {
        cam.addBlast(i % every < 3 ? perSec : 0, 1 / 60);
        most = Math.max(most, cam.getTrauma());
        cam.update(1 / 60, 16 / 9);
      }
      return most;
    };
    const first = peak(1, 60);
    expect(first).toBeGreaterThan(0.3);
    expect(first).toBeLessThan(0.5);
    peak(1, 4);
    for (const every of [1, 4, 10, 40]) expect(peak(10, every)).toBeLessThan(0.1);
    // Something stronger than what the camera is used to is still felt, and so is what the game adds itself.
    expect(peak(1, 60, BEAM)).toBeGreaterThan(0.15);
    peak(8, 1, 0);
    expect(peak(1, 60)).toBeCloseTo(first, 5);
    peak(2, 4);
    cam.addTrauma(0.6);
    expect(cam.getTrauma()).toBeGreaterThanOrEqual(0.6);
    cam.destroy();
  });

  test('a blast shakes the camera less the farther away it is', () => {
    const at = (x: number, kind = VFX_EXPLOSION): number[] => [x, 0, 0, 0, 1, 0, 1, 1, 1, 0.9, 4, kind];
    const shake = (...effects: number[][]): number => blastShake(new Float32Array(effects.flat()), effects.length, [100, 0, 0]);
    expect(shake(at(240))).toBe(shake(at(100)));
    expect(shake(at(375))).toBeCloseTo(shake(at(100)) / 2, 5);
    expect([shake(at(500)), shake(at(5000)), shake(at(500, VFX_SKY_BEAM))]).toEqual([0, 0, 0]);
    // The strongest one counts, in any order: here a blast close by over an orbital strike far away
    const near = at(100);
    const far = at(450, VFX_SKY_BEAM);
    expect([shake(near, far), shake(far, near)]).toEqual([shake(near), shake(near)]);
  });

  test('a scorch mark has room for every terrain cell it can touch', () => {
    for (const cell of [0.5, 2, 3]) {
      for (const radius of [0.1, 1.8, 2.7, 7]) {
        for (let at = 0; at < cell; at += cell / 7) {
          const side = Math.ceil((at + 1.1 * radius) / cell) - Math.floor((at - 1.1 * radius) / cell);
          expect(decalVertexCount(radius, cell)).toBeGreaterThanOrEqual(6 * Math.min(32, side) ** 2);
        }
      }
    }
  });
});

describe('6. LockstepClient: explicit entityIds/faction, turn pacing & desync handling', () => {
  test('queues explicit entityIds/faction commands, paces turns FIFO, and flags desync', () => {
    const sent: Array<Record<string, unknown>> = [];
    const listeners: Record<string, Array<(ev: { data?: string }) => void>> = {};

    class MockWebSocket {
      public static readonly OPEN = 1;
      public readyState = MockWebSocket.OPEN;
      constructor(_url: string) {}
      addEventListener(type: string, fn: (ev: { data?: string }) => void): void {
        (listeners[type] ??= []).push(fn);
      }
      send(payload: string): void {
        sent.push(JSON.parse(payload) as Record<string, unknown>);
      }
      close(): void {
        this.readyState = 3;
      }
    }

    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

    let joinedPlayer = -1;
    let joinedSeed = 0;
    let desyncTurn = -1;
    let desyncHashes: Record<string, string> = {};
    const committed: Array<{ turn: number; commands: CommittedNetCommand[] }> = [];

    const client = new LockstepClient('ws://127.0.0.1:7447', 'test-room', 42, {
      onJoined: (player, seed) => {
        joinedPlayer = player;
        joinedSeed = seed;
      },
      onTurnCommit: (turn, cmds) => {
        committed.push({ turn, commands: cmds });
      },
      onDesync: (turn, hashes) => {
        desyncTurn = turn;
        desyncHashes = hashes;
      },
      onToast: () => {},
    });

    // Simulate open -> sends join
    for (const fn of listeners.open ?? []) fn({});
    expect(client.connected).toBe(true);
    expect(sent[0]?.type).toBe('join');

    // Simulate joined
    for (const fn of listeners.message ?? []) {
      fn({ data: JSON.stringify({ type: 'joined', room: 'test-room', player: 1, seed: 999 }) });
    }
    expect(joinedPlayer).toBe(1);
    expect(joinedSeed).toBe(999);

    // Queue explicit-entity & explicit-faction command and submit turn 0
    client.queueCommand({
      kind: 'Move',
      entityIds: ['1001', '1002'],
      faction: 1,
      x: 24,
      z: -12,
    });
    client.submitTurn(0, 'DEADBEEF');

    const turnCmdMsg = sent.find((m) => m.type === 'turn_cmds');
    expect(turnCmdMsg).toBeDefined();
    expect(turnCmdMsg?.turn).toBe(0);
    const sentCmds = turnCmdMsg?.commands as Array<Record<string, unknown>>;
    expect(sentCmds.length).toBe(1);
    expect(sentCmds[0]?.entityIds).toEqual(['1001', '1002']);
    expect(sentCmds[0]?.faction).toBe(1);

    // Turn-step pacing: buffer turn 0 and turn 1 commits and consume in FIFO order
    expect(client.readyForNextTurn()).toBe(false);
    for (const fn of listeners.message ?? []) {
      fn({
        data: JSON.stringify({
          type: 'turn_commit',
          turn: 0,
          commands: [{ kind: 'Move', player: 1, faction: 1, entityIds: ['1001', '1002'], x: 24, z: -12 }],
        }),
      });
      fn({
        data: JSON.stringify({
          type: 'turn_commit',
          turn: 1,
          commands: [{ kind: 'Stop', player: 0, faction: 0, entityIds: ['500'] }],
        }),
      });
    }
    expect(client.readyForNextTurn()).toBe(true);
    expect(client.pendingCommittedTurn()?.turn).toBe(0);
    expect(committed.length).toBe(2);

    const t0 = client.consumeTurn();
    expect(t0?.turn).toBe(0);
    expect(t0?.commands[0]?.entityIds).toEqual(['1001', '1002']);

    const t1 = client.consumeTurn();
    expect(t1?.turn).toBe(1);
    expect(t1?.commands[0]?.faction).toBe(0);
    expect(client.readyForNextTurn()).toBe(false);

    // Desync handling
    for (const fn of listeners.message ?? []) {
      fn({
        data: JSON.stringify({
          type: 'desync',
          turn: 2,
          hashes: { '0': 'AAAA', '1': 'BBBB' },
        }),
      });
    }
    expect(desyncTurn).toBe(2);
    expect(desyncHashes).toEqual({ '0': 'AAAA', '1': 'BBBB' });
    expect(client.getStats().desynced).toBe(true);

    client.destroy();
  });
});

describe('7. LockstepClient mid-match snapshot catch-up & base64 helpers', () => {
  test('round-trips binary snapshots through base64 and handles requestSnapshot / snapshot_requested / snapshot_sync', () => {
    const rawBytes = new Uint8Array([0x42, 0x46, 0x53, 0x32, 0x00, 0xff, 0x7f, 0x10, 0xab, 0xcd]);
    const encoded = bytesToBase64(rawBytes);
    const decoded = base64ToBytes(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(rawBytes));

    const sent: Array<Record<string, unknown>> = [];
    const listeners: Record<string, Array<(ev: { data?: string }) => void>> = {};

    class MockWebSocket {
      public static readonly OPEN = 1;
      public readyState = MockWebSocket.OPEN;
      constructor(_url: string) {}
      addEventListener(type: string, fn: (ev: { data?: string }) => void): void {
        (listeners[type] ??= []).push(fn);
      }
      send(payload: string): void {
        sent.push(JSON.parse(payload) as Record<string, unknown>);
      }
      close(): void {
        this.readyState = 3;
      }
    }

    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

    let requestedForPlayer = -1;
    let syncedPayload: { turn: number; stateHash: string; snapshotBase64: string } | null = null;

    const client = new LockstepClient('ws://127.0.0.1:7447', 'catchup-room', 7, {
      onJoined: () => {},
      onTurnCommit: () => {},
      onDesync: () => {},
      onToast: () => {},
      onSnapshotRequested: (targetPlayer) => {
        requestedForPlayer = targetPlayer;
      },
      onSnapshotSync: (turn, stateHash, snapshotBase64) => {
        syncedPayload = { turn, stateHash, snapshotBase64 };
      },
    });

    for (const fn of listeners.open ?? []) fn({});
    client.requestSnapshot();
    expect(sent.some((m) => m.type === 'request_snapshot')).toBe(true);

    // Host receives snapshot_requested from relay and sends snapshot_sync
    for (const fn of listeners.message ?? []) {
      fn({ data: JSON.stringify({ type: 'snapshot_requested', targetPlayer: 2 }) });
    }
    expect(requestedForPlayer).toBe(2);

    client.sendSnapshot(2, 18, 'CAFEBABE12345678', encoded);
    const snapMsg = sent.find((m) => m.type === 'snapshot_sync');
    expect(snapMsg).toBeDefined();
    expect(snapMsg?.targetPlayer).toBe(2);
    expect(snapMsg?.turn).toBe(18);
    expect(snapMsg?.stateHash).toBe('CAFEBABE12345678');
    expect(snapMsg?.snapshotBase64).toBe(encoded);

    // Simulate desynced late peer receiving snapshot_sync -> clears desync & updates turn
    for (const fn of listeners.message ?? []) {
      fn({ data: JSON.stringify({ type: 'desync', turn: 5, hashes: { '0': 'A', '1': 'B' } }) });
    }
    expect(client.getStats().desynced).toBe(true);

    for (const fn of listeners.message ?? []) {
      fn({
        data: JSON.stringify({
          type: 'snapshot_sync',
          turn: 18,
          stateHash: 'CAFEBABE12345678',
          snapshotBase64: encoded,
        }),
      });
    }
    expect(client.getStats().desynced).toBe(false);
    expect(client.currentTurn).toBe(18);
    expect(syncedPayload).toEqual({
      turn: 18,
      stateHash: 'CAFEBABE12345678',
      snapshotBase64: encoded,
    });

    client.destroy();
  });
});

describe('8. InputActionMap live rebind & resetDefaults() round-trip', () => {
  test('rebinds actions live and cleanly restores defaults via resetDefaults()', () => {
    const map = new InputActionMap({ storageKey: null });

    map.rebind('panUp', 'KeyI');
    map.rebind('attackMove', 'KeyZ');
    map.rebind('toggleFog', 'KeyV');
    map.rebind('ability1', 'KeyU');

    expect(map.matches('panUp', { code: 'KeyI' })).toBe(true);
    expect(map.matches('panUp', { code: 'KeyW' })).toBe(false);
    expect(map.findAction({ code: 'KeyZ' })).toBe('attackMove');
    expect(map.findAction({ code: 'KeyV' })).toBe('toggleFog');
    expect(map.findAction({ code: 'KeyU' })).toBe('ability1');
    expect(formatKeyCode('KeyI')).toBe('I');
    expect(formatKeyCode('ArrowUp')).toBe('↑');

    map.resetDefaults();

    expect(map.matches('panUp', { code: 'KeyW' })).toBe(true);
    expect(map.matches('panUp', { code: 'KeyI' })).toBe(false);
    expect(map.matches('attackMove', { code: 'KeyX' })).toBe(true);
    expect(map.matches('toggleFog', { code: 'KeyG' })).toBe(true);
    expect(map.matches('ability1', { code: 'Digit1' })).toBe(true);
  });
});

describe('9. HUD dynamic RTS structure_defs, recipes & live stance sync', () => {
  test('parses dynamic structure_defs & recipes with fallback and resolves live stance', () => {
    const rtsWithDefs: RtsHud = {
      resources: [
        { index: 0, name: 'Alloy', amount: 450, max_storage: 1000 },
        { index: 1, name: 'Fuel', amount: 120, max_storage: 500 },
      ],
      supply_used: 6,
      supply_cap: 20,
      victory_points: 100,
      vp_target: 500,
      structures: [
        {
          index: 0,
          def: 1,
          name: 'Heavy Motor Pool',
          faction: 0,
          nx: 0.25,
          nz: 0.5,
          health: 400,
          max_health: 400,
          build_remaining: 0,
          build_total: 120,
          queue_len: 0,
          train_remaining: 0,
        },
      ],
      structure_defs: [
        {
          index: 0,
          name: 'Supply Depot',
          supply_grant: 10,
          build_ticks: 90,
          costs: [{ resource: 0, amount: 80 }],
          recipes: [],
        },
        {
          index: 1,
          name: 'Heavy Motor Pool',
          supply_grant: 0,
          build_ticks: 120,
          costs: [
            { resource: 0, amount: 150 },
            { resource: 1, amount: 40 },
          ],
          recipes: [
            {
              index: 0,
              archetype: 0,
              name: 'Scout Car',
              supply_cost: 2,
              train_ticks: 90,
              costs: [{ resource: 0, amount: 75 }],
            },
            {
              index: 1,
              archetype: 1,
              name: 'Main Battle Tank',
              supply_cost: 4,
              train_ticks: 180,
              costs: [
                { resource: 0, amount: 180 },
                { resource: 1, amount: 50 },
              ],
            },
          ],
        },
      ],
      capture_points: [],
      techs: [],
      fog_of_war: false,
    };

    const defs = resolveBuildDefs(rtsWithDefs);
    expect(defs.length).toBe(2);
    expect(defs[0]?.name).toBe('Supply Depot');
    expect(defs[1]?.name).toBe('Heavy Motor Pool');
    expect(formatResourceCosts(defs[1]!.costs, rtsWithDefs.resources)).toBe('150 alloy · 40 fuel');

    const recipes = resolveStructureRecipes(rtsWithDefs.structures[0]!, rtsWithDefs);
    expect(recipes.length).toBe(2);
    expect(recipes[0]?.name).toBe('Scout Car');
    expect(recipes[1]?.name).toBe('Main Battle Tank');
    expect(recipes[1]?.supply_cost).toBe(4);

    // Fallback when structure_defs is absent on older WASMs
    const legacyRts: RtsHud = { ...rtsWithDefs, structure_defs: undefined };
    const fallbackDefs = resolveBuildDefs(legacyRts);
    expect(fallbackDefs.length).toBe(1);
    expect(fallbackDefs[0]?.index).toBe(0);
    expect(fallbackDefs[0]?.name).toBe('Factory');
    expect(resolveStructureRecipes(legacyRts.structures[0]!, legacyRts)).toEqual([]);

    // Live stance sync from snap.selection.stance
    const baseSnap: HudSnapshot = {
      tick: 10,
      player_faction: 0,
      selected_count: 1,
      primary: null,
      factions: [],
      abilities: [],
      blips: [],
      control_groups: [],
    };
    expect(resolveHudStance({ ...baseSnap, selection: { stance: 'Aggressive' } }, 2)).toBe(0);
    expect(resolveHudStance({ ...baseSnap, selection: { stance: 'Defensive' } }, 0)).toBe(1);
    expect(resolveHudStance({ ...baseSnap, selection: { stance: 'HoldFire' } }, 0)).toBe(2);
    expect(resolveHudStance(baseSnap, 1)).toBe(1);
  });

  test('shows a faction in the colour of its units, or in one of its own where that is not known', () => {
    const factions = [{ index: 1, name: 'b', alive: 0, orbital_dominance: 0, color: '#123456' }, { index: 0, name: 'a', alive: 0, orbital_dominance: 0, color: '' }];
    expect(factionHex(factions, 1)).toBe('#123456');
    expect(factionHex(factions, 0)).toBe(factionHex(undefined, 6));
  });
});

/** A tiny `WasmSim` stand-in that, like the real one, returns views of reused scratch buffers. */
function makeFakeSim(log: string[] = []): WasmSim {
  const units = new Float32Array(4 * RENDER_UNIT_STRIDE_FLOATS);
  const los = new Uint8Array(16);
  let tick = 0;
  let terrain = 0n;
  let dirty = new Set<number>([0, 1]);
  let obstacles = 1;
  const boxes = new Float32Array(64);
  let cues = 0;
  let nextUnit = 1n;
  const sim = {
    gridWidth: 4,
    gridDepth: 4,
    cellSize: 2,
    originX: -3,
    originZ: -3,
    worldWidth: 6,
    worldDepth: 6,
    step: (n: number) => {
      tick += n;
      cues = 1;
      log.push(`step ${n}`);
      return BigInt(tick) * 100n;
    },
    stepFast: (n: number) => {
      tick += n;
      cues = 1;
      log.push(`fast ${n}`);
      return BigInt(tick);
    },
    stepVfx: () => 0,
    tick: () => BigInt(tick),
    stateHash: () => BigInt(tick) * 100n,
    terrainVersion: () => terrain,
    obstacleCount: () => obstacles,
    chunkCount: () => 2,
    readChunkInfo: (i: number) => ({
      index: i, minX: 0, minZ: 0, maxX: 1, maxZ: 1, dirty: dirty.has(i), vertexCount: 1, indexCount: 6,
    }),
    readChunkVertices: (i: number) => {
      dirty.delete(i);
      return new Float32Array(9).fill(i);
    },
    readHeights: () => new Float32Array(16).fill(Number(terrain)),
    readObstacles: () => boxes.slice(0, obstacles * 8),
    readRenderUnits: () => {
      units[0] = tick;
      return { data: units.subarray(0, 2 * RENDER_UNIT_STRIDE_FLOATS), count: 2 };
    },
    readVfx: () => ({ data: new Float32Array(0), count: 0 }),
    readOrderLines: () => ({ data: new Float32Array(10), count: 1 }),
    drainAudioCues: () => {
      const count = cues;
      cues = 0;
      return { data: new Float32Array(count * 6), count };
    },
    readLosOverlay: () => los,
    readVisionOverlay: () => los,
    readHudSnapshot: () => ({ tick, blips: [] }),
    readTickProfile: () => ({ ...EMPTY_TICK_PROFILE }),
    readCustomMeshUris: () => ['a.glb'],
    audioSampleRate: () => 22050,
    audioSfxCount: () => 3,
    readAudioSfx: (kind: number) => new Float32Array([kind, kind]),
    sculptTerrain: () => {
      terrain += 1n;
      dirty = new Set([1]);
      return 5;
    },
    addObstacle: () => ++obstacles,
    boxes,
    orderStop: () => {
      log.push('stop');
      return 1;
    },
    spawnUnit: (_a: number, faction: number) => {
      log.push(`spawn ${faction}`);
      return nextUnit++;
    },
    orderMoveUnitsFor: () => 1,
    reset: () => {
      tick = 0;
    },
    loadSnapshot: (bytes: Uint8Array) => bytes[0] === 1,
    destroy: () => {},
  };
  return sim as unknown as WasmSim;
}

/** Runs the real worker message loop in-process, with real structured cloning and transfers. */
function makeLoopbackWorker(loadSim: (url: string) => Promise<WasmSim>): SimWorkerLike & { sent: WorkerRequest[] } {
  const scope: Parameters<typeof serveSim>[0] = {
    onmessage: null,
    postMessage: (msg, transfer) => {
      const data = structuredClone(msg, { transfer });
      setTimeout(() => worker.onmessage?.({ data } as MessageEvent), 0);
    },
  };
  serveSim(scope, loadSim);
  const worker: SimWorkerLike & { sent: WorkerRequest[] } = {
    sent: [],
    onmessage: null,
    onerror: null,
    terminate: () => {},
    postMessage: (msg: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
      const data = structuredClone(msg, Array.isArray(transfer) ? { transfer } : transfer) as WorkerRequest;
      worker.sent.push(data);
      setTimeout(() => scope.onmessage?.({ data } as MessageEvent<WorkerRequest>), 0);
    },
  };
  return worker;
}

const STEP_REQUEST: FrameRequest = {
  steps: 1,
  dtSec: 0,
  useFastStep: true,
  wantOrders: true,
  wantLos: false,
  wantVision: false,
  wantHud: false,
  wantHash: false,
};

const nextFrame = (client: SimClient): Promise<FramePacket> =>
  new Promise((resolve) => {
    client.onFrame = resolve;
  });

describe('10. SimClient: frame packets, backpressure & main-thread fallback', () => {
  const loadWorkerClient = async (log: string[] = []) => {
    const worker = makeLoopbackWorker(async () => makeFakeSim(log));
    const client = await SimClient.load('sim.wasm', { useWorker: true, createWorker: () => worker });
    return { client, worker };
  };

  test('boots in worker mode and transfers packets that own their buffers', async () => {
    const { client } = await loadWorkerClient();
    expect(client.mode).toBe('worker');
    expect(client.mainThreadSim).toBeNull();
    expect([client.gridWidth, client.audioSfxCount, client.customMeshUris[0]]).toEqual([4, 3, 'a.glb']);
    expect(client.terrainSource().readChunkVertices(1, 1)[0]).toBe(1);

    let arrived = nextFrame(client);
    client.requestTick({ ...STEP_REQUEST, wantLos: true });
    const first = await arrived;
    expect(first.units.length).toBe(2 * RENDER_UNIT_STRIDE_FLOATS);
    expect(first.units.buffer.byteLength).toBe(first.units.byteLength); // not the whole scratch arena
    expect(first.losBytes?.length).toBe(16);
    expect([first.chunks, first.heights, first.obstacles, first.visionBytes]).toEqual([null, null, null, null]);

    // The worker's scratch survived the transfer, and the next tick does not touch this packet.
    arrived = nextFrame(client);
    client.requestTick({ ...STEP_REQUEST, wantLos: true });
    const second = await arrived;
    expect([first.units[0], second.units[0]]).toEqual([1, 2]);
    expect(second.losBytes?.length).toBe(16);
    expect(client.latestFrame).toBe(second);
  });

  test('recycles packet buffers through the worker instead of allocating every tick', async () => {
    const sim = makeFakeSim();
    const worker = makeLoopbackWorker(async () => sim);
    const client = await SimClient.load('sim.wasm', { useWorker: true, createWorker: () => worker });
    const step = async (): Promise<FramePacket> => {
      const arrived = nextFrame(client);
      client.requestTick({ ...STEP_REQUEST, wantVision: client.tick === 0 });
      return arrived;
    };

    const first = await step();
    const firstBuffer = first.units.buffer;
    const vision = first.visionBytes!;
    await step();
    expect(firstBuffer.byteLength).toBeGreaterThan(0); // still on loan until the next request
    for (let i = 0; i < 20; i++) {
      const frame = await step();
      expect(frame.units[0]).toBe(frame.tick);
      expect(frame.units.length).toBe(2 * RENDER_UNIT_STRIDE_FLOATS);
    }
    expect(firstBuffer.byteLength).toBe(0); // transferred back
    expect(vision.length).toBe(16); // no newer vision arrived, so the minimap may still read it

    const ticks = worker.sent.filter((m) => m.type === 'tick');
    for (const msg of ticks.slice(2)) {
      expect(msg.recycled.map((e) => e.stream)).toEqual(['units', 'orderLines', 'audioCues']);
    }
  });

  test('reuses buffers in main-thread mode without touching the packet being drawn', async () => {
    const client = await SimClient.load('sim.wasm', { useWorker: false, loadSim: async () => makeFakeSim() });
    const seen = new Set<ArrayBufferLike>();
    for (let i = 1; i <= 20; i++) {
      const before = client.latestFrame;
      client.requestTick(STEP_REQUEST);
      expect(client.latestFrame.units.buffer).not.toBe(before.units.buffer);
      expect([before.units[0], client.latestFrame.units[0]]).toEqual([i - 1, i]);
      seen.add(client.latestFrame.units.buffer);
    }
    expect(seen.size).toBe(2);
  });

  test('pools a bounded number of buffers per stream and grows only when outgrown', () => {
    const pool = new FrameBufferPool();
    const a = pool.copyF32('units', new Float32Array(100));
    expect(a.buffer.byteLength).toBe(400);
    pool.give({ stream: 'units', buffer: a.buffer as ArrayBuffer });

    const smaller = pool.copyF32('units', new Float32Array(60).fill(7));
    expect(smaller.buffer).toBe(a.buffer);
    expect([smaller.length, smaller[59]]).toEqual([60, 7]);
    pool.give({ stream: 'units', buffer: smaller.buffer as ArrayBuffer });

    const grown = pool.copyF32('units', new Float32Array(120));
    expect([grown.length, grown.buffer.byteLength]).toEqual([120, 720]);
    pool.give({ stream: 'units', buffer: grown.buffer as ArrayBuffer });
    expect(pool.copyF32('units', new Float32Array(150)).buffer).toBe(grown.buffer);
    expect(pool.allocations).toBe(2);

    for (let i = 0; i < 10; i++) pool.give({ stream: 'vfx', buffer: new ArrayBuffer(8) });
    expect(pool.pooled('vfx')).toBe(3);
    expect(pool.copyF32('vfx', new Float32Array(0)).buffer.byteLength).toBe(0);
    expect(pool.pooled('vfx')).toBe(3);
  });

  test('collects each packet buffer once and never an empty one', () => {
    const shared = new Float32Array(4);
    const buffers = collectTransferables({
      a: shared,
      b: shared,
      empty: new Float32Array(0),
      chunks: [{ info: {}, vertices: new Float32Array(9) }],
      tick: 3,
      none: null,
    });
    expect(buffers.size).toBe(2);
    expect(buffers.has(shared.buffer)).toBe(true);
  });

  test('sends terrain and obstacles only when they changed', async () => {
    const { client } = await loadWorkerClient();
    client.releaseChunks();
    void client.sculptTerrain(0, 0, 4, 1, 0);
    void client.addObstacle(0, 0, 1, 1, 1);
    expect(client.frameStale).toBe(true);

    let arrived = nextFrame(client);
    client.requestTick({ ...STEP_REQUEST, steps: 0 });
    const changed = await arrived;
    expect(changed.chunks?.map((c) => c.info.index)).toEqual([1]);
    expect(client.terrainSource().readChunkInfo(0)).toBeNull();
    expect(client.terrainSource().readChunkInfo(1)?.dirty).toBe(true);
    expect(client.heights[0]).toBe(1);
    expect(client.obstacles.length).toBe(16);

    arrived = nextFrame(client);
    client.requestTick(STEP_REQUEST);
    const unchanged = await arrived;
    expect([unchanged.chunks, unchanged.heights, unchanged.obstacles]).toEqual([null, null, null]);
  });

  test('sends boxes that changed while their number stayed, and growing ones now and then', () => {
    const sim = makeFakeSim();
    const { boxes } = sim as unknown as { boxes: Float32Array };
    const host = new SimHost(sim);
    host.boot();
    const sent = () => host.tick({ ...STEP_REQUEST, terrainVersionKnown: 0n, obstacleCountKnown: 1 }).obstacles;
    expect(sent()).toBeNull();
    boxes[0] = 30; // one building sold, another placed
    expect(sent()![0]).toBe(30);
    expect(sent()).toBeNull();
    let packets = 0;
    for (let i = 1; i <= 24; i++) {
      boxes[4] = i / 24; // rising as it is built
      if (sent()) packets++;
    }
    expect(packets).toBe(3);
    for (let i = 0; i < 8; i++) if (sent()) packets++;
    expect([packets, sent()]).toEqual([4, null]);
  });

  test('keeps at most one tick in flight and runs calls in issue order', async () => {
    const log: string[] = [];
    const { client, worker } = await loadWorkerClient(log);
    const arrived = nextFrame(client);
    const stopped = client.orderStop();
    expect(client.requestTick(STEP_REQUEST)).toBe(true);
    for (let i = 0; i < 50; i++) expect(client.requestTick(STEP_REQUEST)).toBe(false);
    expect(client.inFlight).toBe(true);
    expect(worker.sent.filter((m) => m.type === 'tick').length).toBe(1);

    expect(await stopped).toBe(1);
    await arrived;
    expect(log).toEqual(['stop', 'fast 1']);
    expect(client.inFlight).toBe(false);
    expect(client.requestTick(STEP_REQUEST)).toBe(true);
  });

  test('replaces the world on reset and leaves it alone when a snapshot is refused', async () => {
    const { client } = await loadWorkerClient();
    const arrived = nextFrame(client);
    client.requestTick({ ...STEP_REQUEST, steps: 5, useFastStep: false });
    await arrived;
    expect([client.tick, client.stateHash]).toEqual([5, 500n]);

    let worlds = 0;
    client.onWorld = () => worlds++;
    expect(await client.loadSnapshot(new Uint8Array([9]))).toBeNull();
    expect([worlds, client.tick]).toEqual([0, 5]);

    await client.reset();
    expect([worlds, client.tick, client.stateHash]).toEqual([1, 0, 0n]);
    expect(client.terrainSource().readChunkInfo(0)).not.toBeNull();
  });

  test('spawns a stress wave on both sides and synthesizes SFX over the worker', async () => {
    const log: string[] = [];
    const { client } = await loadWorkerClient(log);
    expect(await client.spawnStressWave(100)).toBe(200);
    expect(log.filter((l) => l === 'spawn 0').length).toBe(100);
    expect(log.filter((l) => l === 'spawn 1').length).toBe(100);
    expect(Array.from(await client.synthesizeSfx(2))).toEqual([2, 2]);
  });

  test('falls back to the main thread when the worker cannot start', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const createWorker of [
        () => {
          throw new Error('blocked by CSP');
        },
        () => makeLoopbackWorker(() => Promise.reject(new Error('no wasm'))),
      ]) {
        const client = await SimClient.load('sim.wasm', {
          useWorker: true,
          createWorker,
          loadSim: async () => makeFakeSim(),
        });
        expect(client.mode).toBe('main');
      }
    } finally {
      console.warn = warn;
    }

    // Without a page (as here) the default is the main thread, where packets arrive at once.
    const client = await SimClient.load('sim.wasm', { loadSim: async () => makeFakeSim() });
    expect(client.mode).toBe('main');
    expect(client.mainThreadSim).not.toBeNull();
    expect(client.requestTick(STEP_REQUEST)).toBe(true);
    expect([client.tick, client.inFlight, client.latestFrame.audioCueCount]).toEqual([1, false, 1]);
    expect(await client.orderStop()).toBe(1);
  });

  test('reports a crashed simulation once and stops ticking', async () => {
    const sim = makeFakeSim();
    const client = await SimClient.load('sim.wasm', { useWorker: false, loadSim: async () => sim });
    const errors: string[] = [];
    client.onError = (message) => errors.push(message);
    sim.stepFast = () => {
      throw new Error('unreachable');
    };
    client.requestTick(STEP_REQUEST);
    expect(client.requestTick(STEP_REQUEST)).toBe(false);
    expect(errors).toEqual(['unreachable']);
  });

  test('planSteps runs due ticks but fewer per packet when they are expensive', () => {
    const dt = 1 / 30;
    expect(planSteps(dt * 0.5, dt, 6, 2)).toBe(0);
    expect(planSteps(dt * 3.5, dt, 6, 2)).toBe(3);
    expect(planSteps(dt * 20, dt, 6, 2)).toBe(6);
    expect(planSteps(dt * 6.5, dt, 6, 15)).toBe(2);
    expect(planSteps(dt * 6.5, dt, 6, 300)).toBe(1);
  });
});

// Response fixtures, written out field by field in the order the native server sends them.
const writeF32Vec = (w: ByteWriter, values: number[]): ByteWriter => w.u32(values.length).f32(...values);

const writeChunks = (w: ByteWriter, indices: number[], dirty = true): ByteWriter => {
  w.u32(indices.length);
  for (const index of indices) {
    w.u32(index, 0, 0, 1, 1).u8(dirty).u32(1, 6);
    writeF32Vec(w, new Array<number>(9).fill(index));
  }
  return w;
};

interface FrameFixture {
  tick?: number;
  terrain?: bigint;
  chunks?: number[];
  heights?: number[];
  obstacles?: number[];
  los?: number[];
  hud?: string;
}

/** A frame with one unit (its x is the tick), one order line and one audio cue. */
const writeFrame = (w: ByteWriter, f: FrameFixture = {}): ByteWriter => {
  const tick = f.tick ?? 0;
  w.u64(BigInt(tick), BigInt(tick) * 100n).u32(3).f32(1.5).u64(f.terrain ?? 0n).u32(1);
  writeF32Vec(w, [tick, ...new Array<number>(RENDER_UNIT_STRIDE_FLOATS - 1).fill(0)]);
  writeF32Vec(w, []);
  writeF32Vec(w, new Array<number>(10).fill(2));
  writeF32Vec(w, new Array<number>(6).fill(3));
  writeChunks(w, f.chunks ?? [], false);
  if (f.heights) writeF32Vec(w.u8(1), f.heights);
  else w.u8(0);
  if (f.obstacles) writeF32Vec(w.u8(1), f.obstacles);
  else w.u8(0);
  return w.blob(new Uint8Array(f.los ?? [])).blob(new Uint8Array(0)).string(f.hud ?? '');
};

const writeBoot = (w: ByteWriter): ByteWriter => {
  w.u32(6, 2, 2).f32(2, -1, -1, 2, 2).u32(2, 22050, 3);
  w.u32(1).string('é.glb'); // misaligns every float that follows
  writeF32Vec(w, [1, 2, 3, 4]);
  writeChunks(w, [0, 1]);
  writeF32Vec(w, new Array<number>(8).fill(5));
  return writeFrame(w, { hud: '{"tick":0,"blips":[]}' });
};

const TICK_REQUEST: TickRequest = { ...STEP_REQUEST, terrainVersionKnown: 0n, obstacleCountKnown: 1 };

/** Answers `sim_rpc` like the native server, recording each request. */
function makeNativeServer(): { invoke: NativeInvoke; sent: Uint8Array[]; commands: number[] } {
  const sent: Uint8Array[] = [];
  const commands: number[] = [];
  let tick = 0;
  let active = 0;
  const reply = (request: Uint8Array): Uint8Array => {
    const r = new ByteReader(request);
    const w = new ByteWriter().u8(1);
    switch (r.u8()) {
      case 1:
        tick = 0;
        return writeBoot(w).finish();
      case 2: {
        tick += r.u32();
        r.f32();
        r.u8();
        const stale = r.u64() !== 0n;
        return writeFrame(w, stale ? { tick, chunks: [0], heights: [9, 9, 9, 9], obstacles: [7] } : { tick }).finish();
      }
      case 3: {
        const sub = r.u8();
        commands.push(sub);
        if (sub === NATIVE_CMD.orderFacing) return new ByteWriter().u8(0).string('bad yaw').finish();
        return w.u64(sub === NATIVE_CMD.spawnUnit ? 0x1_0000_0000_0001n : 7n).finish();
      }
      default: {
        const sub = r.u8();
        commands.push(100 + sub);
        if (sub === NATIVE_QUERY.hoverUnit) return w.u64(0n).finish();
        if (sub === NATIVE_QUERY.selectionCenter) return w.u8(1).f32(1, 2, 3).finish();
        if (sub === NATIVE_QUERY.selectedIds) return w.ids([5n, 6n]).finish();
        if (sub === NATIVE_QUERY.saveSnapshot) return w.blob(new Uint8Array([1, 2])).finish();
        if (sub === NATIVE_QUERY.loadSnapshot) return w.u8(r.blob()[0] === 1).finish();
        if (sub === NATIVE_QUERY.stateHash) return w.u64(BigInt(tick) * 100n).finish();
        if (sub === NATIVE_QUERY.readAllChunks) return writeChunks(w, [0, 1]).finish();
        return w.u32(0).finish();
      }
    }
  };
  const invoke: NativeInvoke = async (command, payload) => {
    expect(command).toBe('sim_rpc');
    expect(++active).toBe(1); // Tauri may reorder concurrent commands, so there must be none
    sent.push(payload!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    active--;
    return reply(payload!).slice().buffer;
  };
  return { invoke, sent, commands };
}

describe('11. Native simulation: binary protocol & client mode', () => {
  test('encodes OP_INIT and OP_TICK byte for byte', () => {
    expect([...encodeInit(0x0102n)]).toEqual([1, 2, 1, 0, 0, 0, 0, 0, 0]);
    const all: TickRequest = {
      ...TICK_REQUEST,
      steps: 0,
      dtSec: 0.5,
      wantLos: true,
      wantVision: true,
      wantHud: true,
      wantHash: true,
      terrainVersionKnown: 3n,
      obstacleCountKnown: -1,
    };
    expect([...encodeTick(all)]).toEqual([
      2, 0, 0, 0, 0, 0, 0, 0, 0x3f, 63, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255,
    ]);
    // Steps advance VFX themselves, and a full step reports its hash.
    const full = encodeTick({ ...TICK_REQUEST, steps: 2, dtSec: 0.5, useFastStep: false, wantOrders: false });
    expect([...full.subarray(0, 10)]).toEqual([2, 2, 0, 0, 0, 0, 0, 0, 0, 32]);
  });

  test('decodes OP_INIT with unaligned floats and a complete first frame', () => {
    const boot = decodeInit(new ByteReader(writeBoot(new ByteWriter()).finish()));
    expect([boot.simThreads, boot.gridWidth, boot.cellSize, boot.worldDepth]).toEqual([6, 2, 2, 2]);
    expect([boot.chunkCount, boot.audioSampleRate, boot.audioSfxCount]).toEqual([2, 22050, 3]);
    expect(boot.customMeshUris).toEqual(['é.glb']);
    expect([...boot.initialHeights]).toEqual([1, 2, 3, 4]);
    expect(boot.initialChunks.map((c) => [c.info.index, c.info.indexCount, c.vertices[8]])).toEqual([[0, 6, 0], [1, 6, 1]]);
    expect(boot.initialFrame.hudSnapshot?.tick).toBe(0);
    expect(boot.initialFrame.obstacles).toBe(boot.obstacles);
  });

  test('decodes OP_TICK frames, leaving out what was not sent', () => {
    const plain = decodeFrame(new ByteReader(writeFrame(new ByteWriter(), { tick: 4 }).finish()), TICK_REQUEST);
    expect([plain.tick, plain.unitCount, plain.orderLineCount, plain.audioCueCount]).toEqual([4, 1, 1, 1]);
    expect([plain.units[0], plain.workerSimMs, plain.steps]).toEqual([4, 1.5, 1]);
    expect([plain.stateHash, plain.chunks, plain.heights, plain.obstacles]).toEqual([null, null, null, null]);
    expect([plain.losBytes, plain.visionBytes, plain.hudSnapshot]).toEqual([null, null, null]);

    const bytes = writeFrame(new ByteWriter(), { tick: 4, terrain: 1n, chunks: [1], heights: [8], los: [1, 2] }).finish();
    const full = decodeFrame(new ByteReader(bytes), { ...TICK_REQUEST, wantLos: true, wantHash: true });
    expect(full.stateHash).toBe(400n);
    expect(full.chunks?.map((c) => [c.info.index, c.info.dirty])).toEqual([[1, true]]);
    expect([[...full.heights!], [...full.losBytes!]]).toEqual([[8], [1, 2]]);
    expect(() => decodeFrame(new ByteReader(bytes.subarray(0, 60)), TICK_REQUEST)).toThrow('ends early');
  });

  test('runs in native mode with the same backpressure and call order as a worker', async () => {
    const { invoke, sent, commands } = makeNativeServer();
    const client = await SimClient.load('sim.wasm', { nativeInvoke: invoke });
    expect([client.mode, client.simThreads, client.gridWidth, client.unitCount]).toEqual(['native', 6, 2, 1]);
    expect(client.mainThreadSim).toBeNull();
    expect(new ByteReader(sent[0]!.subarray(1)).u64()).toBe(0x51a7_c0de_2026n);

    const arrived = nextFrame(client);
    const stopped = client.orderStop();
    expect(client.requestTick(STEP_REQUEST)).toBe(true);
    expect(client.requestTick(STEP_REQUEST)).toBe(false);
    expect(await stopped).toBe(7);
    expect((await arrived).tick).toBe(1);
    expect(client.latestFrame.units[0]).toBe(1);
    expect(sent.map((m) => m[0])).toEqual([1, 3, 2]);

    commands.length = 0;
    await client.orderContext([0, 0, 0], [0, -1, 0], 1, 2, true);
    expect(commands).toEqual([102, NATIVE_CMD.orderMove]);
    expect([...sent.at(-1)!]).toEqual([3, 5, 0, 0, 0x80, 0x3f, 0, 0, 0, 0x40, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await client.orderMoveUnits([9n], 0, 0, false, 1);
    expect([...sent.at(-1)!]).toEqual([
      3, 14, 255, 255, 255, 255, 1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0x80, 0x3f, 0, 0, 0, 0,
    ]);
    await client.orderMove(0, 0, false, undefined, 2);
    expect([...sent.at(-1)!].slice(-4)).toEqual([2, 0, 0, 0]);
    const before = sent.length;
    expect(await client.orderStopUnits([])).toBe(0);
    expect(sent.length).toBe(before);

    expect(await client.spawnUnit(0, 0, 0, 0, 0)).toBe(0x1_0000_0000_0001n);
    expect(await client.setFogOfWar(true)).toBe(true);
    expect(await client.selectedIds()).toEqual([5n, 6n]);
    expect(await client.selectionCenter()).toEqual([1, 2, 3]);
    expect(await client.spaceSnapshot()).toBeNull();
    expect(await client.saveSnapshot()).toEqual({ bytes: new Uint8Array([1, 2]), tick: 1, stateHash: 100n });
    await expect(client.queryExport('bf_game_score')).rejects.toThrow('native simulation has no WASM exports');
    // A refused command fails only its caller.
    await expect(client.orderFacing(0)).rejects.toThrow('bad yaw');
    expect(client.requestTick(STEP_REQUEST)).toBe(true);
  });

  test('replaces the world on a native reset and snapshot restore', async () => {
    const { invoke, sent } = makeNativeServer();
    const client = await SimClient.load('sim.wasm', { nativeInvoke: invoke });
    let worlds = 0;
    client.onWorld = () => worlds++;
    expect(await client.loadSnapshot(new Uint8Array([9]))).toBeNull();
    expect(worlds).toBe(0);
    expect(await client.loadSnapshot(new Uint8Array([1]))).not.toBeNull();
    expect([worlds, client.heights[0], client.obstacles[0]]).toEqual([1, 9, 7]);

    client.releaseChunks();
    await client.reset(5n);
    expect([...sent.at(-1)!]).toEqual([...encodeInit(5n)]);
    expect([worlds, client.heights[0]]).toEqual([2, 1]);
    expect(client.terrainSource().readChunkInfo(1)).not.toBeNull();
    await client.reset(undefined, 1);
    expect(sent.slice(-4).map((m) => m[0])).toEqual([1, 3, 2, 4]);
    expect([...sent.at(-4)!]).toEqual([...encodeInit(5n)]);
  });

  test('detects Tauri, and falls back when the native simulation cannot start', async () => {
    const scope = globalThis as { __TAURI_INTERNALS__?: { invoke: NativeInvoke } };
    const warn = console.warn;
    console.warn = () => {};
    try {
      scope.__TAURI_INTERNALS__ = { invoke: makeNativeServer().invoke };
      expect((await SimClient.load('sim.wasm')).mode).toBe('native');
      const chosen = await SimClient.load('sim.wasm', { useWorker: false, loadSim: async () => makeFakeSim() });
      expect([chosen.mode, chosen.simThreads]).toEqual(['main', 1]);

      // Tauri rejects with a plain string.
      scope.__TAURI_INTERNALS__ = { invoke: () => Promise.reject('binary not found') };
      const worker = makeLoopbackWorker(async () => makeFakeSim());
      const fallback = await SimClient.load('sim.wasm', {
        nativeInvoke: scope.__TAURI_INTERNALS__.invoke,
        useWorker: true,
        createWorker: () => worker,
      });
      expect(fallback.mode).toBe('worker');
      expect((await SimClient.load('sim.wasm', { loadSim: async () => makeFakeSim() })).mode).toBe('main');
    } finally {
      delete scope.__TAURI_INTERNALS__;
      console.warn = warn;
    }
  });

  test('stamps radar blips from the unit stream, clipped to the radar', () => {
    const units = new Float32Array(3 * RENDER_UNIT_STRIDE_FLOATS);
    const put = (i: number, x: number, z: number, rgb: number[], flags: number): void => {
      units.set([x, 0, z], i * RENDER_UNIT_STRIDE_FLOATS);
      units.set(rgb, i * RENDER_UNIT_STRIDE_FLOATS + 8);
      units[i * RENDER_UNIT_STRIDE_FLOATS + 15] = flags;
    };
    put(0, 0, 0, [1, 0, 0], 1 | 8); // selected infantry in the middle
    put(1, -10, -10, [0, 0, 1], 0); // vehicle in the corner
    put(2, 500, 0, [0, 1, 0], 0); // off the map
    const pixels = new Uint32Array(20 * 20);
    stampUnitBlips(pixels, 20, 20, units, 3, { originX: -10, originZ: -10, worldWidth: 20, worldDepth: 20 });
    expect(pixels[10 * 20 + 10]).toBe(0xff0000ff);
    expect(pixels[10 * 20 + 14]).toBe(0xffb0ff5e);
    expect(pixels[10 * 20 + 15]).toBe(0);
    expect(pixels[0]).toBe(0xffff0000);
    expect(pixels.includes(0xff00ff00)).toBe(false);
  });

  test('stamps a side in its HUD colour where the snapshot names the paint of its units', () => {
    const units = new Float32Array(2 * RENDER_UNIT_STRIDE_FLOATS);
    // Both with white hulls, told apart by their accents
    units.set([-5, 0, 0], 0);
    units.set([1, 1, 1], 8);
    units.set([1, 0, 0], 12);
    units.set([5, 0, 0], RENDER_UNIT_STRIDE_FLOATS);
    units.set([1, 1, 1], RENDER_UNIT_STRIDE_FLOATS + 8);
    units.set([0, 0, 1], RENDER_UNIT_STRIDE_FLOATS + 12);
    const factions = [{ index: 0, name: 'a', alive: 1, orbital_dominance: 0, color: '#ff8000', paint: [1, 1, 1, 1, 0, 0] }];
    const at = { originX: -10, originZ: -10, worldWidth: 20, worldDepth: 20 };
    const pixels = new Uint32Array(20 * 20);
    stampUnitBlips(pixels, 20, 20, units, 2, at, 'hud', factions);
    expect(pixels[10 * 20 + 5]).toBe(0xff0080ff);
    expect(pixels[10 * 20 + 15]).toBe(0xffffffff);
    // A game that asks for the paint gets it
    pixels.fill(0);
    stampUnitBlips(pixels, 20, 20, units, 2, at, 'primary', factions);
    expect(pixels[10 * 20 + 5]).toBe(0xffffffff);
  });
});

describe('contact shadows', () => {
  test('are four triangles that share the middle and go once round the corners', () => {
    const triangles = Array.from({ length: CONTACT_INDICES.length / 3 }, (_, i) => [...CONTACT_INDICES.subarray(i * 3, i * 3 + 3)]);
    expect(triangles).toEqual([[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]]);
  });
});

describe('hardware benchmark', () => {
  const sample = (over: Partial<BenchmarkSample> = {}): BenchmarkSample => ({
    units: 1000, vsyncFps: 50, renderMs: 2, gpuMs: 4, simMs: 3, draws: 40, gpuParticles: 100, ...over,
  });
  const system: BenchmarkReport['system'] = {
    os: 'macos', arch: 'aarch64', gpu: 'Apple | M4', simMode: 'native', simThreads: 12, cpuThreads: 12,
    width: 1920, height: 1080, dpr: 1, desktop: true,
  };
  /** A report whose frames and ticks all cost `costMs`. */
  const makeReport = (costMs: number, over: Partial<BenchmarkReport['system']> = {}): BenchmarkReport => {
    const stages: BenchmarkStageResult[] = BENCHMARK_STAGES.map((stage) =>
      summarizeSamples(stage, [sample({ renderMs: costMs, gpuMs: costMs, simMs: costMs })], { hash: 'abc', tick: 60 }),
    );
    return {
      kind: 'bloodfront-benchmark', version: 1, createdAt: '2027-01-01T00:00:00.000Z', seed: '42',
      system: { ...system, ...over }, stages, score: computeBenchmarkScore(stages),
    };
  };

  test('summarizeSamples averages costs, and ticks only over frames that got one', () => {
    const samples = Array.from({ length: 98 }, () => sample({ simMs: null }));
    samples.push(sample({ gpuMs: 20, vsyncFps: 25, simMs: 2 }), sample({ gpuMs: 20, simMs: 6 }));
    const s = summarizeSamples({ label: 'x', targetUnits: 1000 }, samples, { hash: 'h', tick: 9 });
    expect(s.avgUncappedFps).toBe(231.5); // 1000 / 4.32 ms: the slower of render and GPU
    expect(s.p1LowUncappedFps).toBe(50);
    expect(s.avgVSyncFps).toBe(49.5); // 1000 / 20.2 ms, not the mean of the rates
    expect([s.avgSimMs, s.p95SimMs]).toEqual([4, 6]);
    expect([s.avgUnits, s.drawCalls, s.avgGpuParticles, s.avgRenderMs]).toEqual([1000, 40, 100, 2]);
    expect([s.finalHash, s.finalTick]).toEqual(['h', 9]);

    const empty = summarizeSamples({ label: 'x', targetUnits: 1000 }, [], { hash: 'h', tick: 0 });
    expect([empty.avgUncappedFps, empty.p1LowUncappedFps, empty.avgVSyncFps, empty.avgSimMs]).toEqual([0, 0, 0, 0]);
    expect(computeBenchmarkScore([empty])).toBe(0);
  });

  test('compareBenchmarkReports counts faster as positive for rates and costs alike', () => {
    expect(makeReport(2).score).toBe(500);
    const cmp = compareBenchmarkReports(makeReport(2), makeReport(4));
    expect(cmp.score.ratio).toBe(2);
    expect(cmp.stages).toHaveLength(4);
    expect([cmp.stages[3]!.uncappedFps.ratio, cmp.stages[3]!.simMs.ratio]).toEqual([2, 2]);
    expect(formatDelta(cmp.stages[0]!.gpuMs)).toBe('+100%');
    expect(formatDelta(compareBenchmarkReports(makeReport(4), makeReport(2)).stages[0]!.simMs)).toBe('-50%');
    expect(cmp.sameResolution).toBe(true);
    expect(compareBenchmarkReports(makeReport(2), makeReport(2, { width: 1280 })).sameResolution).toBe(false);

    const unmeasured = makeReport(2);
    unmeasured.stages[0]!.avgSimMs = 0;
    expect(formatDelta(compareBenchmarkReports(unmeasured, makeReport(2)).stages[0]!.simMs)).toBe('n/a');
  });

  test('formatBenchmarkMarkdown writes well-formed tables, with deltas for a baseline', () => {
    const alone = formatBenchmarkMarkdown(makeReport(2));
    expect(alone).toContain('**Score: 500**');
    expect(alone).toContain('Native 12c');
    expect(alone).toContain('Apple \\| M4');
    expect(alone).toContain('| System | This PC |\n');
    expect(alone).not.toContain('Δ');

    const compared = formatBenchmarkMarkdown(makeReport(2), makeReport(4, { os: 'windows', width: 2560 }));
    expect(compared).toContain('(+100% vs baseline 250)');
    expect(compared).toContain('| windows / aarch64 |');
    expect(compared).toContain('different resolutions');
    expect(compared).toContain('| Graphics | n/a | n/a |');
    expect(compared).not.toContain('graphics preset');
    const presets = formatBenchmarkMarkdown(makeReport(2, { gfxQuality: 'low' }), makeReport(2, { gfxQuality: 'medium' }));
    expect(presets).toContain('| Graphics | Low | Medium |');
    expect(presets).toContain('same graphics preset');
    expect(compared).toContain('| Render scale | n/a | n/a |');
    expect(compared).not.toContain('render scales');
    const scaled = formatBenchmarkMarkdown(
      makeReport(2, { renderScaleMode: 'auto', effectiveRenderScale: 0.8 }),
      makeReport(2, { renderScaleMode: '100', effectiveRenderScale: 1 }),
    );
    expect(scaled).toContain('| Render scale | Auto 80% | 100% |');
    expect(scaled).toContain('different render scales');
    const rows = compared.split('\n').filter((line) => /^\| (Stage|---|Baseline|\d,000 Units)/.test(line)).slice(1);
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((row) => row.split(' | ').length))).toEqual(new Set([13]));
    expect(rows[5]).toEndWith('| +100% | +100% |');
  });

  test('parseBenchmarkReportJson accepts a saved report and nothing else', () => {
    const report = makeReport(2);
    expect(parseBenchmarkReportJson(JSON.stringify(report))).toEqual(report);
    const preset = makeReport(2, { gfxQuality: 'medium' });
    expect(parseBenchmarkReportJson(JSON.stringify(preset))).toEqual(preset);
    expect(parseBenchmarkReportJson(JSON.stringify(preset).replace('"medium"', '"extreme"'))).toBeNull();
    const scaled = makeReport(2, { renderScaleMode: '75', effectiveRenderScale: 0.75 });
    expect(parseBenchmarkReportJson(JSON.stringify(scaled))).toEqual(scaled);
    expect(parseBenchmarkReportJson(JSON.stringify(scaled).replace('0.75', '1.5'))).toBeNull();
    expect(parseBenchmarkReportJson(JSON.stringify(scaled).replace('"75"', '"33"'))).toBeNull();
    const { score: _score, ...noScore } = report;
    const bad: unknown[] = [
      null,
      [],
      {},
      noScore,
      { ...report, version: 2 },
      { ...report, kind: 'other' },
      { ...report, system: { ...system, gpu: 5 } },
      { ...report, stages: report.stages.slice(1) },
      { ...report, stages: [null, null, null, null] },
      { ...report, stages: report.stages.map((s) => ({ ...s, avgSimMs: -1 })) },
    ];
    for (const value of bad) expect(parseBenchmarkReportJson(JSON.stringify(value))).toBeNull();
    expect(parseBenchmarkReportJson('{not json')).toBeNull();
  });

  test('BenchmarkRunner runs every stage on frame time, waits for a tick, and can be cancelled', async () => {
    const makeRunner = () => {
      const calls: string[] = [];
      const fractions: number[] = [];
      const runner = new BenchmarkRunner({
        prepare: async () => calls.push('prepare'),
        spawn: async (perSide) => calls.push(`spawn ${perSide}`),
        finalState: () => ({ hash: 'h', tick: 1 }),
        systemInfo: () => system,
        onProgress: (p) => fractions.push(p.fraction),
      });
      return { runner, calls, fractions };
    };
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    const { runner, calls, fractions } = makeRunner();
    let report: BenchmarkReport | null | undefined;
    void runner.run().then((r) => (report = r));
    let frames = 0;
    for (; report === undefined && frames < 400; frames++) {
      await settle();
      // The first ticks take far longer than the baseline's window.
      runner.pushFrame(100, sample({ simMs: frames < 40 ? null : 3 }));
    }
    await settle();
    expect(calls).toEqual(['prepare', 'spawn 500', 'spawn 1000', 'spawn 1000']);
    expect(report!.stages.map((s) => s.targetUnits)).toEqual([26, 1000, 3000, 5000]);
    expect(report!.stages.every((s) => s.avgSimMs === 3)).toBe(true);
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.every((f, i) => i === 0 || f >= fractions[i - 1]!)).toBe(true);

    const second = makeRunner();
    const cancelled = second.runner.run();
    await settle();
    second.runner.pushFrame(100, sample());
    second.runner.cancel();
    expect(await cancelled).toBeNull();
    expect(second.calls).toEqual(['prepare']);
  });
});

describe('desktop updater', () => {
  const available = { status: 'available', current_version: '0.1.0', latest_version: '0.2.0', notes: 'Fixes' };

  /** Runs the check against a fake shell, recording its calls and the banner's states. */
  const run = async (invoke: (command: string) => Promise<unknown>) => {
    const log: string[] = [];
    const toasts: string[] = [];
    let install: (() => void) | null = null;
    await startUpdater({
      delayMs: 0,
      onToast: (message) => toasts.push(message),
      invoke: (command) => {
        log.push(command);
        return invoke(command);
      },
      showBanner: (version, notes, onInstall) => {
        log.push(`banner ${version} ${notes}`);
        install = onInstall;
        return {
          setDownloading: (on) => log.push(on ? 'downloading' : 'idle'),
          remove: () => log.push('removed'),
        };
      },
    });
    return { log, toasts, install: () => install!() };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('does nothing in a browser', async () => {
    let shown = false;
    await startUpdater({
      delayMs: 0,
      onToast: () => {},
      showBanner: () => {
        shown = true;
        return { setDownloading: () => {}, remove: () => {} };
      },
    });
    expect(shown).toBe(false);
  });

  test('stays silent when up to date or unconfigured', async () => {
    for (const status of ['up_to_date', 'unconfigured']) {
      const { log, toasts } = await run(async () => ({ status, current_version: '0.1.0', latest_version: null, notes: null }));
      expect(log).toEqual(['check_app_update']);
      expect(toasts).toEqual([]);
    }
  });

  test('installs an available update once, when asked', async () => {
    const { log, toasts, install } = await run(async (command) => (command === 'check_app_update' ? available : null));
    expect(log).toEqual(['check_app_update', 'banner 0.2.0 Fixes']);
    install();
    install();
    await settle();
    expect(log.slice(2)).toEqual(['downloading', 'install_app_update', 'removed']);
    expect(toasts).toEqual([]);
  });

  test('reports a failed install and allows another try', async () => {
    // Tauri rejects with a plain string.
    const { log, toasts, install } = await run((command) =>
      command === 'check_app_update' ? Promise.resolve(available) : Promise.reject('no network'),
    );
    install();
    await settle();
    expect(toasts).toEqual(['Update failed: no network']);
    install();
    await settle();
    expect(log.slice(2)).toEqual(['downloading', 'install_app_update', 'idle', 'downloading', 'install_app_update', 'idle']);
  });

  test('a failed check is only logged', async () => {
    const warn = console.warn;
    const warnings: unknown[] = [];
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      const { log, toasts } = await run(() => Promise.reject('offline'));
      expect(log).toEqual(['check_app_update']);
      expect(toasts).toEqual([]);
      expect(warnings).toHaveLength(1);
    } finally {
      console.warn = warn;
    }
  });
});

/** Four quads whose primitives use the materials `order`, plus the `images` the materials refer to. */
function buildMaterialGlb(order: Array<number | undefined>, materials: unknown[], images: Uint8Array[] = []): ArrayBuffer {
  const views: Uint8Array[] = [];
  const accessors: unknown[] = [];
  const add = (data: Float32Array | Uint16Array, type: string, count: number): number => {
    views.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return accessors.push({ bufferView: views.length - 1, componentType: data instanceof Uint16Array ? 5123 : 5126, count, type }) - 1;
  };
  const primitives = order.map((material, i) => ({
    attributes: {
      POSITION: add(new Float32Array([i, 0, 0, i + 1, 0, 0, i + 1, 1, 0, i, 1, 0]), 'VEC3', 4),
      NORMAL: add(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 'VEC3', 4),
    },
    indices: add(new Uint16Array([0, 1, 2, 0, 2, 3]), 'SCALAR', 6),
    material,
  }));
  const imageDefs = images.map((bytes) => ({ bufferView: views.push(bytes) - 1, mimeType: 'image/png' }));
  let size = 0;
  const bufferViews = views.map((v) => {
    const byteOffset = size;
    size = pad4(size + v.byteLength);
    return { buffer: 0, byteOffset, byteLength: v.byteLength };
  });
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives }], materials, accessors, bufferViews, buffers: [{ byteLength: size }],
    images: imageDefs, textures: images.map((_, source) => ({ source })),
  }));
  const jsonLen = pad4(json.byteLength);
  const out = new Uint8Array(28 + jsonLen + size).fill(0x20, 20, 20 + jsonLen);
  const dv = new DataView(out.buffer);
  [0x46546c67, 2, out.byteLength, jsonLen, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
  out.set(json, 20);
  dv.setUint32(20 + jsonLen, size, true);
  dv.setUint32(24 + jsonLen, 0x004e4942, true);
  views.forEach((v, i) => out.set(v, 28 + jsonLen + bufferViews[i]!.byteOffset));
  return out.buffer;
}

describe('multi-material GLB', () => {
  const IMAGE = new Uint8Array([9, 8, 7, 6]);
  const MATERIALS = [
    { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
    { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1], metallicFactor: 1, roughnessFactor: 0.25 }, emissiveFactor: [0, 1, 0.5] },
    { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0 } },
  ];
  const parse = () => parseGlbPbrAsset(buildMaterialGlb([0, 1, 0, 2], MATERIALS, [IMAGE]));
  const roundTrip = (asset: ReturnType<typeof parse>) => parseGlbPbrAsset(Uint8Array.from(exportRiggedGlb(asset)).buffer);
  /** Left edge of each quad a submesh draws, in source units. */
  const quads = (asset: ReturnType<typeof parse>, i: number): number[] => {
    const { firstIndex, indexCount } = asset.submeshes![i]!;
    const xs = new Set<number>();
    for (let k = firstIndex; k < firstIndex + indexCount; k += 6) {
      xs.add(Math.round(asset.vertices[asset.indices[k]! * 9]! * asset.normScale![0] + asset.normOffset![0]));
    }
    return [...xs];
  };

  test('groups primitives into one contiguous index range per material', () => {
    const asset = parse();
    const subs = asset.submeshes!;
    expect(subs.map((s) => [s.materialIndex, s.firstIndex, s.indexCount])).toEqual([[0, 0, 12], [1, 12, 6], [2, 18, 6]]);
    expect(subs.map((_, i) => quads(asset, i))).toEqual([[0, 2], [1], [3]]);
    expect(asset.indices).toHaveLength(24);
    expect(asset.material).toBe(subs[0]!.material);

    expect(subs.map((s) => s.material.baseColorFactor)).toEqual([[1, 0, 0, 1], [0, 0, 1, 1], [1, 1, 1, 1]]);
    expect(subs.map((s) => s.material.metallicFactor).slice(0, 2)).toEqual([0, 1]);
    expect(subs[0]!.material.emissiveFactor).toEqual([0, 0, 0]);
    expect(subs[1]!.material.emissiveFactor).toEqual([0, 1, 0.5]);
    expect(subs[0]!.material.albedoImageBytes).toBeUndefined();
    expect(subs[2]!.material.albedoImageBytes).toEqual(IMAGE);
    expect(subs[2]!.material.normalImageBytes).toEqual(IMAGE);
  });

  test('exportRiggedGlb and autoRigAsset keep every material', () => {
    const asset = parse();
    for (const back of [roundTrip(asset), roundTrip(autoRigAsset(asset, 'humanoid'))]) {
      expect(back.submeshes!.map(({ indexCount, material }) => ({ indexCount, material })))
        .toEqual(asset.submeshes!.map(({ indexCount, material }) => ({ indexCount, material })));
      expect(back.submeshes!.map((_, i) => quads(back, i))).toEqual([[0, 2], [1], [3]]);
    }
  });

  test('reads what takes the team\'s colour, and exports it again', () => {
    const textured = { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } };
    const marks = [undefined, true, 1, 'alpha', false, 'red'];
    const materials = [...marks.map((teamColor) => ({ ...textured, extras: { teamColor } })), { extras: { teamColor: 'alpha' } }];
    const asset = parseGlbPbrAsset(buildMaterialGlb(materials.map((_, i) => i), materials, [IMAGE]));
    const read = (a: typeof asset) => a.submeshes!.map((s) => s.material.teamColor);
    // The last has no texture, so there is no alpha to go by
    expect(read(asset)).toEqual([undefined, true, true, 'alpha', undefined, undefined, undefined]);
    expect(read(roundTrip(asset))).toEqual(read(asset));
  });

  test('a single material stays a single draw', () => {
    const asset = parseGlbPbrAsset(buildMaterialGlb([0, 0], MATERIALS.slice(0, 1)));
    expect(asset.submeshes?.length ?? 1).toBe(1);
    expect(roundTrip(asset).material.baseColorFactor).toEqual([1, 0, 0, 1]);
  });

  test('LODs draw with the base materials, or with one when they do not match', () => {
    const asset = parse();
    expect(matchSubmeshes(asset, [2, 0, 1])).toEqual([
      { firstIndex: 0, indexCount: 12, material: 1 },
      { firstIndex: 12, indexCount: 6, material: 2 },
      { firstIndex: 18, indexCount: 6, material: 0 },
    ]);
    expect(matchSubmeshes(asset, [0, 1])).toBeNull();
    expect(matchSubmeshes({ ...asset, submeshes: undefined }, [0, 1])).toBeNull();
  });

  test('takes glTF\'s factor of 1 for a metallic or roughness value a file leaves out', () => {
    const textured = { metallicRoughnessTexture: { index: 0 } };
    const materials = [{}, { pbrMetallicRoughness: textured }, { pbrMetallicRoughness: { roughnessFactor: 0.4 } }];
    const asset = parseGlbPbrAsset(buildMaterialGlb([0, 1, 2], materials, [IMAGE]));
    const factors = (a: typeof asset) => a.submeshes!.map((s) => [s.material.metallicFactor, s.material.roughnessFactor]);
    expect(factors(asset)).toEqual([[1, 1], [1, 1], [1, 0.4]]);
    expect(factors(roundTrip(asset))).toEqual(factors(asset));
    // A primitive that names no material has glTF's default one
    const bare = parseGlbPbrAsset(buildMaterialGlb([0, undefined], [{ pbrMetallicRoughness: { metallicFactor: 0 } }]));
    expect(factors(bare)).toEqual([[0, 1], [1, 1]]);
  });

  test('reads occlusion from the red of the metallic-roughness picture only where the file says it is there', () => {
    const orm = { metallicRoughnessTexture: { index: 0 } };
    const materials = [
      { pbrMetallicRoughness: orm, occlusionTexture: { index: 0 } },
      { pbrMetallicRoughness: orm, occlusionTexture: { index: 0, strength: 0.5 } },
      { pbrMetallicRoughness: orm },
      { pbrMetallicRoughness: orm, occlusionTexture: { index: 1 } },
    ];
    const asset = parseGlbPbrAsset(buildMaterialGlb([0, 1, 2, 3], materials, [IMAGE, new Uint8Array([1, 2, 3, 4])]));
    const strengths = (a: typeof asset) => a.submeshes!.map((s) => s.material.occlusionStrength);
    expect(strengths(asset)).toEqual([1, 0.5, undefined, undefined]);
    expect(strengths(roundTrip(asset))).toEqual(strengths(asset));
  });

  test('bakes direct 0..1 glTF roughness and metallic factors into texels', () => {
    const [red, glowing] = parse().submeshes!.map((s) => bakeMaterialTexels(s.material));
    expect(red).toEqual({ albedo: [255, 0, 0, 255], mr: [255, 128, 0, 255], emissive: null });
    expect(glowing).toEqual({ albedo: [0, 0, 255, 255], mr: [255, 64, 255, 255], emissive: [0, 255, 188, 255] });
  });
});

describe('audio start', () => {
  test('opens the output before the first click, and unlocking puts that one to use', () => {
    const opened: string[] = [];
    // Stands in for every node and parameter: anything called on it gives another one
    const node = (): unknown => new Proxy(() => {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : node()), set: () => true, apply: node });
    class FakeContext {
      public state = 'suspended';
      public sampleRate = 100;
      public currentTime = 0;
      public destination = null;
      public constructor() {
        opened.push('open');
        return new Proxy(this, { get: (target, key) => Reflect.get(target, key) ?? node() });
      }
      public createBuffer(_: number, length: number): unknown {
        return { getChannelData: () => new Float32Array(length) };
      }
      public async resume(): Promise<void> { opened.push('resume'); }
      public async close(): Promise<void> { opened.push('close'); }
    }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { AudioContext: FakeContext }, configurable: true });
    try {
      const audio = new sdk.WebAudioRuntime();
      expect(opened).toEqual(['open']);
      expect(audio.getAudioContext()).toBeNull();
      audio.unlock({ audioSampleRate: 100, audioSfxCount: 0, synthesizeSfx: async () => null } as never);
      expect(opened).toEqual(['open', 'resume']);
      expect(audio.getAudioContext()).not.toBeNull();
      audio.destroy();
      new sdk.WebAudioRuntime().destroy();
      expect(opened).toEqual(['open', 'resume', 'close', 'open', 'close']);
    } finally {
      if (before) Object.defineProperty(globalThis, 'window', before);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

describe('per-unit animation', () => {
  const MOVING = 32;
  const FIRING = 16;
  const named = (...names: string[]) => names.map((name) => ({ name }));

  test('maps clip names to idle, walk, fire and die, preferring looped mocap walk over bare Walk', () => {
    expect(resolveCanonicalClipIndices(named('die', 'fire', 'walk', 'idle'))).toEqual([3, 2, 1, 0]);
    expect(resolveCanonicalClipIndices(named('Armature|Idle_Loop', 'Run', 'Death'))).toEqual([0, 1, 0, 2]);
    expect(resolveCanonicalClipIndices(named('Idle_Loop', 'Walk', 'Walk_Loop', 'Jog_Fwd_Loop'))).toEqual([0, 2, 0, 0]);
    expect(resolveCanonicalClipIndices(named('Idle_Loop', 'Walk', 'Jog_Fwd_Loop'))).toEqual([0, 2, 0, 0]);
    expect(resolveCanonicalClipIndices(named('wobble'))).toEqual([0, 0, 0, 0]);
    expect(resolveCanonicalClipIndices([])).toEqual([0, 0, 0, 0]);
  });

  test('picks the clip by priority and the phase from the flags', () => {
    const slot = (flags: number, hp: number, recoil: number) => selectUnitAnimation(flags, hp, recoil).clipSlot;
    expect([slot(0, 1, 0), slot(MOVING, 1, 0), slot(MOVING | FIRING, 1, 0), slot(MOVING, 1, 0.2)]).toEqual([0, 1, 2, 2]);
    expect([slot(MOVING | FIRING, 0.01, 1), slot(0, 0.02, 0.15)]).toEqual([3, 0]);
    expect([0, 1, 2, 3].map((p) => selectUnitAnimation((p << 6) | 63, 1, 0).phase)).toEqual([0, 1, 2, 3]);
  });

  test('a unit with a turret bone keeps walking while it fires, and only stands still for a fire clip it has', () => {
    const slot = (flags: number, recoil: number, mode: 0 | 1 | 2) => selectUnitAnimation(flags, 1, recoil, mode).clipSlot;
    expect([slot(MOVING | FIRING, 1, 0), slot(MOVING | FIRING, 1, 1), slot(MOVING, 1, 2)]).toEqual([2, 1, 1]);
    expect([slot(FIRING, 0, 1), slot(0, 0.5, 1), slot(FIRING, 1, 2)]).toEqual([2, 2, 0]);
    expect(selectUnitAnimation(MOVING, 0, 0, 1).clipSlot).toBe(3);
    expect(resolveTurretMode({ animations: named('fire') })).toBe(0);
    expect(resolveTurretMode({ turretNode: 2, animations: named('walk', 'fire') })).toBe(1);
    expect(resolveTurretMode({ turretNode: 2, animations: named('walk') })).toBe(2);
  });

  test('bones called turret and barrel say what aims, and every pose bank has where the turret is', () => {
    const asset = parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('tank')).buffer);
    const parts = new Map<number, Set<number>>();
    for (let v = 0; v < asset.vertices.length / 9; v++) {
      const joint = asset.skinning!.joints[v * 4]!;
      parts.set(joint, (parts.get(joint) ?? new Set()).add(asset.vertices[v * 9 + 8]!));
    }
    expect(asset.turretNode).toBe(2);
    expect(Array.from(parts.get(1)!)).toEqual([0]);
    expect(Array.from(parts.get(2)!)).toEqual([2]);
    const [barrel] = Array.from(parts.get(3)!);
    expect(parts.get(3)!.size).toBe(1);
    expect(barrel! - 3).toBeCloseTo(asset.recoilTravel! / Math.max(...asset.normScale!), 5);

    const palette = new Float32Array(POSE_BANKS * (64 * 16 + 4));
    const at = (bank: number) => Array.from(palette.slice(POSE_BANKS * 1024 + bank * 4, POSE_BANKS * 1024 + bank * 4 + 4));
    evaluatePoseBanks(asset, createSkinningScratch(asset), 0, resolveCanonicalClipIndices(asset.animations), null, palette);
    const [x, y, z, mode] = at(0);
    const longest = Math.max(...asset.normScale!);
    expect([x, z, mode]).toEqual([0, 0, 1]);
    expect(y).toBeCloseTo((0.68 * asset.normScale![1]) / longest, 4);
    expect(at(5)[1]).toBeCloseTo(y! + (0.03 * asset.normScale![1]) / longest, 3); // the walk lifts the hull

    const walker = parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('mech')).buffer);
    expect([walker.turretNode, walker.recoilTravel]).toEqual([undefined, undefined]);
  });

  test('objects called part_<kind> get that part, except that bones decide what aims on a skinned one', () => {
    expect(['hull', 'dark', 'emissive', 'turret', 'weapon'].map((kind) => partIdForName(`tank_lod0_part_${kind}`, undefined))).toEqual([0, 1, 1.25, 2, 3]);
    expect([partIdForName('Part_Turret.001', undefined), partIdForName('Cube', 'part_weapon'), partIdForName('part_dark', 'part_weapon')]).toEqual([2, 3, 1]);
    expect(['counterpart_turret', 'part_turrets', 'turret', ''].map((name) => partIdForName(name, undefined))).toEqual([0, 0, 0, 0]);
    expect(['dark', 'turret', 'weapon'].map((kind) => partIdForName(`part_${kind}`, undefined, true))).toEqual([1, 0, 0]);
  });

  test('barrels recoil a fifth of their own length however long the unit is, or as far as the model says', () => {
    // A barrel 2 long on a hull 10 long, in the unit box
    const model = () => ({
      vertices: new Float32Array([[-0.5, 0], [0.5, 0], [0.1, 3], [0.3, 3]].flatMap(([z, part]) => [0, 0, z!, 0, 1, 0, 0, 0, part!])),
      skins: [], normScale: [3, 2, 10] as [number, number, number],
    }) as unknown as Parameters<typeof setRecoilTravel>[0];
    const partsOf = (authored?: number) => {
      const asset = model();
      setRecoilTravel(asset, authored);
      return [asset.vertices[8]!, asset.vertices[26]!, asset.vertices[35]!, asset.recoilTravel!];
    };
    [0, 3.04, 3.04, 0.4].forEach((v, i) => expect(partsOf()[i]).toBeCloseTo(v, 5));
    [0, 3.1, 3.1, 1].forEach((v, i) => expect(partsOf(1)[i]).toBeCloseTo(v, 5));
    expect(partsOf(0)[1]).toBeGreaterThan(3); // 3 itself would mean the default of the built-in meshes
  });

  test('fills 16 pose banks: one per clip and phase, or one pose when a clip is pinned', () => {
    const asset = parseGlbPbrAsset(Uint8Array.from(generateRiggedPresetGlb('humanoid')).buffer);
    expect(asset.animations.map((a) => a.name)).toEqual(['idle', 'walk', 'fire', 'die']);
    const slots = resolveCanonicalClipIndices(asset.animations);
    const scratch = createSkinningScratch(asset);
    const jointFloats = asset.skins[0]!.joints.length * 16;
    const evaluate = (time: number, override: number | null) => {
      const out = new Float32Array(POSE_BANKS * 64 * 16);
      evaluatePoseBanks(asset, scratch, time, slots, override, out);
      return Array.from({ length: POSE_BANKS }, (_, b) => out.slice(b * 1024, b * 1024 + jointFloats));
    };
    const delta = (a: Float32Array, b: Float32Array) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

    const banks = evaluate(0.1, null);
    expect(banks.every((b) => b.every(Number.isFinite))).toBe(true);
    for (let clip = 0; clip < 4; clip++) {
      for (let phase = 0; phase < 4; phase++) {
        // A phase bucket is the same clip started a quarter of its length later.
        const pinned = evaluate(0.1 + (phase / 4) * asset.animations[clip]!.duration, clip);
        expect(delta(banks[clip * 4 + phase]!, pinned[0]!)).toBeLessThan(1e-4);
        expect(pinned.every((b) => delta(b, pinned[0]!) === 0)).toBe(true);
      }
    }
    expect(delta(banks[4]!, banks[5]!)).toBeGreaterThan(0.01);
    expect(delta(banks[0]!, banks[4]!)).toBeGreaterThan(0.01);

    const walking = resolveUnitClip(asset.animations, MOVING | (3 << 6), 1, 0)!;
    expect(walking.clip.name).toBe('walk');
    expect(walking.timeOffset).toBeCloseTo(walking.clip.duration * 0.75, 6);
    expect(resolveUnitClip([], 0, 1, 0)).toBeNull();
  });
});

describe('graphics quality', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const setStorage = (value: unknown): void => {
    Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });
  };
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  test('near models reach further with few units, and never cost more than with many', () => {
    expect([0, 1, 40].map(lodStretch)).toEqual([3, 3, 3]);
    expect([500, 501, 40000].map(lodStretch)).toEqual([1, 1, 1]);
    for (const units of [60, 125, 300, 499]) expect(units * lodStretch(units) ** 2).toBeCloseTo(500, 6);
  });

  test('presets match the documented budgets', () => {
    const rows = GRAPHICS_QUALITIES.map((q) => {
      const p = GRAPHICS_QUALITY_PROFILES[q];
      return [q, p.shadowTileSize, p.bloomEnabled, p.maxDpr, p.lod0Dist, p.lod1Dist, p.maxParticles, p.msaa, p.ssaoEnabled, p.softShadows,
        Math.round(p.boulderDensity * SCATTER_BOULDERS), Math.round(p.foliageDensity * SCATTER_FOLIAGE)];
    });
    expect(rows).toEqual([
      ['low', 256, false, 1, 35, 85, 4096, false, false, false, 80, 0],
      ['medium', 512, true, 1.25, 55, 125, 16384, false, true, true, 110, 275],
      ['high', 1024, true, 1.5, 75, 165, 131072, true, true, true, 220, 550],
      ['ultra', 2048, true, 2, 110, 240, 131072, true, true, true, 220, 550],
    ]);
  });

  test('round-trips through localStorage and defaults to high', () => {
    const saved = new Map<string, string>();
    setStorage({ getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
    expect(loadGraphicsQuality()).toBe('high');
    for (const quality of GRAPHICS_QUALITIES) {
      saveGraphicsQuality(quality);
      expect(saved.get('bloodfront.gfxQuality')).toBe(quality);
      expect(loadGraphicsQuality()).toBe(quality);
    }
    saved.set(GRAPHICS_QUALITY_STORAGE_KEY, 'extreme');
    expect(loadGraphicsQuality()).toBe('high');
  });

  test('works without storage', () => {
    setStorage({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(() => saveGraphicsQuality('low')).not.toThrow();
    expect(loadGraphicsQuality()).toBe('high');
  });

  test('the render scale mode round-trips, and ?scale= overrides it without being saved', () => {
    const saved = new Map<string, string>();
    setStorage({ getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
    expect(loadRenderScaleMode()).toBe('auto');
    for (const mode of RENDER_SCALE_MODES) {
      saveRenderScaleMode(mode);
      expect(saved.get('bf_render_scale')).toBe(mode);
      expect(loadRenderScaleMode('?worker=0')).toBe(mode);
    }
    expect(loadRenderScaleMode('?scale=75')).toBe('75');
    expect(loadRenderScaleMode('?scale=33')).toBe('50');
    expect(saved.get('bf_render_scale')).toBe('50');
    setStorage({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(() => saveRenderScaleMode('50')).not.toThrow();
    expect(loadRenderScaleMode()).toBe('auto');
  });

  test('a smaller particle capacity shortens the ring', () => {
    const particles = new VisualParticleSystem();
    particles.setCapacity(64);
    for (let i = 0; i < 10; i++) {
      particles.spawnExplosionBurst(0, 0, 0);
      const frame = particles.takeGpuFrame();
      expect(frame.capacity).toBe(64);
      expect(Math.max(frame.slotCount, frame.spawnCount, frame.spawnStart + 1, frame.liveCount)).toBeLessThanOrEqual(64);
    }
  });
});

describe('environment meshes', () => {
  /** Bounds and part ids, after checking that every index, normal and winding is sound. */
  const inspect = (mesh: UnitMeshGeometry, checkWinding = true) => {
    const { vertices: v, indices } = mesh;
    const count = v.length / UNIT_VERTEX_FLOATS;
    expect(Number.isInteger(count)).toBe(true);
    expect(indices.length % 3).toBe(0);
    expect(v.every(Number.isFinite)).toBe(true);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const parts = new Set<number>();
    for (let i = 0; i < v.length; i += UNIT_VERTEX_FLOATS) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, v[i + k]!);
        max[k] = Math.max(max[k]!, v[i + k]!);
      }
      expect(Math.hypot(v[i + 3]!, v[i + 4]!, v[i + 5]!)).toBeCloseTo(1, 2);
      parts.add(v[i + 8]!);
    }
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => indices[t + k]! * UNIT_VERTEX_FLOATS) as [number, number, number];
      expect(Math.max(a, b, c)).toBeLessThan(v.length);
      const e1 = [0, 1, 2].map((k) => v[b + k]! - v[a + k]!);
      const e2 = [0, 1, 2].map((k) => v[c + k]! - v[a + k]!);
      const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      expect(Math.hypot(...n)).toBeGreaterThan(0);
      // Pipelines cull clockwise faces, so a face must wind the way its normal points
      if (checkWinding) expect(n[0]! * v[a + 3]! + n[1]! * v[a + 4]! + n[2]! * v[a + 5]!).toBeGreaterThan(0);
    }
    return { min, max, parts, triangles: indices.length / 3 };
  };

  test('the fortification fills its obstacle box and has all five material parts', () => {
    const { min, max, parts, triangles } = inspect(buildFortificationMesh());
    expect(min).toEqual([-0.5, 0, -0.5]);
    expect(max[0]).toBe(0.5);
    expect(max[1]).toBeCloseTo(1, 6);
    expect(max[2]).toBe(0.5);
    expect([...parts].sort()).toEqual([0, 0.5, 1, 2, 3]);
    expect(triangles).toBeLessThan(1000);
  });

  test('the boulder is a faceted rock that fills its unit box', () => {
    const { min, max, triangles } = inspect(buildBoulderMesh());
    for (const k of [0, 1, 2]) {
      expect(min[k]!).toBeCloseTo(k === 1 ? 0 : -0.5, 5);
      expect(max[k]!).toBeCloseTo(k === 1 ? 1 : 0.5, 5);
    }
    expect(triangles).toBeGreaterThan(40);
    const { vertices } = buildBoulderMesh();
    for (let i = 0; i < vertices.length; i += UNIT_VERTEX_FLOATS) {
      const [x, y, z, nx, ny, nz] = vertices.subarray(i, i + 6) as unknown as [number, number, number, number, number, number];
      expect(x * nx + (y - 0.4) * ny + z * nz).toBeGreaterThan(0);
    }
    expect(buildBoulderMesh()).toEqual(buildBoulderMesh());
  });

  test('foliage blades are rooted at y = 0 and lit from above', () => {
    const mesh = buildFoliageTuftMesh();
    const { min, max, triangles } = inspect(mesh, false);
    expect(min[1]).toBe(0);
    expect(max[1]).toBe(1);
    expect(Math.max(-min[0]!, max[0]!, -min[2]!, max[2]!)).toBeLessThanOrEqual(0.5);
    expect(triangles).toBeLessThan(60);
    for (let i = 4; i < mesh.vertices.length; i += UNIT_VERTEX_FLOATS) expect(mesh.vertices[i]!).toBeGreaterThan(0.8);
  });
});

describe('environment prop scatter', () => {
  const GRID = 65;
  /** A flat meadow with a hill in the east and a pond in the west. */
  const makeField = (overrides: Partial<PropField> = {}): PropField => {
    const heights = new Float32Array(GRID * GRID);
    for (let z = 0; z < GRID; z++) {
      for (let x = 0; x < GRID; x++) {
        const hill = Math.max(0, 1 - Math.hypot(x - 48, z - 32) / 12);
        const pond = Math.max(0, 1 - Math.hypot(x - 14, z - 32) / 10);
        heights[z * GRID + x] = hill * 12 - pond * 6;
      }
    }
    return {
      heights, gridWidth: GRID, gridDepth: GRID, cellSize: 2, originX: -64, originZ: -64, waterLevel: -1.8,
      obstacles: new Float32Array([0, 2, 20, 10, 4, 6, 0, 0]),
      ...overrides,
    };
  };
  const rows = (data: Float32Array): Float32Array[] =>
    Array.from({ length: data.length / PROP_INSTANCE_FLOATS }, (_, i) =>
      data.subarray(i * PROP_INSTANCE_FLOATS, (i + 1) * PROP_INSTANCE_FLOATS));

  test('finds the roof of a building, and the ground beside it', () => {
    const boxes = new Float32Array([0, 2, 0, 10, 4, 10, 0, 0, 0, 5, 0, 2, 2, 2, 0, 0]);
    expect(topAt(boxes, 20, 0, 1)).toBe(1);
    expect(topAt(boxes, 4, 4, 1)).toBe(4);
    expect(topAt(boxes, 0, 0, 1)).toBe(6);
  });

  test('the same field gives the same props, and a different one does not', () => {
    const first = scatterEnvironmentProps(makeField());
    expect(scatterEnvironmentProps(makeField())).toEqual(first);
    const edited = makeField();
    edited.heights[0] = 0.5;
    expect(scatterEnvironmentProps(edited).boulder).not.toEqual(first.boulder);
    expect(rows(first.boulder).length).toBe(SCATTER_BOULDERS);
    expect(rows(first.foliage).length).toBe(SCATTER_FOLIAGE);
  });

  test('props stand on dry ground clear of obstacles', () => {
    const field = makeField();
    const { boulder, foliage } = scatterEnvironmentProps(field);
    for (const [kind, list] of [['boulder', rows(boulder)], ['foliage', rows(foliage)]] as const) {
      for (const [x, y, z, , sx, sy, sz, tint] of list as unknown as number[][]) {
        const ground = sampleFieldHeight(field, x!, z!);
        expect(ground).toBeGreaterThan(-1.8);
        expect(Math.abs(x!) < 5 && Math.abs(z! - 20) < 3).toBe(false);
        expect(Math.min(sx!, sy!, sz!)).toBeGreaterThan(0);
        expect(tint! >= 0 && tint! <= 1).toBe(true);
        if (kind === 'foliage') expect(y!).toBeCloseTo(ground, 4);
        else expect(y!).toBeLessThan(ground);
      }
    }
    // The hill covers about a tenth of the field but draws far more of the rocks
    const onHill = rows(boulder).filter((r) => Math.hypot(r[0]! - 32, r[2]!) < 24).length;
    expect(onHill).toBeGreaterThan(SCATTER_BOULDERS * 0.25);
  });

  test('flat fields still get rocks, and degenerate ones get nothing', () => {
    const flat = scatterEnvironmentProps(makeField({ heights: new Float32Array(GRID * GRID), obstacles: new Float32Array(0) }));
    expect(rows(flat.boulder).length).toBe(SCATTER_BOULDERS);
    const sunk = scatterEnvironmentProps(makeField({ waterLevel: 100 }));
    expect([sunk.boulder.length, sunk.foliage.length]).toEqual([0, 0]);
    expect(scatterEnvironmentProps(makeField({ gridWidth: 1, gridDepth: 1 })).boulder.length).toBe(0);
  });

  test('props follow terrain edits and make way for new obstacles', () => {
    const field = makeField();
    const props = scatterEnvironmentProps(field);
    const raised = groundProps(props, { ...field, heights: field.heights.map((h) => h + 3) });
    expect(raised.foliage.length).toBe(props.foliage.length);
    expect(raised.foliage[1]!).toBeCloseTo(props.foliage[1]! + 3, 4);
    expect(raised.boulder[1]!).toBeCloseTo(props.boulder[1]! + 3, 4);

    const [x, , z] = props.foliage;
    const built = groundProps(props, { ...field, obstacles: new Float32Array([x!, 0, z!, 8, 4, 8, 0, 0]) });
    expect(built.foliage.length).toBeLessThan(props.foliage.length);
    expect(rows(built.foliage).some((r) => Math.abs(r[0]! - x!) < 4 && Math.abs(r[2]! - z!) < 4)).toBe(false);
  });
});

describe('camera cuts', () => {
  test('setPose is there at once, keeps what it was not given and stays within the limits', () => {
    const camera = new TacticalCamera(makeMockCanvas());
    camera.startCinematic([{ targetX: 50, targetY: 0, targetZ: 50, yaw: 1, pitch: 1, distance: 50, duration: 5 }]);
    const before = camera.getPose();
    camera.setPose({ targetX: 30, yaw: 0.5, distance: 1 });
    expect(camera.isCinematicActive()).toBe(false);
    expect(camera.getPose()).toEqual({ ...before, targetX: 30, yaw: 0.5, distance: 18 });
    camera.update(0.016, 1);
    expect(camera.getPose().targetX).toBe(30);
  });
});

describe('projection terms for depth reconstruction', () => {
  test('turn depth-buffer values back into metres from the camera', () => {
    const camera = new TacticalCamera(makeMockCanvas());
    camera.configureBounds(0, 2, 0, 128, 128);
    camera.update(0.016, 16 / 9);
    const m = camera.viewProj;
    const terms = new Float32Array(4);
    writeProjectionTerms(m, terms);
    expect(terms[1]!).toBeCloseTo(1 / Math.tan((21 * Math.PI) / 180), 4);
    expect(terms[1]! / terms[0]!).toBeCloseTo(16 / 9, 4);
    for (const [x, y, z] of [[0, 0, 0], [30, 5, -20], [-50, 1, 40]] as const) {
      const row = (r: number): number => m[r]! * x + m[r + 4]! * y + m[r + 8]! * z + m[r + 12]!;
      const [clipZ, clipW] = [row(2), row(3)];
      const metres = terms[3]! / (clipZ / clipW + terms[2]!);
      expect(Math.abs(metres / clipW - 1)).toBeLessThan(0.002);
    }
  });
});

describe('render scale', () => {
  /** Feeds 60 Hz frames of one GPU cost for `ms`, and returns the time afterwards. */
  const run = (c: DynamicScaleController, gpuMs: number, from: number, ms: number): number => {
    let now = from;
    for (; now < from + ms; now += 1000 / 60) c.update(gpuMs, now);
    return now;
  };

  test('fixed modes ignore the load', () => {
    for (const [mode, scale] of [['100', 1], ['75', 0.75], ['50', 0.5]] as const) {
      const c = new DynamicScaleController(mode);
      expect(c.getScale()).toBe(scale);
      run(c, 30, 0, 3000);
      expect(c.getScale()).toBe(scale);
      expect(c.getMsaa()).toBe(scale === 1);
    }
  });

  test('auto starts at full resolution and moves one rung per cooldown, within its limits', () => {
    const c = new DynamicScaleController();
    expect(c.getScale()).toBe(1);
    let now = run(c, 20, 0, 440);
    expect([c.getScale(), c.getMsaa()]).toEqual([1, true]);
    now = run(c, 20, now, 40);
    // MSAA goes first, then resolution
    expect([c.getScale(), c.getMsaa()]).toEqual([1, false]);
    now = run(c, 20, now, 400);
    expect(c.getScale()).toBe(1);
    now = run(c, 20, now, 60);
    expect([c.getScale(), c.getMsaa()]).toEqual([0.9, false]);
    now = run(c, 20, now, 5000);
    expect(c.getScale()).toBe(0.5);
    now = run(c, 2, now, 500);
    expect(c.getScale()).toBe(0.6);
    run(c, 2, now, 5000);
    expect([c.getScale(), c.getMsaa()]).toEqual([1, true]);
  });

  /**
   * A screen and a graphics card: `fullMs` is what a full-size frame costs at full clock. One with time to
   * spare clocks down until a frame takes `lazy` of the time there is. Frames come late when it is not done in time.
   */
  const play = (c: DynamicScaleController, fullMs: number, seconds: number, screenMs = 1000 / 60, lazy = 0.6, from = 0): { now: number; scales: number[]; late: number; refreshes: number[] } => {
    let now = from;
    let drawn = from;
    const refreshes: number[] = [];
    const scales: number[] = [c.getScale()];
    let late = 0;
    let frames = 0;
    while (now < from + seconds * 1000) {
      const cost = fullMs * (0.2 + 0.8 * c.getScale() ** 2) * (c.getMsaa() ? 1.1 : 1);
      const gap = Math.ceil(cost / screenMs - 1e-6) * screenMs;
      now += gap;
      while (!c.due(now)) now += screenMs;
      frames++;
      if (gap > screenMs * 1.5) late++;
      refreshes.push(Math.round((now - drawn) / screenMs));
      drawn = now;
      c.frame(now);
      const scale = c.update(Math.max(cost, screenMs * lazy), now);
      if (scale !== scales[scales.length - 1]) scales.push(scale);
    }
    return { now, scales, late: late / frames, refreshes };
  };

  test('auto leaves the picture alone while no frame is late, however long a card at low clock takes', () => {
    for (const fullMs of [3, 8, 11, 12.5]) {
      const c = new DynamicScaleController();
      expect(play(c, fullMs, 20).scales).toEqual([1]);
      expect(c.getMsaa()).toBe(true);
    }
  });

  test('auto lowers the resolution until frames are on time, and keeps it there', () => {
    for (const fullMs of [18, 24, 32]) {
      const c = new DynamicScaleController();
      const { now } = play(c, fullMs, 6);
      const settled = play(c, fullMs, 120, 1000 / 60, 0.6, now);
      // It tries a rung up now and then, less and less often
      expect(settled.late).toBeLessThan(0.04);
      expect(settled.scales.length).toBeLessThan(16);
    }
  });

  test('auto comes back up after a hard moment, also on a card that hides its room to spare', () => {
    const c = new DynamicScaleController();
    const { now } = play(c, 40, 6);
    expect(c.getScale()).toBe(0.5);
    play(c, 9, 40, 1000 / 60, 0.7, now);
    expect(c.getScale()).toBe(1);
  });

  test('a fast screen gets its full rate while that costs little sharpness, and half of it otherwise', () => {
    const fast = 1000 / 120;
    // Seen while the game loads, when nothing is drawn yet
    const loaded = (): DynamicScaleController => {
      const c = new DynamicScaleController();
      for (let t = 0; t < 60; t++) c.frame(t * fast);
      return c;
    };
    const able = loaded();
    play(able, 8, 20, fast, 0.6, 500);
    expect(able.getScale()).toBeGreaterThanOrEqual(0.7);
    expect(play(able, 8, 10, fast, 0.6, 21_000).late).toBeLessThan(0.1);

    const weak = loaded();
    play(weak, 14, 40, fast, 0.6, 500);
    expect(weak.getScale()).toBe(1);
  });

  test('at half the rate of a fast screen every frame is shown for two refreshes', () => {
    const fast = 1000 / 144;
    const c = new DynamicScaleController();
    for (let t = 0; t < 60; t++) c.frame(t * fast);
    // Between one refresh and two at full size, so that frames would come after one or two in turns
    const { now } = play(c, 9.5, 6, fast, 0.5, 500);
    expect(c.getScale()).toBe(1);
    const steady = play(c, 9.5, 60, fast, 0.5, now);
    expect(new Set(steady.refreshes)).toEqual(new Set([2]));
    expect(steady.scales).toEqual([1]);

    // An easy scene brings the full rate back, and keeps it
    const easy = play(c, 4, 12, fast, 0.5, steady.now);
    expect(new Set(play(c, 4, 10, fast, 0.5, easy.now).refreshes)).toEqual(new Set([1]));
  });

  test('a 90 Hz screen is not halved to 45', () => {
    const c = new DynamicScaleController();
    for (let t = 0; t < 60; t++) c.frame((t * 1000) / 90);
    expect(new Set(play(c, 20, 20, 1000 / 90, 0.5, 700).refreshes).has(1)).toBe(true);
    for (let now = 30_000, t = 0; t < 50; t++, now += 1000 / 90) {
      expect(c.due(now)).toBe(true);
      c.frame(now);
    }
  });

  test('a fixed scale draws at every refresh', () => {
    const c = new DynamicScaleController('100');
    for (let t = 0; t < 200; t++) {
      expect(c.due(t * 7)).toBe(true);
      c.frame(t * 7);
      c.update(12, t * 7);
    }
  });

  test('late frames of a card with little to do do not lower the resolution', () => {
    const c = new DynamicScaleController();
    for (let now = 0; now < 5000; now += 1000 / 30) {
      c.frame(now);
      c.update(4, now);
    }
    expect([c.getScale(), c.getMsaa()]).toEqual([1, true]);
  });

  test('one long hitch or a bad reading changes nothing', () => {
    const c = new DynamicScaleController();
    let now = run(c, 7, 0, 1000);
    for (const bad of [400, Number.NaN, -3, Number.POSITIVE_INFINITY]) c.update(bad, (now += 16));
    run(c, 7, now, 1000);
    expect(c.getScale()).toBe(1);
  });

  test('scene sizes round, never vanish, and are described with their mode', () => {
    expect(scaledSceneSize(1440, 900, 0.8)).toEqual({ width: 1152, height: 720 });
    expect(scaledSceneSize(801, 455, 0.5)).toEqual({ width: 401, height: 228 });
    expect(scaledSceneSize(1, 1, 0.5)).toEqual({ width: 1, height: 1 });
    expect(formatRenderScale('auto', 0.7)).toBe('Auto 70%');
    expect(formatRenderScale('100', 1)).toBe('100%');
  });
});

describe('GPU unit packing and draw planning', () => {
  const allMeshes = new Uint8Array(64).fill(1);
  const unit = (over: Record<number, number> = {}): number[] => {
    const u = [
      1234.567, -3.25, 9876.543, 2.345678, 1.5, 2.25, 3.125, 0.73, 0.1, 0.5, 0.9, 17, 1, 0.25, 0,
      1 | 8 | 32 | (3 << 6), -2.987654, 0.42, 3, 0.618, -0.31, 0.472,
    ];
    for (const [i, v] of Object.entries(over)) u[Number(i)] = v;
    return u;
  };
  const byte = (word: number, index: number): number => (word >>> (index * 8)) & 0xff;

  test('a unit takes 48 bytes and keeps its transform exactly and the rest to 8 or 12 bits', () => {
    expect(PACKED_UNIT_BYTES).toBe(48);
    const src = new Float32Array([...unit({ 0: 5 }), ...unit()]);
    const packer = new UnitPacker();
    packer.pack(src, 2, RENDER_UNIT_STRIDE_FLOATS, allMeshes);
    const f = packer.f32.subarray(PACKED_UNIT_WORDS);
    const u = packer.u32.subarray(PACKED_UNIT_WORDS);
    expect(Array.from(f.subarray(0, 8))).toEqual([0, 1, 2, 3, 4, 5, 6, 16].map((i) => src[RENDER_UNIT_STRIDE_FLOATS + i]!));
    const channels: Array<[number, number, number]> = [
      [8, 0, 8], [8, 1, 9], [8, 2, 10], [8, 3, 7], [9, 0, 12], [9, 1, 13], [9, 2, 14], [9, 3, 17],
    ];
    for (const [word, index, column] of channels) {
      expect(Math.abs(byte(u[word]!, index) / 255 - src[RENDER_UNIT_STRIDE_FLOATS + column]!)).toBeLessThanOrEqual(0.5 / 255 + 1e-6);
    }
    expect(u[10]! & 0xffff).toBe(17);
    expect(byte(u[10]!, 2)).toBe(1 | 8 | 32 | (3 << 6));
    expect(byte(u[10]!, 3)).toBe(3);
    expect(Math.abs(byte(u[11]!, 0) / 255 - 0.618)).toBeLessThan(0.5 / 255 + 1e-6);
    // Read back the way `load_unit` does
    expect([(u[11]! << 12) >> 20, (u[11]! | 0) >> 20]).toEqual([Math.round(-0.31 * 2047), Math.round(0.472 * 2047)]);
    expect(packer.meshCounts[17]).toBe(2);
  });

  test('every flag byte survives, out-of-range values clamp, and unknown meshes become mesh 0', () => {
    const packer = new UnitPacker();
    for (let flags = 0; flags < 256; flags++) {
      packer.pack(new Float32Array(unit({ 15: flags })), 1, RENDER_UNIT_STRIDE_FLOATS, allMeshes);
      expect(byte(packer.u32[10]!, 2)).toBe(flags);
    }
    packer.pack(new Float32Array(unit({ 7: 1.7, 8: -2, 17: 4, 18: 999, 19: -1, 20: 0, 21: 7 })), 1, RENDER_UNIT_STRIDE_FLOATS, allMeshes);
    expect([byte(packer.u32[8]!, 3), byte(packer.u32[8]!, 0), byte(packer.u32[9]!, 3), byte(packer.u32[10]!, 3), packer.u32[11]])
      .toEqual([255, 0, 255, 255, 0x7ff0_0000]);
    const hasMesh = new Uint8Array(64);
    hasMesh[0] = hasMesh[2] = 1;
    packer.pack(new Float32Array([2, 5, -1, 64, 9999].flatMap((code) => unit({ 11: code }))), 5, RENDER_UNIT_STRIDE_FLOATS, hasMesh);
    expect([packer.meshCounts[0], packer.meshCounts[2]]).toEqual([4, 1]);
  });

  test('16-float units aim their turret along the hull, and storage is reused until it is outgrown', () => {
    const packer = new UnitPacker();
    packer.pack(new Float32Array(unit().slice(0, 16)), 1, 16, allMeshes);
    expect(packer.f32[7]).toBe(packer.f32[3]!);
    expect([byte(packer.u32[9]!, 3), byte(packer.u32[10]!, 3), packer.u32[11]]).toEqual([0, 0, 0]);
    const { buffer } = packer.f32;
    packer.pack(new Float32Array(256 * RENDER_UNIT_STRIDE_FLOATS), 256, RENDER_UNIT_STRIDE_FLOATS, allMeshes);
    expect(packer.f32.buffer).toBe(buffer);
    packer.pack(new Float32Array(257 * RENDER_UNIT_STRIDE_FLOATS), 257, RENDER_UNIT_STRIDE_FLOATS, allMeshes);
    expect(packer.f32.buffer).not.toBe(buffer);
    expect(packer.f32.length).toBe(514 * PACKED_UNIT_WORDS);
  });

  test('bucket slices never overlap, and each material of a LOD gets its own draw', () => {
    const submeshes = [{ firstIndex: 0, indexCount: 6000 }, { firstIndex: 6000, indexCount: 3000 }, { firstIndex: 9000, indexCount: 9 }];
    const meshes = new Map<number, PlannedMesh>([
      [0, { lods: [{ indexCount: 300 }, { indexCount: 120 }, { indexCount: 36 }] }],
      [20, { lods: [{ indexCount: 9009, submeshes }, { indexCount: 900, submeshes: submeshes.slice(0, 2) }, { indexCount: 90 }], hasAuthoredLod2: true }],
      [21, { lods: [{ indexCount: 3 }, { indexCount: 3 }, { indexCount: 3 }] }],
    ]);
    const counts = new Uint32Array(64);
    counts[0] = 7;
    counts[20] = 11;
    const plan = new UnitDrawPlan();
    plan.build(counts, meshes);

    const { camera, near, far } = plan.buckets;
    expect(camera.map((b) => [b.meshCode, b.tier, b.drawCount])).toEqual([[0, 0, 1], [0, 1, 1], [0, 2, 1], [20, 0, 3], [20, 1, 2], [20, 2, 1]]);
    expect(near.map((b) => [b.meshCode, b.tier])).toEqual([[0, 0], [0, 1], [0, 2], [20, 1], [20, 2]]);
    expect(far.map((b) => [b.meshCode, b.tier])).toEqual([[0, 1], [0, 2], [20, 2]]);

    let slots = 0;
    for (const b of [...camera, ...near, ...far].sort((a, c) => a.visibleBase - c.visibleBase)) {
      expect(b.visibleBase).toBe(slots);
      slots += counts[b.meshCode]!;
    }
    expect(plan.visibleSlots).toBe(slots);
    expect(plan.drawCount).toBe([...camera, ...near, ...far].reduce((n, b) => n + b.drawCount, 0));

    const draw = (i: number): number[] => Array.from(plan.args.subarray(i * INDIRECT_ARGS_WORDS, (i + 1) * INDIRECT_ARGS_WORDS));
    expect(submeshes.map((_, i) => draw(camera[3]!.firstDraw + i))).toEqual(submeshes.map((m) => [m.indexCount, 0, m.firstIndex, 0, 0]));
    expect(draw(near[3]!.firstDraw)).toEqual([900, 0, 0, 0, 0]);

    // cull_cs looks a unit up at mesh * 9 + view * 3 + tier: both near LODs of mesh 20 lead to one bucket
    const entry = (mesh: number, view: number, tier: number): number[] => {
      const at = (mesh * 9 + view * 3 + tier) * 4;
      return Array.from(plan.table.subarray(at, at + 3));
    };
    expect(entry(20, 0, 0)).toEqual([camera[3]!.visibleBase, camera[3]!.firstDraw, 3]);
    expect(entry(20, 1, 0)).toEqual([near[3]!.visibleBase, near[3]!.firstDraw, 1]);
    expect(entry(20, 1, 1)).toEqual(entry(20, 1, 0));
    expect(plan.tableWords).toBe(21 * 36);

    plan.build(new Uint32Array(64), meshes);
    expect([plan.drawCount, plan.visibleSlots, plan.tableWords, plan.buckets.camera.length]).toEqual([0, 0, 0, 0]);
  });

  test('the draw arguments grow past their first allocation', () => {
    const submeshes = Array.from({ length: 100 }, (_, i) => ({ firstIndex: i * 3, indexCount: 3 }));
    const counts = new Uint32Array(64);
    counts[1] = 1;
    const plan = new UnitDrawPlan();
    plan.build(counts, new Map([[1, { lods: [{ indexCount: 300, submeshes }, { indexCount: 3 }, { indexCount: 3 }] }]]));
    expect(plan.drawCount).toBeGreaterThan(100);
    expect(plan.args[99 * INDIRECT_ARGS_WORDS + 2]).toBe(297);
  });
});

describe('sub-tick unit interpolation', () => {
  const TICK_MS = 1000 / 30;
  const meshes = new Uint8Array(64).fill(1);
  interface TestUnit { tag: number; x?: number; y?: number; z?: number; yaw?: number; turret?: number; mesh?: number }
  const packed = (...list: TestUnit[]): Float32Array => {
    const out = new Float32Array(list.length * RENDER_UNIT_STRIDE_FLOATS);
    list.forEach((u, i) => {
      const s = i * RENDER_UNIT_STRIDE_FLOATS;
      out.set([u.x ?? 0, u.y ?? 0, u.z ?? 0, u.yaw ?? 0, 1, 1, 1, 1], s);
      out[s + 11] = u.mesh ?? 2;
      out[s + 15] = ((u.tag << 8) | 0xe3) >>> 0;
      out[s + 16] = u.turret ?? 0;
    });
    return out;
  };
  /** `[x, y, z, yaw, turretYaw]` of every unit as drawn `ms` after the latest tick. */
  const drawn = (interp: UnitInterpolator, units: Float32Array, nowMs: number): number[][] => {
    const packer = new UnitPacker();
    const count = units.length / RENDER_UNIT_STRIDE_FLOATS;
    packer.pack(units, count, RENDER_UNIT_STRIDE_FLOATS, meshes, interp.packView(interp.alpha(nowMs, false)));
    return Array.from({ length: count }, (_, i) => [0, 1, 2, 3, 7].map((k) => packer.f32[i * PACKED_UNIT_WORDS + k]!));
  };
  /** An interpolator that has seen `a` at 0 ms and `b` one tick later, and the units of `b`. */
  const twoTicks = (a: Float32Array, b: Float32Array): UnitInterpolator => {
    const interp = new UnitInterpolator();
    interp.ingest(a, a.length / RENDER_UNIT_STRIDE_FLOATS, RENDER_UNIT_STRIDE_FLOATS, 10, 0, TICK_MS);
    interp.ingest(b, b.length / RENDER_UNIT_STRIDE_FLOATS, RENDER_UNIT_STRIDE_FLOATS, 11, TICK_MS, TICK_MS);
    return interp;
  };
  const expectClose = (got: number[], want: number[]): void => {
    got.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 4));
  };

  test('units glide in a straight line from one tick to the next, flags untouched', () => {
    const a = packed({ tag: 65535, x: 10, y: 1, z: -4, yaw: 0.2, turret: 1 });
    const b = packed({ tag: 65535, x: 12, y: 2, z: -8, yaw: 0.6, turret: 0.5 });
    const interp = twoTicks(a, b);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const now = TICK_MS * (1 + t);
      expect(interp.alpha(now, false)).toBeCloseTo(t, 6);
      expectClose(drawn(interp, b, now)[0]!, [10 + 2 * t, 1 + t, -4 - 4 * t, 0.2 + 0.4 * t, 1 - 0.5 * t]);
      const pose = interp.sampleUnit(b, 0, interp.packView(interp.alpha(now, false)));
      expectClose([pose[0]!, pose[3]!, pose[7]!], [10 + 2 * t, 0.2 + 0.4 * t, 1 - 0.5 * t]);
    }
    expect(interp.packView(1)).toBeNull();
    expect(interp.alpha(TICK_MS * 9, false)).toBe(1);
    expect(interp.alpha(TICK_MS * 1.5, true)).toBe(1);

    const packer = new UnitPacker();
    packer.pack(b, 1, RENDER_UNIT_STRIDE_FLOATS, meshes, interp.packView(0.5));
    expect((packer.u32[10]! >>> 16) & 0xff).toBe(0xe3);
    expect(unitSlotTag(b[15]!)).toBe(65535);
  });

  test('hulls and turrets take the short way across +-pi, in both directions', () => {
    const a = packed({ tag: 1, yaw: 3.1, turret: -3.1 });
    const b = packed({ tag: 1, yaw: -3.1, turret: 3.1 });
    const interp = twoTicks(a, b);
    const gap = 2 * Math.PI - 6.2;
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const [, , , yaw, turret] = drawn(interp, b, TICK_MS * (1 + t))[0]!;
      expect(yaw).toBeCloseTo(3.1 + gap * t, 4);
      expect(turret).toBeCloseTo(-3.1 - gap * t, 4);
    }
    // Several turns apart is still the same small step.
    expect(lerpAngle(0.1, 0.3 + 6 * Math.PI, 0.5)).toBeCloseTo(0.2, 6);
  });

  test('survivors keep gliding when a unit before them dies and the rows move up', () => {
    const a = packed({ tag: 1, x: 0 }, { tag: 2, x: 5 }, { tag: 3, x: 9 });
    const b = packed({ tag: 2, x: 6 }, { tag: 3, x: 8 });
    const at = drawn(twoTicks(a, b), b, TICK_MS * 1.5);
    expect(at.map((u) => u[0])).toEqual([5.5, 8.5]);
  });

  test('new units, teleports and reused slots appear in place', () => {
    const a = packed({ tag: 1, x: 0 }, { tag: 2, x: 0, mesh: 2 }, { tag: 4, x: 0 }, { tag: 5, x: 3 });
    const b = packed({ tag: 1, x: 18.5, yaw: 1 }, { tag: 2, x: 1, mesh: 3 }, { tag: 3, x: 7 }, { tag: 4, x: 17 });
    const interp = twoTicks(a, b);
    expect(drawn(interp, b, TICK_MS * 1.5).map((u) => u[0])).toEqual([18.5, 1, 7, 8.5]);
    // A unit missing for one tick (fog of war) does not glide in from where it was last seen.
    const c = packed({ tag: 5, x: 4 });
    interp.ingest(c, 1, RENDER_UNIT_STRIDE_FLOATS, 12, TICK_MS * 2, TICK_MS);
    expect(drawn(interp, c, TICK_MS * 2)[0]![0]).toBe(4);
  });

  test('a frame of the same tick changes nothing', () => {
    const a = packed({ tag: 1, x: 0 });
    const b = packed({ tag: 1, x: 2 });
    const interp = twoTicks(a, b);
    interp.ingest(b, 1, RENDER_UNIT_STRIDE_FLOATS, 11, TICK_MS * 1.5, TICK_MS);
    expect(drawn(interp, b, TICK_MS * 1.5)[0]![0]).toBeCloseTo(1, 5);
  });

  test('going back in time, jumping far ahead and reset() show the new tick at once', () => {
    const a = packed({ tag: 1, x: 0 });
    const b = packed({ tag: 1, x: 2 });
    const c = packed({ tag: 1, x: 4 });
    const jump = (tick: number, reset = false): UnitInterpolator => {
      const interp = twoTicks(a, b);
      if (reset) interp.reset();
      interp.ingest(c, 1, RENDER_UNIT_STRIDE_FLOATS, tick, TICK_MS * 2, TICK_MS);
      return interp;
    };
    for (const interp of [jump(3), jump(18), jump(12, true)]) {
      expect(interp.alpha(TICK_MS * 2, false)).toBe(1);
      expect(drawn(interp, c, TICK_MS * 2)[0]![0]).toBe(4);
      // and the tick after that glides again
      interp.ingest(b, 1, RENDER_UNIT_STRIDE_FLOATS, 1000, TICK_MS * 3, TICK_MS);
      interp.ingest(c, 1, RENDER_UNIT_STRIDE_FLOATS, 1001, TICK_MS * 4, TICK_MS);
      expect(drawn(interp, c, TICK_MS * 4.5)[0]![0]).toBeCloseTo(3, 4);
    }
    expect(drawn(jump(17), c, TICK_MS * 2)[0]![0]).toBe(2);
  });

  test('units without a slot tag, from older builds, pass through untouched', () => {
    const a = packed({ tag: 0, x: 0 }, { tag: 0, x: 1 });
    const b = packed({ tag: 0, x: 2, yaw: 1, turret: 2 }, { tag: 0, x: 3 });
    const at = drawn(twoTicks(a, b), b, TICK_MS * 1.5);
    expect(at).toEqual([[2, 0, 0, 1, 2], [3, 0, 0, 0, 0]]);
  });

  test('the glide adapts to slow ticks and follows the game speed', () => {
    const units = packed({ tag: 1 });
    const run = (arrivalMs: number, expectedMs: number, ticksPerPacket = 1): number => {
      const interp = new UnitInterpolator();
      for (let i = 0; i < 40; i++) interp.ingest(units, 1, RENDER_UNIT_STRIDE_FLOATS, i * ticksPerPacket, i * arrivalMs, expectedMs);
      return interp.intervalMs;
    };
    expect(run(TICK_MS, TICK_MS)).toBeCloseTo(TICK_MS, 6);
    expect(run(60, TICK_MS)).toBeCloseTo(60, 1);
    expect(run(TICK_MS * 2, TICK_MS * 2)).toBeCloseTo(TICK_MS * 2, 6);
    expect(run(TICK_MS / 2, TICK_MS / 2)).toBeCloseTo(TICK_MS / 2, 6);
    expect(run(TICK_MS * 3, TICK_MS, 3)).toBeCloseTo(TICK_MS * 3, 6);
    expect(run(5000, TICK_MS)).toBeCloseTo(250, 1);
    expect(run(1, TICK_MS)).toBeCloseTo(TICK_MS * 0.92, 1);

    // One slow tick widens the jitter buffer faster (0.40) than it tightens on recovery (0.12).
    const interp = new UnitInterpolator();
    interp.ingest(units, 1, RENDER_UNIT_STRIDE_FLOATS, 0, 0, TICK_MS);
    interp.ingest(units, 1, RENDER_UNIT_STRIDE_FLOATS, 1, 60, TICK_MS);
    expect(interp.intervalMs).toBeCloseTo(TICK_MS * 0.6 + 60 * 0.4, 4);
  });

  test('bakes the current visual pose on early tick arrival (C0 continuity, zero snap)', () => {
    const a = packed({ tag: 1, x: 0 });
    const b = packed({ tag: 1, x: 10 });
    const c = packed({ tag: 1, x: 20 });
    const interp = twoTicks(a, b);
    // Tick 12 arrives halfway through the glide from 0 -> 10 (drawn pose is at x=5).
    const arriveEarly = TICK_MS * 1.5;
    const beforeIngest = drawn(interp, b, arriveEarly)[0]![0]!;
    interp.ingest(c, 1, RENDER_UNIT_STRIDE_FLOATS, 12, arriveEarly, TICK_MS);
    const rightAfterIngest = drawn(interp, c, arriveEarly)[0]![0]!;
    expect(beforeIngest).toBeCloseTo(5, 4);
    expect(rightAfterIngest).toBeCloseTo(5, 4);
  });

  test('sub-tick VFX advection slides tracers smoothly even with zero ground decals', () => {
    const ps = new VisualParticleSystem();
    const vfx = new Float32Array(12);
    // VFX_TRACER (kind=0) pointing +X from x=10 to x=15.5, 3 m further than a tick ago
    vfx.set([10, 1, 0, 15.5, 1, 0, 0.2, 0.6, 1.0, 0.96, 0.22, 3 / VFX_TRAVEL_UNIT]);
    const atHalf = ps.mergeWithSimVfx(vfx, 1, 0.5);
    expect(atHalf.count).toBe(1);
    expect(atHalf.data[3]!).toBeLessThan(15.5);
    expect(atHalf.data[3]!).toBeCloseTo(15.5 - 3 * 0.5, 4);
    expect(atHalf.data[0]!).toBeCloseTo(10 - 3 * 0.5, 4);
    expect(atHalf.data[11]).toBe(VFX_TRACER);
    const atEnd = ps.mergeWithSimVfx(vfx, 1, 1.0);
    expect(atEnd.data[3]!).toBeCloseTo(15.5, 4);
    // One that stands still, such as the trail of an event, stays where it is
    vfx[11] = VFX_DROP_TRAIL;
    expect(ps.mergeWithSimVfx(vfx, 1, 0.1).data[3]).toBe(15.5);
  });

  test('10,000 units ingest and pack without new buffers, and quickly', () => {
    const count = 10_000;
    const ticks = [0, 1].map((t) =>
      packed(...Array.from({ length: count }, (_, i) => ({ tag: i + 1, x: i + t, yaw: 3.1 - t * 6.2, turret: t }))));
    const interp = new UnitInterpolator();
    const packer = new UnitPacker();
    const banks = new Set<unknown>();
    const views = new Set<unknown>();
    const buffers = new Set<unknown>();
    const packMs: number[] = [];
    for (let tick = 0; tick < 200; tick++) {
      const units = ticks[tick % 2]!;
      interp.ingest(units, count, RENDER_UNIT_STRIDE_FLOATS, tick, tick * TICK_MS, TICK_MS);
      const view = interp.packView(0.5);
      const start = performance.now();
      packer.pack(units, count, RENDER_UNIT_STRIDE_FLOATS, meshes, view);
      packMs.push(performance.now() - start);
      buffers.add(packer.f32.buffer);
      if (!view) continue;
      views.add(view);
      for (const array of Object.values(view.prev)) banks.add(array.buffer);
    }
    expect(packer.f32[PACKED_UNIT_WORDS * 7]).toBe(7.5);
    expect([views.size, buffers.size, banks.size]).toEqual([1, 1, 18]);
    packMs.sort((a, b) => a - b);
    expect(packMs[100]!).toBeLessThan(5); // well under 1 ms on a desktop; slack for shared CI
  });
});

describe('live lag-spike telemetry and RuntimeProfiler', () => {
  test('decodes Blood tick-profile counters and defaults cleanly on short buffers', () => {
    expect(decodeTickProfile(new Uint32Array([2, 8, 3, 1, 140, 12, 950, 1200]))).toEqual({
      flowRebuilds: 2,
      flowStale: 8,
      craters: 3,
      navBumps: 1,
      shotsInFlight: 140,
      kills: 12,
      liveUnits: 950,
      unitCapacity: 1200,
    });
    expect(decodeTickProfile(new Uint32Array(3))).toEqual(EMPTY_TICK_PROFILE);
  });

  test('attributes lag spikes to flow rebuilds, crater terrain sync, readback, combat, and GPU', () => {
    expect(
      attributeLagCause({
        kind: 'sim',
        totalMs: 24,
        stepMs: 22,
        readbackMs: 1,
        terrainMs: 1,
        renderMs: 1,
        gpuMs: 3,
        units: 1500,
        flowRebuilds: 2,
        flowStale: 10,
        craters: 1,
        navBumps: 1,
        shots: 40,
      }),
    ).toBe('2 flow rebuilds (nav, 10 stale)');

    expect(
      attributeLagCause({
        kind: 'sim',
        totalMs: 20,
        stepMs: 4,
        readbackMs: 2,
        terrainMs: 14,
        renderMs: 1,
        gpuMs: 3,
        units: 1000,
        flowRebuilds: 0,
        flowStale: 0,
        craters: 2,
        navBumps: 0,
        shots: 40,
      }),
    ).toBe('crater terrain (2)');

    expect(
      attributeLagCause({
        kind: 'gpu',
        totalMs: 28,
        stepMs: 1,
        readbackMs: 0.2,
        terrainMs: 0,
        renderMs: 2,
        gpuMs: 28,
        units: 4000,
        flowRebuilds: 0,
        flowStale: 0,
        craters: 0,
        navBumps: 0,
        shots: 0,
      }),
    ).toBe('GPU frame (28.0ms)');
  });

  test('tracks delivered Sim Hz, P95/max, recent spikes, and JSON trace export', () => {
    const prof = new RuntimeProfiler();
    for (let i = 0; i < 30; i++) {
      const isSpike = i === 25;
      prof.recordSimPacket({
        nowMs: i * 33.333,
        tick: i + 1,
        steps: 1,
        stepMs: isSpike ? 22.5 : 1.5,
        readbackMs: 0.2,
        terrainMs: isSpike ? 0.8 : 0,
        terrainApplyMs: 0,
        units: 1200,
        chunksUpdated: isSpike ? 2 : 0,
        profile: {
          ...EMPTY_TICK_PROFILE,
          flowRebuilds: isSpike ? 2 : 0,
          flowStale: isSpike ? 6 : 0,
          craters: isSpike ? 1 : 0,
          navBumps: isSpike ? 1 : 0,
          liveUnits: 1200,
        },
      });
    }
    prof.recordRenderFrame({ nowMs: 966, tick: 30, packMs: 0.18, renderMs: 0.9, gpuMs: 2.8, units: 1200 });

    const snap = prof.snapshot(1000, 30);
    expect(snap.actualSimHz).toBeGreaterThan(28);
    expect(snap.actualSimHz).toBeLessThan(33);
    expect(snap.simMaxMs).toBeCloseTo(22.5, 2);
    expect(snap.spikesLast5s).toBe(1);
    expect(snap.recentSpikes[0]?.tick).toBe(26);
    expect(snap.recentSpikes[0]?.cause).toBe('2 flow rebuilds (nav, 6 stale)');

    const trace = JSON.parse(prof.exportTrace(1000, 30, { simThread: 'worker' })) as {
      schema: string;
      summary: { spikesLast5s: number; actualSimHz: number };
      recentSpikes: Array<{ tick: number; cause: string }>;
      timeline: unknown[];
    };
    expect(trace.schema).toBe('bloodfront.trace.v1');
    expect(trace.summary.spikesLast5s).toBe(1);
    expect(trace.recentSpikes.length).toBe(1);
    expect(trace.timeline.length).toBe(30);

    prof.reset();
    expect(prof.snapshot(1000, 30).spikesLast5s).toBe(0);
  });
});

describe('Wave 2: biome themes, alpha-blended smoke & static 3D props', () => {
  test('resolves built-in biome themes, merges custom overrides, and packs 16 vec4 theme uniforms', () => {
    expect(SHADER_ABI_VERSION).toBe(18);
    expect(isBiomeThemeName('temperate')).toBe(true);
    expect(isBiomeThemeName('arid')).toBe(true);
    expect(isBiomeThemeName('arctic')).toBe(true);
    expect(isBiomeThemeName('ash')).toBe(true);
    expect(isBiomeThemeName('unknown')).toBe(false);

    const arid = resolveBiomeTheme('arid');
    expect(arid.defaultGridMode).toBe(2);
    expect(arid.waterEnabled).toBe(false);
    expect(arid.boulderLichenStrength).toBe(0);
    expect(arid.foliageEnabled).toBe(false);

    const custom = resolveBiomeTheme({
      name: 'arid',
      fogColor: [0.3, 0.15, 0.08],
      boulderLichenStrength: 0.25,
    });
    expect(custom.fogColor).toEqual([0.3, 0.15, 0.08]);
    expect(custom.terrainGrass).toEqual(BIOME_THEMES.arid.terrainGrass);
    expect(custom.boulderLichenStrength).toBe(0.25);

    const uniforms = new Float32Array(THEME_UNIFORM_OFFSET + THEME_UNIFORM_FLOATS);
    writeThemeUniforms(custom, uniforms, THEME_UNIFORM_OFFSET);
    expect(uniforms[THEME_UNIFORM_OFFSET]).toBeCloseTo(0.3, 5);
    expect(uniforms[THEME_UNIFORM_OFFSET + 1]).toBeCloseTo(0.15, 5);
    expect(uniforms[THEME_UNIFORM_OFFSET + 2]).toBeCloseTo(0.08, 5);
    // boulderDark.w carries boulderLichenStrength
    expect(uniforms[THEME_UNIFORM_OFFSET + 48 + 3]).toBeCloseTo(0.25, 5);
    // The water's deep and shallow colours use the terrain's fourth values
    const water = (theme: typeof custom) => {
      writeThemeUniforms(theme, uniforms, THEME_UNIFORM_OFFSET);
      return [24, 28, 32, 36, 40, 44].map((at) => Number(uniforms[THEME_UNIFORM_OFFSET + at + 3]!.toFixed(4)));
    };
    expect(water(custom)).toEqual([0.006, 0.024, 0.062, 0.03, 0.165, 0.175]);
    expect(water({ ...custom, waterDeep: [0.1, 0.2, 0.3], waterShallow: [0.4, 0.5, 0.6] })).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    // foliageSecondary.rgb is the final vec4
    expect(uniforms[THEME_UNIFORM_OFFSET + 60]).toBeCloseTo(BIOME_THEMES.arid.foliageSecondary[0], 5);
  });

  test('emits alpha-blended VFX_SMOKE particles in spawnSmokePuff and spawnExplosionBurst', () => {
    expect(VFX_SMOKE).toBe(8);
    const sys = new VisualParticleSystem();
    sys.spawnSmokePuff(10, 2, 15, 0.5, 2.5, -0.3, 0.18, 0.17, 0.16, 1.2, 4.2, 1.8);
    const frame1 = sys.takeGpuFrame();
    expect(frame1.spawnCount).toBe(1);
    expect(frame1.data[13]).toBe(VFX_SMOKE);

    sys.spawnExplosionBurst(0, 1, 0, 1.2, false, 0);
    const frame2 = sys.takeGpuFrame();
    let smokeFound = 0;
    for (let s = 0; s < frame2.slotCount; s++) {
      if (frame2.data[s * 16 + 13] === VFX_SMOKE) smokeFound++;
    }
    expect(smokeFound).toBeGreaterThanOrEqual(5);
  });

  test('partitions obstacles by variant slot while preserving yaw and fast-pathing default variant 0', () => {
    const uniformBoxes = new Float32Array([
      1, 2, 3, 4, 5, 6, 0.5, 0,
      7, 8, 9, 2, 3, 4, 1.2, 0,
    ]);
    const fast = partitionObstaclesByVariant(uniformBoxes);
    expect(fast.batches).toEqual([{ variant: 0, firstInstance: 0, count: 2 }]);
    expect(fast.data[6]).toBeCloseTo(0.5, 5);
    expect(fast.data[14]).toBeCloseTo(1.2, 5);

    const mixedBoxes = new Float32Array([
      10, 1, 20, 4, 4, 4, 0.25, 2,
      30, 1, 40, 6, 3, 6, 0.75, 0,
      50, 1, 60, 5, 5, 5, 1.5, 2,
    ]);
    const mixed = partitionObstaclesByVariant(mixedBoxes);
    expect(mixed.batches).toEqual([
      { variant: 2, firstInstance: 0, count: 2 },
      { variant: 0, firstInstance: 2, count: 1 },
    ]);
    // Both variant-2 instances packed contiguously first with exact yaws preserved
    expect(mixed.data[0]).toBe(10);
    expect(mixed.data[6]).toBeCloseTo(0.25, 5);
    expect(mixed.data[8]).toBe(50);
    expect(mixed.data[14]).toBeCloseTo(1.5, 5);
    // Variant-0 instance packed third
    expect(mixed.data[16]).toBe(30);
    expect(mixed.data[22]).toBeCloseTo(0.75, 5);
  });

  test('packs static 3D world props by meshId and converts HudSnapshot structures via mesh map', () => {
    const packed = packStaticPropInstances([
      { meshId: 10, x: 1, y: 2, z: 3, yaw: 0.4, sx: 2, sy: 3, sz: 4, primary: [0.2, 0.4, 0.8], hpFrac: 0.75 },
      { meshId: 20, x: 5, y: 6, z: 7 },
      { meshId: 10, x: 8, y: 9, z: 10, emissiveBoost: 1.5 },
    ]);
    expect(packed.batches).toEqual([
      { meshId: 10, firstInstance: 0, count: 2 },
      { meshId: 20, firstInstance: 2, count: 1 },
    ]);
    expect(packed.data.length).toBe(3 * STATIC_PROP_INSTANCE_FLOATS);
    expect(packed.data[0]).toBe(1);
    expect(packed.data[3]).toBeCloseTo(0.4, 5);
    expect(packed.data[7]).toBeCloseTo(0.75, 5);
    expect(packed.data[STATIC_PROP_INSTANCE_FLOATS + 15]).toBeCloseTo(1.5, 5);
    expect(packed.data[2 * STATIC_PROP_INSTANCE_FLOATS]).toBe(5);

    const props = structuresToStaticProps(
      [
        {
          index: 0,
          def: 1,
          name: 'Barracks',
          faction: 0,
          nx: 0.5,
          nz: 0.25,
          health: 150,
          max_health: 300,
          build_remaining: 50,
          build_total: 100,
          queue_len: 1,
          train_remaining: 10,
        },
        {
          index: 1,
          def: 99,
          name: 'Unmapped',
          faction: 1,
          nx: 0.1,
          nz: 0.1,
          health: 100,
          max_health: 100,
          build_remaining: 0,
          build_total: 100,
          queue_len: 0,
          train_remaining: 0,
        },
      ],
      { 1: { meshId: 42, scale: [6, 4, 6], yaw: 1.57, yOffset: 0.2 } },
      -100,
      -100,
      200,
      200,
      () => 3.0,
    );
    expect(props.length).toBe(1);
    expect(props[0]!.meshId).toBe(42);
    expect(props[0]!.x).toBeCloseTo(0, 5);
    expect(props[0]!.z).toBeCloseTo(-50, 5);
    expect(props[0]!.y).toBeCloseTo(3.2, 5);
    expect(props[0]!.sy).toBeCloseTo(2.0, 5); // 50% built -> 0.5 * 4
    expect(props[0]!.hpFrac).toBeCloseTo(0.5, 5);
  });
});

describe('Wave 3: fading corpses, burning wrecks & web SDK barrel', () => {
  test('WreckManager spawns infantry corpses and burning vehicle wrecks that emit dark smoke and sink cleanly', () => {
    const wrecks = new WreckManager(MAX_WRECKS);
    const particles = new VisualParticleSystem();
    const makeUnits = (entries: Array<{ tag: number; mesh: number; onFoot: boolean; x: number; y: number; z: number }>) => {
      const buf = new Float32Array(entries.length * RENDER_UNIT_STRIDE_FLOATS);
      entries.forEach((u, idx) => {
        const o = idx * RENDER_UNIT_STRIDE_FLOATS;
        buf[o] = u.x;
        buf[o + 1] = u.y;
        buf[o + 2] = u.z;
        buf[o + 4] = 2.0;
        buf[o + 5] = 2.0;
        buf[o + 6] = 3.0;
        buf[o + 8] = 0.2;
        buf[o + 9] = 0.5;
        buf[o + 10] = 0.9;
        buf[o + 11] = u.mesh;
        buf[o + 15] = (u.onFoot ? 8 : 0) | ((u.tag & 0xffff) << 8);
      });
      return buf;
    };

    // Tick 10: 1 tank (tag 1) + 1 trooper (tag 2) alive
    wrecks.ingestUnits(10, makeUnits([
      { tag: 1, mesh: 0, onFoot: false, x: 5, y: 1, z: 6 },
      { tag: 2, mesh: 1, onFoot: true, x: -4, y: 1, z: 2 },
    ]), 2);
    expect(wrecks.count).toBe(0);

    // Tick 11: both die -> 1 burning vehicle wreck + 1 flattened corpse
    wrecks.ingestUnits(11, makeUnits([]), 0);
    expect(wrecks.count).toBe(2);
    const insts = wrecks.step(0.5, particles);
    expect(insts.length).toBe(2);
    const tankWreck = insts.find((w) => w.meshId === 0)!;
    const corpse = insts.find((w) => w.meshId === 1)!;
    expect(corpse.sy!).toBeLessThan(tankWreck.sy!);
    // Burning tank emitted at least one alpha-blended VFX_SMOKE puff
    const gpu = particles.takeGpuFrame();
    let smokeCount = 0;
    for (let s = 0; s < gpu.slotCount; s++) {
      if (gpu.data[s * 16 + 13] === VFX_SMOKE) smokeCount++;
    }
    expect(smokeCount).toBeGreaterThanOrEqual(1);

    // Non-contiguous tick jump (e.g. snapshot restore) never spawns phantom corpses
    wrecks.clear();
    wrecks.ingestUnits(10, makeUnits([{ tag: 3, mesh: 0, onFoot: false, x: 0, y: 0, z: 0 }]), 1);
    wrecks.ingestUnits(500, makeUnits([]), 0);
    expect(wrecks.count).toBe(0);

    // Wrecks expire and sink completely after 30 seconds
    wrecks.ingestUnits(501, makeUnits([{ tag: 4, mesh: 1, onFoot: true, x: 1, y: 1, z: 1 }]), 1);
    wrecks.ingestUnits(502, makeUnits([]), 0);
    expect(wrecks.count).toBe(1);
    for (let step = 0; step < 150; step++) wrecks.step(0.2);
    expect(wrecks.count).toBe(0);
    expect(wrecks.instances.length).toBe(0);
  });

  test('sdk.ts exports the canonical engine web-host boundary and ABI version', () => {
    expect(sdk.SHADER_ABI_VERSION).toBe(18);
    expect(typeof sdk.WebGpuRenderer).toBe('function');
    expect(typeof sdk.WreckManager).toBe('function');
    expect(typeof sdk.UnitInterpolator).toBe('function');
    expect(typeof sdk.VisualParticleSystem).toBe('function');
    expect(typeof sdk.SimClient).toBe('function');
    expect(sdk.VFX_SMOKE).toBe(8);
    expect(sdk.BIOME_THEMES.arid.name).toBe('arid');
  });

  test('UnitPacker.packTick packs aligned prev-poses for GPU interpolation and O(selected) ring indices', () => {
    expect(PACKED_PREV_BYTES).toBe(32);
    expect(CULL_FLAG_SKIP_FAR).toBe(1);

    const interp = new UnitInterpolator();
    const hasMesh = new Uint8Array(64);
    hasMesh[0] = 1;
    hasMesh[1] = 1;

    const makeRow = (x: number, z: number, yaw: number, turret: number, tag: number, flagsLow: number, lean = [0, 0]) => {
      const row = new Float32Array(RENDER_UNIT_STRIDE_FLOATS);
      row[0] = x;
      row[1] = 2;
      row[2] = z;
      row[3] = yaw;
      row[4] = 2;
      row[5] = 2;
      row[6] = 3;
      row[7] = 1;
      row[8] = 0.2;
      row[9] = 0.6;
      row[10] = 1.0;
      row[11] = 0;
      row[15] = flagsLow | (tag << 8);
      row[16] = turret;
      row.set(lean, 20);
      return row;
    };

    const t0 = new Float32Array(2 * RENDER_UNIT_STRIDE_FLOATS);
    t0.set(makeRow(10, 20, 0.2, 0.5, 7, 1, [0.3, -0.2]), 0); // selected
    t0.set(makeRow(50, 60, 1.0, 1.2, 8, 0), RENDER_UNIT_STRIDE_FLOATS);
    const v0 = interp.tickVersion;
    interp.ingest(t0, 2, RENDER_UNIT_STRIDE_FLOATS, 1, 1000, 33.33);
    expect(interp.tickVersion).toBe(v0 + 1);

    // Tick 2: unit 7 moves +2m, unit 8 moves +4m, unit 9 spawns brand new (hovered)
    const t1 = new Float32Array(3 * RENDER_UNIT_STRIDE_FLOATS);
    t1.set(makeRow(12, 20, 0.4, 0.8, 7, 1, [0.4, -0.1]), 0);
    t1.set(makeRow(54, 60, 1.1, 1.3, 8, 0), RENDER_UNIT_STRIDE_FLOATS);
    t1.set(makeRow(90, 90, 0.0, 0.0, 9, 2, [0.25, 0]), 2 * RENDER_UNIT_STRIDE_FLOATS);
    interp.ingest(t1, 3, RENDER_UNIT_STRIDE_FLOATS, 2, 1033.33, 33.33);
    expect(interp.tickVersion).toBe(v0 + 2);

    const view = interp.packView(0.5);
    expect(view).not.toBeNull();
    const packer = new UnitPacker();
    packer.packTick(t1, 3, RENDER_UNIT_STRIDE_FLOATS, hasMesh, view);

    // Current buffer holds exact latest tick poses (GPU applies alpha)
    expect(packer.f32[0]).toBeCloseTo(12, 5);
    expect(packer.f32[PACKED_UNIT_WORDS]).toBeCloseTo(54, 5);
    // Prev buffer holds aligned start-of-glide poses (and falls back to curr for newly spawned unit 9)
    expect(packer.prevF32[0]).toBeCloseTo(10, 5);
    expect(packer.prevF32[3]).toBeCloseTo(0.2, 5);
    expect(packer.prevF32[4]).toBeCloseTo(0.5, 5);
    expect(packer.prevF32[PACKED_PREV_WORDS]).toBeCloseTo(50, 5);
    expect(packer.prevF32[2 * PACKED_PREV_WORDS]).toBeCloseTo(90, 5);
    // Leans come along: the new one packed small, the old one as floats, and its own for the new unit
    expect((packer.u32[11]! | 0) >> 20).toBe(Math.round(-0.1 * 2047));
    expect([5, 6].map((k) => packer.prevF32[k]!.toFixed(4))).toEqual(['0.3000', '-0.2000']);
    expect(packer.prevF32[2 * PACKED_PREV_WORDS + 5]).toBeCloseTo(0.25, 5);
    // Only selected (0) and hovered (2) units are tracked in ringUnitIndices (O(selected))
    expect(packer.ringUnitIndices).toEqual([0, 2]);
  });
});
