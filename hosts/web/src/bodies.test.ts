// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { footOf, heightOf, looseBody, stepBody, throwBody, type GroundHeight, type LooseBody } from './bodies';
import { Solids } from './solids';
import { WreckManager } from './wrecks';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

const FLAT: GroundHeight = () => 0;
const UPRIGHT = [0, 0, 0, 1] as const;

function randomFrom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Steps until it rests; returns the seconds that took. */
function settle(b: LooseBody, ground: GroundHeight, most = 20): number {
  let t = 0;
  for (; t < most && !b.resting; t += 1 / 60) stepBody(b, 1 / 60, ground);
  return t;
}

describe('loose bodies', () => {
  test('a dropped box lands, and lies on the ground without sinking in or hovering', () => {
    const b = looseBody(0, 6, 0, 3, 2, 5, UPRIGHT);
    expect(settle(b, FLAT)).toBeLessThan(5);
    expect(b.y).toBeCloseTo(1, 1);
    expect(heightOf(b)).toBeCloseTo(2, 1);
    expect(footOf(b)[1]).toBeCloseTo(0, 1);
  });

  test('bodies thrown over rough ground all come to rest on it, for any seed', () => {
    const rough: GroundHeight = (x, z) => Math.sin(x * 0.35) * 1.2 + Math.cos(z * 0.5) * 0.8;
    const random = randomFrom(77);
    for (let k = 0; k < 150; k++) {
      const size = 0.5 + random() * 4;
      const x = random() * 60 - 30;
      const z = random() * 60 - 30;
      const b = looseBody(x, rough(x, z) + size / 2, z, size * (0.3 + random()), size, size * (0.4 + random()), UPRIGHT);
      throwBody(b, { x: x + random() * 2 - 1, y: rough(x, z), z: z + random() * 2 - 1, radius: 2 + random() * 7 }, random);
      expect(settle(b, rough)).toBeLessThan(16);
      const middle = b.y - rough(b.x, b.z);
      // Its middle is above ground, and no higher than if it stood on a corner.
      expect(middle).toBeGreaterThan(0);
      expect(middle).toBeLessThan(Math.hypot(b.hx, b.hy, b.hz) + 0.3);
      expect(Math.hypot(...b.turn)).toBeCloseTo(1, 5);
    }
  });

  test('a blast throws light things far and tanks hardly, always away from it', () => {
    const blast = { x: 0, y: 0, z: 0, radius: 6 };
    const soldier = looseBody(2, 0.9, 0, 0.9, 1.8, 0.9, UPRIGHT);
    const tank = looseBody(2, 1.2, 0, 3.4, 2.4, 5.8, UPRIGHT);
    const far = looseBody(40, 0.9, 0, 0.9, 1.8, 0.9, UPRIGHT);
    for (const b of [soldier, tank, far]) {
      throwBody(b, blast, () => 0.5);
      settle(b, FLAT);
    }
    expect(soldier.x).toBeGreaterThan(4.5);
    expect(tank.x).toBeGreaterThan(2);
    expect(tank.x).toBeLessThan(3);
    expect(far.x).toBeCloseTo(40, 1);
  });

  test('a body at rest stays put until the ground under it goes', () => {
    const b = looseBody(0, 1, 0, 2, 2, 2, UPRIGHT);
    settle(b, FLAT);
    const before = { ...b };
    for (let k = 0; k < 100; k++) stepBody(b, 1 / 60, FLAT);
    expect(b.y).toBe(before.y);
    const hole: GroundHeight = () => -1.5;
    settle(Object.assign(b, { resting: true }), hole);
    stepBody(b, 1 / 60, hole);
    expect(b.resting).toBe(false);
    settle(b, hole);
    expect(b.y).toBeCloseTo(-0.5, 1);
  });

  test('a frame of any length moves it about as far', () => {
    const ends = [1 / 144, 1 / 60, 1 / 30].map((dt) => {
      const b = looseBody(0, 1, 0, 1, 2, 1, UPRIGHT);
      b.vx = 6;
      b.vy = 5;
      b.wz = -3;
      for (let t = 0; t < 8 && !b.resting; t += dt) stepBody(b, dt, FLAT);
      return b.x;
    });
    expect(Math.max(...ends) - Math.min(...ends)).toBeLessThan(2.5);
    expect(Math.min(...ends)).toBeGreaterThan(4);
  });
});

