// Bridges and tunnels on the page: what to draw for them, and which one a ray or a point meets. No DOM
// or GPU access. The simulation's side is `engine/ground/deck.blood`.

import type { GroundHeight, LooseBody } from './bodies';
import type { BridgeSpan } from './collapse';
import { createBridgeGeometry, createDeckJointGeometry, createTunnelPortalGeometry } from './deck_meshes';
import type { MapDeck } from './layers';
import type { UnitMeshGeometry } from './meshes';
import type { PropField } from './props';
import type { StaticPropInstance } from './renderer';
import type { ShapeList } from './shapes';
import { OBSTACLE_STRIDE_FLOATS } from './wasm';

/** Flag of a static prop that rain and snow treat like the ground. The same as in tactical.wgsl. */
const STATIC_PROP_GROUND = 64;

type Vec3 = [number, number, number];

/** Ids of the built-in deck meshes among the static props. A game's own stay below it. */
export const DECK_MESH_BASE = 0x4000_0000;

/** Where the ids of the wedges in bends begin, past those of the decks themselves. */
const JOINT_IDS = 0x10_0000;

const CONCRETE: [number, number, number] = [0.47, 0.46, 0.43];
/** How far a portal's floor lies above the ground before it, so that the two do not flicker. */
const FLOOR_LIFT = 0.04;
/** How far piers and portal walls reach into the ground, so that none hangs over a dip. */
const FOOTING = 1;
/** Metres between the places where the ground is looked at. */
const SAMPLE = 1;
/** Farther from the roadway than this, a point is not on it. */
const ON_DECK = 0.05;

/** A deck's own axes on the map: `along` from `from` to `to`, `across` to its side. */
interface Way {
  x: number;
  z: number;
  length: number;
}

const wayOf = ({ from, to }: MapDeck): Way => {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dz);
  return { x: dx / length, z: dz / length, length };
};

const pointOn = (d: MapDeck, way: Way, along: number, across: number): Vec3 => [
  d.from[0] + way.x * along - way.z * across,
  d.from[1] + ((d.to[1] - d.from[1]) * along) / way.length,
  d.from[2] + way.z * along + way.x * across,
];

const isBridge = (d: MapDeck): boolean => d.standing && d.headroom === 0;

/** Where a ray first meets a bridge, as the point of its roadway over or under there, or `null`. */
export function pickBridge(decks: readonly MapDeck[], origin: Readonly<Vec3>, dir: Readonly<Vec3>): Vec3 | null {
  let best = Infinity;
  let hit: Vec3 | null = null;
  for (const d of decks) {
    if (!isBridge(d)) continue;
    const way = wayOf(d);
    const grade = (d.to[1] - d.from[1]) / way.length;
    const [ox, oy, oz] = [origin[0] - d.from[0], origin[1] - d.from[1], origin[2] - d.from[2]];
    const along = ox * way.x + oz * way.z;
    const alongBy = dir[0] * way.x + dir[2] * way.z;
    // Three pairs of planes around the slab: what the ray measures between each, how that grows, and its limits
    const spans = [
      [along, alongBy, 0, way.length],
      [oz * way.x - ox * way.z, dir[2] * way.x - dir[0] * way.z, -d.width / 2, d.width / 2],
      [oy - along * grade, dir[1] - alongBy * grade, -d.thickness, 0],
    ] as const;
    let enter = 0;
    let leave = Infinity;
    for (const [at, by, low, high] of spans) {
      if (Math.abs(by) < 1e-9) {
        if (at < low || at > high) leave = -1;
        continue;
      }
      const [a, b] = [(low - at) / by, (high - at) / by];
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter > leave || enter >= best) continue;
    best = enter;
    hit = pointOn(d, way, along + alongBy * enter, spans[1][0] + spans[1][1] * enter);
  }
  return hit;
}

/** The level of the bridge whose roadway `point` lies on, or 0. */
export function bridgeLevelAt(decks: readonly MapDeck[], point: Readonly<Vec3>): number {
  return 1 + decks.findIndex((d) => {
    if (!isBridge(d)) return false;
    const way = wayOf(d);
    const [dx, dz] = [point[0] - d.from[0], point[2] - d.from[2]];
    const along = dx * way.x + dz * way.z;
    const across = dz * way.x - dx * way.z;
    return along >= -ON_DECK && along <= way.length + ON_DECK && Math.abs(across) <= d.width / 2 + ON_DECK
      && Math.abs(point[1] - pointOn(d, way, along, across)[1]) <= ON_DECK;
  });
}

