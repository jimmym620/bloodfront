// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { looseBody, stepBody } from './bodies';
import { DECK_MESH_BASE, bridgeFooting, bridgeLevelAt, buildDeckScene, inTunnel, markTunnelUnits, pickBridge } from './decks';
import type { MapDeck } from './layers';
import { UNIT_VERTEX_FLOATS, buildUnitLodSet, type UnitMeshGeometry } from './meshes';
import { applyNetCommand, type CommandSim } from './net_commands';
import { ShapeList } from './shapes';
import { Solids } from './solids';

const deck = (from: MapDeck['from'], to: MapDeck['to'], more: Partial<MapDeck> = {}): MapDeck => ({
  from, to, width: 6, thickness: 0.6, headroom: 0, mesh: 0, standing: true, open: [true, true],
  piers: { rows: 2, first: 0.5, spacing: Math.hypot(to[0] - from[0], to[2] - from[2]) - 1, columns: 2, reach: 2, width: 0.65, depth: 0.55 }, ...more,
});
/** A ramp up to 5 m, and a level span on from it. */
const RAMP = deck([-20, 0, 0], [0, 5, 0], { open: [true, false] });
const SPAN = deck([0, 5, 0], [20, 5, 0], { open: [false, false] });
const TUNNEL = deck([0, 0, 50], [40, 0, 50], { headroom: 4 });
const MAP = [RAMP, SPAN, TUNNEL];

const bounds = ({ vertices }: UnitMeshGeometry): { min: number[]; max: number[] } => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let o = 0; o < vertices.length; o += UNIT_VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, vertices[o + k]!);
      max[k] = Math.max(max[k]!, vertices[o + k]!);
    }
  }
  return { min, max };
};

describe('bridges under the cursor', () => {
  test('a ray lands on the roadway, on its slope too, or passes beside it', () => {
    expect(pickBridge(MAP, [10, 50, 1], [0, -1, 0])).toEqual([10, 5, 1]);
    const onRamp = pickBridge(MAP, [-10, 50, 0], [0, -1, 0])!;
    expect(onRamp[1]).toBeCloseTo(2.5);
    expect(bridgeLevelAt(MAP, onRamp)).toBe(1);
    expect(bridgeLevelAt(MAP, [10, 5, 1])).toBe(2);
    expect(pickBridge(MAP, [10, 50, 3.5], [0, -1, 0])).toBeNull();
    expect(pickBridge(MAP, [10, 50, 1], [0, 1, 0])).toBeNull();
  });

  test('from the side it lands on the edge, and below the slab it misses', () => {
    const edge = pickBridge(MAP, [10, 4.7, 30], [0, 0, -1])!;
    expect(edge[2]).toBeCloseTo(3);
    expect(bridgeLevelAt(MAP, edge)).toBe(2);
    expect(pickBridge(MAP, [10, 4, 30], [0, 0, -1])).toBeNull();
  });

  test('the ground under a bridge is the ground, and neither a ruin nor a tunnel is picked', () => {
    expect(bridgeLevelAt(MAP, [10, 0, 0])).toBe(0);
    expect(pickBridge([{ ...SPAN, standing: false }], [10, 50, 1], [0, -1, 0])).toBeNull();
    expect(pickBridge(MAP, [20, 50, 50], [0, -1, 0])).toBeNull();
  });

  test('an order for a bridge keeps its level through the command stream', () => {
    const given: unknown[][] = [];
    const sim = {
      orderMove: (...args: unknown[]) => given.push(args),
      orderMoveUnitsFor: (...args: unknown[]) => given.push(args),
    } as unknown as CommandSim;
    applyNetCommand(sim, { kind: 'Move', x: 1, z: 2, level: 2 });
    applyNetCommand(sim, { kind: 'AttackMove', x: 1, z: 2, level: 3, entityIds: ['7'], player: 1 });
    expect(given).toEqual([[1, 2, false, undefined, 2], [1, [7n], 1, 2, true, undefined, 3]]);
  });
});

