// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { afterEach, describe, expect, test } from 'bun:test';
import { AssetManager } from './assets';
import { TacticalCamera } from './camera';
import { evaluateSkinnedVertices, parseGlbPbrAsset, sampleAnimationClip } from './gltf_pbr';
import { InputActionMap } from './input';
import { LockstepClient, type CommittedNetCommand } from './net';
import {
  MAX_DECALS,
  MAX_PARTICLES,
  VFX_DROP_TRAIL,
  VFX_KIND_DECAL,
  VFX_SKY_BEAM,
  VisualParticleSystem,
} from './particles';
import { VFX_STRIDE_FLOATS } from './wasm';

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
    expect(merged.count).toBe(1 + ps.getCounts().particles + ps.getCounts().decals);
    // First entry preserves sim VFX (kind 6), last entry is decal (kind 7)
    expect(merged.data[11]).toBe(VFX_SKY_BEAM);
    expect(merged.data[(merged.count - 1) * VFX_STRIDE_FLOATS + 11]).toBe(VFX_KIND_DECAL);

    // Decal ring buffer wraps cleanly at MAX_DECALS
    ps.clear();
    for (let i = 0; i < MAX_DECALS + 40; i++) {
      ps.spawnDecal(i, 0, 0, 1.5);
    }
    expect(ps.getCounts().decals).toBe(MAX_DECALS);

    // Particle pool caps cleanly at MAX_PARTICLES and ages out
    for (let i = 0; i < MAX_PARTICLES + 200; i++) {
      ps.spawnTracer(0, 1, 0, 10, 0, 0, 1, 1, 1, 0.1, 0.2);
    }
    expect(ps.getCounts().particles).toBe(MAX_PARTICLES);
    ps.reactToSimVfx(new Float32Array(0), 0, 0.5);
    expect(ps.getCounts().particles).toBe(0);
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
