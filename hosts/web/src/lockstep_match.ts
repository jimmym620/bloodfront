// Drives the battle of a lockstep match: one committed turn at a time, plus join, resync after a
// desync and rejoin after a dropped connection. The page pumps it from whatever clock is running.

import type { MatchGuard } from './match_guard';
import { type LockstepClient, type LockstepHandlers, base64ToBytes, bytesToBase64 } from './net';
import { type CommandSim, applyNetCommand } from './net_commands';
import type { SimClient } from './sim_client';
import { formatStateHash } from './wasm';

/** A desync this soon after resyncing means resyncing does not help. */
const RESYNC_GRACE_TURNS = 5;

export type MatchSim = CommandSim &
  Pick<SimClient, 'stateHash' | 'inFlight' | 'reset' | 'loadSnapshot' | 'saveSnapshot' | 'setPlayerFaction'>;

export type MatchState = 'connecting' | 'syncing' | 'running' | 'resyncing' | 'reconnecting' | 'stopped';

export interface MatchHooks {
  /** Requests the ticks of one turn. Called with the turn's commands already queued. */
  stepTurn: () => void;
  onToast: (msg: string, durationMs?: number) => void;
  onStateChange: (state: MatchState) => void;
  /** The match is over for this client; nothing more will be simulated. */
  onStopped: (title: string, message: string) => void;
  onJoined: (player: number) => void;
  /** A snapshot replaced the battle. */
  onResynced: () => void;
}

export class LockstepMatch {
  public readonly client: LockstepClient;
  public state: MatchState = 'connecting';
  private accumulator = 0;
  private needsInitialSubmit = false;
  /** The committed turn whose tick is in flight; its result hash is submitted with the next turn. */
  private turnInFlight: number | null = null;
  /** Non-zero while a join or snapshot is replacing the world: no turns run meanwhile. */
  private replacing = 0;
  /** The turn the last resync resumed at. */
  private resumedAt: number | null = null;
  /** Bumped by each join and disconnect, so that slow work of an earlier session is dropped. */
  private session = 0;

  constructor(
    private readonly sim: MatchSim,
    private readonly guard: MatchGuard,
    private readonly hooks: MatchHooks,
    private readonly turnSec: number,
    connect: (handlers: LockstepHandlers) => LockstepClient,
  ) {
    guard.locked = true;
    this.client = connect({
      onJoined: (_player, seed, inProgress) => this.run(this.join(seed, inProgress)),
      onTurnCommit: () => {},
      onDesync: (turn, hashes) => this.desync(turn, hashes),
      onToast: (msg) => hooks.onToast(msg),
      onSnapshotRequested: (target) => this.run(this.sendSnapshot(target)),
      onSnapshotSync: (turn, stateHash, base64) => this.run(this.loadSnapshot(turn, stateHash, base64)),
      onDisconnected: () => this.disconnected(),
      onRefused: (reason) => this.stop('Lockstep Refused', `The relay refused to let you join: ${reason}.`),
    });
  }

  /** Advances the match by `dtSec` of wall time, running at most one committed turn. */
  public pump(dtSec: number): void {
    this.client.poll();
    if (!this.client.connected || this.state !== 'running' || this.replacing > 0) {
      this.accumulator = 0;
      return;
    }
    if (this.needsInitialSubmit) {
      this.needsInitialSubmit = false;
      this.submit(0);
    }
    this.accumulator += dtSec;
    if (this.accumulator >= this.turnSec && !this.sim.inFlight) {
      const turn = this.client.consumeTurn();
      if (turn) {
        this.accumulator = Math.min(this.accumulator - this.turnSec, this.turnSec);
        // Set first: an in-process sim delivers the frame before `stepTurn` returns.
        this.turnInFlight = turn.turn;
        this.guard.commit(() => {
          for (const cmd of turn.commands) applyNetCommand(this.sim, cmd);
          this.hooks.stepTurn();
        });
        return;
      }
      this.accumulator = this.turnSec; // waiting for peer turn commit
    }
    this.accumulator = Math.min(this.accumulator, this.turnSec * 2);
  }

  /** Call for every sim frame: submits the next turn once the committed one has run. */
  public onFrame(): void {
    if (this.turnInFlight === null) return;
    const turn = this.turnInFlight;
    this.turnInFlight = null;
    this.submit(turn + 1);
  }

