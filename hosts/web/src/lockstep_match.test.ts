// The lockstep match against the real `SimClient` and `LockstepClient`, with a stand-in simulation
// worker and socket.

// @ts-ignore -- bun:test is provided by the Bun test runner at runtime
import { describe, expect, test } from 'bun:test';
import { pumpWhileHidden } from './hidden_pump';
import { LockstepMatch, type MatchHooks } from './lockstep_match';
import { MatchGuard } from './match_guard';
import { LockstepClient, bytesToBase64 } from './net';
import { applyNetCommand } from './net_commands';
import { SimClient, type SimWorkerLike } from './sim_client';
import { FRAME_STREAMS, type WorkerRequest } from './sim_worker';
import { SPECTATOR_FACTION, formatStateHash } from './wasm';

const HASH = 0xabn;
const TURN_SEC = 0.1;
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

function frame(): Record<string, unknown> {
  const out: Record<string, unknown> = { tick: 0, stateHash: HASH, chunks: [], terrainVersion: 0n, obstacleCount: 0 };
  for (const stream of FRAME_STREAMS) out[stream] = new Float32Array(0);
  return out;
}

/** A `SimClient` whose worker records the calls and ticks it is sent. */
async function fakeSim(snapshotLoads = true) {
  const calls: [string, ...unknown[]][] = [];
  const worker: SimWorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => {},
    postMessage: (msg: WorkerRequest) => {
      let value: unknown = 1;
      if (msg.type === 'init') {
        value = { initialFrame: frame(), initialChunks: [], customMeshUris: [] };
      } else if (msg.type === 'tick') {
        calls.push(['tick', msg.req.steps]);
        value = frame();
      } else {
        calls.push([msg.method, ...msg.args]);
        if (msg.method === 'reset') value = frame();
        if (msg.method === 'loadSnapshot') value = snapshotLoads ? frame() : null;
        if (msg.method === 'saveSnapshot') value = { bytes: new Uint8Array([1]), tick: 0, stateHash: HASH };
      }
      queueMicrotask(() => worker.onmessage?.({ data: { type: 'ok', id: msg.id, value } } as MessageEvent));
    },
  };
  const sim = await SimClient.load('/sim.wasm', { useWorker: true, createWorker: () => worker, nativeInvoke: null });
  return { sim, calls, names: () => calls.map((c) => c[0]) };
}

