// Optional live WebSocket dev bridge for agent-driven iteration (`tools/mcp`).
// Activated when `?ws=ws://127.0.0.1:7337` is passed in the URL (zero overhead otherwise).

import type { MatchGuard } from './match_guard';
import { type WasmSim, formatStateHash } from './wasm';

export interface BridgeHandlers {
  sim: () => WasmSim;
  /** The bridge drives the sim directly, so it asks before changing the battle. */
  guard: Pick<MatchGuard, 'allow'>;
  onToast: (msg: string) => void;
  onReloadRequested: () => void;
}

export class DevBridgeClient {
  private ws: WebSocket | null = null;
  private readonly url: string;
  private readonly handlers: BridgeHandlers;

  constructor(url: string, handlers: BridgeHandlers) {
    this.url = url;
    this.handlers = handlers;
    this.connect();
  }

  public static maybeConnect(handlers: BridgeHandlers): DevBridgeClient | null {
    const params = new URLSearchParams(window.location.search);
    const wsUrl = params.get('ws');
    if (!wsUrl) return null;
    return new DevBridgeClient(wsUrl, handlers);
  }

  private connect(): void {
    try {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'hello', role: 'hosts/web' }));
        this.handlers.onToast('DEV BRIDGE CONNECTED');
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          this.handleMessage(msg);
        } catch {
          // ignore malformed bridge messages
        }
      });
    } catch {
      this.ws = null;
    }
  }

  private reply(requestId: unknown, payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // A HUD snapshot's game words are 64-bit, which JSON only holds as text.
      const text = (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value);
      this.ws.send(JSON.stringify({ type: 'reply', requestId, ...payload }, text));
    }
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const sim = this.handlers.sim();
    const type = String(msg.type ?? '');
    const reqId = msg.requestId;

    if ((type === 'set_param' || type === 'send_command') && !this.handlers.guard.allow('THE DEV BRIDGE')) {
      this.reply(reqId, { ok: false, error: 'lockstep match' });
      return;
    }

    if (type === 'set_param') {
      const key = String(msg.key ?? '');
      const value = String(msg.value ?? '');
      const ok = sim.setParam(`${key}=${value}`);
      if (ok) this.handlers.onToast(`PARAM ${key}=${value}`);
      this.reply(reqId, { ok, key, value, tick: Number(sim.tick()) });
    } else if (type === 'send_command') {
      const cmd = String(msg.command ?? '');
      let applied = 0;
      if (cmd === 'Move') {
        applied = sim.orderMove(Number(msg.x ?? 0), Number(msg.z ?? 0), false);
      } else if (cmd === 'AttackMove') {
        applied = sim.orderMove(Number(msg.x ?? 0), Number(msg.z ?? 0), true);
      } else if (cmd === 'Stop') {
        applied = sim.orderStop();
      } else if (cmd === 'SetFacing') {
        applied = sim.orderFacing(Number(msg.yaw ?? 0));
      } else if (cmd === 'CallSupport') {
        applied = sim.callSupport(
          Number(msg.asset ?? 0),
          Number(msg.slot ?? 0),
          Number(msg.x ?? 0),
          Number(msg.z ?? 0),
        );
      }
      this.reply(reqId, { ok: applied > 0, applied, tick: Number(sim.tick()) });
    } else if (type === 'get_state') {
      this.reply(reqId, {
        ok: true,
        tick: Number(sim.tick()),
        units: sim.unitCount(),
        state_hash: formatStateHash(sim.stateHash()),
        hud: sim.readHudSnapshot(),
      });
    } else if (type === 'reload_wasm') {
      this.handlers.onToast('HOT RELOAD SIGNAL RECEIVED');
      this.handlers.onReloadRequested();
      this.reply(reqId, { ok: true });
    }
  }

  public destroy(): void {
    this.ws?.close();
    this.ws = null;
  }
}
