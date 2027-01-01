#!/usr/bin/env bun
/**
 * Bloodfront Deterministic Lockstep Multiplayer Relay (`tools/net/lockstep-relay.ts`).
 *
 * General-purpose RTS/4X turn-buffered lockstep relay:
 * - Groups peers into rooms (`join`), assigns deterministic player slots, and shares the match seed.
 * - Collects each peer's commands + periodic `stateHash` for turn `T` (`turn_cmds`).
 * - Once all room peers submit for turn `T`, broadcasts one canonical ordered `turn_commit`
 *   payload so every client executes identical commands on the exact same simulation tick.
 * - Detects and broadcasts `desync` immediately if two peers report different `stateHash` values
 *   for the same turn.
 * - Owns command identity: player `P` commands faction `P`. Every committed command is stamped
 *   with its sender, and one naming another faction is dropped with `command_rejected`.
 * - Lets a peer catch up mid-match: `request_snapshot` is forwarded to the room host (the lowest
 *   other player) as `snapshot_requested`, and its `snapshot_sync` reply goes to that peer only.
 *   `snapshot_sync.turn` is the next turn the snapshot's state has yet to execute.
 *
 * - Holds a room to `maxPlayers`, and gives a returning player their slot back by the token
 *   `joined` carried. A peer that keeps the others waiting past the stall timeout is dropped.
 *
 * Usage: bun tools/net/lockstep-relay.ts [--host 127.0.0.1] [--port 7447] [--max-players 2]
 *        [--stall-timeout 15] [--allow-origin http://localhost:5173]...
 */

export interface TurnCommand {
  player: number;
  faction?: number;
  kind:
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
  entityIds?: string[];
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
  code?: number;
  arg?: string;
}

interface TurnCommit {
  type: 'turn_commit';
  turn: number;
  commands: TurnCommand[];
}

interface PeerSocket {
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  data: { room: string; player: number };
}

export interface RelayOptions {
  maxPlayers?: number;
  /** How long a turn may wait for a silent peer before it is dropped; 0 waits forever. */
  stallTimeoutMs?: number;
  /** How far past the first uncommitted turn a submission may be. */
  maxTurnsAhead?: number;
  /** Origins whose pages may connect; empty allows any client. */
  allowedOrigins?: readonly string[];
}

type Limits = Required<Omit<RelayOptions, 'allowedOrigins'>>;

const KIB = 1024;
/** Largest accepted message by type, in characters; other types get `CONTROL_LIMIT`. */
const CONTROL_LIMIT = 4 * KIB;
const TURN_LIMIT = 1024 * KIB;
const SNAPSHOT_LIMIT = 32 * KIB * KIB;

interface RoomState {
  id: string;
  seed: number;
  peers: Map<number, PeerSocket>;
  /** Tokens by slot; kept after a player leaves so that they can come back. */
  tokens: Map<number, string>;
  stallTimer?: ReturnType<typeof setTimeout>;
  turnSubmissions: Map<number, Map<number, { commands: TurnCommand[]; stateHash?: string }>>;
  /** First turn not committed yet; submissions for earlier turns are stale. */
  nextTurn: number;
  /** `nextTurn` when each player joined: they never received the commits before it. */
  joinedAtTurn: Map<number, number>;
  /**
   * The newest commit. Peers submit turn `T` only after executing `T - 1`, so a host is at most
   * this one commit behind the room when it takes a snapshot.
   */
  lastCommit?: TurnCommit;
  /** Requester -> the host asked for the snapshot. */
  pendingSnapshots: Map<number, number>;
}

function newRoom(roomId: string, seed: number): RoomState {
  return {
    id: roomId,
    seed,
    peers: new Map(),
    tokens: new Map(),
    turnSubmissions: new Map(),
    nextTurn: 0,
    joinedAtTurn: new Map(),
    pendingSnapshots: new Map(),
  };
}

function activePlayers(room: RoomState): number[] {
  return [...room.peers.keys()].sort((a, b) => a - b);
}

function broadcast(room: RoomState, msg: object): void {
  const wire = JSON.stringify(msg);
  for (const peer of room.peers.values()) {
    peer.send(wire);
  }
}

/** Stamps `player` on their commands, dropping any that claim to act for another faction. */
function ownCommands(peer: PeerSocket, turn: number, submitted: unknown): TurnCommand[] {
  const { player } = peer.data;
  const owned: TurnCommand[] = [];
  for (const cmd of Array.isArray(submitted) ? submitted : []) {
    if (typeof cmd !== 'object' || cmd === null) continue;
    if ((cmd.faction ?? player) !== player) {
      peer.send(JSON.stringify({ type: 'command_rejected', reason: 'faction_mismatch', turn }));
      continue;
    }
    owned.push({ ...cmd, player, faction: player });
  }
  return owned;
}

