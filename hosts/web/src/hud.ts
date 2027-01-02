// Data-driven tactical HUD renderer:
// - Minimap / Radar (elevation relief, obstacles, capture points, structures, Fog of War shroud, unit blips, camera frustum)
// - Selection Card (archetype, HP bar, directional armor diamond F/S/R/T, weapon reload, cover, quick actions, stance toggles)
// - Orbital / Ability Bar (faction dominance meter, asset status, clickable cooldown slots)
// - RTS Economy & Production Panel (auto-shown when `snap.rts` has resources, structures, techs, or VP)
// - Benchmark Modal (system info, live progress, results, and a comparison with another machine's report)
// - Performance Profiler Overlay (FPS, sim thread, sim ms/tick, render ms/frame, draw calls, culled units, chunks, VFX, lockstep RTT)

import {
  type BenchmarkDelta,
  type BenchmarkProgress,
  type BenchmarkReport,
  type BenchmarkSystemInfo,
  compareBenchmarkReports,
  formatDelta,
  formatGraphics,
  formatMachine,
  formatResolution,
  formatSimMode,
  formatSystemScale,
} from './benchmark';
import { padLabel } from './gamepad';
import { mountHudMarkup } from './hud_markup';
import { isPadCode, DEFAULT_INPUT_BINDINGS, type InputAction, type InputActionMap } from './input';
import { type MapLayers, NO_LAYERS } from './layers';
import { type LockstepStats } from './net';
import { type ProfilerTelemetryView } from './profiler';
import {
  GRAPHICS_QUALITIES,
  GRAPHICS_QUALITY_LABELS,
  type GraphicsQuality,
  RENDER_SCALE_LABELS,
  RENDER_SCALE_MODES,
  type RenderScaleMode,
  formatRenderScale,
} from './quality';
import { type FrameRenderStats } from './renderer';
import { type SimThreadMode } from './sim_client';
import {
  type AbilitySlotHud,
  type FactionHud,
  type HudSnapshot,
  OBSTACLE_STRIDE_FLOATS,
  boxFallen,
  RENDER_UNIT_STRIDE_FLOATS,
  type ResourceCostHud,
  type ResourceHud,
  type RtsHud,
  SPECTATOR_FACTION,
  type StructureDefHud,
  type StructureHud,
  type TrainRecipeHud,
  type UnitStanceName,
} from './wasm';

export interface HudCallbacks {
  onSelectFaction: (factionIndex: number) => void;
  onArmAbility: (slot: AbilitySlotHud) => void;
  onActionAttackMove: () => void;
  onActionStop: () => void;
  onActionFocus: () => void;
  onSetStance: (stance: 0 | 1 | 2) => void;
  onArmBuildStructure: (defId: number) => void;
  onQueueTrain: (structureIndex: number, recipeIndex: number) => void;
  onStartResearch: (techIndex: number) => void;
  onMinimapPan: (worldX: number, worldZ: number) => void;
  onMinimapOrder: (worldX: number, worldZ: number) => void;
  onSpawnStressUnits?: (countPerSide: number) => void;
  onRunBenchmark?: () => void;
  onCopyTrace?: () => void;
  onSetGraphicsQuality?: (quality: GraphicsQuality) => void;
  onSetRenderScale?: (mode: RenderScaleMode) => void;
}

export interface ProfilerSnapshot {
  fps: number;
  simThread: SimThreadMode;
  /** CPU threads stepping the battle, shown for the native simulation. */
  simThreads?: number;
  /** Simulation cost per tick, on whichever thread runs it. */
  simMs: number;
  /** Main-thread cost per rendered frame, without the simulation. */
  renderMs: number;
  /** GPU queue submit-to-completion time per frame (ms). */
  gpuMs?: number;
  /** True uncapped render throughput (`1000 / max(renderMs, gpuMs)`), independent of display VSync. */
  uncappedFps?: number;
  renderStats: FrameRenderStats;
  /** Resolution the 3D scene is drawn at. */
  renderScale: { mode: RenderScaleMode; scale: number; width: number; height: number; msaa: boolean };
  /** Rolling sim Hz, stage timings, Blood work counters, and recent lag spikes. */
  telemetry?: ProfilerTelemetryView;
  lockstep: LockstepStats | null;
}

/** Radio-like row of labelled buttons in the profiler, one of them active. */
class SegmentedRow<T extends string> {
  public readonly el = document.createElement('div');
  private readonly buttons = new Map<T, HTMLButtonElement>();

  constructor(
    label: string,
    ariaLabel: string,
    idPrefix: string,
    labels: ReadonlyArray<readonly [T, string]>,
    onPick: (value: T) => void,
  ) {
    this.el.className = 'prof-seg-row';
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', ariaLabel);
    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    this.el.append(labelEl);
    for (const [value, text] of labels) {
      const btn = document.createElement('button');
      btn.id = `${idPrefix}-${value}`;
      btn.type = 'button';
      btn.className = 'ctrl-btn prof-stress-btn';
      btn.textContent = text;
      btn.addEventListener('click', () => {
        btn.blur(); // keep SPACE (pause) from pressing it again
        onPick(value);
      });
      this.buttons.set(value, btn);
      this.el.append(btn);
    }
  }

  public setActive(active: T): void {
    for (const [value, btn] of this.buttons) {
      btn.classList.toggle('active', value === active);
      btn.setAttribute('aria-pressed', String(value === active));
    }
  }
}

/** Total units added by each profiler stress button, split evenly between both sides. */
const STRESS_WAVE_SIZES = [200, 1000] as const;

/** What a faction is shown in where the game's own colours are not known, by its number. */
const FACTION_HEX = ['#4cc9f0', '#f06449', '#43d997', '#f0c44c', '#b478f0', '#9ab0c4'];

/** A faction's colour in the HUD, by its number. */
export const factionHex = (factions: readonly FactionHud[] | undefined, index: number): string =>
  factions?.find((f) => f.index === index)?.color || FACTION_HEX[index % FACTION_HEX.length]!;

export const KEYBIND_ACTION_LABELS: Readonly<Record<InputAction, string>> = {
  panUp: 'Pan Up',
  panDown: 'Pan Down',
  panLeft: 'Pan Left',
  panRight: 'Pan Right',
  orbitLeft: 'Orbit Left',
  orbitRight: 'Orbit Right',
  pause: 'Play / Pause',
  step: 'Step +1 Tick',
  attackMove: 'Attack-Move',
  stop: 'Stop Units',
  focus: 'Focus Selection',
  toggleLos: 'LOS Overlay',
  toggleOrders: 'Order Lines',
  toggleFog: 'Fog of War',
  toggleProfiler: 'Profiler',
  toggleMute: 'Audio Mute',
  saveSnapshot: 'Save Snapshot',
  resetSim: 'Reset Cam / Sim',
  ability1: 'Orbital Slot 1',
  ability2: 'Orbital Slot 2',
  ability3: 'Orbital Slot 3',
  ability4: 'Orbital Slot 4',
  tiltUp: 'Tilt Toward Horizon',
  tiltDown: 'Tilt Top-Down',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  cursorSelect: 'Controller Select',
  cursorOrder: 'Controller Order',
  cursorCancel: 'Controller Cancel',
};

const ALL_INPUT_ACTIONS = Object.keys(DEFAULT_INPUT_BINDINGS) as InputAction[];

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

export function formatKeyCode(code: string): string {
  if (isPadCode(code)) return padLabel(code);
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'ArrowUp') return '↑';
  if (code === 'ArrowDown') return '↓';
  if (code === 'ArrowLeft') return '←';
  if (code === 'ArrowRight') return '→';
  if (code === 'Backquote') return '`';
  if (code === 'Period') return '.';
  if (code === 'Space') return 'Space';
  return code;
}

