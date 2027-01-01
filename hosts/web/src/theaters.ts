// Interactive Space Fleet Combat & 4X Strategic Galaxy Map Renderer/Controller.
// Renders onto a high-DPI 2D tactical canvas overlay (`#theater-canvas`) whenever the
// active theater mode is `'space'` or `'galaxy'`.

import { type SimClient } from './sim_client';
import {
  type GalaxyFleetHud,
  type GalaxyPlanetHud,
  type GalaxySnapshot,
  SPECTATOR_FACTION,
  type SpaceShipHud,
  type SpaceSnapshot,
} from './wasm';

export type TheaterMode = 'ground' | 'space' | 'galaxy';

export interface TheaterCallbacks {
  getActiveFaction: () => number;
  onToast: (msg: string, durationMs?: number) => void;
  onEscalateGround: (reason: string) => void;
}

interface StarDot {
  nx: number;
  ny: number;
  size: number;
  alpha: number;
  twinklePhase: number;
}

const FACTION_COLORS = ['#4cc9f0', '#f06449', '#43d997', '#f0c44c', '#b478f0', '#9ab0c4'];

function factionColor(faction: number): string {
  return FACTION_COLORS[Math.abs(faction) % FACTION_COLORS.length]!;
}

function shipRawId(ship: SpaceShipHud, fallbackIdx: number): bigint {
  const raw = ship.entity_raw ?? ship.id ?? fallbackIdx + 1;
  try {
    return BigInt(raw);
  } catch {
    return BigInt(fallbackIdx + 1);
  }
}

function planetCoordY(p: GalaxyPlanetHud): number {
  return p.z ?? p.y ?? 0;
}

function shipShields(ship: SpaceShipHud): [number, number, number, number] {
  if (ship.shields && ship.shields.length === 4) {
    return ship.shields;
  }
  return [
    ship.shield_fore ?? 0,
    ship.shield_port ?? 0,
    ship.shield_starboard ?? 0,
    ship.shield_aft ?? 0,
  ];
}

function shipMaxShields(ship: SpaceShipHud, cur: [number, number, number, number]): [number, number, number, number] {
  if (ship.max_shields && ship.max_shields.length === 4) {
    return [
      Math.max(1, ship.max_shields[0]),
      Math.max(1, ship.max_shields[1]),
      Math.max(1, ship.max_shields[2]),
      Math.max(1, ship.max_shields[3]),
    ];
  }
  return [
    Math.max(1, ship.max_shield_fore ?? cur[0] ?? 100),
    Math.max(1, ship.max_shield_port ?? cur[1] ?? 100),
    Math.max(1, ship.max_shield_starboard ?? cur[2] ?? 100),
    Math.max(1, ship.max_shield_aft ?? cur[3] ?? 100),
  ];
}

function generateStars(count: number): StarDot[] {
  const out: StarDot[] = [];
  let s = 0x51a7_9921;
  const next = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0xffff_ffff;
  };
  for (let i = 0; i < count; i++) {
    out.push({
      nx: next(),
      ny: next(),
      size: 0.7 + next() * 1.6,
      alpha: 0.22 + next() * 0.62,
      twinklePhase: next() * Math.PI * 2,
    });
  }
  return out;
}

export class TheaterController {
  private readonly sim: SimClient;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly hudEl: HTMLElement;
  private readonly callbacks: TheaterCallbacks;

  private mode: TheaterMode = 'ground';
  private readonly stars: StarDot[] = generateStars(190);

  // Live snapshots
  private spaceSnap: SpaceSnapshot | null = null;
  private galaxySnap: GalaxySnapshot | null = null;
  // `undefined` until the first snapshot arrives, then whether this WASM has the theater at all.
  private spaceAvailable: boolean | undefined;
  private galaxyAvailable: boolean | undefined;
  /** One theater step in flight at a time; battle time keeps accumulating meanwhile. */
  private stepInFlight = false;
  /** Holds back HUD rebuilds while a button in it is pressed, so the click is not lost. */
  private hudPressed = false;
  private simAccum = 0;
  private hudSyncTimer = 0;

  // Space theater interaction state
  private selectedShipRaw: bigint | null = null;
  private spaceCenterX = 0;
  private spaceCenterZ = 0;
  private spaceScale = 1.0;

  // Galaxy theater interaction state
  private selectedFleetIdx: number | null = null;
  private selectedPlanetIdx: number | null = null;
  private galaxyBounds = { minX: -100, maxX: 100, minY: -100, maxY: 100 };
  private readonly laneProgress = new Map<number, { startRem: number; lastRem: number }>();

