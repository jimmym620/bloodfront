// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { GroundPaint } from './ground_paint';
import { GroundScars } from './ground_scars';

const flat = (): number => 0;

function painted(): GroundPaint {
  const ground = new GroundPaint();
  ground.setMap({ originX: -50, originZ: -50, width: 100, depth: 100 });
  return ground;
}

const mud = (ground: GroundPaint, x: number, z: number): number => ground.sample(x, z).find((s) => s.layer === 'mud')?.weight ?? 0;

describe('ground scars', () => {
  test('blasts on the ground turn it to mud, more with each, and clear takes it back', () => {
    const ground = painted();
    ground.paint({ x: 20, z: 20, radius: 3, layer: 'road' });
    const before = ground.save();
    const scars = new GroundScars(ground);
    const blast = { x: 0, y: 0.2, z: 0, radius: 6 };
    scars.note([blast], flat);
    scars.step(0.3);
    const once = mud(ground, 0.5, 0.5);
    expect(once).toBeGreaterThan(0.25);
    for (let i = 0; i < 6; i++) {
      scars.note([blast], flat);
      scars.step(0.3);
    }
    expect(mud(ground, 0.5, 0.5)).toBeGreaterThan(0.9);
    expect(mud(ground, 20, 20)).toBe(0);
    scars.clear();
    expect(ground.save()).toEqual(before);
  });

  test('a blast in the air or a small one leaves nothing, and a map without paint stays without', () => {
    const ground = painted();
    const scars = new GroundScars(ground);
    scars.note([{ x: 0, y: 30, z: 0, radius: 6 }, { x: 0, y: 0, z: 0, radius: 0.5 }], flat);
    scars.step(1);
    expect(ground.active).toBe(false);
  });

  test('a layer the ground does not have is passed over', () => {
    const ground = painted();
    const scars = new GroundScars(ground, { layer: 'ash' });
    scars.note([{ x: 0, y: 0, z: 0, radius: 6 }], flat);
    scars.step(1);
    expect(ground.active).toBe(false);
  });
});