export function stanceNameToCode(stance?: UnitStanceName | string): (0 | 1 | 2) | null {
  if (stance === 'Aggressive') return 0;
  if (stance === 'Defensive') return 1;
  if (stance === 'HoldFire') return 2;
  return null;
}

export function resolveHudStance(snap: HudSnapshot, fallback: 0 | 1 | 2): 0 | 1 | 2 {
  const fromSelection = stanceNameToCode(snap.selection?.stance);
  if (fromSelection !== null) return fromSelection;
  const fromPrimary = stanceNameToCode(snap.primary?.stance);
  if (fromPrimary !== null) return fromPrimary;
  return fallback;
}

export function formatResourceCosts(
  costs: readonly ResourceCostHud[],
  resources: readonly ResourceHud[],
): string {
  if (!costs || costs.length === 0) return '';
  return costs
    .map((c) => {
      const res = resources.find((r) => r.index === c.resource);
      const label = res ? res.name.toLowerCase() : `resource ${c.resource}`;
      return `${Math.round(c.amount)} ${label}`;
    })
    .join(' · ');
}

const FALLBACK_STRUCTURE_DEFS: StructureDefHud[] = [
  {
    index: 0,
    name: 'Factory',
    supply_grant: 0,
    build_ticks: 0,
    costs: [],
    recipes: [],
  },
];

export function resolveBuildDefs(rts: RtsHud): StructureDefHud[] {
  if (rts.structure_defs && rts.structure_defs.length > 0) {
    return rts.structure_defs;
  }
  return FALLBACK_STRUCTURE_DEFS;
}

export function resolveStructureRecipes(structure: StructureHud, rts: RtsHud): TrainRecipeHud[] {
  if (!rts.structure_defs || rts.structure_defs.length === 0) return [];
  const def = rts.structure_defs.find((d) => d.index === structure.def);
  return def?.recipes ?? [];
}

/** Bits of a render unit's flags float (`engine/render/frame.blood`). */
const UNIT_FLAG_SELECTED = 1;
const UNIT_FLAG_ON_FOOT = 8;
/** Above this many units, blips shrink so that armies stay readable and cheap to draw. */
const DENSE_BLIP_COUNT = 1500;
const SELECTED_BLIP_PIXEL = 0xffb0_ff5e; // #5effb0

/** Packs a linear 0..1 colour into an opaque canvas pixel (RGBA bytes read as a little-endian u32). */
function packBlipPixel(r: number, g: number, b: number): number {
  const channel = (v: number): number => Math.round(Math.sqrt(Math.min(1, Math.max(0, v))) * 255);
  return ((255 << 24) | (channel(b) << 16) | (channel(g) << 8) | channel(r)) >>> 0;
}

/** The pixel of a `#rrggbb` colour. */
function hexPixel(hex: string): number {
  const rgb = Number.parseInt(hex.slice(1), 16);
  return ((255 << 24) | ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >> 16)) >>> 0;
}

/** Fills a `2 * radius + 1` pixel square without its corners, clipped to the image. */
function stampBlip(
  pixels: Uint32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  pixel: number,
): void {
  const y1 = Math.min(height - 1, cy + radius);
  for (let y = Math.max(0, cy - radius); y <= y1; y++) {
    const reach = y === cy - radius || y === cy + radius ? radius - 1 : radius;
    const row = y * width;
    const x1 = Math.min(width - 1, cx + reach);
    for (let x = Math.max(0, cx - reach); x <= x1; x++) pixels[row + x] = pixel;
  }
}

/** How the radar is coloured. */
export interface MinimapColors {
  /** Ground colour at the lowest and the highest point, as RGB bytes. */
  low?: readonly [number, number, number];
  high?: readonly [number, number, number];
  /** Colour of water over the lowest ground, as RGB bytes. */
  water?: readonly [number, number, number];
  /** CSS colour of obstacle footprints. */
  obstacle?: string;
  /** CSS colour of bridges. */
  bridge?: string;
  /**
   * The colour of units: `hud` is their faction's HUD colour (`bfrender.FactionStyle.hud`), which is
   * `primary` unless the faction says otherwise or its hulls are grey.
   */
  units?: 'hud' | 'primary' | 'accent';
}

const DEFAULT_MINIMAP_COLORS: Required<MinimapColors> = {
  low: [16, 28, 38],
  high: [72, 96, 96],
  water: [22, 58, 96],
  obstacle: 'rgba(180, 198, 214, 0.55)',
  bridge: 'rgb(150, 152, 150)',
  units: 'hud',
};

/** Floats from the start of a render unit to each of its faction's colours. */
const UNIT_COLOR_OFFSET = { primary: 8, accent: 12 } as const;

/**
 * Draws radar blips for `count` units of the render stream into `pixels`: selected units
 * get an outline underneath, and everyone is drawn in their faction's colour.
 */
export function stampUnitBlips(
  pixels: Uint32Array,
  width: number,
  height: number,
  units: Float32Array,
  count: number,
  world: { originX: number; originZ: number; worldWidth: number; worldDepth: number },
  color: NonNullable<MinimapColors['units']> = 'hud',
  factions: readonly FactionHud[] = [],
): void {
  const n = Math.min(count, Math.floor(units.length / RENDER_UNIT_STRIDE_FLOATS));
  const shrink = n > DENSE_BLIP_COUNT ? 1 : 0;
  const scaleX = width / world.worldWidth;
  const scaleZ = height / world.worldDepth;
  const at = UNIT_COLOR_OFFSET[color === 'accent' ? 'accent' : 'primary'];
  // Factions shown in another colour than their hulls are known by the two colours of their units
  const repainted = color === 'hud' ? factions.filter((f) => f.paint?.length === 6 && f.color) : [];
  const pixelOf = (b: number): number => {
    const faction = repainted.find((f) => f.paint!.every((v, k) => Math.abs(units[b + (k < 3 ? 8 : 9) + k]! - v) < 1e-4));
    return faction ? hexPixel(faction.color!) : packBlipPixel(units[b + at]!, units[b + at + 1]!, units[b + at + 2]!);
  };
  const radiusOf = (flags: number): number => (flags & UNIT_FLAG_ON_FOOT ? 2 : 3) - shrink;

  for (let i = 0; i < n; i++) {
    const b = i * RENDER_UNIT_STRIDE_FLOATS;
    const flags = units[b + 15]!;
    if (!(flags & UNIT_FLAG_SELECTED)) continue;
    const px = Math.floor((units[b]! - world.originX) * scaleX);
    const py = Math.floor((units[b + 2]! - world.originZ) * scaleZ);
    stampBlip(pixels, width, height, px, py, radiusOf(flags) + 2 - shrink, SELECTED_BLIP_PIXEL);
  }

  // Armies come in long runs of one colour, so only repack it when it changes.
  let r = Number.NaN;
  let g = Number.NaN;
  let bl = Number.NaN;
  let ar = Number.NaN;
  let ag = Number.NaN;
  let ab = Number.NaN;
  let pixel = 0;
  for (let i = 0; i < n; i++) {
    const b = i * RENDER_UNIT_STRIDE_FLOATS;
    // Sides with hulls alike may differ in their accents
    const accents = repainted.length > 0 && (units[b + 12] !== ar || units[b + 13] !== ag || units[b + 14] !== ab);
    if (accents || units[b + at] !== r || units[b + at + 1] !== g || units[b + at + 2] !== bl) {
      r = units[b + at]!;
      g = units[b + at + 1]!;
      bl = units[b + at + 2]!;
      ar = units[b + 12]!;
      ag = units[b + 13]!;
      ab = units[b + 14]!;
      pixel = pixelOf(b);
    }
    const px = Math.floor((units[b]! - world.originX) * scaleX);
    const py = Math.floor((units[b + 2]! - world.originZ) * scaleZ);
    stampBlip(pixels, width, height, px, py, radiusOf(units[b + 15]!), pixel);
  }
}

