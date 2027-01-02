// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { CONTACT_SIDES, contactIndices, contactSize, orderContacts } from './contact';

describe('contact shadows', () => {
  test('each size of patch is whole cells, split as the terrain splits them', () => {
    const { indices, first, count } = contactIndices();
    CONTACT_SIDES.forEach((side, size) => {
      expect(count[size]).toBe(6 * side * side);
      const cells = [...indices.subarray(first[size]!, first[size]! + count[size]!)];
      expect(cells.every((v) => v >> 10 === size && (v & 31) <= side && ((v >> 5) & 31) <= side)).toBe(true);
      // The first cell: the diagonal runs from (1, 0) to (0, 1), as in the terrain's chunks
      expect(cells.slice(0, 6).map((v) => [v & 31, (v >> 5) & 31])).toEqual([[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]);
    });
  });

  test('a patch is covered however the unit is turned and wherever it stands', () => {
    for (const cell of [2, 4]) {
      for (const [width, length] of [[1, 1], [4, 9], [11, 15]] as const) {
        const side = CONTACT_SIDES[contactSize(width, length, cell)]!;
        for (let yaw = 0; yaw < 3.2; yaw += 0.1) {
          const a = width * 0.7 + 0.35;
          const b = length * 0.7 + 0.35;
          const extent = Math.abs(Math.cos(yaw)) * a + Math.abs(Math.sin(yaw)) * b;
          for (let x = 0; x < cell; x += cell / 16) {
            expect(Math.ceil((x + extent) / cell) - Math.floor((x - extent) / cell)).toBeLessThanOrEqual(side);
          }
        }
      }
    }
  });

  test('infantry is drawn with the fewest cells', () => {
    expect(contactSize(1, 1, 2)).toBe(0);
    expect(contactSize(11, 15, 2)).toBeGreaterThan(contactSize(4, 9, 2));
  });

  test('units are sorted by size of patch and keep their order within it', () => {
    const stride = 8;
    const units = new Float32Array(4 * stride);
    [1, 8, 1, 8].forEach((width, i) => units.set([width, 0, width], i * stride + 4));
    const order = new Uint32Array(4);
    const counts = orderContacts(units, 4, stride, 2, order, new Uint8Array(4));
    expect(counts).toEqual([2, 0, 2, 0]);
    expect([...order]).toEqual([0, 2, 1, 3]);
  });
});
