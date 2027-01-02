// `createGame`: everything a page needs to run a battle on a canvas. It starts the renderer, the
// simulation, camera, input, audio and effects, owns the frame loop, and turns clicks and keys into
// orders, offline or in a lockstep match. A game brings its own page and HUD and listens through
// `GameHooks`; nothing here needs any other element.

import { AssetManager, manifestUrlForMesh } from './assets';
import { BodyAim } from './body_aim';
import { WebAudioRuntime } from './audio';
import { type CameraLimits, TacticalCamera } from './camera';
import { CollapseManager } from './collapse';
import { attachControls } from './controls';
import { pumpWhileHidden } from './hidden_pump';
import { InputActionMap, type InputAction } from './input';
import { LockstepMatch } from './lockstep_match';
import type { MapDocument } from './map_editor/map_document';
import type { MapAsset } from './map_editor/map_host';
import { createMapHost } from './map_host_game';
import { MatchGuard } from './match_guard';
import type { UnitLodSet, UnitMeshGeometry } from './meshes';
import { LockstepClient, type NetCommand } from './net';
import { applyNetCommand } from './net_commands';
import type { ParticleEffects } from './particle_effects';
import { blastShake, VisualParticleSystem } from './particles';
import { RuntimeProfiler } from './profiler';
import {
  DynamicScaleController,
  type GraphicsQuality,
  type QualityOverrides,
  type RenderScaleMode,
  loadGraphicsQuality,
  loadRenderScaleMode,
  saveGraphicsQuality,
  saveRenderScaleMode,
} from './quality';
import { type DragOverlayState, type GridMode, type StructureMeshBinding, WebGpuRenderer } from './renderer';
import { bridgeLevelAt, buildDeckScene, markTunnelUnits, pickBridge } from './decks';
import type { ShapeList } from './shapes';
import { SimClient, type SimClientOptions, planSteps } from './sim_client';
import type { FramePacket, WorldPacket } from './sim_worker';
import { Solids } from './solids';
import { type UnitInterpView, UnitInterpolator } from './unit_interp';
import { type AbilitySlotHud, type HudSnapshot, RENDER_UNIT_STRIDE_FLOATS } from './wasm';
import { RagdollManager } from './ragdoll';
import { WreckManager } from './wrecks';
import { GroundScars, type GroundScarOptions } from './ground_scars';

/** Simulation ticks per second. */
export const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const MAX_SUBSTEPS_PER_FRAME = 6;
const LOCKSTEP_TURN_TICKS = 6;
const HASH_REFRESH_INTERVAL_TICKS = 15;
const LOS_REFRESH_INTERVAL_TICKS = 6;
const VISION_REFRESH_INTERVAL_TICKS = 3;
const HUD_REFRESH_INTERVAL_MS = 66;
const MINIMAP_CRATER_BAKE_INTERVAL_MS = 250;
/** Share of a change in the fighting that the music has yet to follow after one second. */
const COMBAT_INTENSITY_KEPT_PER_SEC = 0.0244;
/** The game speeds `cycleSpeed` steps through. */
export const SPEED_OPTIONS = [0.5, 1.0, 2.0] as const;
/** The seed a battle starts with unless `GameOptions.seed` says otherwise (as `WasmSim.load`). */
export const DEFAULT_SEED = 0x51a7_c0de_2026n;
const ABILITY_ACTIONS: readonly InputAction[] = ['ability1', 'ability2', 'ability3', 'ability4'];

/** A point in the world: `[x, y, z]` with `y` up. */
export type GroundPoint = [number, number, number];

/** Meshes a game supplies itself instead of loading them from files. */
export interface GameMeshes {
  /**
   * A unit mesh for one of the scenario's custom mesh URIs, or `null` to load the file. Asked a
   * second time with `missing` set when the file could not be loaded.
   */
  unit?: (uri: string, missing: boolean) => UnitLodSet | null;
  /** Replaces the mesh of an obstacle variant. */
  obstacles?: Readonly<Record<number, UnitMeshGeometry>>;
  /** Static prop meshes by id, for `renderer.setStaticProps` and `structures`. */
  props?: Readonly<Record<number, UnitMeshGeometry>>;
  /** Which prop mesh each structure type is drawn with. */
  structures?: Readonly<Record<number, StructureMeshBinding>>;
}

/** What `onDraw` may add to before a frame is drawn. */
export interface DrawInfo {
  /** Lines, rings, triangles and domes of this frame, empty when `onDraw` is called. */
  shapes: ShapeList;
  /** The engine's drag and targeting marks; change it to show others. */
  overlay: DragOverlayState;
  dt: number;
  nowMs: number;
  /** Where between the last two ticks this frame lies, for `interpolator.sampleUnit`. */
  unitInterp: UnitInterpView | null;
}

/** What one drawn frame did and cost. */
export interface FrameInfo {
  nowMs: number;
  dt: number;
  /** Wall time since the previous frame, uncapped. */
  frameDeltaMs: number;
  renderMs: number;
  /** The latest GPU frame time. */
  gpuMs: number;
  /** Milliseconds a tick took, if a packet arrived since the last frame. */
  simMs: number | null;
  unitCount: number;
}

/**
 * How a game takes part. Every hook is optional. The `on...` hooks that return a boolean claim the
 * event when they return true, and the engine then does nothing more with it.
 */
export interface GameHooks {
  /** The battle is loaded; the first frame has not been drawn yet. */
  onReady?: (game: Game) => void;
  /** The simulation or a lockstep match stopped for good. */
  onError?: (title: string, message: string, detail?: string) => void;
  /** The renderer reported a validation error; only the first is passed on. */
  onGpuError?: (message: string) => void;
  /** The browser took the graphics device away; the frame loop has stopped. */
  onDeviceLost?: (message: string) => void;
  /** A short message for the player. */
  onToast?: (message: string, durationMs?: number) => void;
  /** An order or targeting mode was armed (its instructions) or disarmed (`null`). */
  onModeBanner?: (text: string | null) => void;
  /** Pause, speed, view toggles, audio, quality or the lockstep state changed. */
  onStateChange?: () => void;
  /** A packet of ticks arrived from the simulation. */
  onPacket?: (frame: FramePacket) => void;
  /** A reset, a snapshot or a map replaced the whole battle. */
  onWorld?: (world: WorldPacket) => void;
  /** Terrain or obstacles changed enough to redraw a map of them. */
  onMapChanged?: () => void;
  onSelectionChanged?: (ids: bigint[]) => void;
  /** Return true to draw something else this frame: the battle then only advances in lockstep. */
  replaceFrame?: (dt: number, nowMs: number) => boolean;
  /** The simulation's effect events of this frame, before the particles react to them. */
  onVfx?: (vfx: Float32Array, count: number, dt: number) => void;
  onDraw?: (draw: DrawInfo) => void;
  onFrame?: (frame: FrameInfo) => void;
  /** The frame rate, measured four times a second. */
  onFps?: (fps: number) => void;
  /** Time to redraw the HUD: about 15 times a second, and at once after input. */
  onHud?: (snapshot: HudSnapshot | null) => void;
  onPointerDown?: (event: PointerEvent, ground: GroundPoint | null) => boolean | void;
  /** Not called while the camera or a selection box is being dragged. */
  onPointerMove?: (event: PointerEvent, ground: GroundPoint | null) => boolean | void;
  onPointerUp?: (event: PointerEvent) => boolean | void;
  /** Called before the engine's own shortcuts, and not while typing in a text field. */
  onKeyDown?: (event: KeyboardEvent) => boolean | void;
  /** True while a left click of the game's own does more than select, as when it places things. */
  pointerArmed?: () => boolean;
  /** True while a dialog or another view covers the battlefield, so a controller must not act. */
  pointerBlocked?: () => boolean;
}

/** Hooks whose `true` keeps the event from later listeners and from the engine. */
const CLAIMING_HOOKS: ReadonlySet<keyof GameHooks> = new Set([
  'replaceFrame',
  'onPointerDown',
  'onPointerMove',
  'onPointerUp',
  'onKeyDown',
  'pointerArmed',
  'pointerBlocked',
]);

