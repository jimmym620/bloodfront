<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Rendering and quality

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`DEFAULT_GRAPHICS_QUALITY`](#default_graphics_quality) · [`DomeOptions`](#domeoptions) · [`DragOverlayState`](#dragoverlaystate) · [`DynamicScaleController`](#dynamicscalecontroller) · [`FrameRenderStats`](#framerenderstats) · [`GRAPHICS_QUALITIES`](#graphics_qualities) · [`GRAPHICS_QUALITY_LABELS`](#graphics_quality_labels) · [`GRAPHICS_QUALITY_PROFILES`](#graphics_quality_profiles) · [`GraphicsQuality`](#graphicsquality) · [`GraphicsQualityProfile`](#graphicsqualityprofile) · [`GridMode`](#gridmode) · [`ObstacleBatch`](#obstaclebatch) · [`POSE_BANKS`](#pose_banks) · [`PROP_INSTANCE_FLOATS`](#prop_instance_floats) · [`PbrExtraLods`](#pbrextralods) · [`PropField`](#propfield) · [`PropKind`](#propkind) · [`PropSet`](#propset) · [`QualityOverrides`](#qualityoverrides) · [`RENDER_SCALE_MODES`](#render_scale_modes) · [`RenderScaleMode`](#renderscalemode) · [`STATIC_PROP_INSTANCE_FLOATS`](#static_prop_instance_floats) · [`ShapeColor`](#shapecolor) · [`ShapeList`](#shapelist) · [`ShapePoint`](#shapepoint) · [`StaticPropBatch`](#staticpropbatch) · [`StaticPropInstance`](#staticpropinstance) · [`StructureMeshBinding`](#structuremeshbinding) · [`TerrainStats`](#terrainstats) · [`TurretMode`](#turretmode) · [`UNIT_VERTEX_FLOATS`](#unit_vertex_floats) · [`UnitLodSet`](#unitlodset) · [`UnitMeshGeometry`](#unitmeshgeometry) · [`WebGpuRenderer`](#webgpurenderer) · [`alignLodToBase`](#alignlodtobase) · [`bakeMaterialTexels`](#bakematerialtexels) · [`buildBoulderMesh`](#buildbouldermesh) · [`buildFoliageTuftMesh`](#buildfoliagetuftmesh) · [`buildFortificationMesh`](#buildfortificationmesh) · [`buildLod2ImpostorMesh`](#buildlod2impostormesh) · [`buildUnitLodSet`](#buildunitlodset) · [`evaluatePoseBanks`](#evaluateposebanks) · [`formatRenderScale`](#formatrenderscale) · [`groundProps`](#groundprops) · [`loadGraphicsQuality`](#loadgraphicsquality) · [`loadRenderScaleMode`](#loadrenderscalemode) · [`matchSubmeshes`](#matchsubmeshes) · [`packStaticPropInstances`](#packstaticpropinstances) · [`partIdForName`](#partidforname) · [`partitionObstaclesByVariant`](#partitionobstaclesbyvariant) · [`resolveCanonicalClipIndices`](#resolvecanonicalclipindices) · [`resolveTurretMode`](#resolveturretmode) · [`resolveUnitClip`](#resolveunitclip) · [`sampleFieldHeight`](#samplefieldheight) · [`saveGraphicsQuality`](#savegraphicsquality) · [`saveRenderScaleMode`](#saverenderscalemode) · [`scaledSceneSize`](#scaledscenesize) · [`scatterEnvironmentProps`](#scatterenvironmentprops) · [`selectUnitAnimation`](#selectunitanimation) · [`structuresToStaticProps`](#structurestostaticprops) · [`writeProjectionTerms`](#writeprojectionterms)

## DEFAULT_GRAPHICS_QUALITY

```ts
const DEFAULT_GRAPHICS_QUALITY: GraphicsQuality
```

## DomeOptions

```ts
interface DomeOptions {
  /** Height of the top above the centre; the radius if left out. */
  height?: number;
  /** Sides around. */
  segments?: number;
  /** Bands from the ground to the top. */
  rings?: number;
  /** Alpha at the top, for a dome that fades upwards; `alpha` if left out. */
  topAlpha?: number;
}
```

## DragOverlayState

```ts
interface DragOverlayState {
  facingStart?: [number, number, number];
  facingEnd?: [number, number, number];
  facingAttack?: boolean;
  targetReticle?: [number, number, number];
  targetRadius?: number;
  targetColor?: [number, number, number];
}
```

## DynamicScaleController

```ts
class DynamicScaleController {
  constructor(mode: RenderScaleMode = DEFAULT_RENDER_SCALE_MODE);
  getMode(): RenderScaleMode;
  /** Render scale to draw with, 0.5 to 1. */
  getScale(): number;
  /** Whether to draw with MSAA, on presets that have it. */
  getMsaa(): boolean;
  /** Switches mode. `auto` starts over from full resolution with MSAA. */
  setMode(mode: RenderScaleMode): void;
  /**
   * Whether to draw at this refresh of the screen. Where a fast screen's own rate is out of reach, `auto` draws at
   * every second refresh: as fast as it goes, frames would take one, two or three refreshes in turns, which
   * looks worse than the lower rate. Ask it at every `requestAnimationFrame`, and skip the frame if it says no.
   */
  due(nowMs: number): boolean;
  /** Takes note of a frame that is drawn, at the time `nowMs` that `requestAnimationFrame` gives. Call it once for each. */
  frame(nowMs: number): void;
  /** Feeds the GPU time of a frame finished at `nowMs`, and returns the scale for the next one. */
  update(gpuMs: number, nowMs: number): number;
}
```

Chooses the render scale. In `auto` it moves one rung at a time, by how long the GPU works on a frame
against how often the screen wants one, and by how many frames come late. The GPU's time alone does not
tell: one with little to do runs slower to save power, and then takes as long for a small picture as
for a large one.

## FrameRenderStats

```ts
interface FrameRenderStats {
  /** Draws issued. Indirect unit draws count even if the GPU culled all of their instances. */
  drawCalls: number;
  /** Units inside and outside the camera's view. Counted on the GPU, so a few frames old. */
  visibleUnits: number;
  culledUnits: number;
  visibleChunks: number;
  /** VFX primitives the simulation emitted (tracers, flashes, beams, rings). */
  vfx: number;
  /** Live particles simulated by the GPU compute pass, out of `particleCapacity`. */
  particles: number;
  particleCapacity: number;
  decals: number;
}
```

## GRAPHICS_QUALITIES

```ts
const GRAPHICS_QUALITIES: readonly GraphicsQuality[]
```

## GRAPHICS_QUALITY_LABELS

```ts
const GRAPHICS_QUALITY_LABELS: Readonly<Record<GraphicsQuality, string>>
```

## GRAPHICS_QUALITY_PROFILES

```ts
const GRAPHICS_QUALITY_PROFILES: Readonly<Record<GraphicsQuality, Readonly<GraphicsQualityProfile>>>
```

## GraphicsQuality

```ts
type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';
```

## GraphicsQualityProfile

```ts
interface GraphicsQualityProfile {
  /** Side of one shadow cascade, in texels. The atlas holds two side by side. */
  shadowTileSize: number;
  bloomEnabled: boolean;
  /** Cap on device pixels per CSS pixel. */
  maxDpr: number;
  /** Units farther than this many metres draw LOD1, and past `lod1Dist` LOD2; further with few units (`lodStretch`). */
  lod0Dist: number;
  lod1Dist: number;
  maxParticles: number;
  /** Point lights and spotlights drawn at once, the game's and those of battle effects, up to 1024. */
  maxLights: number;
  /** Lights with `castShadow` that may cast shadows at once, up to 8; 0 for none. */
  lightShadows: number;
  /** The brightest explosions take the places of `lightShadows` that the game's lights leave free. */
  explosionShadows: boolean;
  /** Drops or flakes drawn at a rain or snow of 1. */
  maxPrecipitation: number;
  /** Hot air bends the view of what is behind it. */
  heatShimmer: boolean;
  /** Smooths outlines with 4x multisampling at full resolution. FXAA does it otherwise, which costs less. */
  msaa: boolean;
  /** Half-resolution ambient occlusion computed from the depth buffer. */
  ssaoEnabled: boolean;
  /** Cuts through the view around a pixel that it is worked out from, 1 to 4. More are smoother and truer. */
  aoSlices: number;
  /** Surfaces reflect a cube map of the sky, drawn again when it changes, in place of two colours of sky. */
  environmentMap: boolean;
  /** Short shadows under what is too small for the shadow maps, such as feet, straps and stones. Half resolution. */
  contactShadows: boolean;
  /** Looks along each pixel's way through the mist for shafts of sunlight, 0 for none. Only for a theme with `mist`. */
  shaftSteps: number;
  /** Rotates the shadow filter per pixel, which trades banding for fine grain. */
  softShadows: boolean;
  /** Water mirrors what is on screen (1), with more steps (2), and so do the puddles of wet ground (3). */
  reflections: ReflectionLevel;
  /** Painted ground shows three layers a pixel with normals, roughness and anti-tiling; two in colour only otherwise. */
  groundPaintDetail: boolean;
  /**
   * Fallen soldiers with a skeleton that move as ragdolls at once, and the distance from the camera in
   * metres within which one dying becomes one. The rest fall as one box. 0 turns ragdolls off.
   */
  ragdolls: number;
  ragdollDistance: number;
  /** Share of the environment rocks and foliage that is drawn, 0..1. */
  boulderDensity: number;
  foliageDensity: number;
}
```

## GridMode

```ts
type GridMode = 0 | 1 | 2;
```

## ObstacleBatch

```ts
interface ObstacleBatch {
  variant: number;
  firstInstance: number;
  count: number;
}
```

## POSE_BANKS

```ts
const POSE_BANKS = CANONICAL_CLIPS.length * ANIM_PHASES
```

## PROP_INSTANCE_FLOATS

```ts
const PROP_INSTANCE_FLOATS = 8
```

Floats per prop instance: `[x, y, z, yaw, sx, sy, sz, colorTint]`.

## PbrExtraLods

```ts
interface PbrExtraLods {
  lod1?: PbrMeshAsset;
  lod2?: PbrMeshAsset;
}
```

Coarser versions of a PBR asset, authored in the same model space as the asset itself.

## PropField

```ts
interface PropField {
  /** Row-major heights, `gridWidth * gridDepth` of them. */
  heights: Float32Array;
  gridWidth: number;
  gridDepth: number;
  cellSize: number;
  originX: number;
  originZ: number;
  /** Ground below this height is under water; `-Infinity` for a dry field. */
  waterLevel: number;
  /** Boxes as `WasmSim.readObstacles` returns them: `[cx, cy, cz, sx, sy, sz, 0, 0]`. */
  obstacles: Float32Array;
}
```

## PropKind

```ts
type PropKind = 'boulder' | 'foliage';
```

## PropSet

```ts
type PropSet = Record<PropKind, Float32Array>;
```

## QualityOverrides

```ts
type QualityOverrides = Partial<Record<GraphicsQuality, Partial<GraphicsQualityProfile>>>;
```

Parts of the presets a game replaces with its own values.

## RENDER_SCALE_MODES

```ts
const RENDER_SCALE_MODES: readonly RenderScaleMode[]
```

## RenderScaleMode

```ts
type RenderScaleMode = 'auto' | '100' | '75' | '50';
```

Resolution of the 3D scene relative to the screen's, in percent, or chosen from the GPU's load.

## STATIC_PROP_INSTANCE_FLOATS

```ts
const STATIC_PROP_INSTANCE_FLOATS = 20
```

FrameUniforms layout (std140):
4 mat4 (64) + 7 vec4 (28) + 5 vec4 of lights and weather (20) + 16 theme vec4 (64) = 176 floats = 704 bytes

## ShapeColor

```ts
type ShapeColor = readonly [number, number, number];
```

Red, green and blue, 0..1.

## ShapeList

```ts
class ShapeList {
  readonly lines: ShapeVertices;
  readonly triangles: ShapeVertices;
  /** Shapes wholly outside `visible` are dropped as they are added. */
  constructor(private readonly visible: ShapeVisibility = () => true);
  /** Drops every shape. Call once a frame, before adding that frame's. */
  clear(): void;
  line(a: ShapePoint, b: ShapePoint, color: ShapeColor, alpha = 1): void;
  /** A flat circle of line segments around `center`. */
  ring(center: ShapePoint, radius: number, color: ShapeColor, alpha = 1, segments = 32): void;
  /** A filled triangle, seen from both sides. */
  triangle(a: ShapePoint, b: ShapePoint, c: ShapePoint, color: ShapeColor, alpha = 1): void;
  /** A filled half ellipsoid standing on `center`, such as a shield. */
  dome(center: ShapePoint, radius: number, color: ShapeColor, alpha = 0.3, options: DomeOptions = {}): void;
}
```

Lines, rings and domes to draw for one frame, filled in `onDraw`.

## ShapePoint

```ts
type ShapePoint = readonly [number, number, number];
```

## StaticPropBatch

```ts
interface StaticPropBatch {
  meshId: number;
  firstInstance: number;
  count: number;
}
```

## StaticPropInstance

```ts
interface StaticPropInstance {
  meshId: number;
  x: number;
  y: number;
  z: number;
  yaw?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  primary?: [number, number, number];
  accent?: [number, number, number];
  hpFrac?: number;
  flags?: number;
  emissiveBoost?: number;
  /** Unit quaternion `[x, y, z, w]` that turns it about its origin, after `yaw`. */
  turn?: readonly [number, number, number, number];
  /**
   * For a static prop that draws one of the simulation's destructible obstacles: that obstacle's index,
   * in the order they were added. It goes when the obstacle falls, and `CollapseManager` breaks it
   * instead of the box. Several props may draw one obstacle.
   */
  obstacle?: number;
  /** Draws it only once its `obstacle` has fallen: the rubble left behind. It never breaks. */
  afterFall?: boolean;
  /**
   * Lets blasts and heavy vehicles knock it over, for looks only: a tree, a post. The renderer keeps how
   * it lies by this object, so pass the same ones to `setStaticProps` again to keep them down.
   */
  breakable?: Breakable;
}
```

One instanced 3D static prop, landmark, or base structure placed in the world (no unit slots).

## StructureMeshBinding

```ts
interface StructureMeshBinding {
  meshId: number;
  scale?: [number, number, number];
  yaw?: number;
  yOffset?: number;
}
```

## TerrainStats

```ts
interface TerrainStats {
  centerX: number;
  centerY: number;
  centerZ: number;
  spanX: number;
  spanZ: number;
  minHeight: number;
  maxHeight: number;
  originX: number;
  originZ: number;
}
```

## TurretMode

```ts
type TurretMode = 0 | 1 | 2;
```

How a skeleton aims: 0 has no turret bone, 1 has one, 2 has one and no fire clip. With a turret bone a unit
keeps walking while it fires, as its turret and barrels then move by themselves.

## UNIT_VERTEX_FLOATS

```ts
const UNIT_VERTEX_FLOATS = 9
```

## UnitLodSet

```ts
interface UnitLodSet {
  lod0: UnitMeshGeometry;
  lod1: UnitMeshGeometry;
  lod2: UnitMeshGeometry;
}
```

## UnitMeshGeometry

```ts
interface UnitMeshGeometry {
  vertices: Float32Array;
  indices: Uint32Array;
}
```

## WebGpuRenderer

```ts
class WebGpuRenderer {
  totalChunksRebuilt: number;
  /** Names over units, damage numbers and labels on the map, drawn over the finished picture. */
  readonly text: WorldText;
  /** Number of unit buffer uploads performed (one per sim tick when `unitBufferVersion` is passed). */
  unitBufferUploads: number;
  /** Lines, rings, triangles and domes of this frame. Call `shapes.clear()` before adding them. */
  readonly shapes: ShapeList;
  /** Name of the graphics adapter in use, as far as the browser reveals it. */
  getAdapterLabel(): string;
  /** Painted ground layers, for looks only. */
  get groundPaint(): GroundPaint;
  /** Exposes the underlying WebGPU device for external asset loaders (e.g. AssetManager). */
  getDevice(): GPUDevice;
  /**
   * Registers a full 3-tier LOD set for a unit mesh code. An asset with authored materials passes them in
   * `materials` instead of `customTex` and `extraTextures`.
   */
  registerUnitLodSet(
    meshCode: number,
    lodSet: UnitLodSet,
    customTex: GPUTexture | null = null,
    pbrAsset?: PbrMeshAsset,
    extraTextures?: PbrExtraTextures,
    extraLods: PbrExtraLods = {},
    materials: UnitMaterial[] = [],
  ): void;
  registerUnitMesh(meshCode: number, geometry: UnitMeshGeometry, customTex: GPUTexture | null = null): void;
  /**
   * Registers a full glTF 2.0 PBR asset including all 4 embedded PBR maps, material factors, and animation clips.
   * `extraLods` supply its LOD1 and LOD2, drawn with the asset's own textures; without them LOD1 is the
   * asset itself and LOD2 a generic prism. An asset with several materials is drawn once per material.
   * A material with an albedo map keeps its own colours on every team and part, except where its
   * `teamColor` says otherwise; others take the team's.
   */
  async registerPbrAsset(meshCode: number, asset: PbrMeshAsset, extraLods: PbrExtraLods = {}): Promise<void>;
  static async create(
    canvas: HTMLCanvasElement,
    onGpuError?: (message: string) => void,
    onDeviceLost?: (message: string) => void,
  ): Promise<WebGpuRenderer>;
  getGraphicsQuality(): GraphicsQuality;
  getGraphicsProfile(): Readonly<GraphicsQualityProfile>;
  /** Switches graphics preset between frames; the next `render` draws with it. */
  setGraphicsQuality(quality: GraphicsQuality): void;
  /** Changes parts of the presets, such as the LOD distances a large map needs. */
  setProfileOverrides(overrides: QualityOverrides): void;
  /**
   * Sets the resolution of the 3D scene relative to the canvas, from 0.5 to 1. The canvas, and with it
   * picking and the camera's aspect ratio, stays as it is. `msaa` allows presets that have it to smooth
   * outlines with multisampling, which would be wasted on a scene that gets scaled up.
   */
  setRenderScale(scale: number, msaa = scale >= 1): void;
  /**
   * How far away units change to LOD1 and LOD2, in metres. The preset's distances suit a full-size scene.
   * In a scaled-down one units cover fewer pixels, so LOD1 starts sooner, at the same size in pixels:
   * lowering the resolution alone would not help a GPU that is short of vertex work. LOD2 stays where it
   * is, as it is not animated, which shows at any resolution. With few units both reach further.
   */
  getLodDistances(): { lod0Dist: number; lod1Dist: number };
  /** The render scale in use, the size of the scene's textures in pixels, and whether MSAA is on. */
  getRenderResolution(): { scale: number; width: number; height: number; msaa: boolean };
  /** How long the GPU worked on a recent frame, or null where it cannot tell. */
  getGpuFrameMs(): number | null;
  resize(): { width: number; height: number; aspect: number };
  setGridMode(mode: GridMode): void;
  setLosOverlayEnabled(enabled: boolean): void;
  setOrderOverlayEnabled(enabled: boolean): void;
  setFogOfWarEnabled(enabled: boolean): void;
  setWaterEnabled(enabled: boolean, waterLevel = -1.8): void;
  /** Draws the water the simulation has (see `MapLayers.water`), or the theme's again for `null`. */
  setSimulatedWater(level: number | null): void;
  /** Shows or hides the environment rocks and foliage. */
  setEnvironmentPropsEnabled(enabled: boolean): void;
  /**
   * Switches the active biome/atmosphere/lighting theme without forking WGSL shaders.
   * Accepts a built-in biome name (`'temperate' | 'arid' | 'arctic' | 'ash'`) or partial overrides.
   */
  setTheme(
    theme: BiomeThemeName | Partial<BiomeTheme>,
    options?: { applyDefaults?: boolean },
  ): BiomeTheme;
  /**
   * Lights surfaces with a picture of the game's own in place of the sky, on presets with `environmentMap`
   * (high and ultra): equirectangular, `.hdr` or any image the browser reads, as bytes or a URL. `null` goes
   * back to the sky. The sky behind the scene stays the theme's.
   */
  setEnvironmentPicture(source: string | Uint8Array | null, options?: EnvironmentPictureOptions): Promise<void>;
  /** Returns the currently active biome theme configuration. */
  getTheme(): Readonly<BiomeTheme>;
  /**
   * Registers a custom 3D mesh for obstacle `variant` (slot 7 in obstacle instance floats).
   * Variant 0 overrides the default armored casemate bunker; variants 1+ allow mixed mesas, walls,
   * trenches, or ruins on the same battlefield.
   */
  registerObstacleMesh(variant: number, geometry: UnitMeshGeometry): void;
  /** Registers a procedural mesh for first-class 3D static world props & base structures. */
  registerStaticPropMesh(
    meshId: number,
    geometry: UnitMeshGeometry,
    customTex: GPUTexture | null = null,
  ): void;
  /**
   * Registers a single- or multi-material glTF 2.0 PBR asset as a static world prop or structure mesh.
   * The mesh registered before stays on screen until this one has loaded. Of several registrations of
   * one id, the latest wins.
   */
  async registerStaticPropPbrAsset(meshId: number, asset: PbrMeshAsset): Promise<void>;
  /** Draws the bridges and tunnels of `buildDeckScene`, in place of those before. */
  setDecks({ meshes, props, cleared, bridges }: DeckScene): void;
  /**
   * Gives the built-in bridges and tunnel portals, those standing and those to come, pictures in place of their
   * plain colours. Resolves when they are on screen; of several calls the latest wins.
   */
  async setDeckMaterials(materials: DeckMaterials): Promise<void>;
  /** Replaces the list of static world landmarks / props (separate from synced RTS structures). */
  setStaticProps(props: readonly StaticPropInstance[]): void;
  /** The props of a loaded map, beside the game's own of `setStaticProps`. */
  setMapProps(props: readonly StaticPropInstance[]): void;
  /** Binds `StructureDefId` indices to registered static prop mesh IDs for 3D RTS buildings. */
  setStructureMeshMap(map: Readonly<Record<number, StructureMeshBinding>>): void;
  /** Syncs 3D structure meshes from `HudSnapshot.rts.structures` without touching static landmarks. */
  syncStructuresFromHud(
    structures: readonly StructureHud[],
    sampleHeight: (x: number, z: number) => number,
    factionPalette?: ReadonlyArray<{ primary: [number, number, number]; accent: [number, number, number] }>,
  ): void;
  /**
   * Knocks over the `breakable` props that `blasts` (`particles.blasts`) and the heavy vehicles among
   * `units` reach, and moves those on their way down. For looks only. `createGame` calls it each frame.
   */
  stepProps(
    dtSec: number, blasts: readonly Blast[], ground: GroundHeight, units?: Float32Array, unitCount = 0,
    particles?: VisualParticleSystem,
  ): void;
  /** Stands the broken props up again, as when another battle starts. */
  resetProps(): void;
  /** Props broken so far, and those still on their way down. */
  getBrokenPropCounts(): { broken: number; falling: number };
  /** Uploads client-side fading corpses & burning vehicle wrecks (drawn with each unit's static mesh). */
  setWrecks(wrecks: readonly StaticPropInstance[]): void;
  /** How a unit was drawn when it died, for its ragdoll; null if its mesh cannot be one. */
  ragdollPose(unit: FallenUnit): DeathPose | null;
  /** Uploads this frame's ragdolls, drawn with each unit's skinned mesh. */
  setRagdolls(ragdolls: RagdollManager): void;
  /**
   * How the structure with this box (one of `uploadObstacles`) is drawn now, and the pieces its mesh
   * breaks into. `CollapseManager` asks for it. Null if it has no mesh yet.
   */
  breakStructure(box: ArrayLike<number>): BrokenStructure | null;
  /** The same for a prop drawn on its own, such as a bridge. Null if its mesh is not registered. */
  breakProp(prop: StaticPropInstance): BrokenStructure | null;
  /** The static props that draw obstacle `index`, fallen or not. `CollapseManager` asks for them. */
  obstacleProps(index: number): readonly StaticPropInstance[];
  /** Uploads the pieces of collapsed buildings to draw, as `CollapseManager.step` returns them. */
  setDebris(pieces: readonly DebrisInstance[]): void;
  /**
   * Replaces the scattered props with the caller's own, `[x, y, z, yaw, sx, sy, sz, colorTint]` each.
   * They stay exactly where they are put until the next `initTerrainChunks`, which scatters again. The
   * graphics presets draw a share from the start of each list, so put the important ones first.
   */
  uploadCustomProps(boulders: Float32Array, foliage: Float32Array): void;
  /**
   * Pins every unit of a mesh code to one animation clip, at `speed`. `'auto'` goes back to choosing
   * the clip from what each unit is doing.
   */
  setActiveClipForMesh(meshCode: number, clipName: string, speed = 1.0): void;
  /** Lets each unit of a mesh code play the clip that fits what it is doing again. */
  clearClipOverrideForMesh(meshCode: number): void;
  /** Returns the registered `PbrMeshAsset` for a mesh code (used by Rig Studio inspector). */
  /** Whether units of `meshCode` have a skeleton and no turret bone, so only all of them can turn. */
  turnsWholeBody(meshCode: number): boolean;
  getMeshAsset(meshCode: number): PbrMeshAsset | null;
  /**
   * Uploads 7-float overlay line vertices (`[x, y, z, r, g, b, a]`) for 3D Rig Studio skeleton
   * bones & joints, rendered on top of scene geometry with the `rigGizmo` pipeline.
   */
  uploadRigGizmos(lineData: Float32Array, vertexCount: number): void;
  /** Optional early camera hook if a caller wants exact same-frame culling of selection rings. Units are culled in `render`. */
  setCameraForCulling(viewProj: Float32Array, cameraEye: Float32Array): void;
  /** The battle time of the units next uploaded, which tells how fast they walk. */
  setUnitTime(seconds: number): void;
  /** Returns live per-frame render telemetry for the profiler HUD. */
  getFrameStats(): FrameRenderStats;
  initTerrainChunks(sim: WasmSim, initialHeights: Float32Array): TerrainStats;
  syncDirtyTerrainChunks(sim: WasmSim): number;
  uploadLosOverlay(bytes: Uint8Array, width: number, height: number): void;
  /** Uploads Fog-of-War shroud bytes (0 = Unexplored, 128 = Explored, 255 = Visible). */
  uploadVisionOverlay(bytes: Uint8Array, width: number, height: number): void;
  uploadObstacles(data: Float32Array): void;
  /**
   * Packs and uploads the units, which `render` culls and sorts by LOD on the GPU, and the overlay lines.
   * Accepts both the unit record of this version and its older ones of 20 and 16 floats. When `unitBufferVersion` is passed
   * (incremented only on new sim packets, ~30 Hz), intermediate 144 Hz display frames skip re-packing
   * and re-uploading unit storage buffers completely and interpolate on the GPU via `interp.alpha`.
   */
  uploadUnitsAndOverlays(
    unitData: Float32Array,
    unitCount: number,
    orderLineData: Float32Array,
    orderLineCount: number,
    dragOverlay?: DragOverlayState,
    unitStrideFloats?: number,
    interp: UnitInterpView | null = null,
    unitBufferVersion?: number,
  ): void;
  /**
   * Splits incoming VFX stream into additive HDR VFX + alpha-blended persistent ground decals
   * AND takes point lights from explosions, muzzle flashes, and orbital beams.
   */
  uploadVfx(data: Float32Array, count: number): void;
  /** Uploads only the particles spawned since the last frame; `render` then simulates and draws all. */
  uploadParticles(frame: GpuParticleFrame): void;
  /**
   * Stores a picture or flipbook under the name a particle layer's `texture` refers to. It is stretched
   * to a square of `PARTICLE_TEXTURE_SIZE` pixels; transparent parts do not show.
   */
  async registerParticleTexture(name: string, picture: ImageBitmapSource): Promise<void>;
  /** Wind over the ground in m/s, which carries smoke and embers and leans rain and snow. */
  setWind(x: number, z: number): void;
  /**
   * Lights the scene for `hours` on a 24-hour clock, with the sun or the moon, blended with the theme.
   * `null`, the default, is the theme's own fixed sun and sky. The game runs the clock.
   */
  setTimeOfDay(hours: number | null): void;
  /** What `setTimeOfDay` was last given. */
  getTimeOfDay(): number | null;
  /**
   * Blends what `weather` names over `blendSeconds` of render time; the rest stays. Everything is 0 to 1
   * but the wind, in m/s, and all is 0 until set.
   */
  setWeather(weather: Partial<Weather>, blendSeconds = 0): void;
  /** The weather as it is now, part way through a blend. */
  getWeather(): Readonly<Weather>;
  /** Lightning: lights everything for a moment from `direction` (above without). It casts no shadows. */
  flash(strength: number, direction?: readonly [number, number, number]): void;
  /**
   * Adds a point light, or a spotlight with `cone`, which stays until removed. Lights cast no shadows.
   * How many are drawn at once is `maxLights` of the quality preset, shared with battle effects.
   */
  addLight(light: LightSpec): LightHandle;
  /** `focus` is the point the camera looks at, which gets the sharpest shadows; without it, one is worked out. */
  render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    cameraEye: Float32Array,
    timeSec: number,
    focus?: readonly [number, number, number],
  ): void;
  destroy(): void;
}
```

Draws the battlefield. `createGame` makes and feeds one: `game.renderer`.

## alignLodToBase

```ts
function alignLodToBase(base: PbrMeshAsset, lod: PbrMeshAsset, keepProportions = isGpuSkinnable(base)): UnitMeshGeometry
```

Re-expresses a static LOD in the normalized space its base mesh is drawn in. Each parsed GLB is
normalized to its own bounds, and skinned bases keep their proportions while static ones fill the
unit box, so without this an LOD would change size when it switches in. Wrecks of skinned bases are
drawn like static ones, without `keepProportions`.

## bakeMaterialTexels

```ts
function bakeMaterialTexels(mat: PbrMaterialData): { albedo: Texel; mr: Texel; emissive: Texel | null }
```

1x1 stand-ins for the textures a material lacks, so that flat-coloured materials need no shader
support. The MR texel's alpha of 255 tells `unit_fs` to use its roughness and metallic as they are.

## buildBoulderMesh

```ts
function buildBoulderMesh(): UnitMeshGeometry
```

Faceted rock: a subdivided icosahedron with knocked-in vertices, filling the unit box from y = 0 to 1.

## buildFoliageTuftMesh

```ts
function buildFoliageTuftMesh(): UnitMeshGeometry
```

Grass and scrub tuft: tapered blades fanned around the centre, y in [0, 1]. Blades are single-sided
sheets drawn without culling, and their normals lean upward so both sides catch the light alike.

## buildFortificationMesh

```ts
function buildFortificationMesh(): UnitMeshGeometry
```

Armored casemate for rigid obstacles and structures: fills x, z in [-0.5, 0.5] and y in [0, 1].
Its part ids differ from the unit convention and are read by `obstacle_fs`:
  0.0 = foundation plinth, 0.5 = sloped walls and buttresses, 1.0 = recessed slits and doors,
  2.0 = roof cap, parapet, vents and mast, 3.0 = glowing status beacons

## buildLod2ImpostorMesh

```ts
function buildLod2ImpostorMesh(
  sx = 0.88,
  sy = 0.86,
  sz = 0.96,
  partId = 0.0,
): UnitMeshGeometry
```

Ultra-light 12-triangle prism impostor (LOD2) for distant units (> 165m).

## buildUnitLodSet

```ts
function buildUnitLodSet(meshCode: number): UnitLodSet
```

Generates a 3-tier LOD set for built-in mesh codes (0..5):
- LOD0 (&lt; 75m): full procedural kitbash
- LOD1 (75..165m): simplified hull + turret + barrel (retains animation parts)
- LOD2 (> 165m): ultra-light 12-triangle prism impostor

## evaluatePoseBanks

```ts
function evaluatePoseBanks(
  asset: PbrMeshAsset,
  scratch: SkinningScratch,
  timeSec: number,
  clipSlots: readonly number[],
  overrideClip: number | null,
  out: Float32Array,
): void
```

Fills all 16 pose banks (`clip * 4 + phase`, see `anim_bank` in `tactical.wgsl`) for one
skinned mesh. Phase buckets start a quarter of the clip apart. A pinned `overrideClip` puts the same
pose in every bank, so a previewed clip plays in step with its skeleton gizmo. Where each pose has the
turret bone follows the joints, for a skeleton that has one.

## formatRenderScale

```ts
function formatRenderScale(mode: RenderScaleMode, scale: number): string
```

`75%`, or `Auto 80%` when the scale was chosen automatically.

## groundProps

```ts
function groundProps(props: PropSet, field: PropField): PropSet
```

Fits scattered props to the field as it is now: sets them on the ground, and leaves out those covered
by an obstacle built since and foliage that has been flooded. Order is kept.

## loadGraphicsQuality

```ts
function loadGraphicsQuality(): GraphicsQuality
```

The saved preset, or `high` if none is saved or storage is unavailable.

## loadRenderScaleMode

```ts
function loadRenderScaleMode(search = ''): RenderScaleMode
```

The mode in `?scale=` of a page's query string, else the saved one, else `auto`.

## matchSubmeshes

```ts
function matchSubmeshes(
  lod: PbrMeshAsset,
  baseMaterialIndices: readonly number[],
): Array<{ firstIndex: number; indexCount: number; material: number }> | null
```

Pairs each run of `lod`'s triangles with the base mesh's material of the same glTF index. Null when
the LOD was not authored with the same materials and has to be drawn with a single one.

## packStaticPropInstances

```ts
function packStaticPropInstances(
  props: readonly StaticPropInstance[],
): { data: Float32Array; batches: StaticPropBatch[] }
```

Groups static world props by `meshId` and packs them into 80-byte GPU instances.

## partIdForName

```ts
function partIdForName(nodeName: string | undefined, meshName: string | undefined, skinned = false): number
```

Part id for a glTF object called `..part_<kind>..` (`tank_lod0_part_emissive`, `part_turret.001`), taken
from its node name or else its mesh name. Any other name is part 0. On a skinned object `part_turret` and
`part_weapon` are labels only, because its bones say what aims.

## partitionObstaclesByVariant

```ts
function partitionObstaclesByVariant(
  data: Float32Array,
): { data: Float32Array; batches: ObstacleBatch[] }
```

Partitions 8-float obstacle boxes `[cx, cy, cz, sx, sy, sz, yaw, variant]` into contiguous
per-variant batches so each obstacle variant can draw with its own registered mesh.

## resolveCanonicalClipIndices

```ts
function resolveCanonicalClipIndices(
  clips: readonly Pick<GltfAnimationClip, 'name'>[],
): [number, number, number, number]
```

Clip index for each of `[idle, walk, fire, die]`; clip 0 stands in for any that is missing.

## resolveTurretMode

```ts
function resolveTurretMode(asset: { turretNode?: number; animations: readonly Pick<GltfAnimationClip, 'name'>[] }): TurretMode
```

## resolveUnitClip

```ts
function resolveUnitClip(
  clips: readonly GltfAnimationClip[],
  flags: number,
  hpFrac: number,
  recoil: number,
  turretMode: TurretMode = 0,
): { clip: GltfAnimationClip; timeOffset: number } | null
```

The clip a unit is drawn with when none is pinned, and how far into it its phase bucket starts.

## sampleFieldHeight

```ts
function sampleFieldHeight(field: PropField, x: number, z: number): number
```

Bilinear ground height, clamped to the edge of the field.

## saveGraphicsQuality

```ts
function saveGraphicsQuality(quality: GraphicsQuality): void
```

## saveRenderScaleMode

```ts
function saveRenderScaleMode(mode: RenderScaleMode): void
```

## scaledSceneSize

```ts
function scaledSceneSize(width: number, height: number, scale: number): { width: number; height: number }
```

Pixel size of the 3D scene drawn for a canvas of `width` x `height`.

## scatterEnvironmentProps

```ts
function scatterEnvironmentProps(field: PropField): PropSet
```

Scatters rocks along slopes, ridges and obstacle bases, and foliage in clumps on flat, open, dry
ground. The same field always gives the same props. Neither list is ordered by position, so a preset
can draw any prefix of it and still cover the whole field.

## selectUnitAnimation

```ts
function selectUnitAnimation(
  flags: number,
  hpFrac: number,
  recoil: number,
  turretMode: TurretMode = 0,
): { clipSlot: number; phase: number }
```

The clip slot (an index into `CANONICAL_CLIPS`) and phase bucket a unit is drawn with.

## structuresToStaticProps

```ts
function structuresToStaticProps(
  structures: readonly StructureHud[],
  meshMap: Readonly<Record<number, StructureMeshBinding>>,
  originX: number,
  originZ: number,
  fieldWidthWorld: number,
  fieldDepthWorld: number,
  sampleHeight: (x: number, z: number) => number,
  factionPalette = DEFAULT_STRUCTURE_FACTION_COLORS,
): StaticPropInstance[]
```

Converts live RTS structures from `HudSnapshot.rts.structures` into 3D static prop instances.

## writeProjectionTerms

```ts
function writeProjectionTerms(viewProj: Float32Array, out: Float32Array): void
```

Recovers `[P00, P11, P10, P14]` of a symmetric `[0, 1]`-depth perspective projection from a combined
view-projection matrix. A depth-buffer value `d` lies `P14 / (d + P10)` in front of the camera.