/** Whether `(x, y, z)` is inside a tunnel. */
export function inTunnel(decks: readonly MapDeck[], x: number, y: number, z: number): boolean {
  return decks.some((d) => {
    if (!d.standing || d.headroom === 0) return false;
    const way = wayOf(d);
    const along = (x - d.from[0]) * way.x + (z - d.from[2]) * way.z;
    const across = (z - d.from[2]) * way.x - (x - d.from[0]) * way.z;
    const rise = y - pointOn(d, way, along, across)[1];
    return along >= 0 && along <= way.length && Math.abs(across) <= d.width / 2 && rise > -0.5 && rise < d.headroom;
  });
}

/** Pictures for a surface of the built-in bridges and tunnel portals, by URL or as file bytes. */
export interface DeckMaterial {
  albedo: string | Uint8Array;
  /** glTF-style normal map (green up). */
  normal?: string | Uint8Array;
  /** Ambient occlusion, roughness and metalness in red, green and blue, as Poly Haven's `arm` and glTF have them. */
  orm?: string | Uint8Array;
  /** Metres one copy of the pictures covers, 3 if left out. */
  tileSize?: number;
}

/** For `renderer.setDeckMaterials`. A surface left out keeps its plain colour. */
export interface DeckMaterials {
  /** The roadway. */
  road?: DeckMaterial;
  /** Kerbs, sides, underside, piers and portals. */
  concrete?: DeckMaterial;
}

/** What the renderer and the page's loose bodies need to know of the decks. */
export interface DeckScene {
  /** The built-in meshes, with the ids they are to be registered under. */
  meshes: { id: number; geometry: UnitMeshGeometry }[];
  props: StaticPropInstance[];
  /** Ground that scattered rocks and plants keep clear of, laid out like the boxes of obstacles. */
  cleared: Float32Array;
  /** Those of the decks that are bridges and stand, for `bridgeFooting`. */
  bridges: readonly MapDeck[];
  /** The bridges that stand with what draws each, for `CollapseManager.noteBridges`. */
  spans: BridgeSpan[];
  /** The roadways, for wrecks to come to rest on. */
  slabs: Pick<LooseBody, 'x' | 'y' | 'z' | 'hx' | 'hy' | 'hz' | 'turn'>[];
}

/**
 * What to draw for `decks`, on ground of `height`. A deck with a `mesh` of its own is drawn with the
 * static prop registered under that id, at its own size: a bridge's has its roadway at y = 0, runs along
 * Z and is centred on the origin, and is tilted to the slope. A tunnel's is a portal that stands at
 * the origin and faces +Z, drawn at each end that opens on the ground.
 */