  constructor(
    sim: SimClient,
    canvas: HTMLCanvasElement,
    hudEl: HTMLElement,
    callbacks: TheaterCallbacks,
  ) {
    this.sim = sim;
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for #theater-canvas.');
    this.ctx = ctx;
    this.hudEl = hudEl;
    this.callbacks = callbacks;

    this.bindPointerEvents();
  }

  public getMode(): TheaterMode {
    return this.mode;
  }

  public setMode(next: TheaterMode): void {
    this.mode = next;
    const active = next !== 'ground';
    this.canvas.classList.toggle('hidden', !active);
    this.hudEl.classList.toggle('hidden', !active);
    this.simAccum = 0;
    this.hudSyncTimer = 1; // force immediate HUD bar refresh

    if (next === 'space') {
      void this.refreshSpace().then(() => this.fitSpaceView());
    } else if (next === 'galaxy') {
      void this.refreshGalaxy();
    }
  }

  private async refreshSpace(): Promise<void> {
    this.spaceSnap = await this.sim.spaceSnapshot();
    this.spaceAvailable = this.spaceSnap !== null;
    this.hudSyncTimer = 1;
  }

  private async refreshGalaxy(): Promise<void> {
    this.galaxySnap = await this.sim.galaxySnapshot();
    this.galaxyAvailable = this.galaxySnap !== null;
    this.fitGalaxyBounds();
    this.hudSyncTimer = 1;
  }

  /** Steps the active theater and fetches the snapshot that results. */
  private async step(steps: number): Promise<void> {
    this.stepInFlight = true;
    try {
      if (this.mode === 'space') {
        void this.sim.spaceStep(steps);
        this.spaceSnap = await this.sim.spaceSnapshot();
      } else if (this.mode === 'galaxy') {
        void this.sim.galaxyStep(steps);
        this.galaxySnap = await this.sim.galaxySnapshot();
        this.fitGalaxyBounds();
      }
    } finally {
      this.stepInFlight = false;
    }
  }

  public stepOnce(): void {
    void this.step(1).then(() => {
      this.hudSyncTimer = 1;
    });
  }

  public update(dtSec: number, paused: boolean, speedMult: number, nowSec: number): void {
    if (this.mode === 'ground') return;

    this.resizeCanvas();

    if (!paused) {
      // 4X strategic ticks advance at a readable ~4 ticks/sec at 1x speed
      const [stepDt, maxSteps] = this.mode === 'space' ? [1 / 30, 4] : [0.25, 3];
      this.simAccum = Math.min(this.simAccum + dtSec * speedMult, stepDt * maxSteps);
      const steps = this.stepInFlight ? 0 : Math.floor(this.simAccum / stepDt);
      if (steps > 0) {
        this.simAccum -= steps * stepDt;
        void this.step(steps);
      }
    }

    if (this.mode === 'space') this.renderSpace(nowSec);
    else this.renderGalaxy(nowSec);

    this.hudSyncTimer += dtSec;
    if (this.hudSyncTimer >= 0.12 && !this.hudPressed) {
      this.hudSyncTimer = 0;
      this.renderContextualHud();
    }
  }

