// Deterministic Lockstep WebSocket Client for `hosts/web`.
// Activated when `?net=ws://127.0.0.1:7447&room=skirmish` is present in the URL.
// Buffers local RTS orders per lockstep turn, exchanges canonical turn commits with peers,
// and surfaces any simulation hash desync immediately in the HUD.

export interface NetCommand {
  kind: 'Move' | 'AttackMove' | 'Stop' | 'SetFacing' | 'CallSupport' | 'FocusTarget';
  x?: number;
  z?: number;
  yaw?: number;
  asset?: number;
  slot?: number;
  target?: string;
}

export interface LockstepHandlers {
  onJoined: (player: number, seed: number) => void;
  onTurnCommit: (turn: number, commands: Array<NetCommand & { player: number }>) => void;
  onDesync: (turn: number, hashes: Record<string, string>) => void;
  onToast: (msg: string) => void;
}

export class LockstepClient {
  private ws: WebSocket | null = null;
  private readonly handlers: LockstepHandlers;
  private readonly outgoing: NetCommand[] = [];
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
    this.ws.send(JSON.stringify({ type: 'turn_cmds', turn, commands, stateHash }));
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type ?? '');
    if (type === 'joined') {
      this.player = Number(msg.player ?? 0);
      const seed = Number(msg.seed ?? 1);
      this.handlers.onToast(`LOCKSTEP ROOM ${String(msg.room)} // P${this.player}`);
      this.handlers.onJoined(this.player, seed);
    } else if (type === 'turn_commit') {
      const turn = Number(msg.turn ?? 0);
      this.currentTurn = turn + 1;
      const cmds = Array.isArray(msg.commands)
        ? (msg.commands as Array<NetCommand & { player: number }>)
        : [];
      this.handlers.onTurnCommit(turn, cmds);
    } else if (type === 'desync') {
      const turn = Number(msg.turn ?? 0);
      const hashes = (msg.hashes ?? {}) as Record<string, string>;
      this.handlers.onToast(`LOCKSTEP DESYNC AT TURN ${turn}`);
      this.handlers.onDesync(turn, hashes);
    }
  }

  public destroy(): void {
    this.ws?.close();
    this.ws = null;
    this.connected = false;
  }
}
