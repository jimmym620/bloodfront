// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { CollapseManager, MAX_RUBBLE, type BridgeSpan, type BrokenStructure, type DebrisInstance } from './collapse';
import { createBridgeGeometry } from './deck_meshes';
import { breakMesh } from './fracture';
import { buildFortificationMesh, UNIT_VERTEX_FLOATS, type UnitMeshGeometry } from './meshes';
import { VFX_EXPLOSION, type VisualParticleSystem } from './particles';
import { Solids } from './solids';
import { VFX_STRIDE_FLOATS } from './wasm';

const MESH = buildFortificationMesh();

function surface({ vertices, indices }: UnitMeshGeometry, from = 0, count = indices.length): number {
  let sum = 0;
  for (let i = from; i < from + count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => vertices.subarray(indices[i + k]! * UNIT_VERTEX_FLOATS, indices[i + k]! * UNIT_VERTEX_FLOATS + 3));
    const [u, v] = [b!, c!].map((p) => [p[0]! - a![0]!, p[1]! - a![1]!, p[2]! - a![2]!]);
    sum += Math.hypot(u![1]! * v![2]! - u![2]! * v![1]!, u![2]! * v![0]! - u![0]! * v![2]!, u![0]! * v![1]! - u![1]! * v![0]!) / 2;
  }
  return sum;
}

describe('breaking a mesh', () => {
  test('the pieces make up the whole mesh, each with its inner side, and keep to their boxes', () => {
    const { geometry, pieces } = breakMesh(MESH, [8, 4, 8], 24);
    expect(pieces.length).toBe(24);
    expect(surface(geometry) / surface(MESH)).toBeCloseTo(2, 4);
    for (const { centre, size, draws } of pieces) {
      for (const { firstIndex, indexCount } of draws) {
        for (const v of geometry.indices.subarray(firstIndex, firstIndex + indexCount)) {
          for (let k = 0; k < 3; k++) expect(Math.abs(geometry.vertices[v * UNIT_VERTEX_FLOATS + k]! - centre[k]!)).toBeLessThan(size[k]! / 2 + 1e-5);
        }
      }
    }
    expect(pieces.reduce((n, p) => n + p.draws.reduce((m, d) => m + d.indexCount, 0), 0)).toBe(geometry.indices.length);
  });

  test('each material keeps its own share of the surface', () => {
    const half = Math.floor(MESH.indices.length / 6) * 3;
    const ranges = [{ firstIndex: 0, indexCount: half }, { firstIndex: half, indexCount: MESH.indices.length - half }];
    const { geometry, pieces } = breakMesh(MESH, [8, 4, 8], 12, ranges);
    ranges.forEach(({ firstIndex, indexCount }, range) => {
      const share = pieces.flatMap((p) => p.draws).filter((d) => d.range === range).reduce((s, d) => s + surface(geometry, d.firstIndex, d.indexCount), 0);
      expect(share / surface(MESH, firstIndex, indexCount)).toBeCloseTo(2, 4);
    });
  });

  test('something tiny or flat stays in few pieces', () => {
    expect(breakMesh(MESH, [0.5, 0.5, 0.5], 24).pieces.length).toBe(1);
    expect(breakMesh({ vertices: new Float32Array(0), indices: new Uint32Array(0) }, [1, 1, 1], 24).pieces.length).toBe(0);
  });
});