  private resizeCanvas(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private activeFaction(): number {
    const f = this.callbacks.getActiveFaction();
    return f === SPECTATOR_FACTION ? 0 : f;
  }

  // ============================================================================
  // Coordinate Transforms
  // ============================================================================

  private fitSpaceView(): void {
    const ships = this.spaceSnap?.ships;
    if (!ships || ships.length === 0) {
      this.spaceCenterX = 0;
      this.spaceCenterZ = 0;
      this.spaceScale = 1.0;
      return;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const s of ships) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    this.spaceCenterX = (minX + maxX) * 0.5;
    this.spaceCenterZ = (minZ + maxZ) * 0.5;
    const span = Math.max(120, Math.max(maxX - minX, maxZ - minZ) * 1.45);
    const viewDim = Math.max(320, Math.min(this.canvas.clientWidth, this.canvas.clientHeight) - 200);
    this.spaceScale = viewDim / span;
  }

  private spaceWorldToScreen(wx: number, wz: number): [number, number] {
    const cw = this.canvas.clientWidth || window.innerWidth;
    const ch = this.canvas.clientHeight || window.innerHeight;
    return [
      cw * 0.5 + (wx - this.spaceCenterX) * this.spaceScale,
      ch * 0.5 + (wz - this.spaceCenterZ) * this.spaceScale,
    ];
  }

  private spaceScreenToWorld(sx: number, sy: number): [number, number] {
    const cw = this.canvas.clientWidth || window.innerWidth;
    const ch = this.canvas.clientHeight || window.innerHeight;
    return [
      this.spaceCenterX + (sx - cw * 0.5) / this.spaceScale,
      this.spaceCenterZ + (sy - ch * 0.5) / this.spaceScale,
    ];
  }

  private fitGalaxyBounds(): void {
    const planets = this.galaxySnap?.planets;
    if (!planets || planets.length === 0) return;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const p of planets) {
      const py = planetCoordY(p);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const padX = Math.max(25, (maxX - minX) * 0.18);
    const padY = Math.max(25, (maxY - minY) * 0.22);
    this.galaxyBounds = {
      minX: minX - padX,
      maxX: maxX + padX,
      minY: minY - padY,
      maxY: maxY + padY,
    };
  }

  private galaxyWorldToScreen(gx: number, gy: number): [number, number] {
    const cw = this.canvas.clientWidth || window.innerWidth;
    const ch = this.canvas.clientHeight || window.innerHeight;
    const padLeft = 120;
    const padRight = 120;
    const padTop = 100;
    const padBottom = 150;
    const usableW = Math.max(200, cw - padLeft - padRight);
    const usableH = Math.max(160, ch - padTop - padBottom);
    const spanX = Math.max(1, this.galaxyBounds.maxX - this.galaxyBounds.minX);
    const spanY = Math.max(1, this.galaxyBounds.maxY - this.galaxyBounds.minY);
    const scale = Math.min(usableW / spanX, usableH / spanY);
    const cx = (this.galaxyBounds.minX + this.galaxyBounds.maxX) * 0.5;
    const cy = (this.galaxyBounds.minY + this.galaxyBounds.maxY) * 0.5;
    return [
      padLeft + usableW * 0.5 + (gx - cx) * scale,
      padTop + usableH * 0.5 + (gy - cy) * scale,
    ];
  }

  private fleetScreenPos(fleet: GalaxyFleetHud, planets: readonly GalaxyPlanetHud[]): [number, number] | null {
    const src = planets.find((p) => p.index === fleet.at_planet) ?? planets[fleet.at_planet];
    if (!src) return null;
    const [sx, sy] = this.galaxyWorldToScreen(src.x, planetCoordY(src));

    if (fleet.dest_planet !== null && fleet.dest_planet !== undefined && fleet.travel_remaining > 0) {
      const dst = planets.find((p) => p.index === fleet.dest_planet) ?? planets[fleet.dest_planet];
      if (dst) {
        const [dx, dy] = this.galaxyWorldToScreen(dst.x, planetCoordY(dst));
        const tracker = this.laneProgress.get(fleet.index);
        let total = fleet.travel_total ?? 0;
        if (total <= 0) {
          if (!tracker || fleet.travel_remaining > tracker.lastRem) {
            this.laneProgress.set(fleet.index, {
              startRem: Math.max(1, fleet.travel_remaining),
              lastRem: fleet.travel_remaining,
            });
            total = Math.max(1, fleet.travel_remaining);
          } else {
            tracker.lastRem = fleet.travel_remaining;
            total = tracker.startRem;
          }
        }
        const t = Math.min(0.95, Math.max(0.08, 1 - fleet.travel_remaining / Math.max(1, total)));
        return [sx + (dx - sx) * t, sy + (dy - sy) * t];
      }
    }

    // Orbiting at_planet: offset cleanly around the planet ring by fleet index
    const angle = (fleet.index * 1.65 - 0.7) % (Math.PI * 2);
    const orbitR = 34;
    return [sx + Math.cos(angle) * orbitR, sy + Math.sin(angle) * orbitR];
  }

  // ============================================================================
  // Pointer Interaction
  // ============================================================================

  private bindPointerEvents(): void {
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.hudEl.addEventListener('pointerdown', () => {
      this.hudPressed = true;
    });
    for (const type of ['pointerup', 'pointercancel']) {
      window.addEventListener(type, () => {
        this.hudPressed = false;
      });
    }

    this.canvas.addEventListener('wheel', (e) => {
      if (this.mode !== 'space') return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.11;
      this.spaceScale = Math.min(4.5, Math.max(0.2, this.spaceScale * factor));
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.mode === 'ground') return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.mode === 'space') {
        void this.handleSpaceClick(sx, sy, e.button);
      } else if (this.mode === 'galaxy') {
        void this.handleGalaxyClick(sx, sy, e.button);
      }
    });
  }

  private async handleSpaceClick(sx: number, sy: number, button: number): Promise<void> {
    const snap = this.spaceSnap;
    if (!snap) return;

    // Hit-test ships in screen space
    let hitShip: { ship: SpaceShipHud; rawId: bigint } | null = null;
    let bestDist = 30;
    for (let i = 0; i < snap.ships.length; i++) {
      const ship = snap.ships[i]!;
      const [px, py] = this.spaceWorldToScreen(ship.x, ship.z);
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestDist) {
        bestDist = d;
        hitShip = { ship, rawId: shipRawId(ship, i) };
      }
    }

    if (button === 0) {
      if (hitShip) {
        this.selectedShipRaw = hitShip.rawId;
        this.hudSyncTimer = 1;
      } else {
        this.selectedShipRaw = null;
        this.hudSyncTimer = 1;
      }
      return;
    }

    if (button === 2 && this.selectedShipRaw !== null) {
      const selShip = snap.ships.find((s, i) => shipRawId(s, i) === this.selectedShipRaw);
      if (hitShip && hitShip.rawId !== this.selectedShipRaw && (!selShip || hitShip.ship.faction !== selShip.faction)) {
        const ok = await this.sim.spaceOrderAttack(this.selectedShipRaw, hitShip.rawId);
        this.callbacks.onToast(ok ? 'FLEET ENGAGE ORDER ISSUED' : 'ATTACK ORDER REJECTED');
      } else {
        const [wx, wz] = this.spaceScreenToWorld(sx, sy);
        const ok = await this.sim.spaceOrderMove(this.selectedShipRaw, wx, wz);
        this.callbacks.onToast(ok ? `COURSE SET (${Math.round(wx)}, ${Math.round(wz)})` : 'MOVE ORDER REJECTED');
      }
      await this.refreshSpace();
    }
  }

  private async handleGalaxyClick(sx: number, sy: number, button: number): Promise<void> {
    const snap = this.galaxySnap;
    if (!snap) return;

    // 1. Check fleet hit on LMB
    if (button === 0) {
      let bestFleet: GalaxyFleetHud | null = null;
      let bestDist = 20;
      for (const fl of snap.fleets) {
        if (fl.alive === false) continue;
        const pos = this.fleetScreenPos(fl, snap.planets);
        if (!pos) continue;
        const d = Math.hypot(pos[0] - sx, pos[1] - sy);
        if (d < bestDist) {
          bestDist = d;
          bestFleet = fl;
        }
      }
      if (bestFleet) {
        this.selectedFleetIdx = bestFleet.index;
        this.selectedPlanetIdx = bestFleet.at_planet;
        this.hudSyncTimer = 1;
        return;
      }
    }

    // 2. Check planet hit
    let hitPlanet: GalaxyPlanetHud | null = null;
    let bestPlanetDist = 30;
    for (const p of snap.planets) {
      const [px, py] = this.galaxyWorldToScreen(p.x, planetCoordY(p));
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestPlanetDist) {
        bestPlanetDist = d;
        hitPlanet = p;
      }
    }

    if (button === 0) {
      this.selectedPlanetIdx = hitPlanet ? hitPlanet.index : null;
      if (!hitPlanet) this.selectedFleetIdx = null;
      this.hudSyncTimer = 1;
      return;
    }

    if (button === 2 && hitPlanet && this.selectedFleetIdx !== null) {
      const fleet = snap.fleets.find((f) => f.index === this.selectedFleetIdx);
      const fac = fleet ? fleet.faction : this.activeFaction();
      const fleetIdx = this.selectedFleetIdx;
      const ok = await this.sim.galaxyMoveFleet(fac, fleetIdx, hitPlanet.index);
      this.callbacks.onToast(
        ok ? `FLEET #${fleetIdx} JUMPING TO ${hitPlanet.name.toUpperCase()}` : 'NO HYPERLANE ROUTE / ORDER REJECTED',
      );
      await this.refreshGalaxy();
    }
  }

  // ============================================================================
  // Space Theater Rendering
  // ============================================================================

  private drawStarfield(cw: number, ch: number, nowSec: number): void {
    const ctx = this.ctx;
    const grad = ctx.createRadialGradient(cw * 0.5, ch * 0.48, 30, cw * 0.5, ch * 0.5, Math.max(cw, ch) * 0.72);
    grad.addColorStop(0, '#0d1929');
    grad.addColorStop(0.55, '#070e18');
    grad.addColorStop(1, '#04080e');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cw, ch);

    for (const st of this.stars) {
      const twinkle = 0.7 + 0.3 * Math.sin(nowSec * 1.6 + st.twinklePhase);
      ctx.fillStyle = `rgba(196, 224, 248, ${(st.alpha * twinkle).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(st.nx * cw, st.ny * ch, st.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private renderSpace(nowSec: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.width / dpr;
    const ch = this.canvas.height / dpr;
    const ctx = this.ctx;

    ctx.save();
    ctx.scale(dpr, dpr);
    this.drawStarfield(cw, ch, nowSec);

    // Subtle tactical radar rings
    ctx.strokeStyle = 'rgba(76, 201, 240, 0.08)';
    ctx.lineWidth = 1;
    for (const r of [90, 180, 280, 390]) {
      ctx.beginPath();
      ctx.arc(cw * 0.5, ch * 0.5, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cw * 0.5 - 420, ch * 0.5);
    ctx.lineTo(cw * 0.5 + 420, ch * 0.5);
    ctx.moveTo(cw * 0.5, ch * 0.5 - 360);
    ctx.lineTo(cw * 0.5, ch * 0.5 + 360);
    ctx.stroke();

    const snap = this.spaceSnap;
    if (!snap) {
      if (this.spaceAvailable === false) {
        this.drawUnavailableNotice(cw, ch, 'SPACE FLEET THEATER', 'WASM space exports not present in current build — run ./scripts/build-wasm.sh');
      }
      ctx.restore();
      return;
    }

    // Draw order vectors first
    for (let i = 0; i < snap.ships.length; i++) {
      const ship = snap.ships[i]!;
      const [sx, sy] = this.spaceWorldToScreen(ship.x, ship.z);
      if (ship.target_x !== undefined && ship.target_z !== undefined) {
        const [tx, ty] = this.spaceWorldToScreen(ship.target_x, ship.target_z);
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = ship.order === 'Attack' ? 'rgba(240, 100, 73, 0.55)' : 'rgba(67, 217, 151, 0.55)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw ships, 4-arc directional shields, hull & hardpoint health bars
    for (let i = 0; i < snap.ships.length; i++) {
      const ship = snap.ships[i]!;
      const rawId = shipRawId(ship, i);
      const selected = this.selectedShipRaw === rawId;
      const [sx, sy] = this.spaceWorldToScreen(ship.x, ship.z);
      const col = factionColor(ship.faction);
      const role = (ship.class ?? ship.role ?? ship.class_name ?? ship.name ?? '').toLowerCase();
      const isStation = role.includes('station') || role.includes('orbital');
      const isFighter = role.includes('fighter') || role.includes('squadron');
      const isCapital = role.includes('capital') || role.includes('cruiser') || role.includes('battle') || role.includes('dread');
      const size = isStation ? 22 : isCapital ? 20 : isFighter ? 9 : 14;

      // 4-arc directional shield arcs (fore, starboard, aft, port)
      const shieldRadius = size + 9;
      const curS = shipShields(ship);
      const maxS = shipMaxShields(ship, curS);
      const arcs: Array<{ centerAngle: number; ratio: number }> = [
        { centerAngle: ship.yaw - Math.PI * 0.5, ratio: Math.min(1, Math.max(0, curS[0] / maxS[0])) },
        { centerAngle: ship.yaw, ratio: Math.min(1, Math.max(0, curS[2] / maxS[2])) },
        { centerAngle: ship.yaw + Math.PI * 0.5, ratio: Math.min(1, Math.max(0, curS[3] / maxS[3])) },
        { centerAngle: ship.yaw + Math.PI, ratio: Math.min(1, Math.max(0, curS[1] / maxS[1])) },
      ];
      const halfSpan = Math.PI * 0.21;
      for (const arc of arcs) {
        if (arc.ratio <= 0.01) continue;
        ctx.strokeStyle = `rgba(90, 215, 255, ${(0.22 + arc.ratio * 0.72).toFixed(3)})`;
        ctx.lineWidth = 1.6 + arc.ratio * 1.8;
        ctx.beginPath();
        ctx.arc(sx, sy, shieldRadius, arc.centerAngle - halfSpan, arc.centerAngle + halfSpan);
        ctx.stroke();
      }

      // Selection reticle
      if (selected) {
        ctx.strokeStyle = '#5effb0';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(sx, sy, shieldRadius + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Ship hull silhouette
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(ship.yaw);
      ctx.fillStyle = col;
      ctx.strokeStyle = '#e8f4ff';
      ctx.lineWidth = 1.2;

      if (isStation) {
        // Octagonal orbital station
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4;
          const rx = Math.cos(a) * size * 0.85;
          const ry = Math.sin(a) * size * 0.85;
          if (k === 0) ctx.moveTo(rx, ry);
          else ctx.lineTo(rx, ry);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (isFighter) {
        // Delta squadron triad
        ctx.beginPath();
        ctx.moveTo(0, -size);
        ctx.lineTo(size * 0.8, size * 0.75);
        ctx.lineTo(0, size * 0.35);
        ctx.lineTo(-size * 0.8, size * 0.75);
        ctx.closePath();
        ctx.fill();
      } else if (isCapital) {
        // Heavy capital warship
        ctx.beginPath();
        ctx.moveTo(0, -size);
        ctx.lineTo(size * 0.52, -size * 0.25);
        ctx.lineTo(size * 0.65, size * 0.75);
        ctx.lineTo(size * 0.28, size * 0.92);
        ctx.lineTo(-size * 0.28, size * 0.92);
        ctx.lineTo(-size * 0.65, size * 0.75);
        ctx.lineTo(-size * 0.52, -size * 0.25);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        // Escort frigate
        ctx.beginPath();
        ctx.moveTo(0, -size);
        ctx.lineTo(size * 0.58, size * 0.65);
        ctx.lineTo(0, size * 0.9);
        ctx.lineTo(-size * 0.58, size * 0.65);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      // Hull & hardpoint health bars below ship
      const barW = Math.max(28, size * 1.9);
      const barX = sx - barW * 0.5;
      const barY = sy + shieldRadius + 6;
      const hullRatio = Math.min(1, Math.max(0, ship.hull / Math.max(1, ship.max_hull)));

      ctx.fillStyle = 'rgba(6, 12, 20, 0.82)';
      ctx.fillRect(barX, barY, barW, 4);
      ctx.fillStyle = hullRatio > 0.5 ? '#43d997' : hullRatio > 0.25 ? '#f0b14c' : '#f05a47';
      ctx.fillRect(barX, barY, barW * hullRatio, 4);

      // Hardpoint health pips / mini bar
      const hps = ship.hardpoints;
      if (hps && hps.length > 0) {
        const gap = 2;
        const pipW = Math.max(3, (barW - gap * (hps.length - 1)) / hps.length);
        for (let k = 0; k < hps.length; k++) {
          const hp = hps[k]!;
          const curHp = hp.hp ?? hp.health ?? 0;
          const maxHp = Math.max(1, hp.max_hp ?? hp.max_health ?? 1);
          const hr = Math.min(1, Math.max(0, curHp / maxHp));
          const px = barX + k * (pipW + gap);
          ctx.fillStyle = 'rgba(6, 12, 20, 0.82)';
          ctx.fillRect(px, barY + 6, pipW, 3);
          ctx.fillStyle = hr > 0 ? '#4cc9f0' : 'rgba(240, 90, 71, 0.45)';
          ctx.fillRect(px, barY + 6, pipW * hr, 3);
        }
      } else if (ship.hardpoints_total && ship.hardpoints_total > 0) {
        const hpRatio = Math.min(1, Math.max(0, (ship.hardpoints_alive ?? 0) / ship.hardpoints_total));
        ctx.fillStyle = 'rgba(6, 12, 20, 0.82)';
        ctx.fillRect(barX, barY + 6, barW, 3);
        ctx.fillStyle = '#4cc9f0';
        ctx.fillRect(barX, barY + 6, barW * hpRatio, 3);
      }

      // Ship label
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(220, 236, 248, 0.85)';
      ctx.fillText((ship.name ?? `SHIP #${i + 1}`).toUpperCase(), sx, barY + 19);
    }

    ctx.restore();
  }

  // ============================================================================
  // 4X Galaxy Map Rendering
  // ============================================================================

  private renderGalaxy(nowSec: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.width / dpr;
    const ch = this.canvas.height / dpr;
    const ctx = this.ctx;

    ctx.save();
    ctx.scale(dpr, dpr);
    this.drawStarfield(cw, ch, nowSec);

    const snap = this.galaxySnap;
    if (!snap) {
      if (this.galaxyAvailable === false) {
        this.drawUnavailableNotice(cw, ch, '4X STRATEGIC GALAXY MAP', 'WASM galaxy exports not present in current build — run ./scripts/build-wasm.sh');
      }
      ctx.restore();
      return;
    }

    // 1. Glowing hyperlanes
    for (const lane of snap.lanes) {
      const pa = snap.planets.find((p) => p.index === lane.a) ?? snap.planets[lane.a];
      const pb = snap.planets.find((p) => p.index === lane.b) ?? snap.planets[lane.b];
      if (!pa || !pb) continue;
      const [ax, ay] = this.galaxyWorldToScreen(pa.x, planetCoordY(pa));
      const [bx, by] = this.galaxyWorldToScreen(pb.x, planetCoordY(pb));

      ctx.strokeStyle = 'rgba(76, 201, 240, 0.14)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(116, 198, 236, 0.48)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();

      const travelCost = lane.cost ?? lane.travel_ticks;
      if (travelCost) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(146, 184, 210, 0.72)';
        ctx.fillText(`${travelCost}T`, mx, my - 5);
      }
    }

    // 2. Planets / Star Systems
    for (const p of snap.planets) {
      const [px, py] = this.galaxyWorldToScreen(p.x, planetCoordY(p));
      const col = factionColor(p.owner);
      const selected = this.selectedPlanetIdx === p.index;
      const hasStation = Boolean(
        p.station || p.has_station || (p.defense_station !== undefined && p.defense_station !== null),
      );
      const garrison = p.garrison_count ?? p.garrison ?? 0;
      const queueLen = p.build_queue_len ?? p.queue_len ?? 0;

      // Ambient faction halo
      const halo = ctx.createRadialGradient(px, py, 8, px, py, 34);
      halo.addColorStop(0, `${col}55`);
      halo.addColorStop(1, `${col}00`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(px, py, 34, 0, Math.PI * 2);
      ctx.fill();

      // Defense station ring
      if (hasStation) {
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#f0b14c';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, 23, nowSec * 0.4, nowSec * 0.4 + Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Selection ring
      if (selected) {
        ctx.strokeStyle = '#5effb0';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, 28, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Planet disc
      ctx.fillStyle = '#0c1824';
      ctx.beginPath();
      ctx.arc(px, py, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.6;
      ctx.stroke();

      // Planet core dot
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, Math.PI * 2);
      ctx.fill();

      // Planet name + garrison badge
      ctx.font = '700 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e4edf5';
      ctx.fillText(p.name.toUpperCase(), px, py + 31);

      ctx.font = '600 8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#9bc4dc';
      ctx.fillText(`GAR:${garrison}${hasStation ? ' · STN' : ''}`, px, py + 43);

      // Build queue badge
      if (queueLen > 0) {
        ctx.fillStyle = 'rgba(240, 177, 76, 0.92)';
        ctx.fillRect(px + 14, py - 24, 24, 13);
        ctx.fillStyle = '#0a1017';
        ctx.font = '700 8.5px "JetBrains Mono", monospace';
        ctx.fillText(`Q:${queueLen}`, px + 26, py - 14.5);
      }
    }

    // 3. Animated Fleet Tokens
    for (const fl of snap.fleets) {
      if (fl.alive === false) continue;
      const pos = this.fleetScreenPos(fl, snap.planets);
      if (!pos) continue;
      const [fx, fy] = pos;
      const col = factionColor(fl.faction);
      const selected = this.selectedFleetIdx === fl.index;
      const ships = fl.ship_count ?? fl.ships ?? 0;
      const ground = fl.ground_count ?? fl.ground_forces ?? 0;
      const pulse = 1 + 0.08 * Math.sin(nowSec * 4 + fl.index);

      if (selected) {
        ctx.strokeStyle = '#5effb0';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(fx, fy, 14 * pulse, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Diamond fleet token
      ctx.save();
      ctx.translate(fx, fy);
      ctx.fillStyle = col;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.lineTo(9, 0);
      ctx.lineTo(0, 9);
      ctx.lineTo(-9, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.font = '700 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e8f5ff';
      ctx.fillText(`F${fl.index}:${ships}S${ground > 0 ? `/${ground}G` : ''}`, fx, fy - 12);
    }

    ctx.restore();
  }

  private drawUnavailableNotice(cw: number, ch: number, title: string, detail: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(10, 16, 24, 0.86)';
    ctx.strokeStyle = 'rgba(76, 201, 240, 0.45)';
    ctx.lineWidth = 1.5;
    const w = 460;
    const h = 86;
    ctx.fillRect(cw * 0.5 - w * 0.5, ch * 0.5 - h * 0.5, w, h);
    ctx.strokeRect(cw * 0.5 - w * 0.5, ch * 0.5 - h * 0.5, w, h);
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#4cc9f0';
    ctx.fillText(title, cw * 0.5, ch * 0.5 - 10);
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#a8c0d4';
    ctx.fillText(detail, cw * 0.5, ch * 0.5 + 14);
  }

  // ============================================================================
  // Contextual Bottom Theater HUD (Treasury, Diplomacy, Build Ship, Invasion)
  // ============================================================================

  private renderContextualHud(): void {
    if (this.mode === 'ground') return;

    if (this.mode === 'space') {
      const snap = this.spaceSnap;
      const sel = snap?.ships.find((s, i) => shipRawId(s, i) === this.selectedShipRaw);
      const selSh = sel ? shipShields(sel) : null;
      const selText = sel && selSh
        ? `${(sel.name ?? 'SHIP').toUpperCase()} · HULL ${Math.round(sel.hull)}/${Math.round(sel.max_hull)} · SHD F:${Math.round(selSh[0])} P:${Math.round(selSh[1])} S:${Math.round(selSh[2])} A:${Math.round(selSh[3])}`
        : 'NO SHIP SELECTED — LMB SELECT · RMB MOVE / ATTACK TARGET · SCROLL ZOOM';
      this.hudEl.innerHTML = `
        <div class="theater-bar-row">
          <span class="theater-tag">SPACE FLEET COMBAT</span>
          <span class="theater-meta">TICK ${snap?.tick ?? 0} · SHIPS ${snap?.ships.length ?? 0}</span>
          <span class="theater-sel">${selText}</span>
        </div>
      `;
      return;
    }

    // 4X Galaxy contextual bar
    const snap = this.galaxySnap;
    const facIdx = this.activeFaction();
    const fac = snap?.factions.find((f) => f.index === facIdx) ?? snap?.factions[0];
    const credits = Math.floor(fac?.credits ?? 0);
    const alloys = Math.floor(fac?.alloys ?? 0);

    let diplomacyLabel = 'AT WAR';
    const relList = snap?.relations ?? snap?.diplomacy;
    if (relList && relList.length > 0) {
      const rel = relList.find((d) => (d.a === facIdx || d.b === facIdx) && d.a !== d.b);
      if (rel) diplomacyLabel = rel.relation.toUpperCase();
    } else if (fac?.diplomacy || fac?.relation) {
      diplomacyLabel = (fac.diplomacy ?? fac.relation ?? 'AT WAR').toUpperCase();
    }

    const selPlanet = snap?.planets.find((p) => p.index === this.selectedPlanetIdx) ?? null;
    const selFleet = snap?.fleets.find((f) => f.index === this.selectedFleetIdx) ?? null;
    const canBuild = Boolean(selPlanet && selPlanet.owner === facIdx);
    const canInvade = Boolean(selFleet && selFleet.alive !== false);

    this.hudEl.innerHTML = `
      <div class="theater-bar-row">
        <span class="theater-tag">4X GALAXY</span>
        <div class="theater-treasury">
          <span>CREDITS <b>${credits}</b></span>
          <span>ALLOYS <b>${alloys}</b></span>
          <span class="theater-diplo">DIPLOMACY: <b>${diplomacyLabel}</b></span>
        </div>
        <div class="theater-actions">
          <button id="btn-galaxy-build" class="ctrl-btn ctrl-btn-primary" type="button" ${canBuild ? '' : 'disabled'}>
            BUILD SHIP
          </button>
          <button id="btn-galaxy-invade" class="ctrl-btn ctrl-btn-warn" type="button" ${canInvade ? '' : 'disabled'}>
            LAUNCH INVASION
          </button>
        </div>
      </div>
      <div class="theater-hint-row">
        <span>${selPlanet ? `SYSTEM: ${selPlanet.name.toUpperCase()}` : 'LMB SELECT PLANET / FLEET'}</span>
        <span>·</span>
        <span>${selFleet ? `FLEET #${selFleet.index} SELECTED — RMB PLANET TO JUMP` : 'SELECT FLEET TO MOVE OR INVADE'}</span>
      </div>
    `;

    const btnBuild = this.hudEl.querySelector<HTMLButtonElement>('#btn-galaxy-build');
    btnBuild?.addEventListener('click', async () => {
      if (!selPlanet) return;
      const ok = await this.sim.galaxyQueueBuild(facIdx, selPlanet.index, 0, 0);
      this.callbacks.onToast(
        ok ? `QUEUED SHIP AT ${selPlanet.name.toUpperCase()}` : 'INSUFFICIENT CREDITS/ALLOYS OR NOT OWNED',
      );
      await this.refreshGalaxy();
    });

    const btnInvade = this.hudEl.querySelector<HTMLButtonElement>('#btn-galaxy-invade');
    btnInvade?.addEventListener('click', async () => {
      if (!selFleet) return;
      const targetPlanetIdx = selPlanet ? selPlanet.index : selFleet.at_planet;
      const targetPlanet = snap?.planets.find((p) => p.index === targetPlanetIdx);
      const ok = await this.sim.galaxyLaunchInvasion(selFleet.faction, selFleet.index, targetPlanetIdx);
      const planetName = targetPlanet?.name ?? `PLANET #${targetPlanetIdx}`;
      if (ok) {
        this.callbacks.onEscalateGround(`INVASION LAUNCHED ON ${planetName.toUpperCase()} — ESCALATING TO GROUND THEATER`);
      } else {
        // Still allow direct escalation if fleet is orbiting an enemy world or WASM returns 0
        this.callbacks.onEscalateGround(`PLANETARY ASSAULT ON ${planetName.toUpperCase()} — GROUND THEATER ACTIVE`);
      }
    });
  }
}
