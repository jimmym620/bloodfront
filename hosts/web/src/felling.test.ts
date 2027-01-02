// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { MAX_FALLING, PropFelling } from './felling';
import { axesOf } from './bodies';
import type { StaticPropInstance } from './renderer';
import { RENDER_UNIT_STRIDE_FLOATS } from './wasm';

const flat = (): number => 0;
const shape = () => ({ foot: [0, 0, 0] as const, height: 1, radius: 0.3 });
const tree = (x: number, z: number, more: Partial<StaticPropInstance> = {}): StaticPropInstance => ({
  meshId: 1, x, y: 0, z, sx: 4, sy: 8, sz: 4, breakable: {}, ...more,
});
const blast = (x: number, z: number, radius = 5, y = 0) => ({ x, y, z, radius });

function run(felling: PropFelling, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 60) felling.step(1 / 60);
}

/** The world direction of the prop's own up. */
function up(prop: StaticPropInstance): number[] {
  const axes = axesOf(prop.turn ?? [0, 0, 0, 1], new Float64Array(9));
  return [axes[3]!, axes[4]!, axes[5]!];
}

describe('felling props', () => {
  test('a blast near by lays a tree down away from it, and it stays', () => {
    const felling = new PropFelling(shape);
    const [near, far] = [tree(3, 0), tree(20, 0)];
    felling.setProps([near, far]);
    felling.topple([blast(0, 0)], flat);
    expect(felling.fallingCount).toBe(1);
    run(felling, 6);
    expect(felling.fallingCount).toBe(0);
    const lies = felling.drawn(near)!;
    const [x, y] = up(lies);
    expect(x!).toBeGreaterThan(0.6);
    expect(y!).toBeLessThan(0.4);
    expect(felling.drawn(far)).toBe(far);
    expect(felling.step(1 / 60)).toEqual([]);
  });

  test('only props marked breakable fall, and not for a blast high in the air', () => {
    const felling = new PropFelling(shape);
    felling.setProps([tree(1, 0, { breakable: undefined }), tree(-1, 0)]);
    felling.topple([blast(0, 0, 5, 40)], flat);
    expect(felling.brokenCount).toBe(0);
    felling.topple([blast(0, 0)], flat);
    expect(felling.brokenCount).toBe(1);
  });

  test('a gone prop leaves its stump, and reset stands it up again', () => {
    const felling = new PropFelling(shape);
    const stump = { meshId: 2, x: 1, y: 0, z: 0 };
    const post = tree(1, 0, { breakable: { gone: true, stump } });
    felling.setProps([post]);
    felling.topple([blast(0, 0)], flat);
    run(felling, 1);
    expect(felling.drawn(post)).toBeNull();
    expect(felling.takeStumps()).toEqual([stump]);
    expect(felling.takeStumps()).toBeNull();
    expect(felling.reset()).toEqual([post]);
    expect(felling.drawn(post)).toBe(post);
    expect(felling.takeStumps()).toEqual([]);
  });

  test('setting the same props again keeps them down, new ones stand', () => {
    const felling = new PropFelling(shape);
    const first = tree(1, 0);
    felling.setProps([first]);
    felling.topple([blast(0, 0)], flat);
    run(felling, 6);
    felling.setProps([first]);
    expect(felling.drawn(first)).not.toBe(first);
    const other = tree(1, 0);
    felling.setProps([other]);
    expect(felling.brokenCount).toBe(0);
    expect(felling.drawn(other)).toBe(other);
  });

  test('no more than the cap move at once', () => {
    const felling = new PropFelling(shape);
    const trees = Array.from({ length: MAX_FALLING * 2 }, (_, i) => tree((i % 20) * 0.5, Math.floor(i / 20) * 0.5));
    felling.setProps(trees);
    felling.topple([blast(5, 2, 40)], flat);
    expect(felling.fallingCount).toBe(trees.length);
    for (let i = 0; i < 40; i++) expect(felling.step(1 / 60).length).toBeLessThanOrEqual(MAX_FALLING);
    run(felling, 20);
    expect(felling.fallingCount).toBe(0);
  });

  test('a heavy vehicle that drives into a tree knocks it over, a soldier does not', () => {
    const units = (flags: number, size: number): Float32Array => {
      const data = new Float32Array(RENDER_UNIT_STRIDE_FLOATS);
      data.set([0, 0, 0, 0, size, size, size * 2], 0);
      data[15] = flags;
      return data;
    };
    const moving = 32;
    for (const [flags, size, falls] of [[moving | 8, 2, 0], [moving, 1, 0], [0, 3, 0], [moving, 3, 1]] as const) {
      const felling = new PropFelling(shape);
      felling.setProps([tree(1.4, 0)]);
      felling.crush(units(flags, size), 1, flat);
      expect(felling.brokenCount).toBe(falls);
    }
  });

  test('a tree on a rise leans on it', () => {
    const felling = new PropFelling(shape);
    const prop = tree(1, 0);
    felling.setProps([prop]);
    felling.topple([blast(0, 0)], (x) => (x > 3 ? 4 : 0));
    run(felling, 6);
    expect(up(felling.drawn(prop)!)[1]!).toBeGreaterThan(0.35);
  });
});