  private submit(turn: number): void {
    this.client.submitTurn(turn, formatStateHash(this.sim.stateHash));
  }

  private setState(state: MatchState): void {
    this.state = state;
    this.hooks.onStateChange(state);
  }

  private run(task: Promise<void>): void {
    task.catch((err: unknown) =>
      this.stop('Lockstep Sync Failed', err instanceof Error ? err.message : String(err)),
    );
  }

  private stop(title: string, message: string): void {
    if (this.state === 'stopped') return;
    this.session++;
    this.turnInFlight = null;
    this.client.destroy(); // leaving lets the others go on
    this.setState('stopped');
    this.hooks.onStopped(title, message);
  }

  private disconnected(): void {
    if (this.state === 'stopped') return;
    this.session++;
    this.turnInFlight = null;
    this.needsInitialSubmit = false;
    this.setState('reconnecting');
    this.hooks.onToast('Lockstep disconnected — reconnecting', 4000);
  }

  private async join(seed: number, inProgress: boolean): Promise<void> {
    const session = ++this.session;
    const { player } = this.client;
    this.turnInFlight = null;
    this.needsInitialSubmit = false;
    this.resumedAt = null;
    this.hooks.onJoined(player);
    this.setState('syncing');
    this.replacing++;
    try {
      await this.guard.commit(() => this.sim.reset(BigInt(seed), player));
    } finally {
      this.replacing--;
    }
    // A match already under way goes on when the host's snapshot arrives.
    if (session !== this.session || inProgress) return;
    this.needsInitialSubmit = true;
    this.setState('running');
  }

  private async sendSnapshot(targetPlayer: number): Promise<void> {
    if (this.state !== 'running' || this.replacing > 0) return;
    // Name the turn now: the snapshot is taken after every turn already handed to the sim.
    const turn = this.client.pendingCommittedTurn()?.turn ?? this.client.currentTurn;
    const snap = await this.sim.saveSnapshot();
    if (!snap) return;
    this.client.sendSnapshot(targetPlayer, turn, formatStateHash(snap.stateHash), bytesToBase64(snap.bytes));
    this.hooks.onToast(`Sent snapshot to P${targetPlayer}`);
  }

  private async loadSnapshot(turn: number, stateHash: string, base64: string): Promise<void> {
    const session = this.session;
    this.turnInFlight = null;
    this.replacing++;
    try {
      const bytes = base64ToBytes(base64);
      if (!(await this.guard.commit(() => this.sim.loadSnapshot(bytes)))) {
        throw new Error("The host's snapshot is invalid or from another build.");
      }
      if (formatStateHash(this.sim.stateHash) !== stateHash) {
        throw new Error("The host's snapshot did not restore to the host's state.");
      }
      // A snapshot carries the host's point of view; keep ours.
      await this.sim.setPlayerFaction(this.client.player);
    } finally {
      this.replacing--;
    }
    if (session !== this.session) return;
    this.resumedAt = turn;
    this.needsInitialSubmit = false; // this turn stands in for the initial one
    this.setState('running');
    this.submit(turn);
    this.hooks.onResynced();
    this.hooks.onToast('Lockstep synced');
  }

  private desync(turn: number, hashes: Record<string, string>): void {
    if (this.state !== 'running') return;
    // The host (the lowest player) is the reference; whoever differs from it resyncs.
    const host = Math.min(...Object.keys(hashes).map(Number));
    const mine = hashes[String(this.client.player)];
    if (mine === undefined || mine === hashes[String(host)]) {
      this.hooks.onToast(`Lockstep desync at turn ${turn} — peer is resyncing`, 4000);
      return;
    }
    if (this.resumedAt !== null && turn <= this.resumedAt + RESYNC_GRACE_TURNS) {
      this.stop(
        'Lockstep Desync',
        `Your battle differs from the host's again at turn ${turn}, right after a resync. ` +
          'Check that both players run the same build, then reload.',
      );
      return;
    }
    this.turnInFlight = null;
    this.setState('resyncing');
    this.hooks.onToast(`Lockstep desync at turn ${turn} — resyncing from host`, 4000);
    this.client.requestSnapshot();
  }
}