describe('collapsing buildings', () => {
  const box = new Float32Array([10, 2, -6, 8, 4, 8, 0.5, -1]);
  const wall = new Float32Array([0, 1, 0, 2, 2, 2, 0, 0]);
  const pieces = breakMesh(MESH, [8, 4, 8], 24).pieces;
  const breaker = {
    breakStructure: (b: ArrayLike<number>): BrokenStructure => ({
      source: -1, pieces, x: b[0]!, y: b[1]! - b[4]! / 2, z: b[2]!, yaw: b[6]!, scale: [b[3]!, b[4]!, b[5]!],
      primary: [1, 1, 1], accent: [1, 1, 1],
    }),
  };
  const explosion = (x: number, z: number): Float32Array => {
    const out = new Float32Array(VFX_STRIDE_FLOATS);
    out.set([x, 1, z, x, 2, z, 1, 1, 1, 1, 1.5, VFX_EXPLOSION]);
    return out;
  };
  const flat = () => 0;
  const both = new Float32Array([...wall, ...box]);

  test('one that fog hides, or that a blast next to it does not fell, leaves nothing', () => {
    const c = new CollapseManager(breaker);
    c.noteStructures(both);
    c.noteStructures(wall);
    for (let k = 0; k < 60; k++) c.step(1 / 60, explosion(13, -6), 1, flat);
    // By now it is forgotten: an explosion there later is somebody else's.
    expect(c.step(1 / 60, explosion(10, -6), 1, flat).length).toBe(0);
  });

  test('a destroyed one starts in one piece where it stood, falls, and is gone in the end', () => {
    const c = new CollapseManager(breaker);
    c.noteStructures(both);
    c.noteStructures(wall);
    const first = c.step(1e-4, explosion(10, -6), 1, flat).map((p: DebrisInstance) => ({ ...p }));
    expect(first.length).toBe(24);
    for (const p of first) {
      // Every piece is the whole mesh's own placing, so at first all lie on top of it.
      expect(Math.hypot(p.x - 10, p.y, p.z + 6)).toBeLessThan(0.02);
      expect(p.turn![1]).toBeCloseTo(Math.sin(0.25), 2);
    }
    const highest = (): number => Math.max(...c.step(1 / 60, new Float32Array(0), 0, flat).map((p) => {
      const [x, y, z] = pieces[p.piece]!.centre.map((v, k) => v * [p.sx!, p.sy!, p.sz!][k]!) as [number, number, number];
      const [a, b, d, w] = p.turn!;
      return p.y + y + 2 * (w * (d * x - a * z) + a * (b * x - a * y) - d * (d * y - b * z));
    }));
    const before = highest();
    for (let k = 0; k < 600; k++) highest();
    expect(before).toBeGreaterThan(3);
    expect(highest()).toBeLessThan(before * 0.75);
    for (let k = 0; k < 90; k++) c.step(0.25, new Float32Array(0), 0, flat);
    expect(c.count).toBe(0);
  });

  test('pieces come to lie on each other', () => {
    const c = new CollapseManager(breaker);
    const solids = new Solids();
    c.noteStructures(box);
    c.noteStructures(new Float32Array(0));
    c.step(1 / 60, explosion(10, -6), 1, flat, undefined, solids);
    let out = c.step(1 / 60, explosion(10, -6), 0, flat, undefined, solids);
    for (let k = 0; k < 800; k++) out = c.step(1 / 60, explosion(10, -6), 0, flat, undefined, solids);
    const lying = solids.near(10, -6, 20, []);
    expect(lying.length).toBe(out.length);
    // Near the middle of a box that lies there, hardly any other has its middle
    const buried = lying.filter((a) => lying.some((b) => a !== b && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < Math.min(a.hx, a.hy, a.hz, b.hx, b.hy, b.hz)));
    expect(buried.length).toBeLessThan(3);
  });

  test('clearing after the buildings of a new battle were noted keeps them, and pieces glow as the building did', () => {
    const c = new CollapseManager({ breakStructure: (b) => ({ ...breaker.breakStructure(b), emissiveBoost: 1.5 }) });
    c.noteStructures(box);
    c.clear();
    c.noteStructures(new Float32Array(0));
    const out = c.step(1 / 60, explosion(10, -6), 1, flat);
    expect(out.length).toBe(24);
    expect(out.every((p) => p.emissiveBoost === 1.5)).toBe(true);
  });

  test('a fallen obstacle breaks up the props that stand for it, and its box stays in the list', () => {
    const asked: number[] = [];
    const broke: number[] = [];
    const prop = { meshId: 7, x: 10, y: 0, z: -6 };
    const c = new CollapseManager({
      breakStructure: () => { throw new Error('its own box is not drawn'); },
      obstacleProps: (index) => { asked.push(index); return index === 0 ? [prop, { ...prop, meshId: 8 }] : []; },
      breakProp: (p) => { broke.push(p.meshId); return { ...breaker.breakStructure(new Float32Array([10, 2, -6, 8, 4, 8, 0, 0])), source: p.meshId }; },
    });
    const house = new Float32Array([10, 2, -6, 8, 4, 8, 0, 0]);
    c.noteStructures(house);
    c.noteStructures(new Float32Array([10, 2, -6, 0, 0, 0, 0, 0]));
    const out = c.step(1 / 60, explosion(10, -6), 1, flat);
    expect(new Set(out.map((p) => p.meshId))).toEqual(new Set([7, 8]));
    expect(asked).toContain(0);
    expect(broke).toContain(8);
  });

  test('nothing is in the way where an obstacle fell', () => {
    const solids = new Solids();
    solids.setBuildings(new Float32Array([10, 2, -6, 8, 4, 8, 0, 0]));
    expect(solids.near(10, -6, 1, []).length).toBe(1);
    solids.setBuildings(new Float32Array([10, 2, -6, 0, 0, 0, 0, 0]));
    expect(solids.near(10, -6, 1, []).length).toBe(0);
  });

  test('many at once keep to the limit', () => {
    const c = new CollapseManager(breaker);
    const town = Float32Array.from({ length: 60 * 8 }, (_, k) => (k % 8 === 0 ? k * 3 : box[k % 8]!));
    c.noteStructures(town);
    c.noteStructures(new Float32Array(0));
    const blasts = Float32Array.from({ length: 60 }, (_, k) => k).reduce<number[]>((all, k) => [...all, ...explosion(k * 24, -6)], []);
    c.step(1 / 60, new Float32Array(blasts), 60, flat);
    expect(c.count).toBe(MAX_RUBBLE);
    c.clear();
    expect(c.step(1 / 60, new Float32Array(0), 0, flat).length).toBe(0);
  });
});