/** What `createGame` takes. Only `canvas` is needed. */
export interface GameOptions {
  canvas: HTMLCanvasElement;
  /** The simulation build; `bloodfront_sim.wasm` at the site root by default. */
  wasmUrl?: string;
  sim?: SimClientOptions;
  seed?: bigint;
  /** A preset name, or a preset with changes (see `renderer.setTheme`). */
  theme?: Parameters<WebGpuRenderer['setTheme']>[0];
  /** Replaces the particle effects named here. */
  effects?: Partial<ParticleEffects>;
  inputMap?: InputActionMap;
  camera?: Partial<CameraLimits>;
  /** The graphics preset; the player's saved one by default. */
  quality?: GraphicsQuality;
  qualityProfiles?: QualityOverrides;
  /** The render scale; from `?scale=` or the player's saved one by default. */
  renderScale?: RenderScaleMode;
  meshes?: GameMeshes;
  /** Models and textures that every map can name by key (`MapHost.mapAssets`). */
  mapAssets?: readonly MapAsset[];
  /** A map to start on, as a document or a file's text; the simulation build's own scenario otherwise. */
  map?: MapDocument | string;
  /** Draw units between ticks. True by default. */
  interpolate?: boolean;
  /**
   * Soldiers with a skeleton killed near the camera fall as ragdolls, as many as the graphics preset
   * allows. True by default; false leaves them to fall as one box, like other wrecks.
   */
  ragdolls?: boolean;
  /**
   * Shelling turns the ground to a layer of the ground paint for good, for looks only. Off by default;
   * true paints `mud`.
   */
  groundScars?: boolean | GroundScarOptions;
  /** Shake the camera for nearby blasts; it gets used to a barrage. True by default. */
  cameraShake?: boolean;
  /** The element that shows the selection box; one is made if left out. */
  marquee?: HTMLElement;
  /** Join a lockstep match through a relay. */
  lockstep?: { url: string; room?: string };
  hooks?: GameHooks;
}

/** The view settings a player can change, to put back after something replaced them. */
export interface GameView {
  paused: boolean;
  speed: number;
  gridMode: GridMode;
  los: boolean;
  orders: boolean;
  fog: boolean;
  faction: number;
}

export interface ArmedModes {
  attackMove: boolean;
  ability: AbilitySlotHud | null;
  buildDefId: number | null;
}