/** Commits `turn` once every active peer in the room has submitted for it. */
function tryCommit(room: RoomState, turn: number): void {
  const subs = room.turnSubmissions.get(turn);
  const players = activePlayers(room);
  if (!subs || !players.every((p) => subs.has(p))) return;

  const hashes: Record<string, string> = {};
  const commands: TurnCommand[] = [];
  for (const p of players) {
    const entry = subs.get(p)!;
    if (entry.stateHash) hashes[String(p)] = entry.stateHash;
    commands.push(...entry.commands);
  }

  if (new Set(Object.values(hashes)).size > 1) {
    broadcast(room, { type: 'desync', turn, hashes });
  }
  room.lastCommit = { type: 'turn_commit', turn, commands };
  room.nextTurn = turn + 1;
  room.turnSubmissions.delete(turn);
  clearTimeout(room.stallTimer);
  room.stallTimer = undefined;
  broadcast(room, room.lastCommit);
}

/** Asks the room host for a snapshot on behalf of `requester`; nobody to ask means no reply. */
function requestSnapshot(room: RoomState, requester: number): void {
  // A peer still waiting for its own snapshot has nothing to give.
  const host = activePlayers(room).find((p) => p !== requester && !room.pendingSnapshots.has(p));
  if (host === undefined) {
    room.pendingSnapshots.delete(requester);
    return;
  }
  room.pendingSnapshots.set(requester, host);
  // `targetPlayer` repeats the requester under the name the `snapshot_sync` reply must use.
  room.peers.get(host)!.send(JSON.stringify({ type: 'snapshot_requested', requester, targetPlayer: requester }));
}

/** Delivers a host's snapshot to the peer that asked for it, and the commit it may have missed. */
function relaySnapshot(room: RoomState, sender: number, msg: Record<string, unknown>): void {
  const { targetPlayer, turn, stateHash, snapshotBase64 } = msg;
  if (typeof targetPlayer !== 'number' || room.pendingSnapshots.get(targetPlayer) !== sender) return;
  if (!Number.isSafeInteger(turn) || typeof stateHash !== 'string' || typeof snapshotBase64 !== 'string') return;
  const target = room.peers.get(targetPlayer);
  if (!target) return;
  room.pendingSnapshots.delete(targetPlayer);
  target.send(JSON.stringify({ type: 'snapshot_sync', targetPlayer, turn, stateHash, snapshotBase64 }));
  const last = room.lastCommit;
  if (last && last.turn >= (turn as number) && last.turn < room.joinedAtTurn.get(targetPlayer)!) {
    target.send(JSON.stringify(last));
  }
}

