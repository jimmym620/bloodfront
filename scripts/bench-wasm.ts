#!/usr/bin/env bun
// Times the WebAssembly simulation, which runs on one thread, one JSON object per line.
//   ./scripts/build-wasm.sh examples/skirmish_demo
//   bun scripts/bench-wasm.ts [--units 10000,20000,40000] [--ticks 40] [--field] [--seed 1] [--warmup 60]
// Without --field the demo's own small map is packed by the host's stress wave. With it the
// armies fight on the large generated field of `bloodfront bench --field`; the same seed gives
// the same battle there, so its state hash should match the native one. --warmup 300 times the thick of
// the fight, when shells change the ground every tick.
import { parseArgs } from 'node:util';
import { SimHost } from '../hosts/web/src/sim_worker';
import { WasmSim } from '../hosts/web/src/wasm';

const { values } = parseArgs({
  options: {
    units: { type: 'string', default: '10000,20000,40000' },
    ticks: { type: 'string', default: '40' },
    seed: { type: 'string', default: '1' },
    field: { type: 'boolean', default: false },
    /** `FIELD_WARMUP_TICKS` of engine/qa/field.blood. */
    warmup: { type: 'string', default: '60' },
  },
});
const ticks = Number(values.ticks);
const seed = BigInt(values.seed);
const wasm = new URL('../hosts/web/public/bloodfront_sim.wasm', import.meta.url);

/** Mean and slowest tick in ms. */
function time(step: (ticks: number) => void): [number, number] {
  let total = 0;
  let slowest = 0;
  for (let i = 0; i < ticks; i++) {
    const start = performance.now();
    step(1);
    const ms = performance.now() - start;
    total += ms;
    slowest = Math.max(slowest, ms);
  }
  return [total / ticks, slowest];
}

for (const units of values.units.split(',').map(Number)) {
  let ms: number;
  let slowest: number;
  let hash: bigint;
  if (values.field) {
    // A fresh instance, so that one size's memory does not slow the next.
    const { instance } = await WebAssembly.instantiate(await Bun.file(wasm).arrayBuffer(), {});
    const w = instance.exports as any;
    w.__wasm_call_ctors?.();
    const handle = w.bf_create_field(seed, units);
    if (handle === 0n) throw new Error('bf_create_field returned no battle');
    w.bf_step_fast(handle, Number(values.warmup));
    [ms, slowest] = time((n) => w.bf_step_fast(handle, n));
    hash = w.bf_state_hash(handle);
  } else {
    const sim = await WasmSim.load(wasm.href, seed);
    new SimHost(sim).spawnStressWave(units / 2);
    [ms, slowest] = time((n) => sim.stepFast(n));
    hash = sim.stateHash();
  }
  console.log(JSON.stringify({
    units, ticks, field: values.field, ms_per_tick: Number(ms.toFixed(3)), slowest_ms: Number(slowest.toFixed(3)),
    state_hash: BigInt.asUintN(64, hash).toString(16).padStart(16, '0'),
  }));
}