/** `createGame` failed: `stage` says whether WebGPU or the simulation build is at fault. */
export class GameStartError extends Error {
  constructor(public readonly stage: 'gpu' | 'sim', cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'GameStartError';
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function createMarquee(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'select-marquee hidden';
  el.style.cssText = 'position:fixed;border:1px solid #5effb0;background:rgba(94,255,176,0.12);pointer-events:none;z-index:5';
  el.style.display = 'none';
  document.body.appendChild(el);
  return el;
}

/** A running game, as `createGame` returns it. */
export type Game = Awaited<ReturnType<typeof createGame>>;

/** Starts a battle on a canvas. Throws `GameStartError` when WebGPU or the simulation build is missing. */
export async function createGame(options: GameOptions) {
  const { canvas } = options;
  const listeners: GameHooks[] = options.hooks ? [options.hooks] : [];

  /** Runs the hook `name` of every listener. A claiming hook stops at the first that claims. */
  const call = <K extends keyof GameHooks>(name: K, ...args: Parameters<NonNullable<GameHooks[K]>>): boolean => {
    for (const hooks of listeners) {
      const hook = hooks[name] as ((...a: unknown[]) => unknown) | undefined;
      if (hook?.(...args) === true && CLAIMING_HOOKS.has(name)) return true;
    }
    return false;
  };
  const listening = (name: keyof GameHooks): boolean => listeners.some((hooks) => hooks[name] !== undefined);
  const toast = (message: string, durationMs?: number): void => {
    call('onToast', message, durationMs);
  };
  const fail = (title: string, message: string, detail?: string): void => {
    if (!listening('onError')) console.error(`[Bloodfront] ${title}: ${message}`, detail ?? '');
    call('onError', title, message, detail);
  };
  // While `createGame` is still starting, no hook can have the handle, so nothing is reported that
  // it would want to read; `onStateChange` and `onMapChanged` run once when the handle is ready.
  let ready = false;
  const stateChanged = (): void => {
    if (ready) call('onStateChange');
  };

  let renderer: WebGpuRenderer;
  let deviceLost = false;
  try {
    let gpuErrorShown = false;
    renderer = await WebGpuRenderer.create(
      canvas,
      (message) => {
        if (gpuErrorShown) return;
        gpuErrorShown = true;
        if (!listening('onGpuError')) console.error(`[Bloodfront] WebGPU: ${message}`);
        call('onGpuError', message);
      },
      (message) => {
        deviceLost = true;
        if (!listening('onDeviceLost')) console.error(`[Bloodfront] Graphics device lost: ${message}`);
        call('onDeviceLost', message);
      },
    );
  } catch (err) {
    throw new GameStartError('gpu', err);
  }

  let sim: SimClient;
  try {
    sim = await SimClient.load(options.wasmUrl ?? '/bloodfront_sim.wasm', options.sim ?? {});
    if (options.seed !== undefined) await sim.reset(options.seed);
  } catch (err) {
    renderer.destroy();
    throw new GameStartError('sim', err);
  }

  const inputMap = options.inputMap ?? new InputActionMap();
  const camera = new TacticalCamera(canvas, inputMap, options.camera);
  const audio = new WebAudioRuntime();
  const particles = new VisualParticleSystem(options.effects);
  const wrecks = new WreckManager();
  const ragdolls = new RagdollManager((unit) => renderer.ragdollPose(unit));
  if (options.ragdolls ?? true) wrecks.setRagdolls(ragdolls);
  const collapses = new CollapseManager(renderer);
  const solids = new Solids();
  const scars = options.groundScars
    ? new GroundScars(renderer.groundPaint, options.groundScars === true ? {} : options.groundScars)
    : null;
  const assets = new AssetManager({
    gpuDevice: renderer.getDevice?.() ?? null,
    audioContext: () => audio.getAudioContext(),
  });
  // Draws units between ticks, at the display's refresh rate.
  const interpolator = new UnitInterpolator();
  const bodyAim = new BodyAim();
  const turnsWholeBody = (meshCode: number): boolean => renderer.turnsWholeBody(meshCode);
  /** Runs once on the units of every packet, before anything reads them. */
  const turnBodies = ({ units, unitCount, tick }: FramePacket): void => {
    bodyAim.apply(units, unitCount, RENDER_UNIT_STRIDE_FLOATS, tick, turnsWholeBody);
  };
  const interpEnabled = options.interpolate ?? true;
  const cameraShake = options.cameraShake ?? true;
  const profiler = new RuntimeProfiler();
  const renderScale = new DynamicScaleController();
  // While everything loads nothing is drawn yet, which shows how often this screen wants a frame
  let looks = 60;
  const watchScreen = (nowMs: number): void => {
    renderScale.frame(nowMs);
    if (--looks > 0) requestAnimationFrame(watchScreen);
  };
  requestAnimationFrame(watchScreen);
  const marqueeEl = options.marquee ?? createMarquee();
  const showMarquee = (shown: boolean): void => {
    marqueeEl.classList.toggle('hidden', !shown);
    if (!options.marquee) marqueeEl.style.display = shown ? 'block' : 'none';
  };
  const ac = new AbortController();
  const { signal } = ac;

  let paused = false;
  let speed = 1;
  let gridMode: GridMode = 0;
  let losEnabled = false;
  let ordersEnabled = true;
  let fowEnabled = false;
  let currentFaction = 0;
  const armed: ArmedModes = { attackMove: false, ability: null, buildDefId: null };
  let lastHud: HudSnapshot | null = null;
  let lastHashTick = sim.tick;
  let lastLosTick = sim.tick;
  let lastVisionTick = sim.tick;
  let hashDirty = false;
  // Single steps asked for while paused, run by the next tick request.
  let manualSteps = 0;
  let accumulator = 0;
  let cachedVisionBytes: Uint8Array | null = null;
  let losDirty = true;
  let fowDirty = true;
  // Passive crater edits piggyback onto the next real sim tick instead of firing a blocking
  // `steps: 0` worker round-trip between ticks.
  let terrainLosDirty = false;
  let terrainFowDirty = false;
  let minimapCraterDirty = false;
  let lastMinimapBakeMs = 0;
  // `hudDirty` redraws the HUD at once and, via `hudStale`, again with a fresh sim snapshot.
  let hudDirty = true;
  let hudStale = true;
  let cuesSinceFrame = 0;
  let hudFresh = false;
  let combatIntensitySmooth = 0;
  let lastFps = 0;
  let smoothSimMs = 0;
  let smoothRenderMs = 0;
  let smoothGpuMs = 0;
  let gpuTimingInFlight = false;
  let lastGpuMs = 0;
  let newSimMs: number | null = null;
  // Incremented on every arrived FramePacket so renderer skips per-frame unit packing between ticks.
  let unitPacketSeq = 0;
  let crushedSeq = -1;
  let reframeOnWorld = false;
  let destroyed = false;
  let selectedCount = 0;

  const setTheme = (theme: Parameters<WebGpuRenderer['setTheme']>[0]): void => {
    gridMode = renderer.setTheme(theme, { applyDefaults: true }).defaultGridMode;
    stateChanged();
  };
  if (options.theme) setTheme(options.theme);

  const applyGraphicsQuality = (quality: GraphicsQuality): void => {
    renderer.setGraphicsQuality(quality);
    const profile = renderer.getGraphicsProfile();
    particles.setCapacity(profile.maxParticles);
    ragdolls.setLimits(profile.ragdolls, profile.ragdollDistance);
    stateChanged();
  };
  if (options.qualityProfiles) renderer.setProfileOverrides(options.qualityProfiles);
  applyGraphicsQuality(options.quality ?? loadGraphicsQuality());

  const applyRenderScaleMode = (mode: RenderScaleMode): void => {
    renderScale.setMode(mode);
    renderer.setRenderScale(renderScale.getScale(), renderScale.getMsaa());
    stateChanged();
  };
  applyRenderScaleMode(
    options.renderScale ?? loadRenderScaleMode(typeof window === 'undefined' ? '' : (window.location?.search ?? '')),
  );

  for (const [variant, geometry] of Object.entries(options.meshes?.obstacles ?? {})) {
    renderer.registerObstacleMesh(Number(variant), geometry);
  }
  for (const [id, geometry] of Object.entries(options.meshes?.props ?? {})) {
    renderer.registerStaticPropMesh(Number(id), geometry);
  }
  if (options.meshes?.structures) renderer.setStructureMeshMap(options.meshes.structures);

  // Auto-load custom `.glb` PBR unit meshes declared by the loaded Blood scenario (mesh codes 16 + i).
  const loadCustomMeshes = async (): Promise<void> => {
    const own = options.meshes?.unit;
    const files: Array<{ uri: string; idx: number }> = [];
    sim.customMeshUris.forEach((uri, idx) => {
      const lods = own?.(uri, false);
      if (lods) renderer.registerUnitLodSet(16 + idx, lods);
      else files.push({ uri, idx });
    });
    const manifestUrls = new Set(files.map(({ uri }) => manifestUrlForMesh(uri)).filter((url) => url !== null));
    await Promise.all(
      Array.from(manifestUrls, (url) =>
        assets.loadManifest(url).catch((err) => console.warn(`[assets] ${url} not loaded; using LOD0 only`, err)),
      ),
    );
    await Promise.all(
      files.map(async ({ uri, idx }) => {
        const { lod0, lod1, lod2 } = await assets.acquireMeshLodSet(uri, idx % 5);
        const standIn = lod0.isFallback ? own?.(uri, true) : null;
        if (standIn) renderer.registerUnitLodSet(16 + idx, standIn);
        else await renderer.registerPbrAsset(16 + idx, lod0, { lod1, lod2 });
      }),
    );
  };

  // Bilinear terrain height sampler for terrain-aware camera & ground raycasting.
  const sampleHeight = (wx: number, wz: number): number => {
    const gx = Math.min(sim.gridWidth - 1, Math.max(0, (wx - sim.originX) / sim.cellSize));
    const gz = Math.min(sim.gridDepth - 1, Math.max(0, (wz - sim.originZ) / sim.cellSize));
    const ix = Math.min(sim.gridWidth - 2, Math.floor(gx));
    const iz = Math.min(sim.gridDepth - 2, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const at = iz * sim.gridWidth + ix;
    const h00 = sim.heights[at] ?? 0;
    const h10 = sim.heights[at + 1] ?? 0;
    const h01 = sim.heights[at + sim.gridWidth] ?? 0;
    const h11 = sim.heights[at + sim.gridWidth + 1] ?? 0;
    const near = h00 + (h10 - h00) * fx;
    const far = h01 + (h11 - h01) * fx;
    return near + (far - near) * fz;
  };
  /** The ground, or the water over it: what the camera stays above and a click lands on. */
  const sampleSurface = (wx: number, wz: number): number =>
    Math.max(sampleHeight(wx, wz), sim.layers.water ?? Number.NEGATIVE_INFINITY);
  camera.setHeightSampler(sampleSurface);
  camera.setOverhead((origin, dir) => pickBridge(sim.layers.decks, origin, dir));

  const groundAt = (clientX: number, clientY: number): GroundPoint | null => {
    const ray = camera.screenToRay(clientX, clientY);
    return camera.raycastGround(ray.origin, ray.dir);
  };

  /** Where a world point is on the page, or `null` when it is behind the camera. */
  const worldToClient = (x: number, y: number, z: number): [number, number] | null => {
    const vp = camera.viewProj;
    const w = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;
    if (w <= 0.1) return null;
    const ndcX = (vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!) / w;
    const ndcY = (vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!) / w;
    const rect = canvas.getBoundingClientRect();
    return [rect.left + (ndcX * 0.5 + 0.5) * rect.width, rect.top + (0.5 - ndcY * 0.5) * rect.height];
  };

  /** An order to go to a point of `groundAt`: onto the bridge, if that is where it lies. */
  const moveOrder = (to: GroundPoint, attack: boolean): NetCommand => {
    const level = bridgeLevelAt(sim.layers.decks, to);
    return { kind: attack ? 'AttackMove' : 'Move', x: to[0], z: to[2], ...(level > 0 && { level }) };
  };

  const notifySelection = (): void => {
    if (!listening('onSelectionChanged')) return;
    void sim.selectedIds().then((ids) => {
      selectedCount = ids.length;
      call('onSelectionChanged', ids);
    });
  };

  const focusOnSelection = async (): Promise<void> => {
    const c = await sim.selectionCenter();
    if (c) camera.focusWorld(c[0], c[1], c[2], 78);
  };

  const clearArmed = (): void => {
    armed.attackMove = false;
    armed.ability = null;
    armed.buildDefId = null;
    call('onModeBanner', null);
    hudDirty = true;
  };

  // Nothing but a committed turn may change the battle of a lockstep match.
  const guard = new MatchGuard((what) => toast(`${what} is off in a lockstep match`));
  sim.guard = guard;
  let match: LockstepMatch | null = null;

  /** Queues `cmd` for the next lockstep turn, for `ids` (read before later clicks change them). */
  const queueLockstepCommand = async (cmd: NetCommand, ids: Promise<bigint[]>): Promise<void> => {
    const entityIds =
      cmd.entityIds ?? (cmd.kind === 'Game' ? [] : (await ids).map((id) => id.toString()));
    const client = match?.client;
    // The relay gives orders only for the player's own faction, whatever side is being viewed.
    client?.queueCommand({ ...cmd, entityIds, faction: client.player });
  };

  /** Gives an order, at once or on the next lockstep turn. */
  const dispatch = (cmd: NetCommand): void => {
    if (!match) {
      applyNetCommand(sim, cmd);
    } else if (match.state === 'running') {
      void queueLockstepCommand(cmd, sim.selectedIds());
    } else {
      toast('Lockstep not ready — order dropped');
    }
    hudDirty = true;
  };

  const armAbility = (slot: AbilitySlotHud): void => {
    armed.attackMove = false;
    armed.buildDefId = null;
    armed.ability = slot;
    call('onModeBanner', `Targeting ${slot.label} — click map to launch · right-click or Esc to cancel`);
    hudDirty = true;
  };

  const toggleAttackMove = (banner = 'Attack-move — click map to advance · Esc to cancel'): void => {
    armed.ability = null;
    armed.buildDefId = null;
    armed.attackMove = !armed.attackMove;
    call('onModeBanner', armed.attackMove ? banner : null);
    hudDirty = true;
  };

  const structureName = (defId: number): string =>
    lastHud?.rts?.structure_defs?.find((d) => d.index === defId)?.name ?? 'Factory';

  const armBuild = (defId: number): void => {
    armed.attackMove = false;
    armed.ability = null;
    armed.buildDefId = defId;
    call('onModeBanner', `Place ${structureName(defId)} — click ground to build · right-click or Esc to cancel`);
    hudDirty = true;
  };

  let shownDecks = '';
  /** The grid the camera was last kept to. */
  let boundsOf = '';
  const gridKey = (): string => [sim.gridWidth, sim.gridDepth, sim.cellSize, sim.originX, sim.originZ].join();
  /** Draws the water, bridges and tunnels as the simulation has them now. */
  const syncLayers = (): void => {
    renderer.setSimulatedWater(sim.layers.water);
    const { decks } = sim.layers;
    const key = JSON.stringify(decks);
    if (key === shownDecks) return;
    shownDecks = key;
    const scene = buildDeckScene(decks, sampleHeight);
    renderer.setDecks(scene);
    solids.setSlabs(scene.slabs);
    collapses.noteBridges(scene.spans);
    if (ready) call('onMapChanged');
  };

  const syncTerrainFull = (reframeCamera: boolean): void => {
    syncLayers();
    const stats = renderer.initTerrainChunks(sim.terrainSource(), sim.heights);
    sim.releaseChunks();
    boundsOf = gridKey();
    collapses.noteStructures(sim.obstacles);
    solids.setBuildings(sim.obstacles);
    if (ready) call('onMapChanged');
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    if (reframeCamera) {
      camera.configureBounds(stats.centerX, stats.centerY, stats.centerZ, stats.spanX, stats.spanZ);
    }
  };

  /** As `syncTerrainFull`, for a new battle on the same grid: only the chunks that differ are uploaded. */
  const syncTerrainChanges = (): void => {
    syncLayers();
    renderer.syncDirtyTerrainChunks(sim.terrainSource());
    sim.releaseChunks();
    renderer.uploadObstacles(sim.obstacles);
    collapses.noteStructures(sim.obstacles);
    solids.setBuildings(sim.obstacles);
    if (ready) call('onMapChanged');
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
  };

  // Audio cues and one-shot updates are consumed as each packet lands; units, VFX and order lines
  // are drawn from `sim.latestFrame` by the render loop.
  const applyFrameUpdates = (frame: FramePacket): void => {
    unitPacketSeq++;
    turnBodies(frame);
    if (frame.deaths) {
      wrecks.noteDeaths(frame.deaths);
      renderer.text.noteDeaths(frame.deaths);
    }
    if (frame.audioCueCount > 0) {
      audio.playCues(frame.audioCues, frame.audioCueCount, camera.eye, camera.getRightAxis());
      cuesSinceFrame += frame.audioCueCount;
    }
    if (frame.stateHash !== null) lastHashTick = frame.tick;
    if (frame.hudSnapshot) {
      lastHud = frame.hudSnapshot;
      hudFresh = true;
      if (frame.hudSnapshot.selected_count !== selectedCount) {
        selectedCount = frame.hudSnapshot.selected_count;
        notifySelection();
      }
    }
  };

  sim.onFrame = (frame) => {
    const arriveMs = performance.now();
    applyFrameUpdates(frame);
    if (frame.steps > 0) {
      newSimMs = frame.workerSimMs / frame.steps;
      smoothSimMs = smoothSimMs * 0.85 + newSimMs * 0.15;
    }

    const terrainApplyStartMs = performance.now();
    let chunksUpdated = 0;
    if (frame.layers) syncLayers();
    if (frame.chunks || frame.heights) {
      chunksUpdated = renderer.syncDirtyTerrainChunks(sim.terrainSource());
      sim.releaseChunks();
      terrainLosDirty = true;
      terrainFowDirty = true;
    }
    // Live RTS structure placement/destruction updates 3D obstacles + minimap immediately;
    // rapid crater height edits throttle minimap re-bake to 4 Hz so bombardment doesn't stall CPU.
    if (frame.obstacles) {
      renderer.uploadObstacles(frame.obstacles);
      collapses.noteStructures(frame.obstacles);
      solids.setBuildings(frame.obstacles);
      call('onMapChanged');
      minimapCraterDirty = false;
      lastMinimapBakeMs = arriveMs;
    } else if (frame.heights) {
      if (arriveMs - lastMinimapBakeMs >= MINIMAP_CRATER_BAKE_INTERVAL_MS) {
        call('onMapChanged');
        minimapCraterDirty = false;
        lastMinimapBakeMs = arriveMs;
      } else {
        minimapCraterDirty = true;
      }
    }
    const terrainApplyMs = chunksUpdated > 0 || frame.obstacles ? performance.now() - terrainApplyStartMs : 0;

    profiler.recordSimPacket({
      nowMs: arriveMs,
      tick: frame.tick,
      steps: frame.steps,
      stepMs: frame.workerSimMs,
      readbackMs: frame.workerReadbackMs,
      terrainMs: frame.workerTerrainMs,
      terrainApplyMs,
      units: frame.unitCount,
      chunksUpdated,
      profile: frame.tickProfile,
    });

    if (frame.losBytes) renderer.uploadLosOverlay(frame.losBytes, sim.gridWidth, sim.gridDepth);
    if (frame.visionBytes && fowEnabled) {
      cachedVisionBytes = frame.visionBytes;
      renderer.uploadVisionOverlay(frame.visionBytes, sim.gridWidth, sim.gridDepth);
    }

    call('onPacket', frame);
    match?.onFrame();
  };

  const maps = createMapHost({
    sim,
    renderer,
    assets,
    mapAssets: options.mapAssets ?? [],
    allow: () => guard.allow('LOADING A MAP'),
    onBrushed: () => {
      hashDirty = true;
      hudDirty = true;
      losDirty = true;
      fowDirty = true;
    },
  });

  sim.onWorld = (world, rebuilt) => {
    maps.forget();
    manualSteps = 0;
    accumulator = 0;
    cachedVisionBytes = null;
    shownDecks = '';
    interpolator.reset();
    bodyAim.reset();
    profiler.reset();
    terrainLosDirty = false;
    terrainFowDirty = false;
    minimapCraterDirty = false;
    lastMinimapBakeMs = performance.now();
    applyFrameUpdates(world);
    lastLosTick = world.tick;
    lastVisionTick = world.tick;
    particles.clear();
    wrecks.clear();
    renderer.setWrecks([]);
    collapses.clear();
    solids.clear();
    renderer.setDebris([]);
    renderer.resetProps();
    scars?.clear();
    renderer.text.clear();
    if (rebuilt) syncTerrainFull(reframeOnWorld || boundsOf !== gridKey());
    else syncTerrainChanges();
    if (ready) call('onWorld', world);
  };

  sim.onError = (message) => {
    fail('Simulation Stopped', 'The battle simulation crashed. Reload to restart it.', message);
  };

  // Initial sync
  turnBodies(sim.latestFrame);
  syncTerrainFull(true);
  const initialSnap = sim.hudSnapshot;
  if (initialSnap) {
    lastHud = initialSnap;
    currentFaction = initialSnap.player_faction;
  }
  if (initialSnap?.rts?.fog_of_war) {
    fowEnabled = true;
    renderer.setFogOfWarEnabled(true);
    fowDirty = true;
  }

  if (options.map !== undefined) {
    try {
      await maps.loadMap(options.map);
    } catch (err) {
      sim.destroy();
      renderer.destroy();
      throw new GameStartError('sim', err);
    }
  }

  if (options.lockstep) {
    const { url, room = 'default' } = options.lockstep;
    match = new LockstepMatch(
      sim,
      guard,
      {
        stepTurn: () => {
          hudDirty = true;
          requestFrame(performance.now(), LOCKSTEP_TURN_TICKS, 0, false);
        },
        onToast: (message, durationMs) => toast(message, durationMs),
        onStateChange: () => stateChanged(),
        onStopped: (title, message) => fail(title, message),
        onJoined: (player) => {
          currentFaction = player;
          hudDirty = true;
        },
        onResynced: () => {
          clearArmed();
          stateChanged();
        },
      },
      SIM_DT * LOCKSTEP_TURN_TICKS,
      (handlers) => new LockstepClient(url, room, 1, handlers),
    );
  }

  const setPaused = (value: boolean): void => {
    if (value === paused || !guard.allow('PAUSE')) return;
    paused = value;
    if (paused) hashDirty = true;
    stateChanged();
  };

  const setSpeed = (value: number): void => {
    if (!(value > 0) || !Number.isFinite(value)) return;
    speed = value;
    stateChanged();
  };

  /** Pauses and runs one tick. */
  const step = (): void => {
    audio.unlock(sim);
    if (!guard.allow('SINGLE STEP')) return;
    paused = true;
    manualSteps++;
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
    stateChanged();
  };

  /**
   * Starts the battle again, on the same seed and with the same fog unless told otherwise. With
   * `reframe` the camera returns to the pose a new map starts in.
   */
  const reset = async (
    seed?: bigint,
    { faction, fogOfWar = fowEnabled, reframe = false }: { faction?: number; fogOfWar?: boolean; reframe?: boolean } = {},
  ): Promise<void> => {
    audio.unlock(sim);
    if (!guard.allow('RESET')) return;
    manualSteps = 0;
    accumulator = 0;
    clearArmed();
    reframeOnWorld = reframe;
    try {
      maps.clear();
      await sim.reset(seed, faction, fogOfWar);
    } finally {
      reframeOnWorld = false;
    }
    stateChanged();
  };

  const setGridMode = (mode: GridMode): void => {
    gridMode = mode;
    renderer.setGridMode(gridMode);
    stateChanged();
  };

  const setLos = (enabled: boolean): void => {
    losEnabled = enabled;
    renderer.setLosOverlayEnabled(losEnabled);
    losDirty = true;
    stateChanged();
  };

  const setOrderLines = (enabled: boolean): void => {
    ordersEnabled = enabled;
    renderer.setOrderOverlayEnabled(ordersEnabled);
    stateChanged();
  };

  const toggleFogOfWar = (): void => {
    if (!guard.allow('THE FOG TOGGLE')) return;
    fowEnabled = !fowEnabled;
    void sim.setFogOfWar(fowEnabled);
    renderer.setFogOfWarEnabled(fowEnabled);
    if (!fowEnabled) {
      cachedVisionBytes = null;
    }
    fowDirty = true;
    hudDirty = true;
    stateChanged();
    toast(fowEnabled ? 'Fog of war on' : 'Fog of war off');
  };

  const toggleAudio = (): void => {
    audio.unlock(sim);
    audio.toggleMute();
    stateChanged();
  };

  const setFaction = (faction: number): void => {
    currentFaction = faction;
    void sim.setPlayerFaction(faction);
    clearArmed();
    losDirty = true;
    fowDirty = true;
    hudDirty = true;
  };

  const loadSnapshot = async (bytes: Uint8Array, message = 'Snapshot restored'): Promise<boolean> => {
    if (!guard.allow('Loading a snapshot')) return false;
    if (!(await sim.loadSnapshot(bytes))) {
      toast('Invalid or incompatible snapshot');
      return false;
    }
    clearArmed();
    stateChanged();
    toast(message);
    return true;
  };

  const spawnStressWave = (countPerSide: number): void => {
    audio.unlock(sim);
    if (!guard.allow('Stress test')) return;
    void sim.spawnStressWave(countPerSide).then((count) => {
      toast(count > 0 ? `Spawned +${count} units` : 'No units could be placed');
      hashDirty = true;
      hudDirty = true;
    });
  };

  // Interactive RTS pointer controls: click and box select, right-click orders, drag facing.
  let lmbDown = false;
  let lmbStartX = 0;
  let lmbStartY = 0;
  let boxDragging = false;
  let lastClickMs = 0;

  let rmbDown = false;
  let rmbStartWorld: GroundPoint | null = null;
  let rmbCurrWorld: GroundPoint | null = null;
  let hoverWorld: GroundPoint | null = null;
  let hoverCheckTimer = 0;

  /** Right-click in lockstep: what is under the cursor decides which command goes to the peers. */
  const orderContextLockstep = async (
    origin: GroundPoint,
    dir: GroundPoint,
    to: GroundPoint,
    attack: boolean,
  ): Promise<void> => {
    const hovered = sim.hoverUnit(origin, dir);
    const ids = sim.selectedIds();
    const target = await hovered;
    if (match?.state !== 'running') return;
    await queueLockstepCommand(
      target !== 0n
        ? { kind: 'FocusTarget', target: target.toString() }
        : moveOrder(to, attack),
      ids,
    );
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });

  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock(sim);
    if (e.button === 1 || (e.button === 0 && e.altKey)) return; // handled by camera
    const ground = groundAt(e.clientX, e.clientY);
    if (call('onPointerDown', e, ground)) return;

    if (e.button === 0) {
      if (armed.buildDefId !== null) {
        if (ground) {
          const name = structureName(armed.buildDefId);
          dispatch({ kind: 'PlaceStructure', structureKind: armed.buildDefId, x: ground[0], z: ground[2] });
          toast(`${name} placed`);
        }
        clearArmed();
        return;
      }

      if (armed.ability) {
        if (ground) {
          const { asset, slot, label } = armed.ability;
          dispatch({ kind: 'CallSupport', asset, slot, x: ground[0], z: ground[2] });
          toast(`Dispatched ${label}`);
        }
        clearArmed();
        return;
      }

      if (armed.attackMove) {
        if (ground) dispatch(moveOrder(ground, true));
        clearArmed();
        return;
      }

      lmbDown = true;
      lmbStartX = e.clientX;
      lmbStartY = e.clientY;
      boxDragging = false;
      canvas.setPointerCapture(e.pointerId);
    } else if (e.button === 2) {
      if (armed.ability || armed.attackMove || armed.buildDefId !== null) {
        clearArmed();
        return;
      }
      rmbDown = true;
      rmbStartWorld = ground;
      rmbCurrWorld = ground;
      canvas.setPointerCapture(e.pointerId);
    }
  }, { signal });

