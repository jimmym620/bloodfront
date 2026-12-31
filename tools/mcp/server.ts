#!/usr/bin/env bun
/**
 * Bloodfront `engine-mcp` — Provider-agnostic MCP stdio server + optional WebSocket dev bridge.
 *
 * Wraps the deterministic `./bloodfront` CLI and optional live `hosts/web` WebSocket bridge
 * so any coding agent (T3 Code, Claude, Gemini, Codex, etc.) can run headless sims, balance
 * sweeps, deterministic AOV captures, exact pixel picks, entity inspection, live commands,
 * parameter tuning, and engine catalog queries.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI_BIN = resolve(REPO_ROOT, 'bloodfront');
const DEFAULT_TARGET = 'examples/skirmish_demo';
const CLI_TIMEOUT_MS = Number(process.env.BLOODFRONT_CLI_TIMEOUT_MS ?? '120000');

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const TOOLS: ToolDef[] = [
  {
    name: 'run_scenario',
    description:
      'Run a Bloodfront scenario headless via `./bloodfront sim` (supports --set key=value overrides and multi-seed balance sweeps up to 200 seeds).',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Package directory (default: examples/skirmish_demo)' },
        ticks: { type: 'integer', description: 'Ticks to simulate (default: 1200)' },
        seed: { type: 'integer', description: 'Starting RNG seed (default: 1)' },
        seeds: {
          type: 'integer',
          description: 'Number of consecutive seeds to run for a balance sweep (default: 1, max: 200)',
        },
        params: {
          type: 'array',
          items: { type: 'string' },
          description: 'Typed parameter overrides in key=value form (e.g. "weapon.HV cannon.damage=120")',
        },
      },
    },
  },
  {
    name: 'verify_scenario',
    description:
      'Verify replay determinism from encoded command log, simulation invariants, and blood test suite.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Package directory (default: examples/skirmish_demo)' },
        ticks: { type: 'integer', description: 'Ticks to verify (default: 1200)' },
        seed: { type: 'integer', description: 'RNG seed (default: 1)' },
        every: { type: 'integer', description: 'Checkpoint interval in ticks (default: 50)' },
        params: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'capture_frame',
    description:
      'Render deterministic headless AOV PNGs (albedo, id, depth, los) + framing/coverage report + optional golden-frame diff.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Package directory (default: examples/skirmish_demo)' },
        tick: { type: 'integer', description: 'Simulation tick to capture (default: 0)' },
        seed: { type: 'integer', description: 'RNG seed (default: 1)' },
        cam: { type: 'string', description: 'Camera preset (overview|top|west|east|low) or eyeX,Y,Z@tx,ty,tz[:fov]' },
        size: { type: 'string', description: 'Output dimensions WxH (default: 640x360)' },
        aov: { type: 'string', description: 'Comma-separated AOVs: albedo,id,depth,los' },
        out: { type: 'string', description: 'Output directory for PNGs' },
        golden: { type: 'string', description: 'Optional golden PNG directory to diff against' },
        tolerance: { type: 'integer', description: 'Per-channel diff tolerance 0..255 (default: 0)' },
        params: { type: 'array', items: { type: 'string' } },
      },
      required: ['out'],
    },
  },
  {
    name: 'pick_pixel',
    description:
      'Exact pixel pick at (x, y) on a headless capture returning hit kind, entity ID, archetype, faction, world coords, cover %, exposure, and depth.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        tick: { type: 'integer' },
        seed: { type: 'integer' },
        cam: { type: 'string' },
        size: { type: 'string' },
        x: { type: 'integer' },
        y: { type: 'integer' },
        params: { type: 'array', items: { type: 'string' } },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'inspect_entity',
    description:
      'Inspect one entity at a given tick (position, yaw, HP, directional armor, weapon, order, cover %, hostile exposure).',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        tick: { type: 'integer' },
        seed: { type: 'integer' },
        entity: { type: 'integer', description: 'Raw 64-bit EntityId or slot index' },
        params: { type: 'array', items: { type: 'string' } },
      },
      required: ['entity'],
    },
  },
  {
    name: 'send_command',
    description:
      'Send a live RTS command (Move, AttackMove, Stop, SetFacing, CallSupport) to a connected hosts/web preview tab over the WebSocket dev bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: ['Move', 'AttackMove', 'Stop', 'SetFacing', 'CallSupport'] },
        x: { type: 'number' },
        z: { type: 'number' },
        yaw: { type: 'number' },
        asset: { type: 'integer' },
        slot: { type: 'integer' },
      },
      required: ['command'],
    },
  },
  {
    name: 'set_param',
    description:
      'Set a typed simulation/registry parameter (key=value) live over the WebSocket dev bridge without recompiling.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Parameter key (e.g. sim.gravity or weapon.HV cannon.damage)' },
        value: { type: 'string', description: 'New typed value' },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'get_state',
    description:
      'Query live tick, unit count, state hash, and HudSnapshot from a connected hosts/web preview tab over the WebSocket dev bridge.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'query_catalog',
    description:
      'Query the self-describing Bloodfront engine catalog (modules, CLI commands, tunable --set params, AOV layers, and schemas).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional filter substring' },
      },
    },
  },
];

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(CLI_BIN, args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        child.kill('SIGKILL');
        resolvePromise({
          code: 124,
          stdout: stdout.trim(),
          stderr: `${stderr.trim()}\nbloodfront CLI timed out after ${CLI_TIMEOUT_MS}ms`.trim(),
        });
      }
    }, CLI_TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('close', (code) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        resolvePromise({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
  });
}

// Optional live WebSocket dev bridge when BLOODFRONT_WS_PORT is configured.
// Hardened: binds strictly to 127.0.0.1, checks Origin, and requires a shared token.
type WsPeer = { send: (data: string) => void; data?: { role?: string } };
const wsClients = new Set<WsPeer>();
const pendingReplies = new Map<string, (data: Record<string, unknown>) => void>();
let reqCounter = 0;

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true; // Local CLI/sidecar clients don't send Origin
  try {
    const u = new URL(origin);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

const wsPort = Number(process.env.BLOODFRONT_WS_PORT ?? '0');
const wsToken = process.env.BLOODFRONT_WS_TOKEN || randomBytes(16).toString('hex');
if (wsPort > 0 && typeof Bun !== 'undefined') {
  console.error(`[bloodfront-mcp] dev bridge listening on ws://127.0.0.1:${wsPort}?token=${wsToken}`);
  Bun.serve<{ role?: string }>({
    hostname: '127.0.0.1',
    port: wsPort,
    fetch(req, server) {
      const origin = req.headers.get('origin');
      if (!isAllowedOrigin(origin)) {
        return new Response('Forbidden origin\n', { status: 403 });
      }
      const url = new URL(req.url);
      const supplied = url.searchParams.get('token') ?? req.headers.get('x-bloodfront-token') ?? '';
      if (supplied !== wsToken) {
        return new Response('Unauthorized: valid token required\n', { status: 401 });
      }
      if (server.upgrade(req, { data: { role: 'unknown' } })) return;
      return new Response('Bloodfront Dev Bridge WebSocket\n', { status: 200 });
    },
    websocket: {
      open(ws) {
        wsClients.add(ws);
      },
      close(ws) {
        wsClients.delete(ws);
      },
      message(ws, message) {
        try {
          const parsed = JSON.parse(String(message)) as Record<string, unknown>;
          if (parsed.type === 'hello' && typeof parsed.role === 'string') {
            ws.data = { role: parsed.role };
            return;
          }
          if (parsed.type === 'reply' && typeof parsed.requestId === 'string') {
            const cb = pendingReplies.get(parsed.requestId);
            if (cb) {
              pendingReplies.delete(parsed.requestId);
              cb(parsed);
            }
            return;
          }
          // Relay hot-reload & sidecar commands between authenticated local clients
          if (
            parsed.type === 'reload_wasm' ||
            parsed.type === 'send_command' ||
            parsed.type === 'set_param' ||
            parsed.type === 'get_state'
          ) {
            const wire = JSON.stringify(parsed);
            for (const client of wsClients) {
              if (client !== ws) {
                client.send(wire);
              }
            }
          }
        } catch {
          // ignore malformed frames
        }
      },
    },
  });
}

function sendBridgeRequest(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (wsClients.size === 0) {
    return Promise.resolve({
      ok: false,
      note: `No live hosts/web preview tab connected. Start with BLOODFRONT_WS_PORT=7337 and open http://localhost:5173/?ws=ws://127.0.0.1:7337?token=${wsToken}.`,
    });
  }
  const requestId = `req-${++reqCounter}`;
  const wire = JSON.stringify({ ...payload, requestId });
  for (const client of wsClients) {
    client.send(wire);
  }
  return new Promise((res) => {
    const timer = setTimeout(() => {
      pendingReplies.delete(requestId);
      res({ ok: false, note: 'Timed out waiting for preview reply.' });
    }, 2000);
    pendingReplies.set(requestId, (data) => {
      clearTimeout(timer);
      res(data);
    });
  });
}

function appendParams(args: string[], params: unknown): void {
  if (!Array.isArray(params)) return;
  for (const p of params) {
    if (typeof p === 'string' && p.includes('=')) {
      args.push('--set', p);
    }
  }
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const target = typeof args.target === 'string' && args.target.length > 0 ? args.target : DEFAULT_TARGET;

  if (name === 'run_scenario') {
    const ticks = Number(args.ticks ?? 1200);
    const seed = Number(args.seed ?? 1);
    const seeds = Math.min(200, Math.max(1, Number(args.seeds ?? 1)));

    if (seeds === 1) {
      const cliArgs = ['sim', target, '--ticks', String(ticks), '--seed', String(seed), '--metrics', 'json'];
      appendParams(cliArgs, args.params);
      const r = await runCli(cliArgs);
      return { text: r.stdout || r.stderr, isError: r.code !== 0 };
    }

    // Batch multi-seed sweep (up to 200 seeds) with aggregated balance summary!
    const winsByFaction: Record<string, number> = {};
    let totalKills = 0;
    let totalProblems = 0;
    let totalMs = 0;
    const hashes: string[] = [];

    for (let s = 0; s < seeds; s++) {
      const cliArgs = ['sim', target, '--ticks', String(ticks), '--seed', String(seed + s), '--metrics', 'json'];
      appendParams(cliArgs, args.params);
      const r = await runCli(cliArgs);
      if (r.code !== 0) {
        return { text: `Seed ${seed + s} failed: ${r.stderr || r.stdout}`, isError: true };
      }
      const m = JSON.parse(r.stdout) as {
        state_hash: string;
        elapsed_ms: number;
        kills: number;
        problems: string[];
        factions: Array<{ faction: string; alive: number }>;
      };
      hashes.push(m.state_hash);
      totalKills += m.kills;
      totalProblems += m.problems.length;
      totalMs += m.elapsed_ms;
      let bestFac = 'draw';
      let bestAlive = -1;
      for (const f of m.factions) {
        if (f.alive > bestAlive) {
          bestAlive = f.alive;
          bestFac = f.faction;
        } else if (f.alive === bestAlive) {
          bestFac = 'draw';
        }
      }
      winsByFaction[bestFac] = (winsByFaction[bestFac] ?? 0) + 1;
    }

    return {
      text: JSON.stringify({
        target,
        ticks,
        seeds_run: seeds,
        seed_start: seed,
        total_sim_ms: Number(totalMs.toFixed(2)),
        avg_kills: Number((totalKills / seeds).toFixed(2)),
        total_problems: totalProblems,
        outcomes_by_leading_faction: winsByFaction,
        sample_hashes: hashes.slice(0, 5),
      }),
      isError: totalProblems > 0,
    };
  }

  if (name === 'verify_scenario') {
    const cliArgs = [
      'verify',
      target,
      '--ticks',
      String(Number(args.ticks ?? 1200)),
      '--seed',
      String(Number(args.seed ?? 1)),
      '--every',
      String(Number(args.every ?? 50)),
      '--json',
    ];
    appendParams(cliArgs, args.params);
    const r = await runCli(cliArgs);
    return { text: r.stdout || r.stderr, isError: r.code !== 0 };
  }

  if (name === 'capture_frame') {
    const cliArgs = [
      'capture',
      target,
      '--tick',
      String(Number(args.tick ?? 0)),
      '--seed',
      String(Number(args.seed ?? 1)),
      '--cam',
      String(args.cam ?? 'overview'),
      '--size',
      String(args.size ?? '640x360'),
      '--aov',
      String(args.aov ?? 'albedo,id,depth,los'),
      '--out',
      String(args.out ?? '/tmp/bloodfront-capture'),
      '--json',
    ];
    if (typeof args.golden === 'string' && args.golden.length > 0) {
      cliArgs.push('--golden', args.golden);
    }
    if (args.tolerance !== undefined) {
      cliArgs.push('--tolerance', String(Number(args.tolerance)));
    }
    appendParams(cliArgs, args.params);
    const r = await runCli(cliArgs);
    return { text: r.stdout || r.stderr, isError: r.code !== 0 };
  }

  if (name === 'pick_pixel') {
    const cliArgs = [
      'pick',
      target,
      '--tick',
      String(Number(args.tick ?? 0)),
      '--seed',
      String(Number(args.seed ?? 1)),
      '--cam',
      String(args.cam ?? 'overview'),
      '--size',
      String(args.size ?? '640x360'),
      '--xy',
      `${Number(args.x)},${Number(args.y)}`,
      '--json',
    ];
    appendParams(cliArgs, args.params);
    const r = await runCli(cliArgs);
    return { text: r.stdout || r.stderr, isError: r.code !== 0 };
  }

  if (name === 'inspect_entity') {
    const cliArgs = [
      'inspect',
      target,
      '--tick',
      String(Number(args.tick ?? 0)),
      '--seed',
      String(Number(args.seed ?? 1)),
      '--entity',
      String(Number(args.entity)),
      '--json',
    ];
    appendParams(cliArgs, args.params);
    const r = await runCli(cliArgs);
    return { text: r.stdout || r.stderr, isError: r.code !== 0 };
  }

  if (name === 'send_command') {
    const res = await sendBridgeRequest({ type: 'send_command', ...args });
    return { text: JSON.stringify(res), isError: !res.ok };
  }

  if (name === 'set_param') {
    const res = await sendBridgeRequest({ type: 'set_param', key: args.key, value: args.value });
    return { text: JSON.stringify(res), isError: !res.ok };
  }

  if (name === 'get_state') {
    const res = await sendBridgeRequest({ type: 'get_state' });
    return { text: JSON.stringify(res), isError: !res.ok };
  }

  if (name === 'query_catalog') {
    const cliArgs = ['catalog'];
    if (typeof args.query === 'string' && args.query.length > 0) cliArgs.push(args.query);
    const r = await runCli(cliArgs);
    return { text: r.stdout || r.stderr, isError: r.code !== 0 };
  }

  return { text: `Unknown tool: ${name}`, isError: true };
}

function writeMessage(obj: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

let buffer = '';
const lineQueue: string[] = [];
let processingQueue = false;

async function handleLine(line: string): Promise<void> {
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }

  if (req.method === 'notifications/initialized') return;

  if (req.method === 'initialize') {
    writeMessage({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'bloodfront-engine-mcp', version: '0.4.0' },
        capabilities: { tools: {} },
      },
    });
  } else if (req.method === 'ping') {
    writeMessage({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
  } else if (req.method === 'tools/list') {
    writeMessage({ jsonrpc: '2.0', id: req.id ?? null, result: { tools: TOOLS } });
  } else if (req.method === 'tools/call') {
    const p = req.params ?? {};
    const toolName = String(p.name ?? '');
    const toolArgs = (p.arguments ?? {}) as Record<string, unknown>;
    const out = await handleToolCall(toolName, toolArgs);
    writeMessage({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        content: [{ type: 'text', text: out.text }],
        isError: Boolean(out.isError),
      },
    });
  } else {
    writeMessage({
      jsonrpc: '2.0',
      id: req.id ?? null,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    });
  }
}

async function drainQueue(): Promise<void> {
  if (processingQueue) return;
  processingQueue = true;
  try {
    while (lineQueue.length > 0) {
      const next = lineQueue.shift()!;
      await handleLine(next);
    }
  } finally {
    processingQueue = false;
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  let nl = buffer.indexOf('\n');
  while (nl !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    nl = buffer.indexOf('\n');
    if (line) lineQueue.push(line);
  }
  void drainQueue();
});
process.stdin.on('end', () => {
  const tail = buffer.trim();
  buffer = '';
  if (tail) {
    lineQueue.push(tail);
    void drainQueue();
  }
});
