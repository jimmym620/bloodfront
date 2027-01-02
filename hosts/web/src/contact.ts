// Contact shadows are made of the terrain's own cells under a unit, so they lie on the ground on any
// slope. This sorts units by how many cells their patch can cover, and builds the cells to draw them
// with. The shader half is `contact_vs` in tactical.wgsl.

/**
 * Cells along one side that a patch is drawn with, smallest first. A patch that spans more than the
 * last takes larger steps. Keep in sync with `CONTACT_SIDES` in tactical.wgsl.
 */
export const CONTACT_SIDES = [3, 6, 12, 24] as const;

/** How far past a unit's half width and length its patch reaches. As `CONTACT_REACH` in tactical.wgsl. */
const REACH_SHARE = 0.4;
const REACH_METRES = 0.35;

/** Where a unit record of the render stream has its width and length. */
const SCALE_X = 4;
const SCALE_Z = 6;

/**
 * The indices of every size of patch, one after another. An index is not a place in a vertex buffer
 * but says which corner of the patch's cells it is: x in bits 0 to 4, z in bits 5 to 9, and the
 * size in bits 10 and 11. Cells are split as the terrain splits them.
 */
export function contactIndices(): { indices: Uint16Array; first: number[]; count: number[] } {
  const count = CONTACT_SIDES.map((side) => 6 * side * side);
  const first = count.map((_, size) => count.slice(0, size).reduce((a, b) => a + b, 0));
  const indices = new Uint16Array(first[first.length - 1]! + count[count.length - 1]!);
  const corners = [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]] as const;
  let at = 0;
  CONTACT_SIDES.forEach((side, size) => {
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        for (const [dx, dz] of corners) indices[at++] = (x + dx) | ((z + dz) << 5) | (size << 10);
      }
    }
  });
  return { indices, first, count };
}

/** Which of `CONTACT_SIDES` covers a unit of this width and length, however it is turned. */
export function contactSize(width: number, length: number, cellSize: number): number {
  const reach = Math.hypot(width * 0.5 * (1 + REACH_SHARE) + REACH_METRES, length * 0.5 * (1 + REACH_SHARE) + REACH_METRES);
  const cells = Math.ceil((2 * reach) / cellSize) + 1;
  let size = 0;
  while (size < CONTACT_SIDES.length - 1 && cells > CONTACT_SIDES[size]!) size++;
  return size;
}

/**
 * Writes the numbers of the first `count` units into `order`, those of each size together, and
 * returns how many there are of each. `sizes` is working space of at least `count` bytes.
 */
export function orderContacts(
  units: Float32Array, count: number, stride: number, cellSize: number,
  order: Uint32Array, sizes: Uint8Array,
): number[] {
  const of = CONTACT_SIDES.map(() => 0);
  for (let i = 0; i < count; i++) {
    const at = i * stride;
    const size = contactSize(units[at + SCALE_X]!, units[at + SCALE_Z]!, cellSize);
    sizes[i] = size;
    of[size]!++;
  }
  let start = 0;
  const next = of.map((n) => {
    const from = start;
    start += n;
    return from;
  });
  for (let i = 0; i < count; i++) order[next[sizes[i]!]!++] = i;
  return of;
}
