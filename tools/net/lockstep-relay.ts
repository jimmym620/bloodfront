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
 *
 * Usage: bun tools/net/lockstep-relay.ts [--host 127.0.0.1] [--port 7447]
 */

export interface TurnCommand {
  player: number;
  kind: 'Move' | 'AttackMove' | 'Stop' | 'SetFacing' | 'CallSupport' | 'FocusTarget';
  x?: number;
  z?: number;
  yaw?: number;
  asset?: number;
  slot?: number;
  target?: string;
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
    };
    rooms.set(roomId, r);
  }
  return r;
}

function broadcast(room: RoomState, msg: Record<string, unknown>): void {
  const wire = JSON.stringify(msg);
  for (const peer of room.peers.values()) {
    peer.send(wire);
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
      open(_ws) {
        // peer identifies with `join` message
      },
      close(ws) {
        const { room: roomId, player } = ws.data;
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;
        room.peers.delete(player);
        broadcast(room, { type: 'peer_left', player, players: [...room.peers.keys()].sort((a, b) => a - b) });
        if (room.peers.size === 0) rooms.delete(roomId);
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
          ws.send(
            JSON.stringify({
              type: 'joined',
              room: roomId,
              player,
              seed: room.seed,
              players: [...room.peers.keys()].sort((a, b) => a - b),
            }),
          );
          broadcast(room, {
            type: 'roster',
            room: roomId,
            seed: room.seed,
            players: [...room.peers.keys()].sort((a, b) => a - b),
          });
          return;
        }

        const room = rooms.get(ws.data.room);
        if (!room) return;

        if (type === 'turn_cmds') {
          const turn = Math.max(0, Math.floor(Number(msg.turn ?? 0)));
          const commands = Array.isArray(msg.commands) ? (msg.commands as TurnCommand[]) : [];
          const stateHash = typeof msg.stateHash === 'string' ? msg.stateHash : undefined;

          let subs = room.turnSubmissions.get(turn);
          if (!subs) {
            subs = new Map();
            room.turnSubmissions.set(turn, subs);
          }
          subs.set(ws.data.player, { commands, stateHash });

          // Commit once every active peer in the room has submitted for `turn`.
          const activePlayers = [...room.peers.keys()].sort((a, b) => a - b);
          if (activePlayers.every((p) => subs!.has(p))) {
            const hashes: Record<string, string> = {};
            const merged: TurnCommand[] = [];
            const distinctHashes = new Set<string>();

            for (const p of activePlayers) {
              const entry = subs.get(p)!;
              if (entry.stateHash) {
                hashes[String(p)] = entry.stateHash;
                distinctHashes.add(entry.stateHash);
              }
              for (const cmd of entry.commands) {
                merged.push({ ...cmd, player: p });
              }
            }

            if (distinctHashes.size > 1) {
              broadcast(room, { type: 'desync', turn, hashes });
            }
            broadcast(room, { type: 'turn_commit', turn, commands: merged });
            room.turnSubmissions.delete(turn);
          }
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