class FakeSocket {
  readyState = 0;
  readonly sent: Record<string, unknown>[] = [];
  private readonly listeners = new Map<string, ((ev: unknown) => void)[]>();
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  private emit(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  open(): void {
    this.readyState = 1;
    this.emit('open');
  }
  receive(msg: object): void {
    this.emit('message', { data: JSON.stringify(msg) });
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  ofType(type: string): Record<string, unknown>[] {
    return this.sent.filter((m) => m.type === type);
  }
}

async function harness(options: { snapshotLoads?: boolean } = {}) {
  const fake = await fakeSim(options.snapshotLoads);
  const toasts: string[] = [];
  const stopped: string[] = [];
  const sockets: FakeSocket[] = [];
  const clock = { now: 0 };
  const guard = new MatchGuard((what: string) => toasts.push(what));
  fake.sim.guard = guard;
  const hooks: MatchHooks = {
    stepTurn: () => {
      fake.sim.requestTick({
        steps: 6, dtSec: 0, useFastStep: false, wantOrders: false, wantLos: false,
        wantVision: false, wantHud: false, wantHash: true,
      });
    },
    onToast: (msg) => toasts.push(msg),
    onStateChange: () => {},
    onStopped: (title) => stopped.push(title),
    onJoined: () => {},
    onResynced: () => {},
  };
  const match = new LockstepMatch(fake.sim, guard, hooks, TURN_SEC, (handlers) =>
    new LockstepClient('ws://relay', 'room', 1, handlers, {
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket as never;
      },
      now: () => clock.now,
    }),
  );
  fake.sim.onFrame = () => match.onFrame();
  const socket = () => sockets.at(-1)!;
  const join = async (player = 1, currentTurn = 0) => {
    socket().open();
    socket().receive({ type: 'joined', room: 'room', player, token: `t${player}`, seed: 5, currentTurn });
    await settle();
  };
  const commit = (turn: number, commands: object[] = []) =>
    socket().receive({ type: 'turn_commit', turn, commands });
  const run = async () => {
    match.pump(TURN_SEC);
    await settle();
  };
  const snapshot = async (turn: number, stateHash = formatStateHash(HASH)) => {
    socket().receive({
      type: 'snapshot_sync', turn, stateHash, snapshotBase64: bytesToBase64(new Uint8Array([1])),
    });
    await settle();
  };
  const desync = (turn: number) =>
    socket().receive({ type: 'desync', turn, hashes: { '0': 'AA', '1': 'BB' } });
  return { ...fake, match, guard, toasts, stopped, sockets, socket, clock, join, commit, run, snapshot, desync };
}

describe('local changes during a lockstep match', () => {
  test('nothing outside a committed turn changes the battle', async () => {
    const { sim, guard, calls, toasts } = await fakeSim().then(async (f) => {
      const toasts: string[] = [];
      const guard = new MatchGuard((what: string) => toasts.push(what));
      guard.locked = true;
      f.sim.guard = guard;
      return { ...f, guard, toasts };
    });
    await sim.setFogOfWar(true);
    await sim.sculptTerrain(0, 0, 1, 1, 0);
    await sim.setParam('a=b');
    await sim.spaceStep(1);
    await sim.orderStop();
    expect(await sim.loadSnapshot(new Uint8Array([1]))).toBeNull();
    await expect(sim.reset()).rejects.toThrow('lockstep');
    const tick = { dtSec: 0, useFastStep: false, wantOrders: false, wantLos: false, wantVision: false, wantHud: false, wantHash: false };
    expect(sim.requestTick({ ...tick, steps: 1 })).toBe(false);
    expect(calls).toEqual([]);
    expect(toasts.length).toBe(8);

    // Selection, the galaxy map and redraws stay local.
    await sim.setPlayerFaction(0);
    await sim.galaxyStep(1);
    expect(sim.requestTick({ ...tick, steps: 0 })).toBe(true);
    expect(calls.map((c) => c[0])).toEqual(['setPlayerFaction', 'galaxyStep', 'tick']);
    expect(guard.allow('RESET')).toBe(false);
  });
});

describe('committed commands', () => {
  test('act for the relay-assigned player, whatever faction they claim', async () => {
    const { sim, calls } = await fakeSim();
    applyNetCommand(sim, { kind: 'SetFacing', yaw: 1, entityIds: ['7'], faction: 0, player: 1 });
    applyNetCommand(sim, { kind: 'FocusTarget', target: '9', entityIds: ['7'], faction: 0, player: 1 });
    applyNetCommand(sim, { kind: 'QueueTrain', structureKind: 2, unitKind: 3, faction: 0, player: 1 });
    expect(calls).toEqual([
      ['orderFacingUnitsFor', 1, [7n], 1],
      ['orderFocusUnitsFor', 1, [7n], 9n],
      ['queueTrainFor', 1, 2, 3],
    ]);
  });

  test('carry a game command to the units it lists, or to none', async () => {
    const { sim, calls } = await fakeSim();
    applyNetCommand(sim, { kind: 'Game', code: 7, arg: '4294967297', x: 3, z: -4, entityIds: ['7'], faction: 0, player: 1 });
    applyNetCommand(sim, { kind: 'Game', code: 8, player: 1 });
    applyNetCommand(sim, { kind: 'Game', code: 9 });
    // Nothing readable to act on: dropped, not turned into a command for no unit.
    applyNetCommand(sim, { kind: 'Game', code: 7, entityIds: ['x'], player: 1 });
    applyNetCommand(sim, { kind: 'Game', code: 7, arg: 'x', player: 1 });
    expect(calls).toEqual([
      ['gameCommandFor', 1, [7n], 7, 4294967297n, 3, -4],
      ['gameCommandFor', 1, [], 8, 0n, 0, 0],
      ['gameCommandFor', SPECTATOR_FACTION, [], 9, 0n, 0, 0],
    ]);
  });

  test('never fall back to the local selection', async () => {
    const { sim, calls } = await fakeSim();
    applyNetCommand(sim, { kind: 'Stop', player: 1 });
    applyNetCommand(sim, { kind: 'SetFacing', yaw: 1, player: 1 });
    expect(calls).toEqual([
      ['orderStopUnitsFor', 1, []],
      ['orderFacingUnitsFor', 1, [], 1],
    ]);
  });
});

describe('lockstep match', () => {
  test('runs one committed turn per pump and submits the next', async () => {
    const m = await harness();
    await m.join();
    await m.run();
    expect(m.socket().ofType('turn_cmds').map((c) => c.turn)).toEqual([0]);
    m.commit(0, [{ kind: 'Stop', entityIds: ['3'], player: 0 }]);
    await m.run();
    expect(m.calls.slice(1)).toEqual([['orderStopUnitsFor', 0, [3n]], ['tick', 6]]);
    expect(m.socket().ofType('turn_cmds').map((c) => c.turn)).toEqual([0, 1]);
  });

  test('a disconnected client stops simulating, then rejoins its slot', async () => {
    const m = await harness();
    await m.join();
    m.commit(0);
    m.socket().close();
    await m.run();
    expect(m.names()).toEqual(['reset']);
    expect(m.match.state).toBe('reconnecting');

    m.clock.now = 400;
    await m.run();
    expect(m.sockets.length).toBe(1);
    m.clock.now = 600;
    await m.run();
    expect(m.sockets.length).toBe(2);
    await m.join(1, 4);
    expect(m.socket().ofType('join')[0]).toMatchObject({ token: 't1' });
    expect(m.socket().ofType('request_snapshot').length).toBe(1);

    // Nothing runs until the host's snapshot is in.
    m.commit(4);
    await m.run();
    expect(m.names()).not.toContain('tick');
    await m.snapshot(4);
    expect(m.match.state).toBe('running');
    await m.run();
    expect(m.names()).toContain('tick');
    expect(m.socket().ofType('turn_cmds').map((c) => c.turn)).toEqual([4, 5]);
  });

  test('a joiner whose snapshot does not load leaves the room', async () => {
    const m = await harness({ snapshotLoads: false });
    await m.join(1, 3);
    await m.snapshot(3);
    expect(m.match.state).toBe('stopped');
    expect(m.stopped).toEqual(['Lockstep Sync Failed']);
    expect(m.socket().readyState).toBe(3);
  });

  test('a full room stops the client instead of retrying', async () => {
    const m = await harness();
    m.socket().open();
    m.socket().receive({ type: 'join_rejected', reason: 'room_full' });
    m.clock.now = 60_000;
    await m.run();
    expect(m.sockets.length).toBe(1);
    expect(m.match.state).toBe('stopped');
  });

  test('a desync halts the client, which resyncs from the host', async () => {
    const m = await harness();
    await m.join();
    m.desync(0);
    m.commit(0);
    await m.run();
    expect(m.names()).toEqual(['reset']);
    expect(m.match.state).toBe('resyncing');
    expect(m.socket().ofType('request_snapshot').length).toBe(1);
    await m.snapshot(0);
    await m.run();
    expect(m.names()).toContain('tick');
    expect(m.stopped).toEqual([]);

    // Differing again at once: resyncing does not help.
    m.desync(1);
    expect(m.match.state).toBe('stopped');
    expect(m.stopped).toEqual(['Lockstep Desync']);
  });

  test('the host plays on when a peer desyncs', async () => {
    const m = await harness();
    await m.join(0);
    m.desync(0);
    expect(m.match.state).toBe('running');
    expect(m.socket().ofType('request_snapshot')).toEqual([]);
  });
});

describe('hidden page', () => {
  test('is pumped by a worker while hidden only', () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    let pumps = 0;
    let live: { onmessage: ((ev: MessageEvent) => void) | null } | null = null;
    pumpWhileHidden(doc, () => pumps++, () => {
      const worker = { onmessage: null as ((ev: MessageEvent) => void) | null, terminate: () => (live = null) };
      live = worker;
      return worker;
    });
    const show = (hidden: boolean) => {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event('visibilitychange'));
    };
    const started = () => live as { onmessage: ((ev: MessageEvent) => void) | null } | null;
    expect(started()).toBeNull();
    show(true);
    started()!.onmessage!({} as MessageEvent);
    expect(pumps).toBe(1);
    show(false);
    expect(started()).toBeNull();
  });
});
