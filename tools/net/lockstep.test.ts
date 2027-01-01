import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { startLockstepServer } from './lockstep-relay';

type Msg = Record<string, unknown> & { type: string };

let server: ReturnType<typeof startLockstepServer>;
const open: Peer[] = [];

/** A raw protocol client. `next(type)` takes the oldest unread message of that type. */
class Peer {
  player = -1;
  readonly unread: Msg[] = [];
  private wake: (() => void) | null = null;

  private constructor(readonly ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      this.unread.push(JSON.parse(String(ev.data)) as Msg);
      this.wake?.();
    });
  }

  static async join(room: string, seed = 7): Promise<Peer> {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const peer = new Peer(ws);
    open.push(peer);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('connect failed')));
    });
    peer.send({ type: 'join', room, seed });
    peer.player = (await peer.next('joined')).player as number;
    return peer;
  }

  send(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  submit(turn: number, commands: object[] = [], stateHash = 'aa'): void {
    this.send({ type: 'turn_cmds', turn, commands, stateHash });
  }

  async next(type: string): Promise<Msg> {
    const deadline = Date.now() + 2000;
    for (;;) {
      const i = this.unread.findIndex((m) => m.type === type);
      if (i >= 0) return this.unread.splice(i, 1)[0]!;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`P${this.player} never got ${type}; unread: ${JSON.stringify(this.unread)}`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
    }
  }

  /** Waits until the relay has handled all this peer sent: a bad command always gets a reply. */
  async flush(): Promise<void> {
    this.submit(1_000_000, [{ kind: 'Stop', faction: -1 }]);
    await this.next('command_rejected');
  }

  has(type: string): boolean {
    return this.unread.some((m) => m.type === type);
  }
}

beforeAll(() => {
  server = startLockstepServer('127.0.0.1', 0);
});
afterEach(() => {
  for (const peer of open.splice(0)) peer.ws.close();
});
afterAll(() => {
  server.stop(true);
});

describe('lockstep relay', () => {
  test('two peers share a seed and commit a turn only when both have submitted', async () => {
    const a = await Peer.join('commit', 42);
    const b = await Peer.join('commit', 99);
    expect([a.player, b.player]).toEqual([0, 1]);
    await b.next('roster').then((m) => expect(m).toMatchObject({ seed: 42, players: [0, 1] }));

    // Submitted out of player order; committed in player order.
    b.submit(0, [{ kind: 'Stop', faction: 1, entityIds: ['9'] }]);
    await b.flush();
    expect(a.has('turn_commit') || b.has('turn_commit')).toBe(false);
    a.submit(0, [{ kind: 'Move', x: 1, z: 2, player: 1 }]);

    const commit = await a.next('turn_commit');
    expect(commit).toEqual({
      type: 'turn_commit',
      turn: 0,
      commands: [
        { kind: 'Move', x: 1, z: 2, player: 0, faction: 0 },
        { kind: 'Stop', entityIds: ['9'], player: 1, faction: 1 },
      ],
    });
    expect(await b.next('turn_commit')).toEqual(commit);
    expect(a.has('desync')).toBe(false);
  });

  test('a command for another faction is rejected and never committed', async () => {
    const a = await Peer.join('spoof');
    const b = await Peer.join('spoof');
    a.submit(0);
    b.submit(0, [
      { kind: 'QueueTrain', faction: 0, player: 0 },
      { kind: 'Stop', faction: 1 },
    ]);
    expect(await b.next('command_rejected')).toEqual({ type: 'command_rejected', reason: 'faction_mismatch', turn: 0 });
    expect((await a.next('turn_commit')).commands).toEqual([{ kind: 'Stop', player: 1, faction: 1 }]);
    expect(a.has('command_rejected')).toBe(false);
  });

  test('mismatched state hashes broadcast a desync to everyone', async () => {
    const a = await Peer.join('desync');
    const b = await Peer.join('desync');
    a.submit(0, [], 'aa');
    b.submit(0, [], 'bb');
    for (const peer of [a, b]) {
      expect(await peer.next('desync')).toEqual({ type: 'desync', turn: 0, hashes: { '0': 'aa', '1': 'bb' } });
    }
  });

  test('a late joiner catches up from the host snapshot and the match goes on', async () => {
    const a = await Peer.join('catchup');
    const b = await Peer.join('catchup');
    for (const turn of [0, 1]) {
      a.submit(turn, [{ kind: 'Stop' }]);
      b.submit(turn);
      await a.next('turn_commit');
      await b.next('turn_commit');
    }

    const c = await Peer.join('catchup');
    c.submit(0); // stale: turn 0 is long committed
    c.send({ type: 'request_snapshot' });
    expect(await a.next('snapshot_requested')).toEqual({ type: 'snapshot_requested', requester: 2, targetPlayer: 2 });

    // Only the host that was asked may answer.
    const sync = { type: 'snapshot_sync', targetPlayer: 2, turn: 1, stateHash: 'cc', snapshotBase64: 'QkZTMg==' };
    b.send({ ...sync, snapshotBase64: 'forged' });
    await b.flush();
    a.send(sync);
    expect(await c.next('snapshot_sync')).toEqual(sync);
    expect(a.has('snapshot_sync') || b.has('snapshot_sync') || b.has('snapshot_requested')).toBe(false);

    // The host had yet to execute turn 1, which was committed before the joiner arrived.
    expect(await c.next('turn_commit')).toEqual({
      type: 'turn_commit',
      turn: 1,
      commands: [{ kind: 'Stop', player: 0, faction: 0 }],
    });

    a.submit(2);
    b.submit(2);
    c.submit(2);
    for (const peer of [a, b, c]) expect((await peer.next('turn_commit')).turn).toBe(2);
  });

  test('when the host leaves, its snapshot request and the waiting turn move on', async () => {
    const a = await Peer.join('host-left');
    const b = await Peer.join('host-left');
    const c = await Peer.join('host-left');
    c.send({ type: 'request_snapshot' });
    await a.next('snapshot_requested');
    b.submit(0);
    c.submit(0);
    await b.flush();
    await c.flush();
    a.ws.close();
    expect(await b.next('snapshot_requested')).toEqual({ type: 'snapshot_requested', requester: 2, targetPlayer: 2 });
    expect((await c.next('turn_commit')).turn).toBe(0);
  });
});
