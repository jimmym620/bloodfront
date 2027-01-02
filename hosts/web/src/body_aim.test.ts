// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
import { BODY_TURN_PER_TICK, BodyAim } from './body_aim';
import { FLAG_MOVING } from './clips';

const STRIDE = 22;
const SKINNED = 16;

/** One unit in slot 5, hull yaw 0, aiming a quarter turn away unless told otherwise. */
function unit({ mesh = SKINNED, moving = false, aim = Math.PI / 2 } = {}): Float32Array {
  const u = new Float32Array(STRIDE);
  u[11] = mesh;
  u[15] = (5 << 8) | (moving ? FLAG_MOVING : 0);
  u[16] = aim;
  return u;
}

function yawAt(body: BodyAim, tick: number, u = unit()): number {
  body.apply(u, 1, STRIDE, tick, (mesh) => mesh === SKINNED);
  return u[3]!;
}

test('a standing skinned unit faces its aim, turning there after it stops and back as it sets off', () => {
  const body = new BodyAim();
  expect(yawAt(body, 1, unit({ moving: true }))).toBe(0);
  expect(yawAt(body, 2)).toBeCloseTo(BODY_TURN_PER_TICK);
  // The same tick sent again does not turn it further.
  expect(yawAt(body, 2)).toBeCloseTo(BODY_TURN_PER_TICK);
  expect(yawAt(body, 4)).toBeCloseTo(BODY_TURN_PER_TICK * 3);
  expect(yawAt(body, 5)).toBeCloseTo(Math.PI / 2);
  expect(yawAt(body, 6, unit({ moving: true }))).toBeCloseTo(Math.PI / 2 - BODY_TURN_PER_TICK);
  for (let tick = 7; tick < 12; tick++) yawAt(body, tick, unit({ moving: true }));
  expect(yawAt(body, 12, unit({ moving: true }))).toBe(0);
});

test('it turns the short way round', () => {
  const body = new BodyAim();
  yawAt(body, 1, unit({ aim: 3 }));
  expect(yawAt(body, 2, unit({ aim: -3 }))).toBeCloseTo(-3);
});

test('units that turn a turret or have no skeleton keep their yaw, and a new unit is already turned', () => {
  const body = new BodyAim();
  expect(yawAt(body, 1, unit({ mesh: 0 }))).toBe(0);
  expect(yawAt(body, 2)).toBeCloseTo(Math.PI / 2);
  body.reset();
  expect(yawAt(body, 0)).toBeCloseTo(Math.PI / 2);
});
