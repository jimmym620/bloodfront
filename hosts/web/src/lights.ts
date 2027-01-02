// Point lights and spotlights: the game's own, those of battle effects, and the grid over the ground that
// tells each pixel which of them can reach it. No DOM or GPU access.

import type { Rgb3 } from './theme';

/** Room in the light buffer. `maxLights` of the quality preset says how many of them are drawn. */
export const MAX_LIGHTS = 1024;
/** Floats of one light: position and radius, colour and intensity, and its cone. `Light` in `tactical.wgsl`. */
export const LIGHT_FLOATS = 12;
/** Cells along each side of the grid, which covers the field. `tactical.wgsl` has the same number. */
export const LIGHT_GRID = 64;
/** Most lights one cell lists; where more overlap, the later ones (effects come last) are left out. */
export const LIGHT_CELL_LIGHTS = 128;
export const LIGHT_CELL_WORDS = LIGHT_GRID * LIGHT_GRID * (1 + LIGHT_CELL_LIGHTS);
/** Places kept free for battle effects when the game asks for more lights than there is room for. */
export const EFFECT_LIGHT_RESERVE = 16;

export interface LightCone {
  /** Which way the light points. Any length. */
  direction: Rgb3;
  /** Radians from `direction` to the edge of the cone, up to PI / 2. */
  angle: number;
  /** Share of `angle` over which the edge fades, 0 to 1 (0.2 without). */
  softness?: number;
}

/** A point light, or a spotlight when it has a `cone`. */
export interface LightSpec {
  /** World position in metres. */
  position: Rgb3;
  /** Linear colour. */
  color: Rgb3;
  intensity: number;
  /** Metres at which the light has faded to nothing. */
  radius: number;
  /** Makes it a spotlight. */
  cone?: LightCone;
  /**
   * Walls, trees and units cast shadows in its light, if it is among the `lightShadows` of the quality
   * preset that matter most from where the camera is. Off without.
   */
  castShadow?: boolean;
}

export interface LightHandle {
  /** Changes some of the light. Does nothing after `remove`. */
  set(changes: Partial<LightSpec>): void;
  remove(): void;
}

export function packLight(out: Float32Array, at: number, { position, color, intensity, radius, cone }: LightSpec): void {
  out[at] = position[0];
  out[at + 1] = position[1];
  out[at + 2] = position[2];
  out[at + 3] = Math.max(radius, 0.1);
  out[at + 4] = color[0];
  out[at + 5] = color[1];
  out[at + 6] = color[2];
  out[at + 7] = Math.max(intensity, 0);
  // The shader takes `clamp(dot(fromLight, xyz) - w, 0, 1)`, which is 1 for a light without a cone
  if (!cone) {
    out.fill(0, at + 8, at + 11);
    out[at + 11] = -1;
    return;
  }
  const [x, y, z] = cone.direction;
  const length = Math.hypot(x, y, z) || 1;
  const angle = Math.min(Math.max(cone.angle, 0.01), Math.PI / 2);
  const outer = Math.cos(angle);
  const inner = Math.cos(angle * (1 - Math.min(Math.max(cone.softness ?? 0.2, 0), 1)));
  const scale = 1 / Math.max(inner - outer, 1e-4);
  out[at + 8] = (x / length) * scale;
  out[at + 9] = (y / length) * scale;
  out[at + 10] = (z / length) * scale;
  out[at + 11] = outer * scale;
}

/** The game's lights, which keep their places until it removes them. */
export class LightSet {
  private readonly lights = new Set<LightSpec>();
  /** Set when a light was added, changed or removed since the last `compose`. */
  public dirty = false;
  private overflowed = false;
  /** The game's lights in the order the last `compose` wrote them. */
  public readonly shown: LightSpec[] = [];

  public get size(): number {
    return this.lights.size;
  }

  public add(spec: LightSpec): LightHandle {
    const light = { ...spec };
    this.lights.add(light);
    this.dirty = true;
    return {
      set: (changes) => {
        if (!this.lights.has(light)) return;
        Object.assign(light, changes);
        this.dirty = true;
      },
      remove: () => {
        this.dirty = this.lights.delete(light) || this.dirty;
      },
    };
  }