describe('falling bridges', () => {
  // 40 m over a river 6 m deep, its roadway 5 m above the water
  const geometry = createBridgeGeometry({
    length: 40, width: 8, thickness: 0.6, startHeight: 0, endHeight: 0, clearance: 12,
    piers: { rows: 3, first: 0.55, spacing: 19.45, columns: 2, reach: 3.1, width: 0.9, depth: 0.6 },
  });
  const broken = breakMesh(geometry, [1, 1, 1], 28);
  const span: BridgeSpan = {
    level: 2, from: [-20, 5, 0], to: [20, 5, 0], width: 8, thickness: 0.6,
    prop: { meshId: 100, x: 0, y: 5, z: 0, yaw: Math.PI / 2 },
  };
  const breaker = {
    breakStructure: (): null => null,
    breakProp: (prop: BridgeSpan['prop']): BrokenStructure => ({
      source: prop.meshId, pieces: broken.pieces, x: prop.x, y: prop.y, z: prop.z, yaw: prop.yaw ?? 0,
      scale: [1, 1, 1], primary: [1, 1, 1], accent: [1, 1, 1],
    }),
  };
  const burst = (x: number, y: number, z: number): Float32Array => {
    const out = new Float32Array(VFX_STRIDE_FLOATS);
    out.set([x, y, z, x, y + 2, z, 1, 1, 1, 1, 4, VFX_EXPLOSION]);
    return out;
  };
  const riverbed = () => -6;
  const NONE = new Float32Array(0);

  /** Brings the bridge down, or only takes it off the map. */
  const fallen = (vfx: Float32Array, particles?: VisualParticleSystem): CollapseManager => {
    const c = new CollapseManager(breaker);
    c.noteBridges([span]);
    c.noteBridges([]);
    c.step(1e-4, vfx, vfx.length / VFX_STRIDE_FLOATS, riverbed, particles, undefined, 0);
    return c;
  };
  const at = (c: CollapseManager): DebrisInstance[] => c.step(0, NONE, 0, riverbed).map((p) => ({ ...p }));

  test('one taken off the map, or shelled beside, leaves nothing', () => {
    expect(fallen(NONE).count).toBe(0);
    expect(fallen(burst(0, 5, 6)).count).toBe(0);
  });

  test('one destroyed breaks where it was, drops into the water with a splash, and stumps stay', () => {
    const splashes: number[] = [];
    const particles = { emit: (_: unknown, _x: number, y: number) => splashes.push(y) } as unknown as VisualParticleSystem;
    const c = fallen(burst(15, 5, 0), particles);
    const first = at(c);
    expect(first.length).toBeGreaterThan(15);
    // Every piece still lies as part of the whole.
    for (const p of first) expect(Math.hypot(p.x, p.y - 5, p.z)).toBeLessThan(0.05);
    const dust = splashes.length;
    for (let k = 0; k < 240; k++) c.step(1 / 60, NONE, 0, riverbed, particles, undefined, 0);
    const down = at(c);
    const dropped = down.filter((p, k) => p.y < first[k]!.y - 3).length;
    expect(dropped).toBeGreaterThan(first.length / 2);
    // Stumps of the piers stand where they did.
    expect(down.filter((p, k) => p.x === first[k]!.x && p.y === first[k]!.y).length).toBeGreaterThan(0);
    expect(splashes.slice(dust).filter((y) => y === 0).length).toBeGreaterThan(5);
    for (let k = 0; k < 2400; k++) c.step(1 / 60, NONE, 0, riverbed, particles, undefined, 0);
    expect(c.count).toBe(0);
  });

  test('its wreckage is cleared away when it stands again', () => {
    const c = fallen(burst(0, 5, 0));
    expect(c.count).toBeGreaterThan(0);
    c.noteBridges([span]);
    c.step(1 / 60, NONE, 0, riverbed);
    expect(c.count).toBe(0);
  });
});
