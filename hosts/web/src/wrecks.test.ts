// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { EMPTY_TICK_PROFILE } from './profiler';
import { ByteReader, ByteWriter, decodeFrame } from './sim_client';
import { SimHost, type TickRequest } from './sim_worker';
import { RENDER_UNIT_STRIDE_FLOATS, WasmSim } from './wasm';
import { WreckManager, leanToTurn } from './wrecks';

/** Units with the given slot tags, on foot. */
function frame(...tags: number[]): [Float32Array, number] {
  const data = new Float32Array(tags.length * RENDER_UNIT_STRIDE_FLOATS);
  tags.forEach((tag, i) => data.set([i, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, (tag << 8) | 8], i * RENDER_UNIT_STRIDE_FLOATS));
  return [data, tags.length];
}

const tick: TickRequest = {
  steps: 1,
  dtSec: 0,
  useFastStep: true,
  wantOrders: false,
  wantLos: false,
  wantVision: false,
  wantHud: false,
  wantHash: false,
  terrainVersionKnown: 0n,
  obstacleCountKnown: 0,
};

describe('wrecks come from deaths', () => {
  test('a unit that vanishes into the Fog of War leaves none', () => {
    const wrecks = new WreckManager();
    wrecks.noteDeaths([]);
    wrecks.ingestUnits(1, ...frame(1, 2));
    wrecks.noteDeaths([]);
    wrecks.ingestUnits(2, ...frame(1));
    expect(wrecks.count).toBe(0);
  });

  test('a listed unit leaves one, even if its slot is already reused', () => {
    const wrecks = new WreckManager();
    wrecks.ingestUnits(1, ...frame(1, 2, 3));
    wrecks.noteDeaths([2]);
    // A list from an earlier packet of the same gap still counts.
    wrecks.noteDeaths([3]);
    wrecks.ingestUnits(2, ...frame(1, 3));
    expect(wrecks.count).toBe(2);
    wrecks.ingestUnits(3, ...frame(1, 3));
    expect(wrecks.count).toBe(2);
  });

  test('a death of a unit never drawn leaves none', () => {
    const wrecks = new WreckManager();
    wrecks.ingestUnits(1, ...frame(1));
    wrecks.noteDeaths([9]);
    wrecks.ingestUnits(2, ...frame(1));
    expect(wrecks.count).toBe(0);
  });

  test('without a death list every vanished unit still leaves one', () => {
    const wrecks = new WreckManager();
    wrecks.ingestUnits(1, ...frame(1, 2));
    wrecks.ingestUnits(2, ...frame(1));
    expect(wrecks.count).toBe(1);
  });
});

describe('death lists reach the host', () => {
  function wasm(exports: Record<string, unknown>): WasmSim {
    const sim = Object.create(WasmSim.prototype) as Record<string, unknown>;
    Object.assign(sim, { exports, handle: 1n, scratchF32: {}, ensureScratch: () => 0 });
    return sim as unknown as WasmSim;
  }

  test('from a WASM build, or null from an older one', () => {
    const memory = { buffer: new ArrayBuffer(16) };
    const sim = wasm({
      memory,
      bf_death_count: () => 2,
      bf_drain_deaths: () => {
        new Uint32Array(memory.buffer).set([5, 6]);
        return 2;
      },
    });
    expect(Array.from(sim.drainDeaths()!)).toEqual([5, 6]);
    expect(wasm({}).drainDeaths()).toBeNull();
  });

  test('in frame packets from the sim host', () => {
    const empty = { data: new Float32Array(0), count: 0 };
    const sim = {
      stepFast: () => {},
      terrainVersion: () => 0n,
      obstacleCount: () => 0,
      readRenderUnits: () => empty,
      readVfx: () => empty,
      drainAudioCues: () => empty,
      drainDeaths: () => new Uint32Array([4]),
      readTickProfile: () => EMPTY_TICK_PROFILE,
      tick: () => 1n,
    } as unknown as WasmSim;
    expect(Array.from(new SimHost(sim).tick(tick).deaths!)).toEqual([4]);
  });

  test('from the native server, or null from an older one', () => {
    const reply = (deaths: number[] | null) => {
      const w = new ByteWriter().u64(1n).u64(0n).u32(0).f32(0).u64(0n).u32(0);
      // Units, VFX, order lines, audio cues and chunks; no heights or obstacles; LOS, vision, HUD.
      w.u32(0).u32(0).u32(0).u32(0).u32(0).u8(0).u8(0).u32(0).u32(0).u32(0);
      for (let i = 0; i < 8; i++) w.u32(0);
      if (deaths) {
        w.u32(deaths.length);
        for (const tag of deaths) w.u32(tag);
      }
      return decodeFrame(new ByteReader(w.finish()), tick).deaths;
    };
    expect(Array.from(reply([3, 70000])!)).toEqual([3, 70000]);
    expect(reply(null)).toBeNull();
  });
});

test('a wreck keeps the lean of its unit', () => {
  const wrecks = new WreckManager();
  const [units, count] = frame(1);
  units.set([0.3, -0.4], 20);
  wrecks.ingestUnits(1, units, count);
  wrecks.ingestUnits(2, ...frame());
  const [x, y, z, w] = wrecks.step(0.01)[0]!.turn!;
  // Where the quaternion takes straight up
  const up = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  [0.3, Math.sqrt(0.75), -0.4].forEach((v, i) => expect(up[i]).toBeCloseTo(v, 6));
  expect(leanToTurn(0, 0).map(Math.abs)).toEqual([0, 0, 0, 1]);
});
