<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# The game and its HUD

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`ArmedModes`](#armedmodes) · [`DEFAULT_SEED`](#default_seed) · [`DrawInfo`](#drawinfo) · [`FrameInfo`](#frameinfo) · [`Game`](#game) · [`GameHooks`](#gamehooks) · [`GameMeshes`](#gamemeshes) · [`GameOptions`](#gameoptions) · [`GameStartError`](#gamestarterror) · [`GameView`](#gameview) · [`GroundPoint`](#groundpoint) · [`MinimapColors`](#minimapcolors) · [`SIM_HZ`](#sim_hz) · [`SPEED_OPTIONS`](#speed_options) · [`TacticalHud`](#tacticalhud) · [`TacticalHudOptions`](#tacticalhudoptions) · [`attachTacticalHud`](#attachtacticalhud) · [`createGame`](#creategame)

## ArmedModes

```ts
interface ArmedModes {
  attackMove: boolean;
  ability: AbilitySlotHud | null;
  buildDefId: number | null;
}
```

## DEFAULT_SEED

```ts
const DEFAULT_SEED = 0x51a7_c0de_2026n
```

The seed a battle starts with unless `GameOptions.seed` says otherwise (as `WasmSim.load`).

## DrawInfo

```ts
interface DrawInfo {
  /** Lines, rings, triangles and domes of this frame, empty when `onDraw` is called. */
  shapes: ShapeList;
  /** The engine's drag and targeting marks; change it to show others. */
  overlay: DragOverlayState;
  dt: number;
  nowMs: number;
  /** Where between the last two ticks this frame lies, for `interpolator.sampleUnit`. */
  unitInterp: UnitInterpView | null;
}
```

What `onDraw` may add to before a frame is drawn.

## FrameInfo

```ts
interface FrameInfo {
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
```

What one drawn frame did and cost.

## Game

```ts
interface Game {
  canvas: HTMLCanvasElement;
  renderer: WebGpuRenderer;
  /** Names over units, damage numbers and labels on the map: `text.label` and `text.popup`. */
  text: WorldText;
  /** Paints ground layers on the terrain, for looks only (`ground_paint.ts`). */
  ground: GroundPaint;
  /** Loading, updating and saving maps (`MapHost` of `map_editor/map_host.ts`). */
  mapAssets: readonly MapAsset[];
  loadMap(map: MapDocument | string): Promise<MapDocument>;
  updateMap(from: MapDocument, to: MapDocument): Promise<void>;
  setMapHeights(rect: HeightRect, values: Float32Array): Promise<void>;
  saveMap(name: string): Promise<MapDocument>;
  sim: SimClient;
  camera: TacticalCamera;
  inputMap: InputActionMap;
  /**
   * Selects units as a click would, so the HUD and `onSelectionChanged` follow. Only the
   * player's own units are taken. Resolves to how many are then selected.
   */
  select(ids: readonly bigint[], options?: { additive?: boolean; }): Promise<number>;
  /** The controller and touch support; `controls.gamepad.rumble` shakes the pad. */
  controls: { gamepad: GamepadControls; touch: TouchControls; };
  audio: WebAudioRuntime;
  particles: VisualParticleSystem;
  wrecks: WreckManager;
  collapses: CollapseManager;
  solids: Solids;
  assets: AssetManager;
  interpolator: UnitInterpolator;
  profiler: RuntimeProfiler;
  renderScale: DynamicScaleController;
  guard: MatchGuard;
  /** The lockstep match, or `null` offline. */
  match: LockstepMatch | null;
  seed: bigint;
  /**
   * Adds hooks beside those of `createGame`; returns a function that removes them. With `first` they
   * run before the others, so that a menu or a tool can claim keys the game uses too.
   */
  on(hooks: GameHooks, { first }?: { first?: boolean; }): () => void;
  readonly paused: boolean;
  readonly speed: number;
  /** Battle seconds per second now: lockstep turns ignore the speed setting. */
  readonly effectiveSpeed: number;
  readonly faction: number;
  readonly gridMode: GridMode;
  readonly losEnabled: boolean;
  readonly ordersEnabled: boolean;
  readonly fogEnabled: boolean;
  /** The order or targeting mode waiting for a click. */
  readonly armed: Readonly<ArmedModes>;
  /** The latest HUD snapshot of the simulation. */
  readonly hud: HudSnapshot | null;
  /** What the player's side can see, cell by cell, while the Fog of War is on. */
  readonly visionBytes: Uint8Array<ArrayBufferLike> | null;
  /** The tick `sim.stateHash` was taken at. */
  readonly hashTick: number;
  /** The ground point under the pointer. */
  readonly hoverWorld: GroundPoint | null;
  readonly stats: { fps: number; simMs: number; renderMs: number; gpuMs: number; };
  exactView: boolean;
  measureGpu: boolean;
  sampleHeight(wx: number, wz: number): number;
  sampleSurface(wx: number, wz: number): number;
  groundAt(clientX: number, clientY: number): GroundPoint | null;
  moveOrder(to: GroundPoint, attack: boolean): NetCommand;
  worldToClient(x: number, y: number, z: number): [number, number] | null;
  focusOnSelection(): Promise<void>;
  dispatch(cmd: NetCommand): void;
  toast(message: string, durationMs?: number): void;
  clearArmed(): void;
  armAbility(slot: AbilitySlotHud): void;
  armBuild(defId: number): void;
  toggleAttackMove(banner?: string): void;
  setPaused(value: boolean): void;
  setSpeed(value: number): void;
  cycleSpeed(): void;
  step(): void;
  reset(seed?: bigint, { faction, fogOfWar, reframe }?: { faction?: number; fogOfWar?: boolean; reframe?: boolean; }): Promise<void>;
  setFaction(faction: number): void;
  setGridMode(mode: GridMode): void;
  cycleGridMode(): void;
  setLos(enabled: boolean): void;
  setOrderLines(enabled: boolean): void;
  toggleFogOfWar(): void;
  toggleAudio(): void;
  setTheme(theme: Parameters<WebGpuRenderer["setTheme"]>[0]): void;
  setGraphicsQuality(quality: GraphicsQuality): void;
  setRenderScaleMode(mode: RenderScaleMode): void;
  loadSnapshot(bytes: Uint8Array, message?: string): Promise<boolean>;
  spawnStressWave(countPerSide: number): void;
  loadCustomMeshes(): Promise<void>;
  /** Asks for fresh data after the caller changed the battle or the view. */
  invalidate({ hud, hash, los, fog }?: { hud?: boolean | undefined; hash?: boolean | undefined; los?: boolean | undefined; fog?: boolean | undefined; }): void;
  captureView(): GameView;
  applyView(view: GameView): void;
  /** A JSON telemetry trace: stage timings and recent lag spikes. */
  exportTrace(): string;
  /** Stops the loop and lets go of the GPU, the simulation, audio, input and the relay. */
  destroy(): void;
}
```

A running game, as `createGame` returns it.

## GameHooks

```ts
interface GameHooks {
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
```

How a game takes part. Every hook is optional. The `on...` hooks that return a boolean claim the
event when they return true, and the engine then does nothing more with it.

## GameMeshes

```ts
interface GameMeshes {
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
```

Meshes a game supplies itself instead of loading them from files.

## GameOptions

```ts
interface GameOptions {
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
```

What `createGame` takes. Only `canvas` is needed.

## GameStartError

```ts
class GameStartError extends Error {
  constructor(public readonly stage: 'gpu' | 'sim', cause: unknown);
}
```

`createGame` failed: `stage` says whether WebGPU or the simulation build is at fault.

## GameView

```ts
interface GameView {
  paused: boolean;
  speed: number;
  gridMode: GridMode;
  los: boolean;
  orders: boolean;
  fog: boolean;
  faction: number;
}
```

The view settings a player can change, to put back after something replaced them.

## GroundPoint

```ts
type GroundPoint = [number, number, number];
```

A point in the world: `[x, y, z]` with `y` up.

## MinimapColors

```ts
interface MinimapColors {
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
```

How the radar is coloured.

## SIM_HZ

```ts
const SIM_HZ = 30
```

Simulation ticks per second.

## SPEED_OPTIONS

```ts
const SPEED_OPTIONS = [0.5, 1.0, 2.0] as const
```

The game speeds `cycleSpeed` steps through.

## TacticalHud

```ts
class TacticalHud {
  /** Uses the page's HUD elements, and adds the engine's own where the page has none. */
  constructor(callbacks: HudCallbacks, minimap: MinimapColors = {});
  /** Marks the graphics preset in use. */
  setGraphicsQuality(quality: GraphicsQuality): void;
  /** Marks the render scale mode in use. */
  setRenderScaleMode(mode: RenderScaleMode): void;
  bindKeybindEditor(inputMap: InputActionMap): void;
  isKeybindModalOpen(): boolean;
  openKeybindModal(): void;
  closeKeybindModal(): void;
  toggleKeybindModal(): void;
  setActiveStance(stance: 0 | 1 | 2): void;
  setProfilerVisible(visible: boolean): void;
  bakeMinimapTerrain(
    heights: Float32Array,
    gridWidth: number,
    gridDepth: number,
    originX: number,
    originZ: number,
    worldWidth: number,
    worldDepth: number,
    obstacles: Float32Array,
    layers: MapLayers = NO_LAYERS,
  ): void;
  showToast(message: string, durationMs = 2600): void;
  setModeBanner(text: string | null): void;
  render(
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
  ): void;
  renderProfiler(prof: ProfilerSnapshot): void;
}
```

## TacticalHudOptions

```ts
interface TacticalHudOptions {
  minimap?: MinimapColors;
  /** Behind the profiler panel's benchmark button. */
  onRunBenchmark?: () => void;
  /** The profiler panel was opened or closed by its key. */
  onProfilerToggled?: (visible: boolean) => void;
}
```

## attachTacticalHud

```ts
function attachTacticalHud(game: Game, options: TacticalHudOptions = {})
```

Puts the engine's HUD on a game. It needs `bloodfront/style.css`.

## createGame

```ts
async function createGame(options: GameOptions): Promise<Game>
```

Starts a battle on a canvas. Throws `GameStartError` when WebGPU or the simulation build is missing.
