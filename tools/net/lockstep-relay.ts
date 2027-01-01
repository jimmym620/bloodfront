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
 * Usage: bun tools/net/lockstep-relay.ts [--host 127.0.0.1] [--port 7447]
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
    | 'SetStance';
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
}

interface TurnCommit {
  type: 'turn_commit';
  turn: number;
  commands: TurnCommand[];
}

interface PeerSocket {
  send: (data: string) => void;
  data: { room: string; player: number };
}

interface RoomState {
  id: string;
  seed: number;
  peers: Map<number, PeerSocket>;
  nextPlayer: number;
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

const rooms = new Map<string, RoomState>();

function getOrCreateRoom(roomId: string, seed: number): RoomState {
  let r = rooms.get(roomId);
  if (!r) {
    r = {
      id: roomId,
      seed,
      peers: new Map(),
      nextPlayer: 0,
      turnSubmissions: new Map(),
      nextTurn: 0,
      joinedAtTurn: new Map(),
      pendingSnapshots: new Map(),
    };
    rooms.set(roomId, r);
  }
  return r;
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
  broadcast(room, room.lastCommit);
}

/** Asks the room host for a snapshot on behalf of `requester`; nobody to ask means no reply. */
function requestSnapshot(room: RoomState, requester: number): void {
  const host = activePlayers(room).find((p) => p !== requester);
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

export function startLockstepServer(host = '127.0.0.1', port = 7447) {
  return Bun.serve<{ room: string; player: number }>({
    hostname: host,
    port,
    fetch(req, server) {
      if (server.upgrade(req, { data: { room: '', player: -1 } })) return;
      return new Response('Bloodfront Deterministic Lockstep Relay\n', { status: 200 });
    },
    websocket: {
      // Snapshots are large; the default 1 MiB limit would drop the commits queued behind one.
      backpressureLimit: 64 * 1024 * 1024,
      maxPayloadLength: 32 * 1024 * 1024,
      open(_ws) {
        // peer identifies with `join` message
      },
      close(ws) {
        const { room: roomId, player } = ws.data;
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;
        room.peers.delete(player);
        room.joinedAtTurn.delete(player);
        room.pendingSnapshots.delete(player);
        if (room.peers.size === 0) {
          rooms.delete(roomId);
          return;
        }
        broadcast(room, { type: 'peer_left', player, players: activePlayers(room) });
        for (const [requester, askedHost] of [...room.pendingSnapshots]) {
          if (askedHost === player) requestSnapshot(room, requester);
        }
        // The rest may have been waiting only for the peer that left.
        for (const turn of [...room.turnSubmissions.keys()].sort((a, b) => a - b)) tryCommit(room, turn);
      },
      message(ws, raw) {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(raw)) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(msg.type ?? '');
        if (type === 'join') {
          const roomId = String(msg.room ?? 'default');
          const seed = Number.isFinite(Number(msg.seed)) ? Number(msg.seed) : 1;
          const room = getOrCreateRoom(roomId, seed);
          const player = room.nextPlayer++;
          ws.data = { room: roomId, player };
          room.peers.set(player, ws);
          room.joinedAtTurn.set(player, room.nextTurn);
          ws.send(
            JSON.stringify({
              type: 'joined',
              room: roomId,
              player,
              seed: room.seed,
              currentTurn: room.nextTurn,
              inProgress: room.nextTurn > 0,
              players: activePlayers(room),
            }),
          );
          broadcast(room, {
            type: 'roster',
            room: roomId,
            seed: room.seed,
            players: activePlayers(room),
          });
          return;
        }

        const room = rooms.get(ws.data.room);
        if (!room) return;

        if (type === 'turn_cmds') {
          const turn = Math.max(0, Math.floor(Number(msg.turn ?? 0)));
          if (turn < room.nextTurn) return;
          const commands = ownCommands(ws, turn, msg.commands);
          const stateHash = typeof msg.stateHash === 'string' ? msg.stateHash : undefined;

          let subs = room.turnSubmissions.get(turn);
          if (!subs) {
            subs = new Map();
            room.turnSubmissions.set(turn, subs);
          }
          subs.set(ws.data.player, { commands, stateHash });
          tryCommit(room, turn);
        } else if (type === 'request_snapshot') {
          requestSnapshot(room, ws.data.player);
        } else if (type === 'snapshot_sync') {
          relaySnapshot(room, ws.data.player, msg);
        }
      },
    },
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let host = '127.0.0.1';
  let port = 7447;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--host' && i + 1 < argv.length) host = argv[++i]!;
    else if (argv[i] === '--port' && i + 1 < argv.length) port = Number(argv[++i]!);
  }
  const server = startLockstepServer(host, port);
  console.log(`[bloodfront-net] lockstep relay listening on ws://${server.hostname}:${server.port}`);
}
