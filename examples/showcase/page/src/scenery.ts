import { type Breakable, type Game, type LightHandle, type StaticPropInstance, loadGlbPbrAsset, skyAt } from '../../../../hosts/web/src/sdk';
import { BRIDGE_END, FIELDS, FORDS, FORD_HALF_WIDTH, HALF, HAMLET, ROAD, TRACKS, VILLAGE, WOODS, distanceToPath, noise, random, riverX } from './layout';

/** Files in `public/assets/props`, in mesh id order. */
const MODELS = [
  'pine_a', 'pine_b', 'oak_a', 'oak_b', 'birch_a', 'bush_a', 'dead_tree', 'farmhouse_a', 'farmhouse_b', 'barn', 'chapel',
  'ruin_a', 'ruin_b', 'stone_wall', 'sandbags', 'lamp_post', 'hay_bale', 'cart', 'crates', 'tank_trap', 'rubble_a', 'rubble_b',
] as const;
type Model = (typeof MODELS)[number];
/** Clear of the ids a map's own props would use. */
const FIRST_ID = 500;

const STUMP_ID = FIRST_ID + MODELS.length;
/** What a blast or a tank knocks over: trees and posts lie where they fall, bushes and walls are gone. */
const FELLED: ReadonlySet<Model> = new Set(['pine_a', 'pine_b', 'oak_a', 'oak_b', 'birch_a', 'dead_tree', 'lamp_post']);