export class TacticalHud {
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private terrainBgCanvas: HTMLCanvasElement | null = null;
  private fowShroudCanvas: HTMLCanvasElement | null = null;
  private fowShroudCtx: CanvasRenderingContext2D | null = null;
  private fowShroudImage: ImageData | null = null;
  private blipCtx: CanvasRenderingContext2D | null = null;
  private blipImage: ImageData | null = null;
  private blipPixels: Uint32Array | null = null;

  private readonly factionBarEl: HTMLElement;
  private readonly rtsPanelEl: HTMLElement;
  private readonly profilerPanelEl: HTMLElement;
  private readonly profilerBodyEl: HTMLElement;
  private readonly gfxRow: SegmentedRow<GraphicsQuality>;
  private readonly scaleRow: SegmentedRow<RenderScaleMode>;
  private readonly selectionCardEl: HTMLElement;
  private readonly abilityBarEl: HTMLElement;
  private readonly orbitalStatusEl: HTMLElement;
  private readonly modeBannerEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly keysModalEl: HTMLElement | null;
  private readonly keysListEl: HTMLElement | null;
  private readonly btnKeysResetEl: HTMLButtonElement | null;
  private readonly btnKeysCloseEl: HTMLButtonElement | null;

  private readonly callbacks: HudCallbacks;
  private inputMap: InputActionMap | null = null;
  private keysModalOpen = false;
  private listeningAction: InputAction | null = null;

  private originX = 0;
  private originZ = 0;
  private worldWidth = 1;
  private worldDepth = 1;
  private minimapDragging = false;
  private toastTimer = 0;
  private activeStance: 0 | 1 | 2 = 0;

  private readonly colors: Required<MinimapColors>;

  /** Uses the page's HUD elements, and adds the engine's own where the page has none. */
  constructor(callbacks: HudCallbacks, minimap: MinimapColors = {}) {
    this.callbacks = callbacks;
    this.colors = { ...DEFAULT_MINIMAP_COLORS, ...minimap };
    mountHudMarkup();
    this.minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    const ctx = this.minimapCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for minimap canvas.');
    this.minimapCtx = ctx;

    this.factionBarEl = document.getElementById('faction-switcher')!;
    this.rtsPanelEl = document.getElementById('rts-panel')!;
    this.profilerPanelEl = document.getElementById('profiler-panel')!;
    // The stats are rebuilt ~15x a second; the buttons live outside them so clicks always land.
    this.profilerBodyEl = document.createElement('div');
    this.profilerBodyEl.className = 'prof-body';
    const stressRow = document.createElement('div');
    stressRow.style.cssText = 'display:flex;gap:5px';
    for (const total of STRESS_WAVE_SIZES) {
      const perSide = total / 2;
      const btn = document.createElement('button');
      btn.id = `btn-stress-${total}`;
      btn.type = 'button';
      btn.className = 'ctrl-btn prof-stress-btn';
      btn.style.flex = '1';
      btn.title = `Spawn ${perSide} extra units per side to stress-test the simulation`;
      btn.textContent = `+${total} units`;
      btn.addEventListener('click', () => {
        btn.blur(); // keep SPACE (pause) from pressing it again
        this.callbacks.onSpawnStressUnits?.(perSide);
      });
      stressRow.append(btn);
    }
    const actionRow = document.createElement('div');
    actionRow.style.cssText = 'display:flex;gap:5px';
    const benchBtn = document.createElement('button');
    benchBtn.id = 'btn-prof-bench';
    benchBtn.type = 'button';
    benchBtn.className = 'ctrl-btn ctrl-btn-primary prof-stress-btn';
    benchBtn.style.flex = '1';
    benchBtn.textContent = 'Run benchmark';
    benchBtn.addEventListener('click', () => this.callbacks.onRunBenchmark?.());
    const traceBtn = document.createElement('button');
    traceBtn.id = 'btn-prof-trace';
    traceBtn.type = 'button';
    traceBtn.className = 'ctrl-btn prof-stress-btn';
    traceBtn.title = 'Copy a JSON telemetry trace (stage timings + recent lag spikes) to clipboard';
    traceBtn.textContent = 'Copy trace';
    traceBtn.addEventListener('click', () => {
      traceBtn.blur();
      this.callbacks.onCopyTrace?.();
    });
    actionRow.append(benchBtn, traceBtn);
    this.gfxRow = new SegmentedRow(
      'Quality', 'Graphics quality', 'btn-gfx',
      GRAPHICS_QUALITIES.map((q) => [q, GRAPHICS_QUALITY_LABELS[q]] as const),
      (quality) => this.callbacks.onSetGraphicsQuality?.(quality),
    );
    this.scaleRow = new SegmentedRow(
      'Scale', 'Render scale', 'btn-scale',
      RENDER_SCALE_MODES.map((m) => [m, RENDER_SCALE_LABELS[m]] as const),
      (mode) => this.callbacks.onSetRenderScale?.(mode),
    );
    this.profilerPanelEl.replaceChildren(this.profilerBodyEl, this.gfxRow.el, this.scaleRow.el, stressRow, actionRow);
    this.selectionCardEl = document.getElementById('selection-card')!;
    this.abilityBarEl = document.getElementById('ability-slots')!;
    this.orbitalStatusEl = document.getElementById('orbital-status')!;
    this.modeBannerEl = document.getElementById('mode-banner')!;
    this.toastEl = document.getElementById('toast-banner')!;
    this.keysModalEl = document.getElementById('keys-modal');
    this.keysListEl = document.getElementById('keys-list');
    this.btnKeysResetEl = document.getElementById('btn-keys-reset') as HTMLButtonElement | null;
    this.btnKeysCloseEl = document.getElementById('btn-keys-close') as HTMLButtonElement | null;

    this.bindMinimapEvents();
  }

  /** Marks the graphics preset in use. */
  public setGraphicsQuality(quality: GraphicsQuality): void {
    this.gfxRow.setActive(quality);
  }

  /** Marks the render scale mode in use. */
  public setRenderScaleMode(mode: RenderScaleMode): void {
    this.scaleRow.setActive(mode);
  }