  canvas.addEventListener('pointermove', (e) => {
    const [nx, ny] = camera.clientToNdc(e.clientX, e.clientY);
    camera.updatePointerNdc(nx, ny);

    if (camera.isDragging()) return;

    if (lmbDown) {
      const dx = e.clientX - lmbStartX;
      const dy = e.clientY - lmbStartY;
      if (!boxDragging && Math.hypot(dx, dy) > 6) {
        boxDragging = true;
        showMarquee(true);
      }
      if (boxDragging) {
        marqueeEl.style.left = `${Math.min(lmbStartX, e.clientX)}px`;
        marqueeEl.style.top = `${Math.min(lmbStartY, e.clientY)}px`;
        marqueeEl.style.width = `${Math.abs(dx)}px`;
        marqueeEl.style.height = `${Math.abs(dy)}px`;
      }
      return;
    }

    const ray = camera.screenToRay(e.clientX, e.clientY);
    hoverWorld = camera.raycastGround(ray.origin, ray.dir);
    if (call('onPointerMove', e, hoverWorld)) return;

    if (rmbDown) {
      rmbCurrWorld = hoverWorld;
      return;
    }

    const now = performance.now();
    if (now - hoverCheckTimer > 45) {
      hoverCheckTimer = now;
      void sim.hoverUnit(ray.origin, ray.dir);
    }
  }, { signal });