/** A splintered stump of a metre across and high, to be scaled to the trunk it stands for. */
function stumpMesh(): { vertices: Float32Array; indices: Uint32Array } {
  const sides = 7;
  const vertices: number[] = [];
  const indices: number[] = [];
  const rnd = random(5);
  const tops = Array.from({ length: sides }, () => 0.55 + rnd() * 0.45);
  const ring = (i: number, y: number, r: number): [number, number, number] => {
    const a = (i / sides) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  const face = (...corners: [number, number, number][]): void => {
    const [a, b, c] = corners as [[number, number, number], [number, number, number], [number, number, number]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const length = Math.hypot(...n) || 1;
    const first = vertices.length / 9;
    for (const p of corners) vertices.push(...p, n[0]! / length, n[1]! / length, n[2]! / length, 0, 0, 0);
    for (let i = 2; i < corners.length; i++) indices.push(first, first + i - 1, first + i);
  };
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    face(ring(i, 0, 0.62), ring(i, tops[i]!, 0.4), ring(j, tops[j]!, 0.4), ring(j, 0, 0.62));
    face([0, 0.5, 0], ring(j, tops[j]!, 0.4), ring(i, tops[i]!, 0.4));
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}

/** [model, x, z, yaw], set by hand. */
type Placed = readonly [Model, number, number, number];

/** On the footprints that `houses()` of `scenario.blood` makes solid, in its order: each stands for that obstacle. */
const BUILDINGS: readonly Placed[] = [
  ['farmhouse_a', -118, 34, 0],
  ['chapel', -97, 43, 0],
  ['farmhouse_b', -79, 24, 0],
  ['ruin_a', -65, 19, 0],
  ['barn', -127, 3, 0],
  ['farmhouse_b', -106, -3, Math.PI],
  ['farmhouse_a', -90, -6, Math.PI],
  ['ruin_b', -74, -12, Math.PI],
  ['farmhouse_a', 78, -32, 0],
  ['barn', 97, -47, 0],
  ['ruin_a', 101, -29, 0],
  ['farmhouse_b', 85, 6, Math.PI],
  ['ruin_b', 106, 4, Math.PI],
];
const DRESSING: readonly Placed[] = [
  ['cart', -90, 22, 0.7], ['crates', -106, 14, 0.2], ['crates', -76, 10, 1.1], ['cart', 96, -30, 2.1], ['crates', 110, -36, 0.5],
  ['sandbags', -58, 9, 1.57], ['sandbags', -58, -9, 1.57], ['sandbags', 58, 9, -1.57], ['sandbags', 58, -9, -1.57],
  ['sandbags', 40, 24, -1.3], ['sandbags', 38, -26, -1.8], ['sandbags', -40, 26, 1.3], ['sandbags', -38, -28, 1.8],
  ['tank_trap', 47, 13, 0.4], ['tank_trap', 50, 17, 1.2], ['tank_trap', 46, 21, 2.2], ['tank_trap', -47, 13, 0.1], ['tank_trap', -50, 17, 0.9],
  ['tank_trap', 46, -14, 0.3], ['tank_trap', 49, -18, 1.9], ['tank_trap', -46, -14, 2.6],
];

function scatterTrees(game: Game, add: (model: Model, x: number, z: number, yaw: number, scale: number) => void): void {
  const rnd = random(7);
  const step = 6.5;
  for (let gz = -HALF + 8; gz < HALF - 8; gz += step) {
    for (let gx = -HALF + 8; gx < HALF - 8; gx += step) {
      const x = gx + (rnd() - 0.5) * step * 0.9;
      const z = gz + (rnd() - 0.5) * step * 0.9;
      const roll = rnd();
      const yaw = rnd() * Math.PI * 2;
      const scale = 0.78 + rnd() * 0.5;
      const bank = Math.abs(x - riverX(z));
      // Nothing takes root on a cliff.
      if (Math.hypot(game.sampleHeight(x + 2, z) - game.sampleHeight(x - 2, z), game.sampleHeight(x, z + 2) - game.sampleHeight(x, z - 2)) > 4.4) continue;
      if (bank < 21 || distanceToPath(ROAD, x, z) < 9 || TRACKS.some((t) => distanceToPath(t, x, z) < 7)) continue;
      if (FORDS.some((ford) => Math.abs(z - ford) < FORD_HALF_WIDTH + 2 && bank < 46) || (Math.abs(z) < 30 && Math.abs(x) < BRIDGE_END + 16)) continue;
      if ([VILLAGE, HAMLET].some((p) => Math.hypot(x - p.x, z - p.z) < p.radius + 4)) continue;
      if (FIELDS.some((f) => Math.abs(x - f.x) < f.w / 2 + 3 && Math.abs(z - f.z) < f.d / 2 + 3)) continue;

      let wood = 0;
      for (const w of WOODS) wood = Math.max(wood, 1 - Math.hypot(x - w.x, z - w.z) / (w.radius + noise(x, z, 12) * 12));
      const rim = Math.max(Math.abs(x), Math.abs(z)) > 196;
      const grove = bank < 34 && noise(x, z, 26) > 0.62;
      const chance = wood > 0 ? 0.55 + wood : rim ? 0.22 : grove ? 0.5 : 0.018;
      if (roll > chance) continue;
      const kind = rnd();
      const high = game.sampleHeight(x, z) > 9 || rim;
      if (grove && wood <= 0) add(kind < 0.55 ? 'birch_a' : kind < 0.8 ? 'bush_a' : 'oak_b', x, z, yaw, scale);
      else if (high) add(kind < 0.55 ? 'pine_a' : kind < 0.9 ? 'pine_b' : 'dead_tree', x, z, yaw, scale);
      else add(kind < 0.24 ? 'oak_a' : kind < 0.42 ? 'oak_b' : kind < 0.66 ? 'birch_a' : kind < 0.82 ? 'pine_b' : 'bush_a', x, z, yaw, scale);
    }
  }
}

export interface Scenery {
  /** Switches the lamps with the daylight. */
  light(hours: number): void;
}

/** Loads the models and sets trees, buildings, walls and lamps. */
export async function buildScenery(game: Game): Promise<Scenery> {
  const { renderer } = game;
  // The engine loads a model into a box of 1 x 1 x 1; these put it back to its own size and place.
  const boxes: { offset: readonly number[]; size: readonly number[] }[] = [];
  await Promise.all(
    MODELS.map(async (name, i) => {
      const file = await fetch(`assets/props/${name}.glb`);
      if (!file.ok) throw new Error(`assets/props/${name}.glb: ${file.status}`);
      const asset = await loadGlbPbrAsset(await file.arrayBuffer());
      boxes[i] = { offset: asset.normOffset!, size: asset.normScale! };
      await renderer.registerStaticPropPbrAsset(FIRST_ID + i, asset);
    }),
  );

  const scan = (name: string, tileSize: number) => ({
    albedo: `assets/bridge/${name}_color.jpg`, normal: `assets/bridge/${name}_normal.jpg`, orm: `assets/bridge/${name}_orm.jpg`, tileSize,
  });
  await renderer.setDeckMaterials({ road: scan('asphalt', 3), concrete: scan('concrete', 2.7) });

  // The simulation's boxes for the houses stay solid, but the models stand in for them, and fall with them.
  renderer.registerObstacleMesh(0, { vertices: new Float32Array(27), indices: new Uint32Array(3) });

  renderer.registerStaticPropMesh(STUMP_ID, stumpMesh());
  const breaking = (model: Model, x: number, y: number, z: number, yaw: number, scale: number): Breakable | undefined => {
    if (model === 'bush_a') return { gone: true };
    if (model === 'stone_wall') return { gone: true, reach: 0.45 };
    if (!FELLED.has(model)) return undefined;
    const thick = model === 'lamp_post' ? 0.25 : 0.55 * scale;
    return {
      stump: { meshId: STUMP_ID, x, y, z, yaw, sx: thick, sy: thick * 1.2, sz: thick, primary: [0.42, 0.3, 0.18] },
    };
  };

  const props: StaticPropInstance[] = [];
  const add = (model: Model, x: number, z: number, yaw: number, scale = 1, fall: Pick<StaticPropInstance, 'obstacle' | 'afterFall'> = {}): void => {
    const id = MODELS.indexOf(model);
    const { offset, size } = boxes[id]!;
    const [ox, oy, oz] = offset.map((v) => v * scale) as [number, number, number];
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    const ground = game.sampleHeight(x, z);
    props.push({
      meshId: FIRST_ID + id, yaw, x: x + ox * c + oz * s, y: ground + oy, z: z - ox * s + oz * c,
      sx: size[0]! * scale, sy: size[1]! * scale, sz: size[2]! * scale, ...fall,
      breakable: breaking(model, x, ground, z, yaw, scale),
    });
  };
  const width = (model: Model): number => boxes[MODELS.indexOf(model)]!.size[0]!;
  BUILDINGS.forEach(([model, x, z, yaw], obstacle) => {
    add(model, x, z, yaw, 1, { obstacle });
    const rubble = model === 'farmhouse_a' || model === 'ruin_a' ? 'rubble_a' : 'rubble_b';
    add(rubble, x, z, yaw, (width(model) / width(rubble)) * 1.15, { obstacle, afterFall: true });
  });
  for (const [model, x, z, yaw] of DRESSING) add(model, x, z, yaw);
  scatterTrees(game, add);

  // Dry stone walls along two sides of each field, and bales on the first.
  for (const f of FIELDS) {
    for (let x = f.x - f.w / 2 + 3; x <= f.x + f.w / 2 - 3; x += 6) add('stone_wall', x, f.z - f.d / 2 - 1.5, 0);
    for (let z = f.z - f.d / 2 + 3; z <= f.z + f.d / 2 - 3; z += 6) add('stone_wall', f.x + f.w / 2 + 1.5, z, Math.PI / 2);
  }
  const rnd = random(21);
  for (let i = 0; i < 14; i++) add('hay_bale', FIELDS[1]!.x + (rnd() - 0.5) * 44, FIELDS[1]!.z + (rnd() - 0.5) * 34, rnd() * 3);

  const lamps: LightHandle[] = [];
  for (const [x, z] of [[-118, 27], [-104, 21], [-90, 7], [-76, 14], [-62, 7], [62, -8], [78, -9], [92, -24], [112, -28]] as const) {
    add('lamp_post', x, z, 0);
    const y = game.sampleHeight(x, z) + 5.4;
    lamps.push(renderer.addLight({ position: [x, y, z], color: [1, 0.62, 0.28], intensity: 0, radius: 19, castShadow: true }));
  }
  renderer.setStaticProps(props);

  let lit = -1;
  return {
    light(hours) {
      const night = 1 - skyAt(renderer.getTheme(), hours).daylight;
      const intensity = Math.round(night * night * 48) / 2;
      if (intensity === lit) return;
      lit = intensity;
      for (const lamp of lamps) lamp.set({ intensity });
    },
  };
}
