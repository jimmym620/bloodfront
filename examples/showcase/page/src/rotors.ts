// The discs the gunships' rotors blur into. The model has the blades; what the eye makes of them at this
// speed is drawn over them, as translucent shapes of the page's own.

import { type DrawInfo, type Game, RENDER_UNIT_STRIDE_FLOATS, type ShapeColor, type ShapePoint } from '../../../../hosts/web/src/sdk';

/** The gunship's mesh number: the sixth model `visuals.blood` adds, after the engine's own 16. */
const GUNSHIP_MESH = 21;
const COL_MESH = 11;
const COL_LEAN_X = 20;
const COL_LEAN_Z = 21;

/** The middle of the rotor above and ahead of the gunship's feet, and its radius, in metres. */
const HUB = [0, 3.1, 0.35] as const;
const RADIUS = 4.5;
const SIDES = 20;
const COLOR: ShapeColor = [0.06, 0.065, 0.07];
const ALPHA = 0.3;

/** Adds this frame's discs. */
export function drawRotors(game: Game, { shapes, unitInterp }: DrawInfo): void {
  const { units, unitCount } = game.sim.latestFrame;
  for (let i = 0; i < unitCount; i++) {
    const at = i * RENDER_UNIT_STRIDE_FLOATS;
    if (units[at + COL_MESH] !== GUNSHIP_MESH) continue;
    const pose = game.interpolator.sampleUnit(units, at, unitInterp);
    const [x, y, z, yaw] = [pose[0]!, pose[1]!, pose[2]!, pose[3]!];
    const [leanX, leanZ] = [units[at + COL_LEAN_X]!, units[at + COL_LEAN_Z]!];
    const up = Math.sqrt(Math.max(1 - leanX * leanX - leanZ * leanZ, 0));
    /** A point of the upright gunship, turned and then tipped over as the engine does with its model. */
    const place = (px: number, py: number, pz: number): ShapePoint => {
      const [vx, vz] = [px * Math.cos(yaw) + pz * Math.sin(yaw), pz * Math.cos(yaw) - px * Math.sin(yaw)];
      // Straight up goes to (leanX, up, leanZ), and whatever is across that axis stays as it is.
      const along = (vx * leanX + vz * leanZ) / (1 + up);
      return [x + vx + leanX * (py - along), y + py * up - (vx * leanX + vz * leanZ), z + vz + leanZ * (py - along)];
    };
    const hub = place(...HUB);
    let last = place(HUB[0] + RADIUS, HUB[1], HUB[2]);
    for (let side = 1; side <= SIDES; side++) {
      const around = (side / SIDES) * Math.PI * 2;
      const next = place(HUB[0] + Math.cos(around) * RADIUS, HUB[1], HUB[2] + Math.sin(around) * RADIUS);
      shapes.triangle(hub, last, next, COLOR, ALPHA);
      last = next;
    }
  }
}