  canvas.addEventListener('pointerup', (e) => {
    if (call('onPointerUp', e)) {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      return;
    }
    if (e.button === 0 && lmbDown) {
      lmbDown = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

      if (boxDragging) {
        boxDragging = false;
        showMarquee(false);
        const [x0, y0] = camera.clientToNdc(lmbStartX, lmbStartY);
        const [x1, y1] = camera.clientToNdc(e.clientX, e.clientY);
        void sim.selectBox(camera.viewProj, x0, y0, x1, y1, e.shiftKey);
      } else {
        const now = performance.now();
        const isDouble = now - lastClickMs < 320;
        lastClickMs = now;
        const ray = camera.screenToRay(e.clientX, e.clientY);
        void sim.pickUnit(ray.origin, ray.dir, e.shiftKey, isDouble);
      }
      notifySelection();
      losDirty = true;
      hudDirty = true;
    } else if (e.button === 2 && rmbDown) {
      rmbDown = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

      const start = rmbStartWorld;
      const end = rmbCurrWorld;
      rmbStartWorld = null;
      rmbCurrWorld = null;

      if (start && end) {
        const dx = end[0] - start[0];
        const dz = end[2] - start[2];
        if (Math.hypot(dx, dz) >= 3.0) {
          // Right-click drag: Move + Drag-Facing orientation!
          dispatch({ ...moveOrder(start, e.shiftKey), yaw: Math.atan2(dx, dz) });
        } else {
          // Right-click tap: FocusTarget if enemy clicked, else Move.
          const ray = camera.screenToRay(e.clientX, e.clientY);
          if (match) {
            void orderContextLockstep(ray.origin, ray.dir, start, e.shiftKey);
          } else {
            const level = bridgeLevelAt(sim.layers.decks, start);
            void sim.orderContext(ray.origin, ray.dir, start[0], start[2], e.shiftKey, level);
          }
        }
        hudDirty = true;
      }
    }
  }, { signal });

