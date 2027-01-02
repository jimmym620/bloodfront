// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
import { DEFAULT_CAMERA_LIMITS } from './camera';
import { SHAPE_VERTEX_FLOATS, ShapeList } from './shapes';

test('shapes fill line and triangle lists, each vertex with its colour and alpha', () => {
  const shapes = new ShapeList(() => true);
  shapes.line([0, 1, 2], [3, 4, 5], [1, 0.5, 0], 0.75);
  expect(shapes.lines.count).toBe(2);
  expect(Array.from(shapes.lines.data.slice(0, SHAPE_VERTEX_FLOATS * 2))).toEqual([0, 1, 2, 1, 0.5, 0, 0.75, 3, 4, 5, 1, 0.5, 0, 0.75]);
  shapes.ring([0, 0, 0], 2, [1, 1, 1], 1, 8);
  expect(shapes.lines.count).toBe(2 + 16);
  shapes.triangle([0, 0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], 0.5);
  shapes.dome([0, 0, 0], 4, [0, 0, 1], 0.3, { segments: 6, rings: 3 });
  // Two triangles a side in each band, one in the top band.
  expect(shapes.triangles.count).toBe(3 + 6 * (2 * 2 + 1) * 3);
  shapes.clear();
  expect(shapes.lines.count + shapes.triangles.count).toBe(0);
});

test('a shape outside the view is left out', () => {
  const shapes = new ShapeList((x) => x < 100);
  shapes.ring([500, 0, 0], 5, [1, 1, 1], 1);
  shapes.dome([500, 0, 0], 5, [1, 1, 1]);
  shapes.line([500, 0, 0], [510, 0, 0], [1, 1, 1], 1);
  shapes.triangle([500, 0, 0], [510, 0, 0], [500, 0, 9], [1, 1, 1], 1);
  expect(shapes.lines.count + shapes.triangles.count).toBe(0);
});

test('the default camera limits are the engine demo\'s', () => {
  expect(DEFAULT_CAMERA_LIMITS).toMatchObject({ minDistance: 18, maxDistance: 310, fovDegrees: 42, far: 950 });
});
