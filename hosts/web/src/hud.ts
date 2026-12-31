// Data-driven tactical HUD renderer:
// - Minimap / Radar (elevation relief, obstacles, unit blips, camera frustum, click-to-pan/order)
// - Selection Card (archetype, HP bar, directional armor diamond F/S/R/T, weapon reload, cover, quick actions)
// - Orbital / Ability Bar (faction dominance meter, asset status, clickable cooldown slots)

import { type AbilitySlotHud, type HudSnapshot, OBSTACLE_STRIDE_FLOATS, SPECTATOR_FACTION } from './wasm';

export interface HudCallbacks {
  onSelectFaction: (factionIndex: number) => void;
  onArmAbility: (slot: AbilitySlotHud) => void;
  onActionAttackMove: () => void;
  onActionStop: () => void;
  onActionFocus: () => void;
  onMinimapPan: (worldX: number, worldZ: number) => void;
  onMinimapOrder: (worldX: number, worldZ: number) => void;
}

const FACTION_HEX = ['#4cc9f0', '#f06449', '#43d997', '#f0c44c', '#b478f0', '#9ab0c4'];

export class TacticalHud {
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private terrainBgCanvas: HTMLCanvasElement | null = null;

  private readonly factionBarEl: HTMLElement;
  private readonly selectionCardEl: HTMLElement;
  private readonly abilityBarEl: HTMLElement;
  private readonly orbitalStatusEl: HTMLElement;
  private readonly modeBannerEl: HTMLElement;
  private readonly toastEl: HTMLElement;

  private readonly callbacks: HudCallbacks;

  private originX = 0;
  private originZ = 0;
  private worldWidth = 1;
  private worldDepth = 1;
  private minimapDragging = false;
  private toastTimer = 0;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;
    this.minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    const ctx = this.minimapCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for minimap canvas.');
    this.minimapCtx = ctx;

    this.factionBarEl = document.getElementById('faction-switcher')!;
    this.selectionCardEl = document.getElementById('selection-card')!;
    this.abilityBarEl = document.getElementById('ability-slots')!;
    this.orbitalStatusEl = document.getElementById('orbital-status')!;
    this.modeBannerEl = document.getElementById('mode-banner')!;
    this.toastEl = document.getElementById('toast-banner')!;