describe('what is drawn of them', () => {
  test('a bridge spans its ends, with piers down into the ground', () => {
    const scene = buildDeckScene([SPAN], () => -3);
    expect(scene.props).toHaveLength(1);
    const { min, max } = bounds(scene.meshes[0]!.geometry);
    expect(scene.props[0]).toMatchObject({ meshId: DECK_MESH_BASE, x: 10, y: 5, z: 0, yaw: Math.PI / 2 });
    expect([min[2], max[2]]).toEqual([-10, 10]);
    expect(5 + min[1]!).toBeLessThan(-3);
    expect(max[0]! - min[0]!).toBeCloseTo(6);
  });

  test('the wedge outside a bend is closed, and a straight joint needs none', () => {
    expect(buildDeckScene([RAMP, SPAN], () => 0).meshes).toHaveLength(2);
    const turned = deck([20, 5, 0], [20, 5, 20], { open: [false, false] });
    const scene = buildDeckScene([SPAN, turned], () => 0);
    expect(scene.meshes).toHaveLength(3);
    // The bend turns toward +Z, so the gap is on the far side: +X and -Z of the joint
    const { min, max } = bounds(scene.meshes.find((m) => bounds(m.geometry).max[2]! <= 0)!.geometry);
    expect([min[0], max[0], min[2], max[2]].map((v) => Math.round(v! * 1000) / 1000 + 0)).toEqual([0, 3, -3, 0]);
  });

  test('a tunnel has a portal at each end on the ground, facing out, and a roof where no earth covers it', () => {
    const covered = buildDeckScene([TUNNEL], (x) => (x > 0.5 && x < 39.5 ? 20 : 0));
    expect(covered.props.map((p) => p.yaw)).toEqual([-Math.PI / 2, Math.PI / 2]);
    expect(covered.props[0]!.x).toBeLessThan(0);
    expect(covered.props[1]!.x).toBeGreaterThan(40);
    const bare = buildDeckScene([TUNNEL], (x) => (x > 6 && x < 34 ? 20 : 0));
    const reach = (scene: typeof bare): number => -bounds(scene.meshes[0]!.geometry).min[2]!;
    expect(reach(bare) - reach(covered)).toBeCloseTo(6);
    expect(buildDeckScene([{ ...TUNNEL, open: [true, false] }], () => 0).props).toHaveLength(1);
  });

  test("the game's own mesh takes the place of the built-in one, tilted to the slope", () => {
    const scene = buildDeckScene([{ ...RAMP, mesh: 12 }], () => 0);
    expect(scene.meshes).toHaveLength(0);
    const [prop] = scene.props;
    expect(prop).toMatchObject({ meshId: 12, x: -10, y: 2.5, z: 0 });
    // Its end, 10 m along its own Z, comes out at the top of the ramp
    const [qx, , qz, qw] = prop!.turn!;
    const end = [Math.sin(prop!.yaw!), 0, Math.cos(prop!.yaw!)];
    const up = 2 * (qw * (qz * end[0]! - qx * end[2]!));
    expect(up).toBeCloseTo(5 / Math.hypot(20, 5));
  });

  test('a destroyed bridge is gone', () => {
    const scene = buildDeckScene([{ ...SPAN, standing: false }, { ...TUNNEL, standing: false }], () => 0);
    expect([scene.props.length, scene.slabs.length, scene.cleared.length]).toEqual([0, 0, 0]);
  });
});

test('feet on a ramp reach for the roadway, beside it for the ground', () => {
  const field = { heights: new Float32Array(41 * 21), gridWidth: 41, gridDepth: 21, cellSize: 1, originX: -20, originZ: -10, waterLevel: -Infinity, obstacles: new Float32Array(0) };
  const heights = bridgeFooting([RAMP, SPAN], field);
  const at = (x: number, z: number): number => heights[(z + 10) * 41 + x + 20]!;
  expect([at(-20, 0), at(-16, 2), at(-16, 4), at(10, 0), at(-16, 6)]).toEqual([0, 1, 1, 5, 0]);
  expect(field.heights.every((h) => h === 0)).toBe(true);
});

test('a wreck comes to rest on the bridge, and falls when the bridge does', () => {
  const solids = new Solids();
  solids.setSlabs(buildDeckScene([SPAN], () => 0).slabs);
  const body = looseBody(10, 7, 0, 1.5, 0.8, 2.5, [0, 0, 0, 1]);
  const settle = (): void => {
    for (let i = 0; i < 200; i++) stepBody(body, 1 / 30, () => 0, solids);
    solids.track(body);
  };
  settle();
  expect(body.y).toBeGreaterThan(5);
  solids.setSlabs([]);
  settle();
  expect(body.y).toBeLessThan(2);
});

test('units in a tunnel are marked on the line of sight to them, others are not', () => {
  expect(inTunnel(MAP, 20, 0, 50)).toBe(true);
  expect(inTunnel(MAP, 20, 9, 50)).toBe(false);
  const shapes = new ShapeList();
  const stride = 22;
  const units = new Float32Array(stride * 2);
  units.set([20, 0, 50, 0, 3, 2, 5, 1, 0.1, 0.2, 0.3]);
  units.set([20, 10, 50, 0, 3, 2, 5, 1, 1, 1, 1], stride);
  const view = {
    eye: [20, 110, 50],
    getRightAxis: () => [1, 0, 0],
    raycastGround: (): [number, number, number] => [20, 10, 50],
  };
  markTunnelUnits(shapes, MAP, units, 2, stride, view);
  expect(shapes.triangles.count).toBe(6);
  expect(shapes.triangles.data[1]).toBeGreaterThan(10);
  expect(shapes.triangles.data[3]).toBeCloseTo(0.1);
  shapes.clear();
  markTunnelUnits(shapes, [SPAN], units, 2, stride, view);
  expect(shapes.triangles.count).toBe(0);
});

test('the built-in ship floats at its waterline and fills the size of its unit', () => {
  const { min, max } = bounds(buildUnitLodSet(5).lod0);
  expect(min[1]).toBeLessThan(0);
  expect([max[0]! - min[0]!, max[2]! - min[2]!].map((v) => Math.round(v * 100) / 100)).toEqual([1, 1]);
});

describe('what a falling bridge needs', () => {
  test('each bridge that stands comes with its prop, and keeps its mesh id as others fall', () => {
    const before = buildDeckScene([RAMP, SPAN], () => 0);
    expect(before.spans.map((s) => s.level)).toEqual([1, 2]);
    for (const s of before.spans) expect(before.meshes.some((m) => m.id === s.prop.meshId)).toBe(true);
    const after = buildDeckScene([{ ...RAMP, standing: false }, SPAN], () => 0);
    expect(after.spans.map((s) => s.prop.meshId)).toEqual([before.spans[1]!.prop.meshId]);
  });
});
