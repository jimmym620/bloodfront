// Bloodfront Engine Web SDK Barrel: what `import ... from 'bloodfront'` gives a game.
// Downstream games import reusable engine runtime modules from this single entry point so syncing
// Bloodfront updates shaders, renderer pipelines, culling, interpolation, particles, wrecks, and
// simulation transport together without hand-merging host files.

export {
  BIOME_THEMES,
  SHADER_ABI_VERSION,
  THEME_UNIFORM_FLOATS,
  THEME_UNIFORM_OFFSET,
  isBiomeThemeName,
  resolveBiomeTheme,
  writeThemeUniforms,
  type BiomeTheme,
  type BiomeThemeName,
  type Rgb3,
} from './theme';

export { NO_LAYERS, decodeLayers, type MapDeck, type MapLayers, type MapPiers } from './layers';
export { bridgeLevelAt, inTunnel, pickBridge, type DeckMaterial, type DeckMaterials } from './decks';

export {
  STATIC_PROP_INSTANCE_FLOATS,
  WebGpuRenderer,
  alignLodToBase,
  bakeMaterialTexels,
  evaluatePoseBanks,
  matchSubmeshes,
  packStaticPropInstances,
  partitionObstaclesByVariant,
  structuresToStaticProps,
  writeProjectionTerms,
  type DragOverlayState,
  type FrameRenderStats,
  type GridMode,
  type ObstacleBatch,
  type PbrExtraLods,
  type StaticPropBatch,
  type StaticPropInstance,
  type StructureMeshBinding,
  type TerrainStats,
} from './renderer';

export {
  GPU_MAX_PARTICLES,
  GPU_PARTICLE_FLOATS,
  MAX_DECALS,
  MAX_PARTICLES,
  VFX_DROP_TRAIL,
  VFX_EXPLOSION,
  VFX_FIRE,
  VFX_KIND_DECAL,
  VFX_MUZZLE,
  VFX_SHIELD_RIPPLE,
  VFX_SHOCK_RING,
  VFX_SKY_BEAM,
  VFX_SMOKE,
  VFX_TRACER,
  VisualParticleSystem,
  blastShake,
  type GpuParticleFrame,
  type ParticleEmitter,
} from './particles';

export {
  DEFAULT_PARTICLE_EFFECTS,
  LAYER_LIMITS,
  parseParticleEffect,
  type ParticleEffect,
  type ParticleEffects,
  type ParticleLayer,
  type ParticleLook,
} from './particle_effects';
export { ParticleEditor, effectFromJson, effectToJson, type ParticleEditorHooks } from './particle_editor';
export { PARTICLE_TEXTURE_SIZE } from './particle_gpu';

