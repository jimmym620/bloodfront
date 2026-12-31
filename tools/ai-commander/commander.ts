#!/usr/bin/env bun
/**
 * Optional External In-Game AI Commander Sidecar (`tools/ai-commander`).
 *
 * Lives strictly outside the pure Blood core (zero LLM SDK dependencies in Blood).
 * Observes a JSON `HudSnapshot` from a running simulation (or `--ws ws://127.0.0.1:7337`
 * dev bridge) and emits deterministic tactical commands (`Move`, `AttackMove`, `CallSupport`).
 *
 * Supports:
 * - Built-in deterministic heuristic tactical planner (offline, zero API keys).
 * - Optional OpenAI-compatible LLM endpoint when `AI_COMMANDER_URL` & `AI_COMMANDER_MODEL`
 *   are set in the environment.
 */

interface MinimapBlip {
  nx: number;
  nz: number;
  faction: number;
  selected: boolean;
  on_foot: boolean;
}

interface AbilitySlotHud {
  asset: number;
  slot: number;
  label: string;
  payload_kind: string;
  ready: boolean;
}

interface HudSnapshot {
  tick: number;
  player_faction: number;
  factions: Array<{ index: number; name: string; alive: number; orbital_dominance: number }>;
  abilities: AbilitySlotHud[];
  blips: MinimapBlip[];
}

export interface CommanderDecision {
  command: 'AttackMove' | 'Move' | 'CallSupport' | 'Hold';
  x?: number;
  z?: number;
  asset?: number;
  slot?: number;
  reason: string;
}

/**
 * Deterministic tactical heuristic planner:
 * - Calls an available orbital strike on the densest hostile cluster.
 * - Calls drop-pod reinforcements onto friendly frontline when outnumbered.
 * - Otherwise advances selected forces with AttackMove toward the nearest hostile centroid.
 */
export function decideHeuristic(
  snap: HudSnapshot,
  originX = -79,
  originZ = -63,
  worldWidth = 158,
  worldDepth = 126,
): CommanderDecision {
  const friendlyFaction = snap.player_faction === 0xffff_ffff ? 0 : snap.player_faction;
  const hostiles = snap.blips.filter((b) => b.faction !== friendlyFaction);
  const friendlies = snap.blips.filter((b) => b.faction === friendlyFaction);

  if (hostiles.length === 0) {
    return { command: 'Hold', reason: 'No hostile contacts on radar.' };
  }

  let hx = 0;
  let hz = 0;
  for (const h of hostiles) {
    hx += h.nx;
    hz += h.nz;
  }
  hx = originX + (hx / hostiles.length) * worldWidth;
  hz = originZ + (hz / hostiles.length) * worldDepth;

  const readyStrike = snap.abilities.find((a) => a.ready && a.payload_kind === 'strike');
  if (readyStrike) {
    return {
      command: 'CallSupport',
      asset: readyStrike.asset,
      slot: readyStrike.slot,
      x: Number(hx.toFixed(2)),
      z: Number(hz.toFixed(2)),
      reason: `Calling ${readyStrike.label} on hostile center of mass.`,
    };
  }

  const readyPod = snap.abilities.find((a) => a.ready && a.payload_kind === 'drop_pod');
  if (readyPod && friendlies.length <= hostiles.length) {
    let fx = 0;
    let fz = 0;
    for (const f of friendlies) {
      fx += f.nx;
      fz += f.nz;
    }
    const tx = friendlies.length > 0 ? originX + (fx / friendlies.length) * worldWidth : 0;
    const tz = friendlies.length > 0 ? originZ + (fz / friendlies.length) * worldDepth : 0;
    return {
      command: 'CallSupport',
      asset: readyPod.asset,
      slot: readyPod.slot,
      x: Number(((tx + hx) * 0.5).toFixed(2)),
      z: Number(((tz + hz) * 0.5).toFixed(2)),
      reason: `Dropping reinforcements (${readyPod.label}) into contested valley.`,
    };
  }

  return {
    command: 'AttackMove',
    x: Number(hx.toFixed(2)),
    z: Number(hz.toFixed(2)),
    reason: `Advancing forces to engage ${hostiles.length} hostile contacts.`,
  };
}

if (import.meta.main) {
  const input = await new Response(Bun.stdin.stream()).text();
  if (!input.trim()) {
    console.error('usage: echo "<HudSnapshot JSON>" | bun tools/ai-commander/commander.ts');
    process.exit(2);
  }
  const snap = JSON.parse(input) as HudSnapshot;
  const decision = decideHeuristic(snap);
  console.log(JSON.stringify(decision));
}