  // A pointer the browser or a controller takes away lets go without selecting or ordering.
  canvas.addEventListener('pointercancel', () => {
    lmbDown = boxDragging = rmbDown = false;
    rmbStartWorld = rmbCurrWorld = null;
    showMarquee(false);
  }, { signal });

  // Controllers and touch select and order through the pointer handlers above.
  const controls = attachControls(
    canvas,
    camera,
    inputMap,
    {
      armed: () => call('pointerArmed') || armed.buildDefId !== null || armed.ability !== null || armed.attackMove,
      blocked: () => call('pointerBlocked'),
      lockstep: () => match !== null,
      sim,
    },
    signal,
  );

  // Configurable keyboard shortcuts via InputActionMap.
  let lastGroupKey = -1;
  let lastGroupTime = 0;

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    audio.unlock(sim);
    if (call('onKeyDown', e)) return;

    const noMods = !e.metaKey && !e.ctrlKey && !e.altKey;
    const pressed = (action: InputAction): boolean => {
      if (!noMods || !inputMap.matches(action, e)) return false;
      e.preventDefault();
      return true;
    };

    if (e.code === 'Escape') return clearArmed();
    if (pressed('pause')) return setPaused(!paused);
    if (pressed('step')) return step();
    if (pressed('resetSim')) {
      if (e.shiftKey) void reset();
      else camera.reset();
      return;
    }
    if (e.shiftKey && noMods && e.code === 'KeyG') {
      e.preventDefault();
      return setGridMode(((gridMode + 1) % 3) as GridMode);
    }
    if (pressed('toggleFog')) return toggleFogOfWar();
    if (pressed('toggleLos')) return setLos(!losEnabled);
    if (pressed('toggleOrders')) return setOrderLines(!ordersEnabled);
    if (pressed('toggleMute')) return toggleAudio();
    if (pressed('focus')) return void focusOnSelection();
    if (pressed('stop')) return dispatch({ kind: 'Stop' });
    if (pressed('attackMove')) return toggleAttackMove('ATTACK-MOVE ARMED — CLICK MAP TO ADVANCE');

    // Alt + ability1..4 (or non-digit bound ability keys) arm orbital support slots
    for (let i = 0; i < ABILITY_ACTIONS.length; i++) {
      if (inputMap.matches(ABILITY_ACTIONS[i]!, e) && (e.altKey || !e.code.startsWith('Digit'))) {
        e.preventDefault();
        const ability = lastHud?.abilities[i];
        if (ability) armAbility(ability);
        return;
      }
    }