export { CollapseManager, MAX_RUBBLE, type BridgeSpan, type BrokenStructure, type DebrisInstance, type StructureBreaker } from './collapse';
export { MAX_FALLING, PropFelling, type Breakable, type PropShape } from './felling';
export { GroundScars, type GroundScarOptions } from './ground_scars';
export { breakMesh, type BrokenMesh, type MeshPiece } from './fracture';
export { Solids, type Solid } from './solids';
export { MAX_WRECKS, WreckManager, leanToTurn } from './wrecks';
export { RagdollManager, buildRagdollRig, type DeathPose, type FallenUnit, type PoseSource, type RagdollInstance, type RagdollRig } from './ragdoll';
export { footOf, looseBody, stepBody, throwBody, type Blast, type GroundHeight, type LooseBody } from './bodies';
export { UnitInterpolator, lerpAngle, unitSlotTag, type UnitInterpView } from './unit_interp';
export type { FramePacket, SavedSnapshot, WorldPacket } from './sim_worker';
export { SimClient, planSteps, tauriInvoke, type SimClientOptions, type SimThreadMode } from './sim_client';
export {
  AUDIO_CUE_FLOATS,
  OBSTACLE_STRIDE_FLOATS,
  OVERLAY_LINE_FLOATS,
  RENDER_UNIT_STRIDE_FLOATS,
  SPECTATOR_FACTION,
  TERRAIN_VERTEX_FLOATS,
  VFX_STRIDE_FLOATS,
  WasmSim,
  formatStateHash,
  type AbilitySlotHud,
  type BloodWasmExports,
  type ChunkInfo,
  type FactionHud,
  type HudSnapshot,
  type RtsHud,
  type SelectedUnitCard,
  type StructureDefHud,
  type StructureHud,
  type UnitStanceName,
} from './wasm';
export {
  DEFAULT_GRAPHICS_QUALITY,
  DynamicScaleController,
  GRAPHICS_QUALITIES,
  GRAPHICS_QUALITY_LABELS,
  GRAPHICS_QUALITY_PROFILES,
  RENDER_SCALE_MODES,
  formatRenderScale,
  loadGraphicsQuality,
  loadRenderScaleMode,
  saveGraphicsQuality,
  saveRenderScaleMode,
  scaledSceneSize,
  type GraphicsQuality,
  type GraphicsQualityProfile,
  type RenderScaleMode,
} from './quality';
export {
  EMPTY_TICK_PROFILE,
  RuntimeProfiler,
  TICK_PROFILE_U32S,
  attributeLagCause,
  decodeTickProfile,
  type LagSpike,
  type ProfilerTelemetryView,
  type TickProfileCounters,
} from './profiler';
export { TacticalCamera } from './camera';
export { AssetManager, manifestUrlForMesh } from './assets';
export { WebAudioRuntime } from './audio';
export { InputActionMap, type InputAction } from './input';
export { applyNetCommand, type CommandSim } from './net_commands';
export { LockstepClient, base64ToBytes, bytesToBase64, type CommittedNetCommand, type NetCommand } from './net';
export {
  UNIT_VERTEX_FLOATS,
  buildBoulderMesh,
  buildFoliageTuftMesh,
  buildFortificationMesh,
  buildLod2ImpostorMesh,
  buildUnitLodSet,
  type UnitLodSet,
  type UnitMeshGeometry,
} from './meshes';
export {
  createSkinningScratch,
  evaluateSkinnedVertices,
  loadGlbPbrAsset,
  parseGlbPbrAsset,
  sampleAnimationClip,
  type PbrMaterialData,
  type PbrMeshAsset,
  type SkinningScratch,
} from './gltf_pbr';
export { partIdForName } from './parts';
export { WorldText, type LabelOptions, type PopupOptions, type TextHandle, type TextStyle } from './world_text';
export { POSE_BANKS, resolveCanonicalClipIndices, resolveTurretMode, resolveUnitClip, selectUnitAnimation, type TurretMode } from './clips';
export { PROP_INSTANCE_FLOATS, groundProps, sampleFieldHeight, scatterEnvironmentProps, type PropField, type PropKind, type PropSet } from './props';
export {
  BENCHMARK_SEED,
  BENCHMARK_STAGES,
  BenchmarkRunner,
  benchmarkFilename,
  compareBenchmarkReports,
  computeBenchmarkScore,
  formatBenchmarkMarkdown,
  parseBenchmarkReportJson,
  type BenchmarkReport,
  type BenchmarkSample,
  type BenchmarkStageResult,
  type BenchmarkSystemInfo,
} from './benchmark';

export {
  VirtualPointer,
  attachControls,
  lastInputDevice,
  onInputDeviceChange,
  type ControlsHost,
  type InputDevice,
} from './controls';
export { GamepadControls, padLabel } from './gamepad';
export { TouchControls } from './touch';

export {
  DEFAULT_SEED,
  GameStartError,
  SIM_HZ,
  SPEED_OPTIONS,
  createGame,
  type ArmedModes,
  type DrawInfo,
  type FrameInfo,
  type Game,
  type GameHooks,
  type GameMeshes,
  type GameOptions,
  type GameView,
  type GroundPoint,
} from './game';
export { attachTacticalHud, type TacticalHudOptions } from './game_hud';
export { attachEditor, type EditorGame, type EditorOptions } from './attach_editor';
export type { DraftStorage } from './map_editor/autosave';
export type { EditorFiles } from './map_editor/files';
export type { MapData, MapDocument, MapEnvironment, MapFile, MapObject, MapTerrain } from './map_editor/map_document';
export { MapError, decodeMap, encodeMap } from './map_editor/map_file';
export type { MapAsset } from './map_editor/map_host';
export { TacticalHud, type MinimapColors } from './hud';
export {
  DEFAULT_GROUND_LAYERS,
  GroundPaint,
  MAX_GROUND_LAYERS,
  type GroundArea,
  type GroundBrush,
  type GroundLayer,
  type GroundSnapshot,
} from './ground_paint';
export { ShapeList, type DomeOptions, type ShapeColor, type ShapePoint } from './shapes';
export { DEFAULT_CAMERA_LIMITS, type CameraLimits } from './camera';
export { EFFECT_LIGHT_RESERVE, MAX_LIGHTS, type LightCone, type LightHandle, type LightSpec } from './lights';
export { skyAt, type Atmosphere } from './sky';
export { gradeColor, type ColorGrade, type ToneCurve } from './tone';
export type { EnvironmentPictureOptions } from './environment';
export { CLEAR_WEATHER, type Weather } from './weather';
export type { QualityOverrides } from './quality';