export function buildDeckScene(decks: readonly MapDeck[], height: GroundHeight): DeckScene {
  const scene: DeckScene = { meshes: [], props: [], cleared: new Float32Array(0), bridges: decks.filter(isBridge), spans: [], slabs: [] };
  const cleared: number[] = [];
  const draw = (id: number, geometry: UnitMeshGeometry, x: number, y: number, z: number, yaw = 0): void => {
    scene.meshes.push({ id, geometry });
    scene.props.push({ meshId: id, x, y, z, yaw, primary: CONCRETE, flags: STATIC_PROP_GROUND });
  };
  // A deck's meshes keep their ids whatever becomes of the others, so that the wreckage of a fallen
  // bridge is still there to draw.
  let joints = 0;
  const joint = (geometry: UnitMeshGeometry, x: number, y: number, z: number): void =>
    draw(DECK_MESH_BASE + JOINT_IDS + joints++, geometry, x, y, z);
  const clear = (x: number, z: number, size: number): void => {
    cleared.push(x, 0, z, size, 1, size, ...new Array<number>(OBSTACLE_STRIDE_FLOATS - 6).fill(0));
  };

  decks.forEach((d, k) => {
    if (!d.standing) return;
    const way = wayOf(d);
    const yaw = Math.atan2(way.x, way.z);
    /** Highest or lowest ground across the deck, `along` metres from its start. */
    const ground = (along: number, pick: (...of: number[]) => number): number =>
      pick(...[-0.5, 0, 0.5].map((side) => {
        const [x, , z] = pointOn(d, way, along, side * d.width);
        return height(x, z);
      }));

    if (d.headroom > 0) {
      for (const end of [0, 1] as const) {
        if (!d.open[end]) continue;
        const [x, y, z] = end === 0 ? d.from : d.to;
        const out = end === 0 ? -1 : 1;
        const facing = Math.atan2(way.x * out, way.z * out);
        clear(x, z, d.width + 4);
        if (d.mesh !== 0) {
          scene.props.push({ meshId: d.mesh, x, y, z, yaw: facing, flags: STATIC_PROP_GROUND });
          continue;
        }
        // The portal stands before the slope rather than in it: the ground rises through anything inside.
        // Behind it a casing goes on until the earth covers the tunnel.
        const depth = Math.min(Math.max(d.width * 0.6, 2.5), 4.5);
        const roof = (inward: number): number =>
          pointOn(d, way, end === 0 ? inward : way.length - inward, 0)[1] + d.headroom + 1;
        let cover = 0;
        while (cover < way.length / 2 && ground(end === 0 ? cover : way.length - cover, Math.min) < roof(cover)) cover += SAMPLE;
        draw(
          DECK_MESH_BASE + k * 2 + end,
          createTunnelPortalGeometry({
            width: d.width, height: d.headroom, depth, footing: FOOTING, cover, coverRise: Math.max(0, roof(cover) - roof(0)),
          }),
          x + way.x * out * depth, y + FLOOR_LIFT, z + way.z * out * depth, facing,
        );
        clear(x + way.x * out * depth, z + way.z * out * depth, d.width + 6);
      }
      return;
    }

    const middle = pointOn(d, way, way.length / 2, 0);
    const pitch = Math.atan2(d.to[1] - d.from[1], way.length);
    // About the axis to the side, which a roadway that climbs along its way turns upwards
    const half = -pitch / 2;
    const tilt = [Math.cos(yaw) * Math.sin(half), 0, -Math.sin(yaw) * Math.sin(half), Math.cos(half)] as const;
    let clearance = 0;
    for (let along = 0; along <= way.length; along += SAMPLE) {
      clearance = Math.max(clearance, pointOn(d, way, along, 0)[1] - d.thickness - ground(along, Math.min));
      if (Math.round(along / SAMPLE) % Math.ceil(d.width / 2) === 0) {
        const [x, , z] = pointOn(d, way, along, 0);
        clear(x, z, d.width + 1);
      }
    }
    if (d.mesh !== 0) {
      scene.props.push({ meshId: d.mesh, x: middle[0], y: middle[1], z: middle[2], yaw, turn: tilt, flags: STATIC_PROP_GROUND });
    } else {
      draw(
        DECK_MESH_BASE + k * 2,
        createBridgeGeometry({
          length: way.length, width: d.width, thickness: d.thickness,
          startHeight: d.from[1] - middle[1], endHeight: d.to[1] - middle[1], clearance: clearance + FOOTING,
          piers: d.piers,
        }),
        ...middle, yaw,
      );
    }
    const { from, to, width, thickness } = d;
    scene.spans.push({ level: k + 1, from, to, width, thickness, prop: scene.props[scene.props.length - 1]! });
    if (d.mesh === 0) {
      decks.slice(k + 1).forEach((other) => {
        if (isBridge(other) && other.mesh === 0) fillBend(d, other, joint);
      });
    }
    // The slab, turned to the way and then tilted: the same as tilting it along Z first
    const [s, c] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
    const [sp, cp] = [Math.sin(half), Math.cos(half)];
    scene.slabs.push({
      x: middle[0], y: middle[1] - d.thickness / 2, z: middle[2],
      hx: d.width / 2, hy: d.thickness / 2, hz: Math.hypot(way.length, d.to[1] - d.from[1]) / 2,
      turn: [c * sp, s * cp, -s * sp, c * cp],
    });
  });
  scene.cleared = Float32Array.from(cleared);
  return scene;
}

/**
 * The heights of `field` with those under bridges raised to the roadway: what the feet of the units on
 * them reach for. Where the two are far apart, units under the bridge find no ground near and keep their
 * feet as they are.
 */
export function bridgeFooting(bridges: readonly MapDeck[], field: PropField): Float32Array {
  const { gridWidth, gridDepth, cellSize, originX, originZ } = field;
  const heights = field.heights.slice();
  for (const d of bridges) {
    const way = wayOf(d);
    // A cell wider, so that the heights between two samples do not fall off at the edge
    const side = d.width / 2 + cellSize;
    const cells = (from: number, to: number, origin: number, count: number): [number, number] => [
      Math.max(0, Math.floor((Math.min(from, to) - side - origin) / cellSize)),
      Math.min(count - 1, Math.ceil((Math.max(from, to) + side - origin) / cellSize)),
    ];
    const [x0, x1] = cells(d.from[0], d.to[0], originX, gridWidth);
    const [z0, z1] = cells(d.from[2], d.to[2], originZ, gridDepth);
    for (let iz = z0; iz <= z1; iz++) {
      for (let ix = x0; ix <= x1; ix++) {
        const dx = originX + ix * cellSize - d.from[0];
        const dz = originZ + iz * cellSize - d.from[2];
        const along = dx * way.x + dz * way.z;
        const across = dz * way.x - dx * way.z;
        if (along < 0 || along > way.length || Math.abs(across) > side) continue;
        const at = iz * gridWidth + ix;
        heights[at] = Math.max(heights[at]!, pointOn(d, way, along, across)[1]);
      }
    }
  }
  return heights;
}

