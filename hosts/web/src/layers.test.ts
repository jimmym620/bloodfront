// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { decodeLayers } from './layers';
import { WasmSim } from './wasm';

/** A `WasmSim` over nothing but `exports`. */
const wasm = (exports: object): WasmSim => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  return Object.assign(Object.create(WasmSim.prototype), {
    exports: { memory, blood_alloc: () => 1024, blood_free: () => 1, ...exports },
    handle: 1n,
    scratchF32: { ptr: 0, bytes: 0 },
    memory,
  }) as WasmSim;
};

describe('map layers', () => {
  test('water is a level, or none', () => {
    expect(decodeLayers(new Float32Array([1, -2.5])).water).toBe(-2.5);
    expect(decodeLayers(new Float32Array([0, 0])).water).toBeNull();
  });

  test('decks come as they lie in the simulation', () => {
    const { decks } = decodeLayers(new Float32Array([
      0, 0, 2,
      -5, 1, 0, 5, 2, 0, 7, 0.5, 0, 9, 1, 1, 2, 0.5, 9, 2, 2.5, 0.75, 0.5,
      0, 0, 0, 9, 0, 0, 6, 0.5, 4, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0,
    ]));
    expect(decks).toEqual([
      {
        from: [-5, 1, 0], to: [5, 2, 0], width: 7, thickness: 0.5, headroom: 0, mesh: 9, standing: true, open: [true, false],
        piers: { rows: 2, first: 0.5, spacing: 9, columns: 2, reach: 2.5, width: 0.75, depth: 0.5 },
      },
      {
        from: [0, 0, 0], to: [9, 0, 0], width: 6, thickness: 0.5, headroom: 4, mesh: 0, standing: false, open: [true, true],
        piers: { rows: 0, first: 0, spacing: 0, columns: 0, reach: 0, width: 0, depth: 0 },
      },
    ]);
  });

  test('a build that predates them has none', () => {
    expect(wasm({}).readLayers()).toBeNull();
  });

  test('they come out of the simulation as written', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const sim = wasm({
      memory,
      bf_layer_floats: () => 2,
      bf_write_layers: (_: bigint, ptr: number, len: number) => {
        new Float32Array(memory.buffer, ptr, len).set([1, 4]);
        return 2;
      },
    });
    expect(Array.from(sim.readLayers()!)).toEqual([1, 4]);
  });
});