    this.bindMinimapEvents();
  }

  private bindMinimapEvents(): void {
    const mapPoint = (e: PointerEvent | MouseEvent): [number, number] => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const nz = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
      return [this.originX + nx * this.worldWidth, this.originZ + nz * this.worldDepth];
    };

    this.minimapCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.minimapCanvas.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const [wx, wz] = mapPoint(e);
      if (e.button === 0) {
        this.minimapDragging = true;
        this.minimapCanvas.setPointerCapture(e.pointerId);
        this.callbacks.onMinimapPan(wx, wz);
      } else if (e.button === 2) {
        this.callbacks.onMinimapOrder(wx, wz);
      }
    });
    this.minimapCanvas.addEventListener('pointermove', (e) => {
      if (!this.minimapDragging) return;
      const [wx, wz] = mapPoint(e);
      this.callbacks.onMinimapPan(wx, wz);
    });
    this.minimapCanvas.addEventListener('pointerup', (e) => {
      if (this.minimapDragging) {
        this.minimapDragging = false;
        if (this.minimapCanvas.hasPointerCapture(e.pointerId)) {
          this.minimapCanvas.releasePointerCapture(e.pointerId);
        }
      }
    });
  }

  public bakeMinimapTerrain(
    heights: Float32Array,
    gridWidth: number,
    gridDepth: number,
    originX: number,
    originZ: number,
    worldWidth: number,
    worldDepth: number,
    obstacles: Float32Array,
  ): void {
    this.originX = originX;
    this.originZ = originZ;
    this.worldWidth = worldWidth;
    this.worldDepth = worldDepth;

    const cw = this.minimapCanvas.width;
    const ch = this.minimapCanvas.height;
    const off = document.createElement('canvas');
    off.width = cw;
    off.height = ch;
    const ctx = off.getContext('2d')!;
    const img = ctx.createImageData(cw, ch);

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i]!;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    const span = Math.max(0.01, maxH - minH);

    for (let py = 0; py < ch; py++) {
      const gz = Math.min(gridDepth - 1, Math.floor((py / ch) * gridDepth));
      for (let px = 0; px < cw; px++) {
        const gx = Math.min(gridWidth - 1, Math.floor((px / cw) * gridWidth));
        const h = heights[gz * gridWidth + gx] ?? 0;
        const n = Math.min(1, Math.max(0, (h - minH) / span));
        // Subtle contour banding on radar
        const band = Math.floor(n * 8) / 8;
        const t = n * 0.72 + band * 0.28;
        const idx = (py * cw + px) * 4;
        img.data[idx] = Math.round(16 + t * 56);
        img.data[idx + 1] = Math.round(28 + t * 68);
        img.data[idx + 2] = Math.round(38 + t * 58);
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw rigid obstacle footprints on radar
    const obsCount = Math.floor(obstacles.length / OBSTACLE_STRIDE_FLOATS);
    ctx.fillStyle = 'rgba(180, 198, 214, 0.55)';
    for (let i = 0; i < obsCount; i++) {
      const b = i * OBSTACLE_STRIDE_FLOATS;
      const cx = obstacles[b]!;
      const cz = obstacles[b + 2]!;
      const sx = obstacles[b + 3]!;
      const sz = obstacles[b + 5]!;
      const x0 = ((cx - sx * 0.5 - originX) / worldWidth) * cw;
      const z0 = ((cz - sz * 0.5 - originZ) / worldDepth) * ch;
      const rw = Math.max(2, (sx / worldWidth) * cw);
      const rh = Math.max(2, (sz / worldDepth) * ch);
      ctx.fillRect(x0, z0, rw, rh);
    }

    this.terrainBgCanvas = off;
  }

  public showToast(message: string, durationMs = 2600): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, durationMs);
  }

  public setModeBanner(text: string | null): void {
    if (!text) {
      this.modeBannerEl.classList.add('hidden');
      this.modeBannerEl.textContent = '';
    } else {
      this.modeBannerEl.textContent = text;
      this.modeBannerEl.classList.remove('hidden');
    }
  }

  public render(
    snap: HudSnapshot,
    frustumCorners: Array<[number, number]>,
    armedAbility: AbilitySlotHud | null,
    attackMoveArmed: boolean,
  ): void {
    this.renderMinimap(snap, frustumCorners);
    this.renderFactions(snap);
    this.renderSelectionCard(snap, attackMoveArmed);
    this.renderAbilityBar(snap, armedAbility);
  }

  private renderMinimap(snap: HudSnapshot, frustumCorners: Array<[number, number]>): void {
    const ctx = this.minimapCtx;
    const cw = this.minimapCanvas.width;
    const ch = this.minimapCanvas.height;

    if (this.terrainBgCanvas) {
      ctx.drawImage(this.terrainBgCanvas, 0, 0);
    } else {
      ctx.fillStyle = '#0d1620';
      ctx.fillRect(0, 0, cw, ch);
    }

    // Subtle radar grid
    ctx.strokeStyle = 'rgba(110, 165, 198, 0.14)';
    ctx.lineWidth = 1;
    for (let k = 1; k < 4; k++) {
      ctx.beginPath();
      ctx.moveTo((cw * k) / 4, 0);
      ctx.lineTo((cw * k) / 4, ch);
      ctx.moveTo(0, (ch * k) / 4);
      ctx.lineTo(cw, (ch * k) / 4);
      ctx.stroke();
    }

    // Unit blips
    for (const blip of snap.blips) {
      const px = blip.nx * cw;
      const py = blip.nz * ch;
      const color = FACTION_HEX[blip.faction % FACTION_HEX.length]!;
      ctx.fillStyle = color;
      const r = blip.on_foot ? 2.1 : 3.2;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      if (blip.selected) {
        ctx.strokeStyle = '#5effb0';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, r + 2.2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Camera frustum outline
    if (frustumCorners.length === 4) {
      ctx.strokeStyle = 'rgba(228, 240, 250, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const [wx, wz] = frustumCorners[i]!;
        const x = ((wx - this.originX) / this.worldWidth) * cw;
        const y = ((wz - this.originZ) / this.worldDepth) * ch;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  private renderFactions(snap: HudSnapshot): void {
    const html: string[] = [];
    for (const f of snap.factions) {
      const active = snap.player_faction === f.index;
      const col = FACTION_HEX[f.index % FACTION_HEX.length]!;
      html.push(
        `<button class="faction-chip ${active ? 'active' : ''}" data-faction="${f.index}" type="button">` +
          `<span class="faction-dot" style="background:${col}"></span>` +
          `<span>${f.name.toUpperCase()}</span>` +
          `<span class="faction-alive">${f.alive}</span>` +
          `</button>`,
      );
    }
    const specActive = snap.player_faction === SPECTATOR_FACTION;
    html.push(
      `<button class="faction-chip ${specActive ? 'active' : ''}" data-faction="${SPECTATOR_FACTION}" type="button">` +
        `<span>ALL</span></button>`,
    );
    const nextHtml = html.join('');
    if (this.factionBarEl.dataset.key !== nextHtml) {
      this.factionBarEl.dataset.key = nextHtml;
      this.factionBarEl.innerHTML = nextHtml;
      this.factionBarEl.querySelectorAll<HTMLButtonElement>('[data-faction]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.callbacks.onSelectFaction(Number(btn.dataset.faction));
        });
      });
    }
  }

  private renderSelectionCard(snap: HudSnapshot, attackMoveArmed: boolean): void {
    const p = snap.primary;
    if (!p || snap.selected_count === 0) {
      const emptyKey = 'empty';
      if (this.selectionCardEl.dataset.key !== emptyKey) {
        this.selectionCardEl.dataset.key = emptyKey;
        this.selectionCardEl.innerHTML = `
          <div class="sel-empty">
            <span class="sel-empty-title">NO UNITS SELECTED</span>
            <span class="sel-empty-sub">LMB click or drag box to select · RMB ground to Move · RMB drag to Set Facing</span>
          </div>`;
      }
      return;
    }

    const hpPct = Math.round((p.health / Math.max(1, p.max_health)) * 100);
    const cdPct =
      p.cooldown_total > 0
        ? Math.round((1 - p.cooldown_remaining / Math.max(1, p.cooldown_total)) * 100)
        : 100;
    const fCol = FACTION_HEX[p.faction_index % FACTION_HEX.length]!;
    const countBadge = snap.selected_count > 1 ? `<span class="sel-count">×${snap.selected_count}</span>` : '';
    const coverText = p.cover_pct > 0 ? `COVER ${p.cover_pct}%` : 'OPEN';

    const key = `${p.entity_raw}:${snap.selected_count}:${hpPct}:${cdPct}:${p.order}:${p.cover_pct}:${attackMoveArmed}`;
    if (this.selectionCardEl.dataset.key === key) return;
    this.selectionCardEl.dataset.key = key;

    this.selectionCardEl.innerHTML = `
      <div class="sel-header">
        <div class="sel-title-wrap">
          <span class="faction-dot" style="background:${fCol}"></span>
          <span class="sel-name">${p.archetype.toUpperCase()}</span>
          ${countBadge}
        </div>
        <span class="sel-order-pill">${p.order}</span>
      </div>
      <div class="sel-body">
        <div class="sel-bars">
          <div class="bar-row">
            <span class="bar-label">HULL</span>
            <div class="bar-track"><div class="bar-fill bar-hp" style="width:${hpPct}%"></div></div>
            <span class="bar-val">${Math.ceil(p.health)}/${Math.round(p.max_health)}</span>
          </div>
          <div class="bar-row">
            <span class="bar-label">${p.weapon.toUpperCase()}</span>
            <div class="bar-track"><div class="bar-fill bar-cd" style="width:${cdPct}%"></div></div>
            <span class="bar-val">${p.cooldown_remaining === 0 ? 'RDY' : `${p.cooldown_remaining}t`}</span>
          </div>
          <div class="sel-tags">
            <span class="sel-tag">${p.faction.toUpperCase()}</span>
            <span class="sel-tag">${p.on_foot ? 'INFANTRY' : 'VEHICLE'}</span>
            <span class="sel-tag">${coverText}</span>
          </div>
        </div>
        <div class="armor-diamond" title="Directional Armor (Front / Side / Rear / Top)">
          <div class="armor-cell armor-f"><span>F</span><b>${Math.round(p.armor_front)}</b></div>
          <div class="armor-mid">
            <div class="armor-cell"><span>S</span><b>${Math.round(p.armor_side)}</b></div>
            <div class="armor-cell armor-t"><span>T</span><b>${Math.round(p.armor_top)}</b></div>
            <div class="armor-cell"><span>S</span><b>${Math.round(p.armor_side)}</b></div>
          </div>
          <div class="armor-cell armor-r"><span>R</span><b>${Math.round(p.armor_rear)}</b></div>
        </div>
      </div>
      <div class="sel-actions">
        <button id="act-amove" class="mini-btn ${attackMoveArmed ? 'armed' : ''}" type="button">ATK-MOVE <kbd>B</kbd></button>
        <button id="act-stop" class="mini-btn" type="button">STOP <kbd>X</kbd></button>
        <button id="act-focus" class="mini-btn" type="button">FOCUS <kbd>F</kbd></button>
      </div>
    `;

    this.selectionCardEl.querySelector('#act-amove')?.addEventListener('click', () => {
      this.callbacks.onActionAttackMove();
    });
    this.selectionCardEl.querySelector('#act-stop')?.addEventListener('click', () => {
      this.callbacks.onActionStop();
    });
    this.selectionCardEl.querySelector('#act-focus')?.addEventListener('click', () => {
      this.callbacks.onActionFocus();
    });
  }

  private renderAbilityBar(snap: HudSnapshot, armed: AbilitySlotHud | null): void {
    const activeFaction = snap.player_faction === SPECTATOR_FACTION ? 0 : snap.player_faction;
    const fac = snap.factions.find((f) => f.index === activeFaction);
    const domPct = Math.round((fac?.orbital_dominance ?? 0) * 100);
    const first = snap.abilities[0];
    const assetStatus = first ? first.asset_status.replace('_', ' ').toUpperCase() : 'NO ORBIT';
    const assetHp = first ? `${Math.round(first.asset_health)}/${Math.round(first.asset_max_health)}` : '--';

    this.orbitalStatusEl.innerHTML = `
      <div class="orb-row">
        <span class="orb-title">ORBITAL CONTROL</span>
        <span class="orb-pct">${domPct}%</span>
      </div>
      <div class="bar-track orb-track"><div class="bar-fill bar-orb" style="width:${domPct}%"></div></div>
      <div class="orb-meta"><span>${assetStatus}</span><span>HP ${assetHp}</span></div>
    `;

    const key = snap.abilities
      .map(
        (a) =>
          `${a.asset}:${a.slot}:${a.ready}:${a.cooldown_remaining}:${a.dominance_ok}:${
            armed?.asset === a.asset && armed?.slot === a.slot
          }`,
      )
      .join('|');
    if (this.abilityBarEl.dataset.key === key) return;
    this.abilityBarEl.dataset.key = key;

    if (snap.abilities.length === 0) {
      this.abilityBarEl.innerHTML = `<div class="ability-empty">No orbital support slots</div>`;
      return;
    }

    this.abilityBarEl.innerHTML = snap.abilities
      .map((ab, idx) => {
        const isArmed = armed?.asset === ab.asset && armed?.slot === ab.slot;
        const cdPct =
          ab.cooldown_total > 0
            ? Math.round((ab.cooldown_remaining / Math.max(1, ab.cooldown_total)) * 100)
            : 0;
        let sub = 'READY';
        if (isArmed) sub = 'CLICK TARGET';
        else if (ab.asset_status !== 'on_station') sub = ab.asset_status.toUpperCase();
        else if (ab.cooldown_remaining > 0) sub = `CD ${Math.ceil(ab.cooldown_remaining / 30)}s`;
        else if (!ab.dominance_ok) sub = `REQ ${Math.round(ab.min_dominance * 100)}% ORB`;

        return `
          <button class="ability-btn ${ab.ready ? 'ready' : 'locked'} ${isArmed ? 'armed' : ''}" data-ab-idx="${idx}" type="button">
            <div class="ability-cd-mask" style="width:${cdPct}%"></div>
            <div class="ability-top">
              <span class="ability-name">${ab.label}</span>
              <kbd>${ab.hotkey}</kbd>
            </div>
            <span class="ability-sub">${sub}</span>
          </button>`;
      })
      .join('');

    this.abilityBarEl.querySelectorAll<HTMLButtonElement>('[data-ab-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ab = snap.abilities[Number(btn.dataset.abIdx)];
        if (ab) this.callbacks.onArmAbility(ab);
      });
    });
  }
}