/** Where two bridges meet at an angle, closes the wedge that is left open on the outside of the bend. */
function fillBend(a: MapDeck, b: MapDeck, draw: (geometry: UnitMeshGeometry, x: number, y: number, z: number) => void): void {
  for (const [end, other] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
    const joint = end === 0 ? a.from : a.to;
    if (joint.some((v, axis) => v !== (other === 0 ? b.from : b.to)[axis])) continue;
    // Both ways, pointing off the joint
    const legs = ([[a, end], [b, other]] as const).map(([deck, at]) => {
      const way = wayOf(deck);
      const away = at === 0 ? 1 : -1;
      return { x: way.x * away, z: way.z * away, half: deck.width / 2 };
    }) as [Leg, Leg];
    if (Math.abs(legs[0].x * legs[1].z - legs[0].z * legs[1].x) < 0.02) continue;
    draw(
      createDeckJointGeometry([[0, 0], outerCorner(legs[0], legs[1]), outerCorner(legs[1], legs[0])], Math.min(a.thickness, b.thickness)),
      ...joint,
    );
  }
}

interface Leg {
  x: number;
  z: number;
  half: number;
}

/** The corner at the end of `leg` on the side away from `other`, from the joint. */
function outerCorner(leg: Leg, other: Leg): [number, number] {
  const side = -leg.z * other.x + leg.x * other.z < 0 ? leg.half : -leg.half;
  return [-leg.z * side, leg.x * side];
}

/** What `markTunnelUnits` needs of the camera. */
export interface MarkerView {
  readonly eye: readonly number[] | Float32Array;
  getRightAxis(): readonly number[] | Float32Array;
  raycastGround(origin: Vec3, dir: Vec3): Vec3 | null;
}

/**
 * Marks the units in tunnels, whom the earth hides, with a diamond in their own colour: where the line of
 * sight to each enters the ground, so that it shows, and is clicked, at the unit's own place on screen.
 */
export function markTunnelUnits(
  shapes: ShapeList,
  decks: readonly MapDeck[],
  units: Float32Array,
  count: number,
  stride: number,
  view: MarkerView,
): void {
  if (!decks.some((d) => d.standing && d.headroom > 0)) return;
  const eye: Vec3 = [view.eye[0]!, view.eye[1]!, view.eye[2]!];
  const right = view.getRightAxis();
  for (let o = 0; o < count * stride; o += stride) {
    const [x, y, z] = [units[o]!, units[o + 1]!, units[o + 2]!];
    if (!inTunnel(decks, x, y, z)) continue;
    const to: Vec3 = [x - eye[0], y + units[o + 5]! * 0.5 - eye[1], z - eye[2]];
    const far = Math.hypot(...to);
    const dir: Vec3 = [to[0] / far, to[1] / far, to[2] / far];
    const hit = view.raycastGround(eye, dir);
    const size = Math.max(units[o + 4]!, units[o + 6]!) * 0.4 + 0.5;
    const ground = hit ? Math.hypot(hit[0] - eye[0], hit[1] - eye[1], hit[2] - eye[2]) : far;
    // Out of the slope it would otherwise cut into; smaller there, to look as large as at the unit
    const near = Math.max(Math.min(ground, far) - size * 2, 1);
    const r = (size * near) / far;
    const at = (side: number, up: number): Vec3 => {
      // Up on screen: square to the line of sight and to the right axis
      const upward = [
        right[1]! * dir[2] - right[2]! * dir[1], right[2]! * dir[0] - right[0]! * dir[2], right[0]! * dir[1] - right[1]! * dir[0],
      ];
      return [0, 1, 2].map((k) => eye[k]! + dir[k]! * near + right[k]! * side * r + upward[k]! * up * r) as Vec3;
    };
    const color = [units[o + 8]!, units[o + 9]!, units[o + 10]!] as const;
    const corners = [at(0, 1), at(1, 0), at(0, -1), at(-1, 0)] as const;
    shapes.triangle(corners[0], corners[1], corners[3], color, 0.55);
    shapes.triangle(corners[1], corners[2], corners[3], color, 0.55);
    corners.forEach((corner, k) => shapes.line(corner, corners[(k + 1) % 4]!, [1, 1, 1], 0.95));
  }
}
