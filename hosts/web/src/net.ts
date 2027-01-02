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
  | 'SetStance'
  | 'Game';

/** An order as `game.dispatch` takes it. `kind` says which other fields count. */
export interface NetCommand {
  kind: NetCommandKind;
  entityIds?: string[];
  faction?: number;
  x?: number;
  z?: number;
  yaw?: number;
  /** For `Move` and `AttackMove`: the bridge or tunnel meant (see `MapLayers.decks`), or the ground if left out. */
  level?: number;
  asset?: number;
  slot?: number;
  target?: string;
  structureKind?: number | string;
  unitKind?: number | string;
  techId?: number | string;
  stance?: number | string;
  /** For `Game`: the game's own command number. Its units are `entityIds`; without any, it is for no unit. */
  code?: number;
  /** For `Game`: a whole number of the game's choosing, such as a unit handle. */
  arg?: string;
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
  onJoined: (player: number, seed: number, inProgress: boolean) => void;
  onTurnCommit: (turn: number, commands: CommittedNetCommand[]) => void;
  onDesync: (turn: number, hashes: Record<string, string>) => void;
  onToast: (msg: string) => void;
  onSnapshotRequested?: (targetPlayer: number) => void;
  onSnapshotSync?: (turn: number, stateHash: string, snapshotBase64: string) => void;
  /** The connection dropped; `poll` reconnects, and `onJoined` follows. */
  onDisconnected?: () => void;
  /** The relay will not take this client; no further attempts are made. */
  onRefused?: (reason: string) => void;
}

export type LockstepSocket = Pick<WebSocket, 'send' | 'close' | 'readyState' | 'addEventListener'>;

export interface LockstepOptions {
  createSocket?: (url: string) => LockstepSocket;
  now?: () => number;
}

const SOCKET_OPEN = 1;
const RETRY_MS = 500;
const MAX_RETRY_MS = 8000;

/** Bytes as text, for a save in `localStorage` or a message. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** The bytes `bytesToBase64` wrote. */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Connection to a lockstep relay. `createGame({ lockstep })` uses one for you. */
export class LockstepClient {
  private ws: LockstepSocket | null = null;
  private readonly handlers: LockstepHandlers;
  private readonly url: string;
  private readonly room: string;
  private readonly seed: number;
  private readonly createSocket: (url: string) => LockstepSocket;
  private readonly now: () => number;
  private readonly outgoing: NetCommand[] = [];
  private readonly committedQueue: CommittedTurn[] = [];
  private readonly turnSentAt = new Map<number, number>();
  private rttMs = 0;
  private desynced = false;
  /** Proves to the relay that a reconnect is the same player. */
  private token: string | undefined;
  private retryMs = RETRY_MS;
  private retryAt: number | null = null;
  private destroyed = false;

  public player = -1;
  public connected = false;
  public currentTurn = 0;

  constructor(
    url: string,
    room: string,
    seed: number,
    handlers: LockstepHandlers,
    options: LockstepOptions = {},
  ) {
    this.url = url;
    this.room = room;
    this.seed = seed;
    this.handlers = handlers;
    this.createSocket = options.createSocket ?? ((to) => new WebSocket(to));
    this.now = options.now ?? (() => performance.now());
    this.connect();
  }

  /**
   * Reconnects when a retry is due. Driven by the caller's clock rather than a timer, which a
   * hidden page would throttle.
   */
  public poll(): void {
    if (this.retryAt !== null && this.now() >= this.retryAt) this.connect();
  }

  private connect(): void {
    this.retryAt = null;
    if (this.destroyed) return;
    let ws: LockstepSocket;
    try {
      ws = this.createSocket(this.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (ws !== this.ws) return;
      this.connected = true;
      ws.send(JSON.stringify({ type: 'join', room: this.room, seed: this.seed, token: this.token }));
    });
    ws.addEventListener('message', (ev) => {
      if (ws !== this.ws) return;
      try {
        this.handleMessage(JSON.parse(String((ev as MessageEvent).data)) as Record<string, unknown>);
      } catch {
        // ignore malformed messages
      }
    });
    ws.addEventListener('close', () => {
      if (ws !== this.ws) return;
      const wasConnected = this.connected;
      this.ws = null;
      this.connected = false;
      this.clearSession();
      this.scheduleRetry();
      if (wasConnected) this.handlers.onDisconnected?.();
    });
  }

  private scheduleRetry(): void {
    if (this.destroyed) return;
    this.retryAt = this.now() + this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
  }

  /** Forgets everything tied to one connection. */
  private clearSession(): void {
    this.outgoing.length = 0;
    this.committedQueue.length = 0;
    this.turnSentAt.clear();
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
    if (!this.ws || this.ws.readyState !== SOCKET_OPEN) return;
    const commands = this.outgoing.splice(0, this.outgoing.length);
    this.turnSentAt.set(turn, performance.now());
    this.ws.send(JSON.stringify({ type: 'turn_cmds', turn, commands, stateHash }));
  }

  /** Requests a mid-match binary snapshot from the host/authoritative peer for catch-up. */
  public requestSnapshot(): void {
    if (!this.ws || this.ws.readyState !== SOCKET_OPEN) return;
    this.ws.send(JSON.stringify({ type: 'request_snapshot' }));
  }

  /** Sends a base64-encoded binary battle snapshot to a late-joining or desynced peer. */
  public sendSnapshot(
    targetPlayer: number,
    turn: number,
    stateHash: string,
    snapshotBase64: string,
  ): void {
    if (!this.ws || this.ws.readyState !== SOCKET_OPEN) return;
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
      this.retryMs = RETRY_MS;
      this.token = typeof msg.token === 'string' ? msg.token : undefined;
      this.clearSession();
      this.currentTurn = Number(msg.currentTurn ?? 0);
      const inProgress = this.currentTurn > 0 || msg.inProgress === true;
      const seed = Number(msg.seed ?? 1);
      this.handlers.onToast(`LOCKSTEP ROOM ${String(msg.room)} // P${this.player}`);
      this.handlers.onJoined(this.player, seed, inProgress);
      if (inProgress) this.requestSnapshot();
    } else if (type === 'join_rejected') {
      this.destroy();
      this.handlers.onRefused?.(String(msg.reason ?? 'unknown'));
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
      // A resync may resend a commit that is already queued.
      if (this.committedQueue.some((c) => c.turn === turn)) return;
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
      // Commits from the snapshot's turn on are still to be run on top of it.
      const later = this.committedQueue.filter((c) => c.turn >= turn);
      this.committedQueue.splice(0, this.committedQueue.length, ...later);
      this.turnSentAt.clear();
      this.desynced = false;
      this.handlers.onSnapshotSync?.(turn, stateHash, snapshotBase64);
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.retryAt = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.connected = false;
    this.clearSession();
  }
}