    // Control Groups 0-9 (Ctrl+Digit assigns, Digit recalls, double-tap focuses)
    if (e.code.startsWith('Digit')) {
      const digit = Number(e.code.slice(5));
      if (Number.isInteger(digit) && digit >= 0 && digit <= 9) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          void sim.controlGroup(digit, true, false).then((n) => {
            toast(`Control group ${digit} assigned (${n})`);
          });
          hudDirty = true;
        } else if (!e.altKey) {
          e.preventDefault();
          const now = performance.now();
          const doubleTap = lastGroupKey === digit && now - lastGroupTime < 350;
          void sim.controlGroup(digit, false, e.shiftKey).then((n) => {
            notifySelection();
            if (n > 0 && doubleTap) return focusOnSelection();
          });
          lastGroupKey = digit;
          lastGroupTime = now;
          losDirty = true;
          hudDirty = true;
        }
      }
    }
  }, { signal });

  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => renderer.resize());
  resizeObserver?.observe(canvas);

  let lastFrameMs = performance.now();
  let fpsFrames = 0;
  let fpsWindowStart = lastFrameMs;
  let hudRequestMs = 0;
  let hudTimerMs = 0;
  let frameHandle = 0;
  /** Draws the exact tick without the cosmetic history of earlier frames, as a benchmark must. */
  let exactView = false;
  /** Time the GPU even when the render scale does not need it. */
  let measureGpu = false;

  /** Asks the sim for the next packet, with whatever overlays are due. No-op while one is in flight. */
  const requestFrame = (nowMs: number, steps: number, dtSec: number, useFastStep = true): boolean => {
    const tick = sim.tick + steps;
    const wantLos = losEnabled && (losDirty || (steps > 0 && terrainLosDirty) || tick - lastLosTick >= LOS_REFRESH_INTERVAL_TICKS);
    const wantVision = fowEnabled && (fowDirty || (steps > 0 && terrainFowDirty) || tick - lastVisionTick >= VISION_REFRESH_INTERVAL_TICKS);
    const wantHud = hudStale || nowMs - hudRequestMs >= HUD_REFRESH_INTERVAL_MS;
    const wantHash = hashDirty || tick - lastHashTick >= HASH_REFRESH_INTERVAL_TICKS;
    if (sim.inFlight) return false;

    // Clear before asking: on the main thread the packet, and what it dirties, arrives right away.
    if (wantLos) {
      losDirty = false;
      terrainLosDirty = false;
      lastLosTick = tick;
    }
    if (wantVision) {
      fowDirty = false;
      terrainFowDirty = false;
      lastVisionTick = tick;
    }
    if (wantHud) {
      hudStale = false;
      hudRequestMs = nowMs;
    }
    if (wantHash) hashDirty = false;
    return sim.requestTick({
      steps,
      dtSec,
      useFastStep,
      wantOrders: ordersEnabled,
      wantLos,
      wantVision,
      wantHud,
      wantHash,
    });
  };

  /** Advances battle time by `dt` seconds and keeps one request in flight when there is work. */
  const pumpSim = (nowMs: number, dt: number): void => {
    if (match) {
      match.pump(dt);
    } else if (paused) {
      accumulator = 0;
      if (manualSteps > 0) {
        if (requestFrame(nowMs, manualSteps, 0, false)) manualSteps = 0;
      } else {
        requestFrame(nowMs, 0, dt);
      }
      return;
    } else {
      manualSteps = 0;
      // Never owe more than one packet's worth of ticks, however slow the sim is.
      accumulator = Math.min(accumulator + dt * speed, MAX_SUBSTEPS_PER_FRAME * SIM_DT);
      const steps = planSteps(accumulator, SIM_DT, MAX_SUBSTEPS_PER_FRAME, smoothSimMs);
      if (steps > 0) {
        if (requestFrame(nowMs, steps, 0)) accumulator -= steps * SIM_DT;
        return;
      }
    }

    // Between ticks, refresh only when something the player did should show up.
    if (sim.frameStale || hudStale || (losEnabled && losDirty) || (fowEnabled && fowDirty)) {
      requestFrame(nowMs, 0, 0);
    }
  };

  /** Seconds since the last frame or hidden-page pump, capped. */
  const advanceClock = (nowMs: number): number => {
    const dt = Math.min(Math.max(0, nowMs - lastFrameMs) / 1000, 0.1);
    lastFrameMs = nowMs;
    return dt;
  };

  // A hidden page draws no frames, but the peers still wait for its turns.
  const stopHiddenPump = match
    ? pumpWhileHidden(document, () => {
        const nowMs = performance.now();
        pumpSim(nowMs, advanceClock(nowMs));
      })
    : null;

  const countFrame = (nowMs: number): void => {
    fpsFrames++;
    const elapsed = nowMs - fpsWindowStart;
    if (elapsed >= 250) {
      lastFps = Math.round((fpsFrames * 1000) / elapsed);
      fpsFrames = 0;
      fpsWindowStart = nowMs;
      call('onFps', lastFps);
    }
  };

  /** Advances and draws one frame. */
  const drawFrame = (nowMs: number): void => {
    const frameDeltaMs = nowMs - lastFrameMs;
    const dt = advanceClock(nowMs);

    if (call('replaceFrame', dt, nowMs)) {
      // A match goes on whichever view is open.
      if (match) pumpSim(nowMs, dt);
      countFrame(nowMs);
      return;
    }

    if (hudDirty) hudStale = true;
    if (minimapCraterDirty && nowMs - lastMinimapBakeMs >= MINIMAP_CRATER_BAKE_INTERVAL_MS) {
      call('onMapChanged');
      minimapCraterDirty = false;
      lastMinimapBakeMs = nowMs;
    }
    pumpSim(nowMs, dt);

    const { aspect } = renderer.resize();
    camera.update(dt, aspect);
    renderer.setCameraForCulling(camera.viewProj, camera.eye);

    const renderStartMs = performance.now();

    // Upload units, VFX, and tactical overlay lines.
    const { units, unitCount, vfx, vfxCount, orderLines, orderLineCount } = sim.latestFrame;
    if (exactView) {
      wrecks.clear();
      renderer.setWrecks([]);
      collapses.clear();
      solids.clear();
      renderer.setDebris([]);
      renderer.resetProps();
      scars?.clear();
    } else {
      ragdolls.setViewpoint(camera.eye);
      wrecks.ingestUnits(sim.tick, units, unitCount, RENDER_UNIT_STRIDE_FLOATS);
      wrecks.throwBy(particles.blasts);
      renderer.setWrecks(wrecks.step(paused ? 0 : dt, particles, sampleHeight, solids));
      collapses.throwBy(particles.blasts);
      renderer.setDebris(collapses.step(paused ? 0 : dt, vfx, vfxCount, sampleHeight, particles, solids, sim.layers.water));
    }
    renderer.setRagdolls(ragdolls);
    if (!interpEnabled || paused || exactView) {
      // Show the exact tick, and start afresh later so the wait does not count as a slow tick.
      interpolator.reset();
    } else {
      // Lockstep turns ignore the speed setting.
      interpolator.ingest(units, unitCount, RENDER_UNIT_STRIDE_FLOATS, sim.tick, nowMs, (SIM_DT * 1000) / (match ? 1 : speed));
    }
    const unitAlpha = interpolator.alpha(nowMs, paused);
    const unitInterp = interpolator.packView(unitAlpha);
    const dragOverlay: DragOverlayState = {};
    if (rmbDown && rmbStartWorld && rmbCurrWorld) {
      dragOverlay.facingStart = rmbStartWorld;
      dragOverlay.facingEnd = rmbCurrWorld;
      dragOverlay.facingAttack = false;
    }
    if (armed.buildDefId !== null && hoverWorld) {
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = 4.5;
      dragOverlay.targetColor = [0.32, 0.92, 0.62];
    } else if (armed.ability && hoverWorld) {
      const strike = armed.ability.payload_kind === 'strike';
      dragOverlay.targetReticle = hoverWorld;
      dragOverlay.targetRadius = strike ? 9.5 : 5.5;
      dragOverlay.targetColor = strike ? [1.0, 0.56, 0.22] : [0.38, 0.92, 1.0];
    }
    renderer.shapes.clear();
    markTunnelUnits(renderer.shapes, sim.layers.decks, units, unitCount, RENDER_UNIT_STRIDE_FLOATS, camera);
    call('onDraw', { shapes: renderer.shapes, overlay: dragOverlay, dt, nowMs, unitInterp });
    const packStartMs = performance.now();
    renderer.setUnitTime(sim.tick / SIM_HZ);
    renderer.uploadUnitsAndOverlays(
      units,
      unitCount,
      orderLines,
      ordersEnabled ? orderLineCount : 0,
      dragOverlay,
      undefined,
      unitInterp,
      unitPacketSeq,
    );
    const packElapsedMs = performance.now() - packStartMs;

    // Heavy explosions & orbital sky beams shake the camera, and drive dynamic audio tension.
    // No shake in the exact view: every machine must draw the same one.
    if (cameraShake && !exactView) camera.addBlast(blastShake(vfx, vfxCount, camera.eye), dt);

    const targetIntensity = Math.min(1, vfxCount / 18 + cuesSinceFrame / 10);
    cuesSinceFrame = 0;
    combatIntensitySmooth = targetIntensity + (combatIntensitySmooth - targetIntensity) * COMBAT_INTENSITY_KEPT_PER_SEC ** dt;
    audio.setCombatIntensity(combatIntensitySmooth);

    call('onVfx', vfx, vfxCount, dt);
    particles.reactToSimVfx(vfx, vfxCount, dt, sampleHeight, camera.eye);
    if (!exactView) {
      // Vehicles move only when a tick lands, so that is when they are looked at
      const driven = crushedSeq !== unitPacketSeq ? units : undefined;
      crushedSeq = unitPacketSeq;
      renderer.stepProps(paused ? 0 : dt, particles.blasts, sampleHeight, driven, unitCount, particles);
      scars?.note(particles.blasts, sampleHeight);
      scars?.step();
    }
    const mergedVfx = particles.mergeWithSimVfx(vfx, vfxCount, unitAlpha);
    renderer.uploadVfx(mergedVfx.data, mergedVfx.count);
    renderer.uploadParticles(particles.takeGpuFrame());

    const { targetX, targetY, targetZ } = camera.getPose();
    renderer.render(camera.viewProj, camera.invViewProj, camera.eye, nowMs * 0.001, [targetX, targetY, targetZ]);

    const renderElapsedMs = performance.now() - renderStartMs;
    smoothRenderMs = smoothRenderMs * 0.85 + renderElapsedMs * 0.15;

    // Prefer the GPU's hardware timestamp timer when available: `onSubmittedWorkDone` also includes
    // browser compositor / screenshot stalls that lower resolution cannot fix and that skew HUD/bench.
    renderScale.frame(nowMs);
    const measuredGpuMs = renderer.getGpuFrameMs();
    if (measuredGpuMs !== null) {
      lastGpuMs = measuredGpuMs;
      smoothGpuMs = smoothGpuMs === 0 ? measuredGpuMs : smoothGpuMs * 0.8 + measuredGpuMs * 0.2;
      renderer.setRenderScale(renderScale.update(measuredGpuMs, nowMs), renderScale.getMsaa());
    } else if ((measureGpu || exactView || renderScale.getMode() === 'auto') && !gpuTimingInFlight) {
      gpuTimingInFlight = true;
      const gpuStartMs = performance.now();
      void renderer
        .getDevice()
        .queue.onSubmittedWorkDone()
        .then(() => {
          const gpuElapsedMs = performance.now() - gpuStartMs;
          lastGpuMs = gpuElapsedMs;
          smoothGpuMs = smoothGpuMs === 0 ? gpuElapsedMs : smoothGpuMs * 0.8 + gpuElapsedMs * 0.2;
          gpuTimingInFlight = false;
          if (renderer.getGpuFrameMs() === null) {
            renderer.setRenderScale(renderScale.update(gpuElapsedMs, performance.now()), renderScale.getMsaa());
          }
        })
        .catch(() => {
          gpuTimingInFlight = false;
        });
    }

    profiler.recordRenderFrame({
      nowMs,
      tick: sim.tick,
      packMs: packElapsedMs,
      renderMs: renderElapsedMs,
      gpuMs: measuredGpuMs ?? (smoothGpuMs > 0 ? smoothGpuMs : renderElapsedMs),
      units: unitCount,
    });

    call('onFrame', {
      nowMs,
      dt,
      frameDeltaMs,
      renderMs: renderElapsedMs,
      gpuMs: lastGpuMs,
      simMs: newSimMs,
      unitCount,
    });
    newSimMs = null;

    // Redraw the HUD immediately on user input, and whenever a fresh snapshot (~15 Hz) arrived.
    if (hudDirty || hudFresh || nowMs - hudTimerMs >= HUD_REFRESH_INTERVAL_MS) {
      hudDirty = false;
      hudFresh = false;
      hudTimerMs = nowMs;
      call('onHud', lastHud);
    }

    countFrame(nowMs);
  };

  const tickLoop = (nowMs: number): void => {
    if (deviceLost || destroyed) return;
    controls.gamepad.poll(nowMs);
    if (renderScale.due(nowMs)) drawFrame(nowMs);
    frameHandle = requestAnimationFrame(tickLoop);
  };

  const game = {
    canvas,
    renderer,
    /** Names over units, damage numbers and labels on the map: `text.label` and `text.popup`. */
    text: renderer.text,
    /** Paints ground layers on the terrain, for looks only (`ground_paint.ts`). */
    ground: renderer.groundPaint,
    /** Loading, updating and saving maps (`MapHost` of `map_editor/map_host.ts`). */
    mapAssets: maps.mapAssets,
    loadMap: maps.loadMap,
    updateMap: maps.updateMap,
    setMapHeights: maps.setMapHeights,
    saveMap: maps.saveMap,
    sim,
    camera,
    inputMap,
    /**
     * Selects units as a click would, so the HUD and `onSelectionChanged` follow. Only the
     * player's own units are taken. Resolves to how many are then selected.
     */
    select: async (ids: readonly bigint[], options: { additive?: boolean } = {}): Promise<number> => {
      const count = await sim.selectUnits([...ids], options.additive ?? false);
      notifySelection();
      losDirty = true;
      hudDirty = true;
      return count;
    },
    /** The controller and touch support; `controls.gamepad.rumble` shakes the pad. */
    controls,
    audio,
    particles,
    wrecks,
    collapses,
    solids,
    assets,
    interpolator,
    profiler,
    renderScale,
    guard,
    /** The lockstep match, or `null` offline. */
    match,
    seed: options.seed ?? DEFAULT_SEED,

    /**
     * Adds hooks beside those of `createGame`; returns a function that removes them. With `first` they
     * run before the others, so that a menu or a tool can claim keys the game uses too.
     */
    on(hooks: GameHooks, { first = false }: { first?: boolean } = {}): () => void {
      if (first) listeners.unshift(hooks);
      else listeners.push(hooks);
      return () => {
        const at = listeners.indexOf(hooks);
        if (at >= 0) listeners.splice(at, 1);
      };
    },

    get paused(): boolean {
      return paused;
    },
    get speed(): number {
      return speed;
    },
    /** Battle seconds per second now: lockstep turns ignore the speed setting. */
    get effectiveSpeed(): number {
      return match ? 1 : speed;
    },
    get faction(): number {
      return currentFaction;
    },
    get gridMode(): GridMode {
      return gridMode;
    },
    get losEnabled(): boolean {
      return losEnabled;
    },
    get ordersEnabled(): boolean {
      return ordersEnabled;
    },
    get fogEnabled(): boolean {
      return fowEnabled;
    },
    /** The order or targeting mode waiting for a click. */
    get armed(): Readonly<ArmedModes> {
      return armed;
    },
    /** The latest HUD snapshot of the simulation. */
    get hud(): HudSnapshot | null {
      return lastHud;
    },
    /** What the player's side can see, cell by cell, while the Fog of War is on. */
    get visionBytes(): Uint8Array | null {
      return fowEnabled ? cachedVisionBytes : null;
    },
    /** The tick `sim.stateHash` was taken at. */
    get hashTick(): number {
      return lastHashTick;
    },
    /** The ground point under the pointer. */
    get hoverWorld(): GroundPoint | null {
      return hoverWorld;
    },
    get stats(): { fps: number; simMs: number; renderMs: number; gpuMs: number } {
      return { fps: lastFps, simMs: smoothSimMs, renderMs: smoothRenderMs, gpuMs: smoothGpuMs };
    },
    get exactView(): boolean {
      return exactView;
    },
    set exactView(value: boolean) {
      exactView = value;
    },
    set measureGpu(value: boolean) {
      measureGpu = value;
    },

    sampleHeight,
    sampleSurface,
    groundAt,
    moveOrder,
    worldToClient,
    focusOnSelection,
    dispatch,
    toast,
    clearArmed,
    armAbility,
    armBuild,
    toggleAttackMove,
    setPaused,
    setSpeed,
    cycleSpeed(): void {
      setSpeed(SPEED_OPTIONS[(SPEED_OPTIONS.indexOf(speed as 1) + 1) % SPEED_OPTIONS.length]!);
    },
    step,
    reset,
    setFaction,
    setGridMode,
    cycleGridMode(): void {
      setGridMode(((gridMode + 1) % 3) as GridMode);
    },
    setLos,
    setOrderLines,
    toggleFogOfWar,
    toggleAudio,
    setTheme,
    setGraphicsQuality(quality: GraphicsQuality): void {
      applyGraphicsQuality(quality);
      saveGraphicsQuality(quality);
    },
    setRenderScaleMode(mode: RenderScaleMode): void {
      applyRenderScaleMode(mode);
      saveRenderScaleMode(mode);
    },
    loadSnapshot,
    spawnStressWave,
    loadCustomMeshes,

    /** Asks for fresh data after the caller changed the battle or the view. */
    invalidate({ hud = false, hash = false, los = false, fog = false } = {}): void {
      if (hud) hudDirty = true;
      if (hash) hashDirty = true;
      if (los) losDirty = true;
      if (fog) fowDirty = true;
    },

    captureView(): GameView {
      return { paused, speed, gridMode, los: losEnabled, orders: ordersEnabled, fog: fowEnabled, faction: currentFaction };
    },
    applyView(view: GameView): void {
      paused = view.paused;
      speed = view.speed;
      gridMode = view.gridMode;
      losEnabled = view.los;
      ordersEnabled = view.orders;
      fowEnabled = view.fog;
      currentFaction = view.faction;
      renderer.setGridMode(gridMode);
      renderer.setLosOverlayEnabled(losEnabled);
      renderer.setOrderOverlayEnabled(ordersEnabled);
      renderer.setFogOfWarEnabled(fowEnabled);
      if (!fowEnabled) cachedVisionBytes = null;
      smoothSimMs = 0; // the last battle's tick cost says nothing about the next one's
      losDirty = true;
      fowDirty = true;
      hudDirty = true;
      stateChanged();
    },

    /** A JSON telemetry trace: stage timings and recent lag spikes. */
    exportTrace(): string {
      const targetSimHz = paused ? 0 : SIM_HZ * (match ? 1 : speed);
      return profiler.exportTrace(performance.now(), targetSimHz, {
        simThread: sim.mode,
        simThreads: sim.simThreads,
        gfxQuality: renderer.getGraphicsQuality(),
        renderScale: { mode: renderScale.getMode(), ...renderer.getRenderResolution() },
        interpEnabled,
        fps: lastFps,
      });
    },

    /** Stops the loop and lets go of the GPU, the simulation, audio, input and the relay. */
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(frameHandle);
      ac.abort();
      resizeObserver?.disconnect();
      stopHiddenPump?.();
      match?.client.destroy();
      camera.destroy();
      audio.destroy();
      sim.destroy();
      renderer.destroy();
      if (!options.marquee) marqueeEl.remove();
    },
  };

  void loadCustomMeshes().catch((err) => console.warn(`[Bloodfront] Custom meshes not loaded: ${errorText(err)}`));
  ready = true;
  call('onReady', game);
  stateChanged();
  call('onMapChanged');
  frameHandle = requestAnimationFrame(tickLoop);
  return game;
}