  public bindKeybindEditor(inputMap: InputActionMap): void {
    this.inputMap = inputMap;
    this.btnKeysResetEl?.addEventListener('click', () => {
      if (!this.inputMap) return;
      this.listeningAction = null;
      this.inputMap.resetDefaults();
      this.renderKeybindList();
      this.showToast('Keybindings reset to defaults');
    });
    this.btnKeysCloseEl?.addEventListener('click', () => {
      this.closeKeybindModal();
    });
    this.keysModalEl?.addEventListener('click', (e) => {
      if (e.target === this.keysModalEl) {
        this.closeKeybindModal();
      }
    });
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.keysModalOpen || !this.inputMap) return;
        if (this.listeningAction) {
          e.preventDefault();
          e.stopPropagation();
          if (e.code === 'Escape') {
            this.listeningAction = null;
            this.renderKeybindList();
            return;
          }
          if (MODIFIER_CODES.has(e.code)) return;
          const action = this.listeningAction;
          this.listeningAction = null;
          this.inputMap.rebind(action, e.code);
          this.renderKeybindList();
          this.showToast(`Bound ${KEYBIND_ACTION_LABELS[action]} to ${formatKeyCode(e.code)}`);
          return;
        }
        if (e.code === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closeKeybindModal();
          return;
        }
        e.stopPropagation();
      },
      { capture: true },
    );
  }

  public isKeybindModalOpen(): boolean {
    return this.keysModalOpen;
  }

  public openKeybindModal(): void {
    if (!this.keysModalEl || !this.inputMap) return;
    this.keysModalOpen = true;
    this.listeningAction = null;
    this.renderKeybindList();
    this.keysModalEl.classList.remove('hidden');
  }

  public closeKeybindModal(): void {
    this.keysModalOpen = false;
    this.listeningAction = null;
    this.keysModalEl?.classList.add('hidden');
  }

  public toggleKeybindModal(): void {
    if (this.keysModalOpen) this.closeKeybindModal();
    else this.openKeybindModal();
  }

  private renderKeybindList(): void {
    if (!this.keysListEl || !this.inputMap) return;
    const map = this.inputMap;
    this.keysListEl.innerHTML = ALL_INPUT_ACTIONS.map((action) => {
      const listening = this.listeningAction === action;
      const codes = map.getBindings(action);
      const badgeText = listening
        ? 'Press a key...'
        : codes.map(formatKeyCode).join(' / ') || 'Unbound';
      return `
        <div class="keys-row">
          <span class="keys-action-label">${KEYBIND_ACTION_LABELS[action]}</span>
          <button class="keys-bind-btn ${listening ? 'listening' : ''}" data-keybind-action="${action}" type="button">
            ${badgeText}
          </button>
        </div>
      `;
    }).join('');

    this.keysListEl.querySelectorAll<HTMLButtonElement>('[data-keybind-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.keybindAction as InputAction | undefined;
        if (!action) return;
        this.listeningAction = this.listeningAction === action ? null : action;
        this.renderKeybindList();
      });
    });
  }

  public setActiveStance(stance: 0 | 1 | 2): void {
    this.activeStance = stance;
  }

  public setProfilerVisible(visible: boolean): void {
    this.profilerPanelEl.classList.toggle('hidden', !visible);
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
    layers: MapLayers = NO_LAYERS,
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
        const band = Math.floor(n * 8) / 8;
        const t = n * 0.72 + band * 0.28;
        const idx = (py * cw + px) * 4;
        const { low, high, water } = this.colors;
        const flooded = layers.water !== null && h < layers.water;
        for (let c = 0; c < 3; c++) img.data[idx + c] = flooded ? water[c]! : Math.round(low[c]! + t * (high[c]! - low[c]!));
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw rigid obstacle footprints on radar
    const obsCount = Math.floor(obstacles.length / OBSTACLE_STRIDE_FLOATS);
    ctx.fillStyle = this.colors.obstacle;
    for (let i = 0; i < obsCount; i++) {
      const b = i * OBSTACLE_STRIDE_FLOATS;
      if (boxFallen(obstacles, b)) continue;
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

    ctx.strokeStyle = this.colors.bridge;
    for (const { from, to, width, headroom, standing } of layers.decks) {
      if (headroom > 0 || !standing) continue;
      ctx.lineWidth = Math.max(2, (width / worldWidth) * cw);
      ctx.beginPath();
      ctx.moveTo(((from[0] - originX) / worldWidth) * cw, ((from[2] - originZ) / worldDepth) * ch);
      ctx.lineTo(((to[0] - originX) / worldWidth) * cw, ((to[2] - originZ) / worldDepth) * ch);
      ctx.stroke();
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
    visionBytes: Uint8Array | null = null,
    visionW = 0,
    visionH = 0,
    armedBuildDefId: number | null = null,
    unitsData: Float32Array | null = null,
    unitCount = 0,
  ): void {
    this.renderMinimap(snap, frustumCorners, visionBytes, visionW, visionH, unitsData, unitCount);
    this.renderFactions(snap);
    this.renderRtsPanel(snap, armedBuildDefId);
    this.renderSelectionCard(snap, attackMoveArmed);
    this.renderAbilityBar(snap, armedAbility);
  }

  public renderProfiler(prof: ProfilerSnapshot): void {
    const s = prof.renderStats;
    const scale = prof.renderScale;
    const totalUnits = s.visibleUnits + s.culledUnits;
    const net = prof.lockstep;
    let netText = 'Offline (local)';
    let netClass = '';
    if (net) {
      if (net.desynced) {
        netText = `Desync T${net.turn}`;
        netClass = 'prof-desync';
      } else if (net.connected) {
        netText = `P${net.player} T${net.turn} · ${net.rttMs.toFixed(0)}ms`;
      } else {
        netText = 'Connecting...';
      }
    }

    const thread = prof.simThread;
    const threadLabel = thread === 'native' ? 'Native' : thread === 'worker' ? 'Worker' : 'Main';
    const badge = formatSimMode({ simMode: thread, simThreads: prof.simThreads ?? 1 });
    const gpuMs = prof.gpuMs ?? prof.renderMs;
    const uncappedFps = prof.uncappedFps ?? Math.round(1000 / Math.max(0.1, Math.max(prof.renderMs, gpuMs)));
    const tel = prof.telemetry;
    let telHtml = '';
    if (tel) {
      const rateRatio = tel.targetSimHz > 0 ? tel.actualSimHz / tel.targetSimHz : 1;
      const rateClass = tel.targetSimHz <= 0 ? '' : rateRatio >= 0.85 ? 'prof-ok' : rateRatio >= 0.55 ? 'prof-warn' : 'prof-desync';
      const rateText = tel.targetSimHz > 0
        ? `${tel.actualSimHz.toFixed(1)} / ${tel.targetSimHz.toFixed(0)} Hz`
        : 'Paused';
      const st = tel.stages;
      const lp = tel.lastProfile;
      const spikeRows = tel.recentSpikes.length === 0
        ? '<div class="prof-spike-none">No lag spikes (≥16 ms)</div>'
        : tel.recentSpikes.slice(0, 3).map((sp) => (
            `<div class="prof-spike-item"><span>T${sp.tick} · ${sp.totalMs.toFixed(1)}ms</span><span>${sp.cause}</span></div>`
          )).join('');
      telHtml = `
        <div class="prof-row prof-row-wide"><dt>Sim rate</dt><dd class="${rateClass}">${rateText}</dd></div>
        <div class="prof-row prof-row-wide"><dt>Sim p95 / max</dt><dd>${tel.simP95Ms.toFixed(1)} / ${tel.simMaxMs.toFixed(1)} ms</dd></div>
        <div class="prof-row prof-row-wide"><dt>Stages (ms)</dt><dd>S:${st.step.toFixed(1)} R:${st.readback.toFixed(1)} T:${st.terrain.toFixed(1)} P:${st.pack.toFixed(1)}</dd></div>
        <div class="prof-row prof-row-wide"><dt>Flows / craters</dt><dd>${lp.flowRebuilds} built (${lp.flowStale} stale) · ${lp.craters} cr</dd></div>
        <div class="prof-spikes">
          <div class="prof-spikes-hdr"><span>Spikes (5s: ${tel.spikesLast5s})</span><span>Cause</span></div>
          ${spikeRows}
        </div>
      `;
    }
    this.profilerBodyEl.innerHTML = `
      <div class="prof-header">
        <span>Profiler</span>
        <span>${prof.fps} FPS (vsync)</span>
      </div>
      <dl class="prof-grid">
        <div class="prof-row prof-row-wide">
          <dt>Sim thread</dt>
          <dd class="prof-badge prof-badge-${thread}">${badge}</dd>
        </div>
        <div class="prof-row prof-row-wide"><dt>Uncapped</dt><dd>~${uncappedFps.toLocaleString('en-US')} FPS</dd></div>
        <div class="prof-row prof-row-wide"><dt>${threadLabel} sim</dt><dd>${prof.simMs.toFixed(2)} ms/tick</dd></div>
        <div class="prof-row prof-row-wide"><dt>Main render</dt><dd>${prof.renderMs.toFixed(2)} ms/frame</dd></div>
        <div class="prof-row prof-row-wide"><dt>GPU frame</dt><dd>${gpuMs.toFixed(2)} ms/frame</dd></div>
        <div class="prof-row prof-row-wide"><dt>Render scale</dt><dd>${formatRenderScale(scale.mode, scale.scale)} (${scale.width}×${scale.height}${scale.msaa ? ', MSAA' : ''})</dd></div>
        <div class="prof-row"><dt>Draws</dt><dd>${s.drawCalls}</dd></div>
        <div class="prof-row"><dt>Chunks</dt><dd>${s.visibleChunks}</dd></div>
        <div class="prof-row"><dt>Units</dt><dd>${s.visibleUnits}/${totalUnits}</dd></div>
        <div class="prof-row"><dt>Culled</dt><dd>${s.culledUnits}</dd></div>
        <div class="prof-row prof-row-wide"><dt>GPU compute</dt><dd>${s.particles.toLocaleString('en-US')} / ${s.particleCapacity.toLocaleString('en-US')} particles</dd></div>
        <div class="prof-row"><dt>Sim VFX</dt><dd>${s.vfx}</dd></div>
        <div class="prof-row"><dt>Decals</dt><dd>${s.decals}</dd></div>
        <div class="prof-row prof-row-full"><dt>Lockstep</dt><dd class="${netClass}">${netText}</dd></div>
        ${telHtml}
      </dl>
    `;
  }

  private renderMinimap(
    snap: HudSnapshot,
    frustumCorners: Array<[number, number]>,
    visionBytes: Uint8Array | null,
    visionW: number,
    visionH: number,
    unitsData: Float32Array | null,
    unitCount: number,
  ): void {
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

    // RTS capture points & structures on radar
    if (snap.rts) {
      for (const cp of snap.rts.capture_points) {
        const cx = cp.nx * cw;
        const cy = cp.nz * ch;
        const col = cp.owner !== null ? factionHex(snap.factions, cp.owner) : '#9ab0c4';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      for (const st of snap.rts.structures) {
        const sx = st.nx * cw;
        const sy = st.nz * ch;
        ctx.fillStyle = factionHex(snap.factions, st.faction);
        ctx.fillRect(sx - 3, sy - 3, 6, 6);
        ctx.strokeStyle = 'rgba(255,255,255,0.65)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(sx - 3, sy - 3, 6, 6);
      }
    }

    // Fog of War shroud mask on radar when active
    if (snap.rts?.fog_of_war && visionBytes && visionW > 0 && visionH > 0 && visionBytes.length >= visionW * visionH) {
      if (
        !this.fowShroudCanvas ||
        this.fowShroudCanvas.width !== visionW ||
        this.fowShroudCanvas.height !== visionH
      ) {
        this.fowShroudCanvas = document.createElement('canvas');
        this.fowShroudCanvas.width = visionW;
        this.fowShroudCanvas.height = visionH;
        this.fowShroudCtx = this.fowShroudCanvas.getContext('2d');
        this.fowShroudImage = this.fowShroudCtx?.createImageData(visionW, visionH) ?? null;
      }
      if (this.fowShroudCtx && this.fowShroudImage && this.fowShroudCanvas) {
        const dst = this.fowShroudImage.data;
        const total = visionW * visionH;
        for (let i = 0; i < total; i++) {
          const v = visionBytes[i]!;
          const o = i * 4;
          // 0 = unexplored rgba(4, 7, 13, 0.88), 128 = explored rgba(10, 16, 26, 0.50), 255 = visible
          if (v >= 200) {
            dst[o] = 0;
            dst[o + 1] = 0;
            dst[o + 2] = 0;
            dst[o + 3] = 0;
          } else if (v >= 64) {
            dst[o] = 10;
            dst[o + 1] = 16;
            dst[o + 2] = 26;
            dst[o + 3] = 128;
          } else {
            dst[o] = 4;
            dst[o + 1] = 7;
            dst[o + 2] = 13;
            dst[o + 3] = 224;
          }
        }
        this.fowShroudCtx.putImageData(this.fowShroudImage, 0, 0);
        const prevSmoothing = ctx.imageSmoothingEnabled;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.fowShroudCanvas, 0, 0, cw, ch);
        ctx.imageSmoothingEnabled = prevSmoothing;
      }
    }

    // Unit blips (both sources are already FoW-filtered by Blood)
    if (unitsData && unitCount > 0) this.drawUnitBlips(unitsData, unitCount, snap.factions);
    else this.drawSnapshotBlips(snap);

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

  /** Draws every unit from the render stream through one pixel buffer, at any army size. */
  private drawUnitBlips(units: Float32Array, count: number, factions: readonly FactionHud[]): void {
    const { width, height } = this.minimapCanvas;
    if (!this.blipCtx) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      this.blipCtx = canvas.getContext('2d');
      if (!this.blipCtx) return;
      this.blipImage = this.blipCtx.createImageData(width, height);
      this.blipPixels = new Uint32Array(this.blipImage.data.buffer);
    }
    const pixels = this.blipPixels!;
    pixels.fill(0);
    stampUnitBlips(pixels, width, height, units, count, {
      originX: this.originX,
      originZ: this.originZ,
      worldWidth: this.worldWidth,
      worldDepth: this.worldDepth,
    }, this.colors.units, factions);
    this.blipCtx.putImageData(this.blipImage!, 0, 0);
    this.minimapCtx.drawImage(this.blipCtx.canvas, 0, 0);
  }

  private drawSnapshotBlips(snap: HudSnapshot): void {
    const ctx = this.minimapCtx;
    const cw = this.minimapCanvas.width;
    const ch = this.minimapCanvas.height;
    for (const blip of snap.blips) {
      const px = blip.nx * cw;
      const py = blip.nz * ch;
      const color = factionHex(snap.factions, blip.faction);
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
  }

  private renderFactions(snap: HudSnapshot): void {
    const html: string[] = [];
    for (const f of snap.factions) {
      const active = snap.player_faction === f.index;
      const col = factionHex(snap.factions, f.index);
      html.push(
        `<button class="faction-chip ${active ? 'active' : ''}" data-faction="${f.index}" type="button">` +
          `<span class="faction-dot" style="background:${col}"></span>` +
          `<span>${f.name}</span>` +
          `<span class="faction-alive">${f.alive}</span>` +
          `</button>`,
      );
    }
    const specActive = snap.player_faction === SPECTATOR_FACTION;
    html.push(
      `<button class="faction-chip ${specActive ? 'active' : ''}" data-faction="${SPECTATOR_FACTION}" type="button">` +
        `<span>All</span></button>`,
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

  private renderRtsPanel(snap: HudSnapshot, armedBuildDefId: number | null): void {
    const rts = snap.rts;
    const hasRtsContent =
      Boolean(rts) &&
      (rts!.resources.length > 0 ||
        rts!.structures.length > 0 ||
        (rts!.structure_defs?.length ?? 0) > 0 ||
        rts!.techs.length > 0 ||
        rts!.vp_target > 0 ||
        rts!.supply_cap > 0);

    if (!hasRtsContent || !rts) {
      this.rtsPanelEl.classList.add('hidden');
      this.rtsPanelEl.dataset.key = '';
      return;
    }

    this.rtsPanelEl.classList.remove('hidden');
    const activeFaction = snap.player_faction === SPECTATOR_FACTION ? 0 : snap.player_faction;
    const ownedStructures = rts.structures.filter((s) => s.faction === activeFaction);
    const buildDefs = resolveBuildDefs(rts);

    const key = [
      rts.supply_used,
      rts.supply_cap,
      Math.floor(rts.victory_points),
      rts.vp_target,
      armedBuildDefId === null ? -1 : armedBuildDefId,
      buildDefs.map((d) => `${d.index}:${d.name}:${d.recipes.length}`).join(','),
      rts.resources.map((r) => `${r.index}:${Math.floor(r.amount)}`).join(','),
      ownedStructures.map((s) => `${s.index}:${s.def}:${s.build_remaining}:${s.queue_len}:${s.train_remaining}`).join(','),
      rts.techs.map((t) => `${t.index}:${t.done ? 1 : 0}:${t.active ? 1 : 0}:${t.available ? 1 : 0}:${t.remaining_ticks}`).join(','),
    ].join('|');

    if (this.rtsPanelEl.dataset.key === key) return;
    this.rtsPanelEl.dataset.key = key;

    const supplyCapped = rts.supply_cap > 0 && rts.supply_used >= rts.supply_cap;
    const supplyHtml =
      rts.supply_cap > 0
        ? `<span class="rts-supply ${supplyCapped ? 'capped' : ''}">Supply ${rts.supply_used}/${rts.supply_cap}</span>`
        : '';

    const resHtml =
      rts.resources.length > 0
        ? `<div class="rts-res-grid">${rts.resources
            .map((r) => {
              const val =
                r.max_storage > 0
                  ? `${Math.floor(r.amount)}/${Math.round(r.max_storage)}`
                  : `${Math.floor(r.amount)}`;
              return `<div class="rts-res-chip"><span class="rts-res-name">${r.name}</span><span class="rts-res-val">${val}</span></div>`;
            })
            .join('')}</div>`
        : '';

    const vpPct = rts.vp_target > 0 ? Math.min(100, Math.round((rts.victory_points / rts.vp_target) * 100)) : 0;
    const vpHtml =
      rts.vp_target > 0
        ? `<div class="rts-vp-wrap">
            <div class="rts-vp-row"><span>Victory points</span><span>${Math.floor(rts.victory_points)}/${Math.round(rts.vp_target)}</span></div>
            <div class="bar-track"><div class="bar-fill bar-vp" style="width:${vpPct}%"></div></div>
          </div>`
        : '';

    const structsHtml =
      ownedStructures.length > 0
        ? `<div class="rts-section-label">Production</div>
           <div class="rts-list">${ownedStructures
             .map((s) => {
               const building = s.build_remaining > 0;
               const pct =
                 building && s.build_total > 0
                   ? Math.round((1 - s.build_remaining / s.build_total) * 100)
                   : 100;
               if (building) {
                 return `<button class="rts-item-btn" type="button" disabled>
                   <span>${s.name}</span>
                   <span class="rts-item-meta">Building ${pct}%</span>
                 </button>`;
               }
               const recipes = resolveStructureRecipes(s, rts);
               const queueMeta =
                 s.queue_len > 0
                   ? `Queue ${s.queue_len} (${Math.ceil(s.train_remaining / 30)}s)`
                   : 'Ready';
               if (recipes.length > 0) {
                 const recipeBtns = recipes
                   .map((rec) => {
                     const costStr = formatResourceCosts(rec.costs, rts.resources);
                     const metaParts: string[] = [];
                     if (costStr) metaParts.push(costStr);
                     if (rec.supply_cost > 0) metaParts.push(`${rec.supply_cost} supply`);
                     const meta = metaParts.length > 0 ? metaParts.join(' · ') : 'Train';
                     return `<button class="rts-item-btn rts-recipe-btn" data-train-struct="${s.index}" data-train-recipe="${rec.index}" type="button">
                       <span>${rec.name}</span>
                       <span class="rts-item-meta">${meta}</span>
                     </button>`;
                   })
                   .join('');
                 return `<div class="rts-struct-card">
                   <div class="rts-struct-header">
                     <span>${s.name}</span>
                     <span class="rts-item-meta">${queueMeta}</span>
                   </div>
                   <div class="rts-recipe-list">${recipeBtns}</div>
                 </div>`;
               }
               return `<button class="rts-item-btn" data-train-struct="${s.index}" data-train-recipe="0" type="button">
                 <span>${s.name}</span>
                 <span class="rts-item-meta">${s.queue_len > 0 ? queueMeta : 'Train'}</span>
               </button>`;
             })
             .join('')}</div>`
        : '';

    const techsHtml =
      rts.techs.length > 0
        ? `<div class="rts-section-label">Research</div>
           <div class="rts-list">${rts.techs
             .map((t) => {
               const cls = t.done ? 'done' : t.active ? 'active' : '';
               const meta = t.done
                 ? 'Done'
                 : t.active
                   ? `${Math.ceil(t.remaining_ticks / 30)}s`
                   : t.available
                     ? 'Research'
                     : 'Locked';
               const disabled = t.done || t.active || !t.available ? 'disabled' : '';
               return `<button class="rts-item-btn ${cls}" data-research-tech="${t.index}" type="button" ${disabled}>
                 <span>${t.name}</span>
                 <span class="rts-item-meta">${meta}</span>
               </button>`;
             })
             .join('')}</div>`
        : '';

    const buildButtonsHtml = buildDefs
      .map((def) => {
        const isArmed = armedBuildDefId === def.index;
        const costStr = formatResourceCosts(def.costs, rts.resources);
        const metaParts: string[] = [];
        if (isArmed) {
          metaParts.push('Click map');
        } else {
          if (costStr) metaParts.push(costStr);
          if (def.supply_grant > 0) metaParts.push(`+${def.supply_grant} supply`);
          if (metaParts.length === 0) metaParts.push('Place');
        }
        return `<button class="rts-item-btn rts-build-btn ${isArmed ? 'armed' : ''}" data-build-struct="${def.index}" type="button">
          <span>${def.name}</span>
          <span class="rts-item-meta">${metaParts.join(' · ')}</span>
        </button>`;
      })
      .join('');

    const buildHtml = `
      <div class="rts-section-label">Build</div>
      <div class="rts-list">
        ${buildButtonsHtml}
      </div>
    `;

    this.rtsPanelEl.innerHTML = `
      <div class="rts-header">
        <span>Base</span>
        ${supplyHtml}
      </div>
      ${resHtml}
      ${vpHtml}
      ${buildHtml}
      ${structsHtml}
      ${techsHtml}
    `;

    this.rtsPanelEl.querySelectorAll<HTMLButtonElement>('[data-build-struct]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onArmBuildStructure(Number(btn.dataset.buildStruct));
      });
    });
    this.rtsPanelEl.querySelectorAll<HTMLButtonElement>('[data-train-struct]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onQueueTrain(Number(btn.dataset.trainStruct), Number(btn.dataset.trainRecipe ?? 0));
      });
    });
    this.rtsPanelEl.querySelectorAll<HTMLButtonElement>('[data-research-tech]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onStartResearch(Number(btn.dataset.researchTech));
      });
    });
  }

  private renderSelectionCard(snap: HudSnapshot, attackMoveArmed: boolean): void {
    const p = snap.primary;
    if (!p || snap.selected_count === 0) {
      const emptyKey = 'empty';
      this.selectionCardEl.classList.add('is-empty');
      if (this.selectionCardEl.dataset.key !== emptyKey) {
        this.selectionCardEl.dataset.key = emptyKey;
        this.selectionCardEl.innerHTML = `
          <div class="sel-empty">
            <span class="sel-empty-title">No units selected</span>
            <span class="sel-empty-sub">Click or drag to select · Right-click to move</span>
          </div>`;
      }
      return;
    }

    this.selectionCardEl.classList.remove('is-empty');
    const hpPct = Math.round((p.health / Math.max(1, p.max_health)) * 100);
    const cdPct =
      p.cooldown_total > 0
        ? Math.round((1 - p.cooldown_remaining / Math.max(1, p.cooldown_total)) * 100)
        : 100;
    const fCol = factionHex(snap.factions, p.faction_index);
    const countBadge = snap.selected_count > 1 ? `<span class="sel-count">×${snap.selected_count}</span>` : '';
    const coverText = p.cover_pct > 0 ? `Cover ${p.cover_pct}%` : 'Open';
    const liveStance = resolveHudStance(snap, this.activeStance);
    this.activeStance = liveStance;
    const own = snap.player_faction === SPECTATOR_FACTION || snap.player_faction === p.faction_index;

    const key = `${p.entity_raw}:${snap.selected_count}:${hpPct}:${cdPct}:${p.order}:${p.cover_pct}:${attackMoveArmed}:${liveStance}:${own}`;
    if (this.selectionCardEl.dataset.key === key) return;
    this.selectionCardEl.dataset.key = key;

    this.selectionCardEl.innerHTML = `
      <div class="sel-header">
        <div class="sel-title-wrap">
          <span class="faction-dot" style="background:${fCol}"></span>
          <span class="sel-name">${p.archetype}</span>
          ${countBadge}
        </div>
        ${own ? `<span class="sel-order-pill">${p.order}</span>` : ''}
      </div>
      <div class="sel-body">
        <div class="sel-bars">
          <div class="bar-row">
            <span class="bar-label">Hull</span>
            <div class="bar-track"><div class="bar-fill bar-hp" style="width:${hpPct}%"></div></div>
            <span class="bar-val">${Math.ceil(p.health)}/${Math.round(p.max_health)}</span>
          </div>
          <div class="bar-row">
            <span class="bar-label">${p.weapon}</span>
            <div class="bar-track"><div class="bar-fill bar-cd" style="width:${cdPct}%"></div></div>
            <span class="bar-val">${p.cooldown_remaining === 0 ? 'Ready' : `${p.cooldown_remaining}t`}</span>
          </div>
          <div class="sel-tags">
            <span class="sel-tag">${p.faction}</span>
            <span class="sel-tag">${p.on_foot ? 'Infantry' : 'Vehicle'}</span>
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
      ${own ? this.ordersMarkup(attackMoveArmed) : ''}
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
    this.selectionCardEl.querySelectorAll<HTMLButtonElement>('[data-stance]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stance = Number(btn.dataset.stance) as 0 | 1 | 2;
        this.activeStance = stance;
        this.callbacks.onSetStance(stance);
      });
    });
  }

  /** Stance and order buttons, which only units under the player's command have. */
  private ordersMarkup(attackMoveArmed: boolean): string {
    return `
      <div class="sel-stance-row">
        <span class="sel-stance-label">Stance</span>
        <button class="stance-btn ${this.activeStance === 0 ? 'active' : ''}" data-stance="0" type="button">Aggressive</button>
        <button class="stance-btn ${this.activeStance === 1 ? 'active' : ''}" data-stance="1" type="button">Defensive</button>
        <button class="stance-btn ${this.activeStance === 2 ? 'active' : ''}" data-stance="2" type="button">Hold fire</button>
      </div>
      <div class="sel-actions">
        <button id="act-amove" class="mini-btn ${attackMoveArmed ? 'armed' : ''}" type="button">Attack-move <kbd>X</kbd></button>
        <button id="act-stop" class="mini-btn" type="button">Stop <kbd>H</kbd></button>
        <button id="act-focus" class="mini-btn" type="button">Focus <kbd>F</kbd></button>
      </div>
    `;
  }

  private renderAbilityBar(snap: HudSnapshot, armed: AbilitySlotHud | null): void {
    // A game without orbital support has nothing to show here
    const unused = snap.abilities.length === 0 && snap.factions.every((f) => f.orbital_dominance === 0);
    this.abilityBarEl.parentElement?.classList.toggle('hidden', unused);
    if (unused) return;
    const activeFaction = snap.player_faction === SPECTATOR_FACTION ? 0 : snap.player_faction;
    const fac = snap.factions.find((f) => f.index === activeFaction);
    const domPct = Math.round((fac?.orbital_dominance ?? 0) * 100);
    const first = snap.abilities[0];
    const formatStatus = (raw: string): string => {
      const s = raw.replace(/_/g, ' ');
      return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    };
    const assetStatus = first ? formatStatus(first.asset_status) : 'No orbit';
    const assetHp = first ? `${Math.round(first.asset_health)}/${Math.round(first.asset_max_health)}` : '--';

    this.orbitalStatusEl.innerHTML = `
      <div class="orb-row">
        <span class="orb-title">Orbital control</span>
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
        let sub = 'Ready';
        if (isArmed) sub = 'Click target';
        else if (ab.asset_status !== 'on_station') sub = formatStatus(ab.asset_status);
        else if (ab.cooldown_remaining > 0) sub = `${Math.ceil(ab.cooldown_remaining / 30)}s`;
        else if (!ab.dominance_ok) sub = `Needs ${Math.round(ab.min_dominance * 100)}% orbit`;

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

export interface BenchmarkModalCallbacks {
  onStart: () => void;
  onCancel: () => void;
  onClose: () => void;
  onCopy: () => void;
  onSave: () => void;
  onLoadBaseline: (file: File) => void;
}

interface TableCell {
  text: string | number;
  className?: string;
  rowSpan?: number;
}

/** Builds a table from text only: compared reports come from files, so none of it is trusted HTML. */
function buildTable(header: readonly string[], rows: readonly (readonly TableCell[])[], textColumns: number): HTMLElement {
  const table = document.createElement('table');
  table.className = 'bench-table';
  const headRow = table.createTHead().insertRow();
  header.forEach((text, i) => {
    const th = document.createElement('th');
    th.textContent = text;
    if (i < textColumns) th.className = 'bench-text';
    headRow.append(th);
  });
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const cell of row) {
      const td = tr.insertCell();
      td.textContent = String(cell.text);
      if (cell.className) td.className = cell.className;
      if (cell.rowSpan) td.rowSpan = cell.rowSpan;
    }
  }
  return table;
}

