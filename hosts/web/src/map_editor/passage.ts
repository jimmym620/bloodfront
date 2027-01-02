// The Passage tool: brushing what ground may be walked over, and showing it. Movement costs are not
// seen on the ground by themselves, so while the tool is active slow and blocked cells are tinted.

import { type ShapeColor, type ShapeList, type ShapePoint } from '../shapes';
import { type HeightRect } from './edits';
import { type MapTerrain } from './map_document';
import { heightAt } from './picking';
import { type ToolSettings } from './session';

/** Quads drawn at most. Beyond it one quad stands for a block of cells, which keeps a big map usable. */
const MAX_QUADS = 12000;
const LIFT = 0.25;
const ALPHA = 0.45;
const BLOCKED: ShapeColor = [0.95, 0.25, 0.2];
const SLOW: ShapeColor = [0.98, 0.72, 0.15];

export const passageCost = ({ passage, slowCost }: Pick<ToolSettings, 'passage' | 'slowCost'>): number =>
  (passage === 'blocked' ? 0 : passage === 'slow' ? slowCost : 1);

/**
 * Gives `value` to every cell within `radius` of the way from `(x0, z0)` to `(x1, z1)`, so that a quick
 * drag leaves no gaps, and always to the cells that way passes over. Gives the grid points it may have
 * touched.
 */
export function brushCells(
  cells: Uint8Array, terrain: Readonly<MapTerrain>, radius: number, x0: number, z0: number, x1: number, z1: number, value: number,
): HeightRect {
  const { width, depth, cellSize, originX, originZ } = terrain;
  const clamp = (v: number, most: number): number => Math.max(0, Math.min(most, v));
  // Half a cell or more, which is what the cell under the pointer needs
  const reach = Math.max(radius, cellSize * Math.SQRT1_2);
  const rect = {
    x0: clamp(Math.ceil((Math.min(x0, x1) - reach - originX) / cellSize), width),
    z0: clamp(Math.ceil((Math.min(z0, z1) - reach - originZ) / cellSize), depth),
    x1: clamp(Math.floor((Math.max(x0, x1) + reach - originX) / cellSize) + 1, width),
    z1: clamp(Math.floor((Math.max(z0, z1) + reach - originZ) / cellSize) + 1, depth),
  };
  const [dx, dz] = [x1 - x0, z1 - z0];
  const length = dx * dx + dz * dz;
  for (let iz = rect.z0; iz < rect.z1; iz++) {
    const pz = originZ + iz * cellSize;
    for (let ix = rect.x0; ix < rect.x1; ix++) {
      const px = originX + ix * cellSize;
      const t = length > 0 ? Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / length)) : 0;
      if (Math.hypot(px - x0 - t * dx, pz - z0 - t * dz) <= reach) cells[iz * width + ix] = value;
    }
  }
  return rect;
}

interface Quad {
  corners: [ShapePoint, ShapePoint, ShapePoint, ShapePoint];
  colour: ShapeColor;
}

/** The tinted ground: a quad for each cell that is not normal, or for each block of cells when there are many. */
export function passageQuads(cells: Uint8Array, terrain: Readonly<MapTerrain>, most = MAX_QUADS): Quad[] {
  const { width, depth, cellSize, originX, originZ } = terrain;
  for (let side = 1; ; side *= 2) {
    const quads: Quad[] = [];
    for (let bz = 0; bz < depth && quads.length <= most; bz += side) {
      for (let bx = 0; bx < width && quads.length <= most; bx += side) {
        const [x1, z1] = [Math.min(width, bx + side), Math.min(depth, bz + side)];
        let blocked = 0;
        let slow = 0;
        for (let iz = bz; iz < z1; iz++) {
          for (let ix = bx; ix < x1; ix++) {
            const cost = cells[iz * width + ix]!;
            if (cost === 0) blocked++;
            else if (cost > 1) slow++;
          }
        }
        if (!blocked && !slow) continue;
        // A cell reaches half way to its neighbours, and no further than the field
        const west = originX + Math.max(0, bx - 0.5) * cellSize;
        const east = originX + Math.min(width - 1, x1 - 0.5) * cellSize;
        const north = originZ + Math.max(0, bz - 0.5) * cellSize;
        const south = originZ + Math.min(depth - 1, z1 - 0.5) * cellSize;
        const at = (x: number, z: number): ShapePoint => [x, heightAt(terrain, x, z) + LIFT, z];
        quads.push({ corners: [at(west, north), at(east, north), at(east, south), at(west, south)], colour: blocked >= slow ? BLOCKED : SLOW });
      }
    }
    if (quads.length <= most) return quads;
  }
}

/** Draws the tint, made again only when the costs or the ground under them change. */
export function createPassageOverlay() {
  let made: { cells: Uint8Array; heights: Float32Array; version: number; quads: Quad[] } | null = null;
  return (shapes: ShapeList, cells: Uint8Array, terrain: Readonly<MapTerrain>, version: number): void => {
    if (!made || made.cells !== cells || made.heights !== terrain.heights || made.version !== version) {
      made = { cells, heights: terrain.heights, version, quads: passageQuads(cells, terrain) };
    }
    for (const { corners: [a, b, c, d], colour } of made.quads) {
      shapes.triangle(a, b, c, colour, ALPHA);
      shapes.triangle(a, c, d, colour, ALPHA);
    }
  };
}