describe('solid things', () => {
  const house = new Float32Array([10, 3, 0, 8, 6, 12, 0, -1]);
  const until = (b: LooseBody, solids: Solids, most = 20): void => {
    for (let t = 0; t < most && !b.resting; t += 1 / 60) stepBody(b, 1 / 60, FLAT, solids);
  };

  test('a wreck thrown at a building stops at its wall, at any angle and speed', () => {
    const random = randomFrom(5);
    for (let k = 0; k < 60; k++) {
      const solids = new Solids();
      solids.setBuildings(house);
      const turn = random() * Math.PI;
      const b = looseBody(-2, 1.5, random() * 6 - 3, 1 + random() * 2, 1 + random(), 1 + random() * 3, [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)]);
      b.vx = 8 + random() * 30;
      b.vy = random() * 4;
      until(b, solids);
      expect(b.resting).toBe(true);
      // The wall is at x = 6
      expect(b.x).toBeLessThan(6);
    }
  });

  test('one that falls on a roof lies there, and falls on when the building goes', () => {
    const solids = new Solids();
    solids.setBuildings(house);
    const b = looseBody(9, 12, 1, 2, 1, 3, UPRIGHT);
    until(b, solids);
    solids.track(b);
    expect(b.y).toBeCloseTo(6.5, 1);
    solids.setBuildings(house.slice());
    expect(b.resting).toBe(true);
    solids.setBuildings(new Float32Array(0));
    expect(b.resting).toBe(false);
    until(b, solids);
    expect(b.y).toBeCloseTo(0.5, 1);
  });

  test('boxes stack, and the upper ones come down when the lowest is taken away', () => {
    const solids = new Solids();
    const stack: LooseBody[] = [];
    const run = (): void => {
      for (let t = 0; t < 12; t += 1 / 60) {
        for (const b of stack) {
          stepBody(b, 1 / 60, FLAT, solids);
          solids.track(b);
        }
      }
    };
    for (const k of [0, 1, 2]) {
      stack.push(looseBody(k * 0.1, 0.8 + k, k * 0.07, 2, 1, 2, UPRIGHT));
      run();
    }
    stack.forEach((b, k) => expect(Math.abs(b.y - (0.5 + k))).toBeLessThan(0.1));
    solids.remove(stack.shift()!);
    run();
    // They move at the same time, and bodies that move do not touch
    stack.forEach((b, k) => expect(b.y).toBeLessThan(0.6 + k));
  });

  test('clearing forgets the bodies and keeps the buildings', () => {
    const solids = new Solids();
    solids.setBuildings(house);
    const b = looseBody(-20, 0.5, 0, 2, 1, 2, UPRIGHT);
    until(b, solids);
    solids.track(b);
    expect([solids.near(-20, 0, 1, []).length, solids.near(10, 0, 1, []).length]).toEqual([1, 1]);
    solids.clear();
    expect([solids.near(-20, 0, 1, []).length, solids.near(10, 0, 1, []).length]).toEqual([0, 1]);
  });
});

