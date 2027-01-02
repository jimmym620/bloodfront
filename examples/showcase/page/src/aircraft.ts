// What the page draws on its aircraft: the discs that the gunships' rotors blur into, and the trails of
// damp air behind the jets' wing tips.

import {
  type DrawInfo, type Game, type ParticleEmitter, type ParticleLayer, RENDER_UNIT_STRIDE_FLOATS, type ShapeColor, type ShapePoint, unitSlotTag,
} from '../../../../hosts/web/src/sdk';

/** Mesh numbers from `visuals.blood`, which adds its models after the engine's own 16. */
const GUNSHIP_MESH = 21;
const JET_MESH = 22;
const COL_MESH = 11;
const COL_FLAGS = 15;
const COL_LEAN_X = 20;
const COL_LEAN_Z = 21;

/** The middle of the rotor above and ahead of the gunship's feet, and its radius, in metres. */
const HUB = [0, 3.1, 0.35] as const;
const RADIUS = 4.5;
const SIDES = 20;
const COLOR: ShapeColor = [0.06, 0.065, 0.07];
const ALPHA = 0.3;

/** The left and the right tip of the jet's wings. */
const WING_TIPS = [[-5.3, 1.28, -1.9], [5.3, 1.28, -1.9]] as const;
const TRAIL: readonly ParticleLayer[] = [
  { look: 'ribbon', count: 1, size: [0.07, 0.3], life: [1.1, 1.1], color: [0.86, 0.9, 0.94], opacityCurve: [[0, 0.5], [0.4, 0.28], [1, 0]], gravity: 0, drag: 1, lit: true },
];

/** A point of an upright model, as it stands on the map. */
type Place = (x: number, y: number, z: number) => ShapePoint;

/** Turns and then tips points over as the engine does with the model of the unit at `at`. */
function placeOn(game: Game, units: Float32Array, at: number, unitInterp: DrawInfo['unitInterp']): Place {
  const pose = game.interpolator.sampleUnit(units, at, unitInterp);
  const [x, y, z, yaw] = [pose[0]!, pose[1]!, pose[2]!, pose[3]!];
  const [leanX, leanZ] = [units[at + COL_LEAN_X]!, units[at + COL_LEAN_Z]!];
  const up = Math.sqrt(Math.max(1 - leanX * leanX - leanZ * leanZ, 0));
  return (px, py, pz) => {
    const [vx, vz] = [px * Math.cos(yaw) + pz * Math.sin(yaw), pz * Math.cos(yaw) - px * Math.sin(yaw)];
    // Straight up goes to (leanX, up, leanZ), and whatever is across that axis stays as it is.
    const along = (vx * leanX + vz * leanZ) / (1 + up);
    return [x + vx + leanX * (py - along), y + py * up - (vx * leanX + vz * leanZ), z + vz + leanZ * (py - along)];
  };
}

function drawRotor(place: Place, { shapes }: DrawInfo): void {
  const hub = place(...HUB);
  let last = place(HUB[0] + RADIUS, HUB[1], HUB[2]);
  for (let side = 1; side <= SIDES; side++) {
    const around = (side / SIDES) * Math.PI * 2;
    const next = place(HUB[0] + Math.cos(around) * RADIUS, HUB[1], HUB[2] + Math.sin(around) * RADIUS);
    shapes.triangle(hub, last, next, COLOR, ALPHA);
    last = next;
  }
}

/** A wing tip that is further away than this since the last frame belongs to another jet. */
const MAX_STEP = 30;
/** Trails by the jet's slot, and the frame each was last moved in. */
const trails = new Map<number, { tips: ParticleEmitter[]; x: number; z: number; frame: number }>();
let frame = 0;

function moveTrail(game: Game, slot: number, place: Place): void {
  const tips = WING_TIPS.map(([px, py, pz]) => place(px, py, pz));
  const [x, , z] = tips[0]!;
  const old = trails.get(slot);
  // A new battle ends every emitter.
  const same = old && old.tips.every((tip) => tip.playing) && Math.hypot(x - old.x, z - old.z) < MAX_STEP;
  if (old && !same) for (const tip of old.tips) tip.stop();
  const emitters = same ? old.tips : tips.map((tip) => game.particles.play(TRAIL, ...tip));
  emitters.forEach((emitter, i) => emitter.moveTo(...tips[i]!));
  trails.set(slot, { tips: emitters, x, z, frame });
}

/** Call for every drawn frame. */
export function drawAircraft(game: Game, draw: DrawInfo): void {
  const { units, unitCount } = game.sim.latestFrame;
  frame++;
  for (let i = 0; i < unitCount; i++) {
    const at = i * RENDER_UNIT_STRIDE_FLOATS;
    const mesh = units[at + COL_MESH];
    if (mesh === GUNSHIP_MESH) drawRotor(placeOn(game, units, at, draw.unitInterp), draw);
    else if (mesh === JET_MESH) moveTrail(game, unitSlotTag(units[at + COL_FLAGS]!), placeOn(game, units, at, draw.unitInterp));
  }
  for (const [slot, trail] of trails) {
    if (trail.frame === frame) continue;
    for (const emitter of trail.tips) emitter.stop();
    trails.delete(slot);
  }
}
