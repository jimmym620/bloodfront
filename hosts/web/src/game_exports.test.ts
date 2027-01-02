// A game's JSON export writes into a buffer the host must size for it.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { expect, test } from 'bun:test';
import { WasmSim } from './wasm';

test('grows the buffer until a long JSON export fits', () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const text = JSON.stringify({ names: 'x'.repeat(9000) });
  const bytes = new TextEncoder().encode(text);
  const offered: number[] = [];
  const sim = Object.assign(Object.create(WasmSim.prototype), {
    handle: 7n,
    scratchU8: { ptr: 0, bytes: 0 },
    decoder: new TextDecoder(),
    exports: {
      memory,
      blood_alloc: () => 64,
      blood_free: () => {},
      // Three declared parameters, as WASM reports for `(handle, mut out: [u8])`.
      bf_names: (_handle: bigint, ptr: number, len: number) => {
        offered.push(len);
        if (len >= bytes.length) new Uint8Array(memory.buffer).set(bytes, ptr);
        return bytes.length;
      },
    },
  }) as WasmSim;
  expect(sim.readExportJson('bf_names', [])).toEqual(JSON.parse(text));
  expect(offered).toHaveLength(2);
  expect(offered[1]).toBeGreaterThanOrEqual(bytes.length);
});