export function startLockstepServer(host = '127.0.0.1', port = 7447, options: RelayOptions = {}) {
  const { allowedOrigins = [], ...given } = options;
  const limits: Limits = { maxPlayers: 2, stallTimeoutMs: 15_000, maxTurnsAhead: 8, ...given };
  const rooms = new Map<string, RoomState>();

  /** Starts the stall clock while the next turn has some submissions but not all. */
  function watchStall(room: RoomState): void {
    if (room.stallTimer !== undefined || limits.stallTimeoutMs <= 0) return;
    if (!room.turnSubmissions.get(room.nextTurn)?.size) return;
    room.stallTimer = setTimeout(() => {
      room.stallTimer = undefined;
      const subs = room.turnSubmissions.get(room.nextTurn);
      if (!subs?.size) return;
      for (const player of activePlayers(room)) {
        const peer = room.peers.get(player);
        if (!peer || subs.has(player)) continue;
        leave(room, player);
        peer.close(4001, 'stalled');
      }
    }, limits.stallTimeoutMs);
  }

  /** Takes `player` out of the room and lets the others go on. */
  function leave(room: RoomState, player: number): void {
    room.peers.delete(player);
    room.joinedAtTurn.delete(player);
    room.pendingSnapshots.delete(player);
    for (const subs of room.turnSubmissions.values()) subs.delete(player);
    if (room.peers.size === 0) {
      clearTimeout(room.stallTimer);
      rooms.delete(room.id);
      return;
    }
    broadcast(room, { type: 'peer_left', player, players: activePlayers(room) });
    for (const [requester, askedHost] of [...room.pendingSnapshots]) {
      if (askedHost === player) requestSnapshot(room, requester);
    }
    // The rest may have been waiting only for the peer that left.
    for (const turn of [...room.turnSubmissions.keys()].sort((a, b) => a - b)) tryCommit(room, turn);
    watchStall(room);
  }

  /** The slot `token` owns, else the lowest free one, preferring those nobody can come back to. */
  function pickSlot(room: RoomState, token: unknown): number | undefined {
    for (const [player, owned] of room.tokens) if (owned === token) return player;
    const free: number[] = [];
    for (let p = 0; p < limits.maxPlayers; p++) if (!room.peers.has(p)) free.push(p);
    return free.find((p) => !room.tokens.has(p)) ?? free[0];
  }

  function join(ws: PeerSocket, msg: Record<string, unknown>): void {
    const refuse = (reason: string) => ws.send(JSON.stringify({ type: 'join_rejected', reason }));
    // A second slot for one socket would never be given up, stalling the room.
    if (ws.data.room) return void refuse('already_joined');
    const roomId = String(msg.room ?? 'default') || 'default';
    const seed = Number.isFinite(Number(msg.seed)) ? Number(msg.seed) : 1;
    const room = rooms.get(roomId) ?? newRoom(roomId, seed);
    const player = pickSlot(room, msg.token);
    if (player === undefined) return void refuse('room_full');
    rooms.set(roomId, room);

    // The same player on a new connection, before the old one was seen to be dead.
    const stale = room.peers.get(player);
    if (stale) {
      stale.data.room = '';
      for (const subs of room.turnSubmissions.values()) subs.delete(player);
      room.pendingSnapshots.delete(player);
      stale.close(4000, 'replaced');
    }

    const token = crypto.randomUUID();
    ws.data = { room: roomId, player };
    room.peers.set(player, ws);
    room.tokens.set(player, token);
    room.joinedAtTurn.set(player, room.nextTurn);
    // The newcomer gets the whole timeout to load and submit.
    clearTimeout(room.stallTimer);
    room.stallTimer = undefined;
    watchStall(room);
    ws.send(
      JSON.stringify({
        type: 'joined',
        room: roomId,
        player,
        token,
        seed: room.seed,
        currentTurn: room.nextTurn,
        inProgress: room.nextTurn > 0,
        players: activePlayers(room),
      }),
    );
    broadcast(room, { type: 'roster', room: roomId, seed: room.seed, players: activePlayers(room) });
  }

  const server = Bun.serve<{ room: string; player: number }>({
    hostname: host,
    port,
    fetch(req, server) {
      if (allowedOrigins.length > 0 && !allowedOrigins.includes(req.headers.get('origin') ?? '')) {
        return new Response('Origin not allowed\n', { status: 403 });
      }
      if (server.upgrade(req, { data: { room: '', player: -1 } })) return;
      return new Response('Bloodfront Deterministic Lockstep Relay\n', { status: 200 });
    },
    websocket: {
      // Snapshots are large; the default 1 MiB limit would drop the commits queued behind one.
      backpressureLimit: 64 * 1024 * 1024,
      maxPayloadLength: SNAPSHOT_LIMIT,
      open(_ws) {
        // peer identifies with `join` message
      },
      close(ws) {
        const { room: roomId, player } = ws.data;
        const room = rooms.get(roomId);
        if (room && room.peers.get(player) === ws) leave(room, player);
      },
      message(ws, raw) {
        const text = String(raw);
        // Only a host that was asked for a snapshot may make the relay parse a large message.
        if (text.length > TURN_LIMIT) {
          const asked = rooms.get(ws.data.room)?.pendingSnapshots.values();
          if (!asked || !new Set(asked).has(ws.data.player)) return void ws.close(1009, 'message too large');
        }
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(msg?.type ?? '');
        const limit = type === 'snapshot_sync' ? SNAPSHOT_LIMIT : type === 'turn_cmds' ? TURN_LIMIT : CONTROL_LIMIT;
        if (text.length > limit) return void ws.close(1009, 'message too large');
        if (type === 'join') return join(ws, msg);

        const room = rooms.get(ws.data.room);
        if (!room) return;

        if (type === 'turn_cmds') {
          const turn = Math.max(0, Math.floor(Number(msg.turn ?? 0)));
          if (turn < room.nextTurn) return;
          if (!(turn <= room.nextTurn + limits.maxTurnsAhead)) {
            ws.send(JSON.stringify({ type: 'turn_rejected', reason: 'too_far_ahead', turn }));
            return;
          }
          const commands = ownCommands(ws, turn, msg.commands);
          const stateHash = typeof msg.stateHash === 'string' ? msg.stateHash : undefined;

          let subs = room.turnSubmissions.get(turn);
          if (!subs) {
            subs = new Map();
            room.turnSubmissions.set(turn, subs);
          }
          subs.set(ws.data.player, { commands, stateHash });
          tryCommit(room, turn);
          watchStall(room);
        } else if (type === 'request_snapshot') {
          requestSnapshot(room, ws.data.player);
        } else if (type === 'snapshot_sync') {
          relaySnapshot(room, ws.data.player, msg);
        }
      },
    },
  });
  return server;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let host = '127.0.0.1';
  let port = 7447;
  const options: RelayOptions = {};
  const origins: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i + 1];
    if (value === undefined) break;
    if (argv[i] === '--host') host = value;
    else if (argv[i] === '--port') port = Number(value);
    else if (argv[i] === '--max-players') options.maxPlayers = Number(value);
    else if (argv[i] === '--stall-timeout') options.stallTimeoutMs = Number(value) * 1000;
    else if (argv[i] === '--allow-origin') origins.push(value);
    else continue;
    i++;
  }
  const server = startLockstepServer(host, port, { ...options, allowedOrigins: origins });
  console.log(`[bloodfront-net] lockstep relay listening on ws://${server.hostname}:${server.port}`);
}