  /** Whether lights were left out last time, so that the choice depends on where the camera is. */
  public get crowded(): boolean {
    return this.overflowed;
  }

  /**
   * Writes the lights to draw into `out`, the game's first, and returns how many. Effects get what the
   * game leaves, and never less than `EFFECT_LIGHT_RESERVE` if they want it; the game's lights nearest
   * to `eye` win when not all of them fit.
   */
  public compose(out: Float32Array, effects: Float32Array, effectCount: number, limit: number, eye: ArrayLike<number>): number {
    const room = Math.min(limit, MAX_LIGHTS);
    const own = Math.min(this.lights.size, room - Math.min(effectCount, EFFECT_LIGHT_RESERVE, room));
    let lights: Iterable<LightSpec> = this.lights;
    if (own < this.lights.size) {
      const far = ({ position, radius }: LightSpec): number =>
        Math.hypot(position[0] - eye[0]!, position[1] - eye[1]!, position[2] - eye[2]!) - radius;
      lights = [...this.lights].sort((a, b) => far(a) - far(b));
    }
    let count = 0;
    this.shown.length = 0;
    for (const light of lights) {
      if (count === own) break;
      packLight(out, count * LIGHT_FLOATS, light);
      this.shown.push(light);
      count++;
    }
    const shown = Math.min(effectCount, room - count);
    out.set(effects.subarray(0, shown * LIGHT_FLOATS), count * LIGHT_FLOATS);
    this.overflowed = own < this.lights.size;
    this.dirty = false;
    return count + shown;
  }
}

export interface LightGrid {
  originX: number;
  originZ: number;
  /** Metres along each side of a cell. */
  cellSize: number;
}

/** The grid over a field. Outside it a pixel and a light both belong to the nearest edge cell. */
export function lightGridFor(originX: number, originZ: number, width: number, depth: number): LightGrid {
  return { originX, originZ, cellSize: Math.max(Math.max(width, depth) / LIGHT_GRID, 1) };
}

const cellCounts = new Uint16Array(LIGHT_GRID * LIGHT_GRID);
const cellEnds = new Uint32Array(LIGHT_GRID * LIGHT_GRID);

/**
 * Lists the lights of each cell in `cells`: one word per cell, `offset | count << 24`, then the indices
 * the offsets point at. A light is listed where its circle on the ground touches the cell, which is a
 * superset of the pixels its sphere reaches. Returns the words used.
 */
export function binLights(lights: Float32Array, count: number, { originX, originZ, cellSize }: LightGrid, cells: Uint32Array): number {
  const last = LIGHT_GRID - 1;
  const cellOf = (metres: number): number => Math.min(last, Math.max(0, Math.floor(metres / cellSize)));
  const each = (visit: (cell: number, light: number) => void): void => {
    for (let light = 0; light < count; light++) {
      const at = light * LIGHT_FLOATS;
      const x = lights[at]! - originX;
      const z = lights[at + 2]! - originZ;
      const radius = lights[at + 3]!;
      for (let iz = cellOf(z - radius); iz <= cellOf(z + radius); iz++) {
        // How far the cell is from the light; the outer cells reach on for ever
        const dz = Math.max(iz === 0 ? 0 : iz * cellSize - z, iz === last ? 0 : z - (iz + 1) * cellSize, 0);
        for (let ix = cellOf(x - radius); ix <= cellOf(x + radius); ix++) {
          const dx = Math.max(ix === 0 ? 0 : ix * cellSize - x, ix === last ? 0 : x - (ix + 1) * cellSize, 0);
          if (dx * dx + dz * dz <= radius * radius) visit(iz * LIGHT_GRID + ix, light);
        }
      }
    }
  };

  cellCounts.fill(0);
  each((cell) => {
    if (cellCounts[cell]! < LIGHT_CELL_LIGHTS) cellCounts[cell]!++;
  });
  let used = cellCounts.length;
  for (let cell = 0; cell < cellCounts.length; cell++) {
    cells[cell] = (used | (cellCounts[cell]! << 24)) >>> 0;
    cellEnds[cell] = used;
    used += cellCounts[cell]!;
  }
  each((cell, light) => {
    if (cellEnds[cell]! < (cells[cell]! & 0xffffff) + cellCounts[cell]!) cells[cellEnds[cell]!++] = light;
  });
  return used;
}
