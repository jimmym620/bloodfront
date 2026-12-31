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

export interface MapBounds {
  originX: number;
  originZ: number;
  worldWidth: number;
  worldDepth: number;
}

const DEFAULT_BOUNDS: MapBounds = { originX: -63, originZ: -63, worldWidth: 126, worldDepth: 126 };

export async function decideWithOptionalLlm(
  snap: HudSnapshot,
  bounds: MapBounds = DEFAULT_BOUNDS,
): Promise<CommanderDecision> {
  const url = process.env.AI_COMMANDER_URL;
  const model = process.env.AI_COMMANDER_MODEL;
  if (!url || !model) {
    return decideHeuristic(snap, bounds.originX, bounds.originZ, bounds.worldWidth, bounds.worldDepth);
  }
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (process.env.AI_COMMANDER_API_KEY) {
      headers.Authorization = `Bearer ${process.env.AI_COMMANDER_API_KEY}`;
    }
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a tactical RTS commander. Return JSON with fields: command ("AttackMove"|"Move"|"CallSupport"|"Hold"), x, z, asset, slot, reason.',
          },
          { role: 'user', content: JSON.stringify({ bounds, snap }) },
        ],
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const body = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = body.choices?.[0]?.message?.content;
    if (text) {
      const parsed = JSON.parse(text) as CommanderDecision;
      if (parsed && typeof parsed.command === 'string') return parsed;
    }
  } catch (err) {
    console.error(`[ai-commander] LLM call failed, falling back to heuristic: ${String(err)}`);
  }
  return decideHeuristic(snap, bounds.originX, bounds.originZ, bounds.worldWidth, bounds.worldDepth);
}

function parseBoundsArg(raw: string | undefined): MapBounds {
  if (!raw) return DEFAULT_BOUNDS;
  const parts = raw.split(',').map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite)) {
    return { originX: parts[0]!, originZ: parts[1]!, worldWidth: parts[2]!, worldDepth: parts[3]! };
  }
  return DEFAULT_BOUNDS;
}

async function runWsLoop(wsUrl: string, bounds: MapBounds, intervalMs: number): Promise<void> {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'hello', role: 'ai-commander' }));
    timer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'get_state', requestId: `ai-${++seq}` }));
      }
    }, intervalMs);
  };

  ws.onmessage = async (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      if (msg.type === 'reply' && typeof msg.requestId === 'string' && msg.requestId.startsWith('ai-')) {
        const hud = msg.hud as HudSnapshot | undefined;
        if (!hud) return;
        const decision = await decideWithOptionalLlm(hud, bounds);
        if (decision.command !== 'Hold' && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'send_command',
              command: decision.command,
              x: decision.x,
              z: decision.z,
              asset: decision.asset,
              slot: decision.slot,
            }),
          );
          console.log(JSON.stringify(decision));
        }
      }
    } catch {
      // ignore malformed messages
    }
  };

  ws.onclose = () => {
    if (timer) clearInterval(timer);
    process.exit(0);
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  let wsUrl = '';
  let boundsRaw: string | undefined;
  let intervalMs = 1500;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--ws' && i + 1 < argv.length) wsUrl = argv[++i]!;
    else if (a === '--bounds' && i + 1 < argv.length) boundsRaw = argv[++i]!;
    else if (a === '--interval-ms' && i + 1 < argv.length) intervalMs = Math.max(200, Number(argv[++i]!));
  }
  const bounds = parseBoundsArg(boundsRaw);

  if (wsUrl) {
    await runWsLoop(wsUrl, bounds, intervalMs);
  } else {
    const input = await new Response(Bun.stdin.stream()).text();
    if (!input.trim()) {
      console.error(
        'usage: echo "<HudSnapshot JSON>" | bun tools/ai-commander/commander.ts [--bounds ox,oz,w,d]\n' +
          '   or: bun tools/ai-commander/commander.ts --ws ws://127.0.0.1:7337?token=... [--interval-ms 1500]',
      );
      process.exit(2);
    }
    const snap = JSON.parse(input) as HudSnapshot;
    const decision = await decideWithOptionalLlm(snap, bounds);
    console.log(JSON.stringify(decision));
  }
}