describe('wrecks that move', () => {
  interface Unit { tag: number; onFoot: boolean; x: number; y: number; z: number; mesh?: number; size?: number[] }
  const pack = (units: Unit[]): Float32Array => {
    const out = new Float32Array(units.length * RENDER_UNIT_STRIDE_FLOATS);
    units.forEach((u, k) => {
      out.set([u.x, u.y, u.z, 0, ...(u.onFoot ? [0.9, 1.8, 0.9] : u.size ?? [3, 2, 5]), 0, 0.2, 0.5, 0.9, u.mesh ?? 1], k * RENDER_UNIT_STRIDE_FLOATS);
      out[k * RENDER_UNIT_STRIDE_FLOATS + 15] = (u.onFoot ? 8 : 0) | (u.tag << 8);
    });
    return out;
  };
  const run = (wrecks: WreckManager, seconds: number, ground: GroundHeight) => {
    for (let t = 0; t < seconds; t += 1 / 60) wrecks.step(1 / 60, undefined, ground);
    return wrecks.instances;
  };

  test('an aircraft shot down falls on along its way, and soldiers fall over', () => {
    const wrecks = new WreckManager();
    const at = (k: number): Unit[] => [
      { tag: 1, onFoot: false, x: k * 0.5, y: 20, z: 0 },
      ...Array.from({ length: 40 }, (_, k) => ({ tag: 2 + k, onFoot: true, x: k * 3, y: 0, z: 30 })),
    ];
    wrecks.ingestUnits(1, pack(at(1)), 41);
    wrecks.ingestUnits(2, pack(at(2)), 41);
    wrecks.ingestUnits(3, pack([]), 0);
    const [plane, ...soldiers] = run(wrecks, 6, FLAT);
    // 15 m/s for the 2 s it takes to fall 20 m.
    expect(plane!.x).toBeGreaterThan(20);
    expect(plane!.y).toBeLessThan(4);
    expect(soldiers.length).toBe(40);
    for (const { turn } of soldiers) {
      const [x, , z] = turn!;
      // Its up axis points sideways now.
      expect(Math.abs(1 - 2 * (x * x + z * z))).toBeLessThan(0.3);
    }
  });

  test('a walking machine named to topple ends on its side, and one that is not stays up', () => {
    for (const size of [[4, 6, 4], [3, 5, 6], [7, 7, 5], [2, 9, 2]]) {
      const wrecks = new WreckManager();
      wrecks.setToppling([20]);
      const walkers = Array.from({ length: 40 }, (_, k): Unit => ({ tag: 1 + k, onFoot: false, x: k * 30, y: 0, z: 0, size, mesh: k % 2 ? 20 : 21 }));
      wrecks.ingestUnits(1, pack(walkers), 40);
      wrecks.ingestUnits(2, pack([]), 0);
      run(wrecks, 8, FLAT).forEach(({ turn }, k) => {
        const [x, , z] = turn!;
        const up = Math.abs(1 - 2 * (x * x + z * z));
        if (k % 2) expect(up).toBeLessThan(0.3);
        else expect(up).toBeGreaterThan(0.95);
      });
    }
  });

  test('an aircraft comes down where it was heading, whatever goes off around it', () => {
    const land = (blast: boolean): number[] => {
      const wrecks = new WreckManager();
      wrecks.step(0, undefined, FLAT);
      const plane = (x: number): Unit => ({ tag: 1, onFoot: false, x, y: 30, z: 0 });
      wrecks.ingestUnits(1, pack([plane(0)]), 1);
      wrecks.ingestUnits(2, pack([plane(0.5)]), 1);
      wrecks.ingestUnits(3, pack([]), 0);
      if (blast) wrecks.throwBy([{ x: 0, y: 29, z: 1, radius: 9 }]);
      const [wreck] = run(wrecks, 2, FLAT);
      // It spins on the way
      expect(Math.abs(wreck!.turn![1])).toBeGreaterThan(0.1);
      return [wreck!.x, wreck!.z];
    };
    expect(land(true)).toEqual(land(false));
  });

  test('a blast throws the bodies near it, also those that lay there before', () => {
    const wrecks = new WreckManager();
    wrecks.ingestUnits(1, pack([{ tag: 1, onFoot: true, x: 2, y: 0, z: 0 }, { tag: 2, onFoot: true, x: 60, y: 0, z: 0 }]), 2);
    wrecks.ingestUnits(2, pack([]), 0);
    const before = run(wrecks, 4, FLAT).map((w) => w.x);
    wrecks.throwBy([{ x: 0, y: 0, z: 0, radius: 6 }]);
    const after = run(wrecks, 4, FLAT).map((w) => w.x);
    expect(after[0]! - before[0]!).toBeGreaterThan(1.5);
    expect(after[1]!).toBe(before[1]!);
  });
});