function deltaCell(delta: BenchmarkDelta): TableCell {
  const pct = Math.round(delta.deltaPct ?? 0);
  return { text: formatDelta(delta), className: pct > 0 ? 'bench-faster' : pct < 0 ? 'bench-slower' : '' };
}

/** The `#bench-modal` view. `main.ts` owns the run itself. */
export class BenchmarkModal {
  private readonly rootEl = document.getElementById('bench-modal')!;
  private readonly hudEl = document.getElementById('hud')!;
  private readonly systemEl = document.getElementById('bench-system')!;
  private readonly progressEl = document.getElementById('bench-progress')!;
  private readonly stageEl = document.getElementById('bench-stage')!;
  private readonly barEl = document.getElementById('bench-bar')!;
  private readonly barFillEl = document.getElementById('bench-bar-fill')!;
  private readonly resultsEl = document.getElementById('bench-results')!;
  private readonly statusEl = document.getElementById('bench-status')!;
  private readonly btnRun = document.getElementById('btn-bench-run') as HTMLButtonElement;
  private readonly btnCancel = document.getElementById('btn-bench-cancel') as HTMLButtonElement;
  private readonly btnCopy = document.getElementById('btn-bench-copy') as HTMLButtonElement;
  private readonly btnSave = document.getElementById('btn-bench-save') as HTMLButtonElement;
  private readonly btnCompare = document.getElementById('btn-bench-compare') as HTMLButtonElement;
  private open = false;

