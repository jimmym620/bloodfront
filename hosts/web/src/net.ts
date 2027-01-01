// Deterministic Lockstep WebSocket Client for `hosts/web`.
// Activated when `?net=ws://127.0.0.1:7447&room=skirmish` is present in the URL.
// Buffers local RTS orders per lockstep turn, exchanges canonical turn commits with peers,
// provides turn-step pacing (`readyForNextTurn`, `pendingCommittedTurn`, `consumeTurn`),
// measures RTT, and surfaces any simulation hash desync immediately in the HUD.

export type NetCommandKind =
  | 'Move'
  | 'AttackMove'
  | 'Stop'
  | 'SetFacing'
  | 'CallSupport'
  | 'FocusTarget'
  | 'PlaceStructure'
  | 'QueueTrain'
  | 'StartResearch'
  | 'SetStance';

export interface NetCommand {
  kind: NetCommandKind;
  entityIds?: string[];
  faction?: number;
  x?: number;
  z?: number;
  yaw?: number;
  asset?: number;
  slot?: number;
  target?: string;
  structureKind?: number | string;
  unitKind?: number | string;
  techId?: number | string;
  stance?: number | string;
}

export type CommittedNetCommand = NetCommand & { player: number };

export interface CommittedTurn {
  turn: number;
  commands: CommittedNetCommand[];
}

export interface LockstepStats {
  connected: boolean;
  player: number;
  turn: number;
  rttMs: number;
  desynced: boolean;
}

export interface LockstepHandlers {
  onJoined: (player: number, seed: number) => void;
  onTurnCommit: (turn: number, commands: CommittedNetCommand[]) => void;
  onDesync: (turn: number, hashes: Record<string, string>) => void;
  onToast: (msg: string) => void;
  onSnapshotRequested?: (targetPlayer: number) => void;
  onSnapshotSync?: (turn: number, stateHash: string, snapshotBase64: string) => void;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class LockstepClient {
  private ws: WebSocket | null = null;
  private readonly handlers: LockstepHandlers;
  private readonly outgoing: NetCommand[] = [];
  private readonly committedQueue: CommittedTurn[] = [];
  private readonly turnSentAt = new Map<number, number>();
  private rttMs = 0;
  private desynced = false;

  public player = -1;
  public connected = false;
  public currentTurn = 0;

  constructor(url: string, room: string, seed: number, handlers: LockstepHandlers) {
    this.handlers = handlers;
    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.addEventListener('open', () => {
        this.connected = true;
        ws.send(JSON.stringify({ type: 'join', room, seed }));
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          this.handleMessage(msg);
        } catch {
          // ignore malformed messages
        }
      });
      ws.addEventListener('close', () => {
        this.connected = false;
        this.handlers.onToast('LOCKSTEP DISCONNECTED');
      });
    } catch {
      this.ws = null;
    }
  }

  public static maybeConnect(seed: number, handlers: LockstepHandlers): LockstepClient | null {
    const params = new URLSearchParams(window.location.search);
    const url = params.get('net');
    if (!url) return null;
    const room = params.get('room') ?? 'default';
    return new LockstepClient(url, room, seed, handlers);
  }

  public queueCommand(cmd: NetCommand): void {
    this.outgoing.push(cmd);
  }

  public submitTurn(turn: number, stateHash: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const commands = this.outgoing.splice(0, this.outgoing.length);
    this.turnSentAt.set(turn, performance.now());
    this.ws.send(JSON.stringify({ type: 'turn_cmds', turn, commands, stateHash }));
  }

  /** Requests a mid-match binary snapshot from the host/authoritative peer for catch-up. */
  public requestSnapshot(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'request_snapshot' }));
  }

  /** Sends a base64-encoded binary battle snapshot to a late-joining or desynced peer. */
  public sendSnapshot(
    targetPlayer: number,
    turn: number,
    stateHash: string,
    snapshotBase64: string,
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: 'snapshot_sync',
        targetPlayer,
        turn,
        stateHash,
        snapshotBase64,
      }),
    );
  }

  /** Returns true when at least one synchronized `turn_commit` is buffered and ready to execute. */
  public readyForNextTurn(): boolean {
    return this.committedQueue.length > 0;
  }

  /** Peeks at the next buffered committed turn without removing it from the queue. */
  public pendingCommittedTurn(): CommittedTurn | null {
    return this.committedQueue[0] ?? null;
  }

  /** Consumes and returns the next buffered committed turn in strict FIFO turn order. */
  public consumeTurn(): CommittedTurn | null {
    const next = this.committedQueue.shift() ?? null;
    if (next) {
      this.currentTurn = Math.max(this.currentTurn, next.turn + 1);
    }
    return next;
  }

  public getStats(): LockstepStats {
    return {
      connected: this.connected,
      player: this.player,
      turn: this.currentTurn,
      rttMs: Math.round(this.rttMs * 10) / 10,
      desynced: this.desynced,
    };
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type ?? '');
    if (type === 'joined') {
      this.player = Number(msg.player ?? 0);
      this.desynced = false;
      this.committedQueue.length = 0;
      this.turnSentAt.clear();
      const seed = Number(msg.seed ?? 1);
      this.handlers.onToast(`LOCKSTEP ROOM ${String(msg.room)} // P${this.player}`);
      this.handlers.onJoined(this.player, seed);
      if ((typeof msg.currentTurn === 'number' && msg.currentTurn > 0) || msg.inProgress === true) {
        this.requestSnapshot();
      }
    } else if (type === 'turn_commit') {
      const turn = Number(msg.turn ?? 0);
      const sentAt = this.turnSentAt.get(turn);
      if (sentAt !== undefined) {
        const sample = Math.max(0, performance.now() - sentAt);
        this.rttMs = this.rttMs === 0 ? sample : this.rttMs * 0.7 + sample * 0.3;
        this.turnSentAt.delete(turn);
      }
      this.currentTurn = Math.max(this.currentTurn, turn + 1);
      const cmds = Array.isArray(msg.commands)
        ? (msg.commands as CommittedNetCommand[])
        : [];
      this.committedQueue.push({ turn, commands: cmds });
      this.handlers.onTurnCommit(turn, cmds);
    } else if (type === 'desync') {
      const turn = Number(msg.turn ?? 0);
      const hashes = (msg.hashes ?? {}) as Record<string, string>;
      this.desynced = true;
      this.handlers.onToast(`LOCKSTEP DESYNC AT TURN ${turn}`);
      this.handlers.onDesync(turn, hashes);
    } else if (type === 'snapshot_requested') {
      const targetPlayer = Number(
        msg.targetPlayer ?? msg.requesterPlayer ?? msg.player ?? msg.fromPlayer ?? -1,
      );
      this.handlers.onSnapshotRequested?.(targetPlayer);
    } else if (type === 'snapshot_sync') {
      const turn = Number(msg.turn ?? 0);
      const stateHash = String(msg.stateHash ?? '');
      const snapshotBase64 = String(msg.snapshotBase64 ?? msg.snapshot ?? '');
      this.currentTurn = Math.max(this.currentTurn, turn);
      this.committedQueue.length = 0;
      this.turnSentAt.clear();
      this.desynced = false;
      this.handlers.onSnapshotSync?.(turn, stateHash, snapshotBase64);
    }
  }

  public destroy(): void {
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.committedQueue.length = 0;
    this.turnSentAt.clear();
  }
}