  constructor(callbacks: BenchmarkModalCallbacks) {
    const input = document.getElementById('input-bench-compare') as HTMLInputElement;
    this.btnRun.addEventListener('click', callbacks.onStart);
    this.btnCancel.addEventListener('click', callbacks.onCancel);
    this.btnCopy.addEventListener('click', callbacks.onCopy);
    this.btnSave.addEventListener('click', callbacks.onSave);
    this.btnCompare.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) callbacks.onLoadBaseline(file);
    });
    document.getElementById('btn-bench-close')!.addEventListener('click', callbacks.onClose);
    // Capture, so that neither the game nor the camera sees keys pressed over the modal.
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return;
        e.stopPropagation();
        if (e.code === 'Escape') {
          e.preventDefault();
          callbacks.onClose();
        }
      },
      { capture: true },
    );
  }

  public isOpen(): boolean {
    return this.open;
  }

  public setOpen(open: boolean): void {
    this.open = open;
    this.rootEl.classList.toggle('hidden', !open);
    // Keeps Tab and Space away from the buttons underneath.
    this.hudEl.inert = open;
    // Not a button: SPACE, the pause key, would press it.
    if (open) document.getElementById('bench-card')!.focus();
  }

  /** `busy` also covers putting the player's battle back after a run. */
  public setState(state: { running: boolean; busy: boolean; hasReport: boolean }): void {
    this.rootEl.classList.toggle('running', state.running);
    this.progressEl.classList.toggle('hidden', !state.running);
    this.resultsEl.classList.toggle('hidden', state.running);
    this.btnRun.classList.toggle('hidden', state.running);
    this.btnCancel.classList.toggle('hidden', !state.running);
    this.btnRun.textContent = state.hasReport ? 'Run again' : 'Start';
    this.btnRun.disabled = state.busy;
    this.btnCopy.disabled = state.running || !state.hasReport;
    this.btnSave.disabled = state.running || !state.hasReport;
    this.btnCompare.disabled = state.running;
  }

  public setStatus(message: string): void {
    this.statusEl.textContent = message;
  }

  public setSystem(system: BenchmarkSystemInfo): void {
    const entries: Array<[string, string]> = [
      ['OS / arch', formatMachine(system)],
      ['GPU', system.gpu],
      ['Sim mode', formatSimMode(system)],
      ['Resolution', formatResolution(system)],
      ['Graphics', formatGraphics(system)],
      ['Render scale', formatSystemScale(system)],
    ];
    this.systemEl.replaceChildren(
      ...entries.map(([name, value]) => {
        const cell = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = name;
        dd.textContent = value;
        cell.append(dt, dd);
        return cell;
      }),
    );
  }

  public setProgress(progress: BenchmarkProgress): void {
    const pct = Math.round(progress.fraction * 100);
    const phase = progress.phase === 'measure' ? 'measuring' : 'warming up';
    const text = `Stage ${progress.stageIndex + 1}/${progress.stageCount} · ${progress.stage.label} — ${phase}...`;
    // Called every frame of the measured run: touch the page only when something changed.
    if (this.stageEl.textContent !== text) this.stageEl.textContent = text;
    if (this.barEl.getAttribute('aria-valuenow') !== String(pct)) {
      this.barEl.setAttribute('aria-valuenow', String(pct));
      this.barFillEl.style.width = `${pct}%`;
    }
  }

  public setResults(report: BenchmarkReport | null, baseline: BenchmarkReport | null): void {
    this.resultsEl.replaceChildren();
    if (!report) return;
    const cmp = baseline ? compareBenchmarkReports(report, baseline) : null;

    const scoreEl = document.createElement('div');
    scoreEl.className = 'bench-score';
    const value = document.createElement('strong');
    value.textContent = report.score.toLocaleString('en-US');
    scoreEl.append('Score', value);
    if (cmp) {
      const { text, className } = deltaCell(cmp.score);
      const delta = document.createElement('span');
      delta.className = className ?? '';
      delta.textContent = String(text);
      scoreEl.append(delta, `vs baseline ${cmp.score.baseline.toLocaleString('en-US')}`);
    }
    this.resultsEl.append(scoreEl);

    if (cmp && baseline) {
      const note = document.createElement('p');
      note.className = 'keys-subtitle';
      note.textContent =
        `Loaded baseline: ${formatMachine(baseline.system)} · ${baseline.system.gpu} · ` +
        `${formatSimMode(baseline.system)} · ${formatResolution(baseline.system)}. Green means this PC is faster.`;
      this.resultsEl.append(note);
      if (!cmp.sameResolution) {
        const warning = document.createElement('p');
        warning.className = 'bench-note';
        warning.textContent = 'The two runs used different resolutions, so FPS and GPU times are not directly comparable.';
        this.resultsEl.append(warning);
      }
      if (!cmp.sameRenderScale) {
        const warning = document.createElement('p');
        warning.className = 'bench-note';
        warning.textContent = 'The two runs used different render scales, so FPS and GPU times are not directly comparable.';
        this.resultsEl.append(warning);
      }
      const rows = cmp.stages.flatMap((stage) => {
        const metrics: Array<[string, BenchmarkDelta]> = [
          ['Uncapped FPS', stage.uncappedFps],
          ['1% low FPS', stage.p1LowFps],
          ['Sim ms / tick', stage.simMs],
          ['Render ms', stage.renderMs],
          ['GPU ms', stage.gpuMs],
        ];
        return metrics.map(([name, delta], i): TableCell[] => [
          ...(i === 0 ? [{ text: stage.label, className: 'bench-text', rowSpan: metrics.length }] : []),
          { text: name, className: 'bench-text' },
          { text: delta.current.toFixed(2) },
          { text: delta.baseline.toFixed(2) },
          deltaCell(delta),
        ]);
      });
      this.resultsEl.append(buildTable(['Stage', 'Metric', 'This PC', 'Baseline', 'Δ speed'], rows, 2));
    }

    this.resultsEl.append(
      buildTable(
        ['Stage', 'Units', 'FPS', 'Uncapped', '1% low', 'Sim ms', 'Sim p95', 'Render ms', 'GPU ms', 'Draws', 'Particles'],
        report.stages.map((s) => [
          { text: s.label, className: 'bench-text' },
          { text: s.avgUnits.toLocaleString('en-US') },
          { text: s.avgVSyncFps.toFixed(0) },
          { text: s.avgUncappedFps.toFixed(0) },
          { text: s.p1LowUncappedFps.toFixed(0) },
          { text: s.avgSimMs.toFixed(2) },
          { text: s.p95SimMs.toFixed(2) },
          { text: s.avgRenderMs.toFixed(2) },
          { text: s.avgGpuMs.toFixed(2) },
          { text: s.drawCalls },
          { text: s.avgGpuParticles.toLocaleString('en-US') },
        ]),
        1,
      ),
    );
  }
}
