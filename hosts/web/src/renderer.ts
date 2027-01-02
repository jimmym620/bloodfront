import { WorldText } from './world_text';
import { analyzeGait, footReach, type Gait, groundWeight, legShare, STRIDE_POSES } from './gait';
import { ANIM_PHASES, POSE_BANKS, resolveCanonicalClipIndices, resolveTurretMode } from './clips';
import { barrelPartId, isGpuSkinnable, PART_BARREL, SKINNED_UNIT_VERTEX_FLOATS } from './parts';
import {
  BUCKET_TABLE_BYTES,
  CULL_FLAG_SKIP_FAR,
  CULL_PARAMS_BYTES,
  type CullView,
  INDIRECT_ARGS_BYTES,
  MAX_MESH_SLOTS,
  PACKED_FLAGS_SHIFT,
  PACKED_FLAGS_WORD,
  PACKED_PREV_BYTES,
  PACKED_PREV_WORDS,
  PACKED_UNIT_BYTES,
  PACKED_UNIT_WORDS,
  UnitDrawPlan,
  UnitPacker,
} from './gpu_cull';
import {
  type PbrMaterialData,
  type PbrMeshAsset,
  type SkinningScratch,
  type GltfAnimationClip,
  MAX_SKIN_JOINTS,
  computeGpuJointMatrices,
  computeNodeWorldMatrices,
  createGltfGpuTexture,
  createSkinningScratch,
  evaluateSkinnedVertices,
  sampleAnimationClip,
} from './gltf_pbr';
import { TEXTURE_COMPRESSION_FEATURES } from './ktx2';
import type { DeathPose, FallenUnit, RagdollManager } from './ragdoll';
import { RagdollLayer } from './ragdoll_gpu';
import { type CasterGroup, type DrawRange, type LampScene, LightShadows, meshReach } from './light_shadows';
import {
  type UnitLodSet,
  type UnitMeshGeometry,
  buildBoulderMesh,
  buildFoliageTuftMesh,
  buildFortificationMesh,
  buildLod2ImpostorMesh,
  buildUnitLodSet,
  UNIT_VERTEX_FLOATS,
} from './meshes';
import {
  GPU_MAX_PARTICLES,
  type GpuParticleFrame,
  VFX_EXPLOSION,
  VFX_KIND_DECAL,
  VFX_MUZZLE,
  VFX_SKY_BEAM,
  VFX_SHOCK_RING,
} from './particles';
import {
  PROP_INSTANCE_FLOATS,
  type PropField,
  type PropKind,
  type PropSet,
  groundProps,
  scatterEnvironmentProps,
  sampleFieldHeight,
} from './props';
import {
  DEFAULT_GRAPHICS_QUALITY,
  GRAPHICS_QUALITY_PROFILES,
  type GraphicsQuality,
  type GraphicsQualityProfile,
  type QualityOverrides,
  lodStretch,
  scaledSceneSize,
  softPassSize,
} from './quality';
import { Reflections } from './reflections';
import { HEAT_BLEND, HEAT_FORMAT, PARTICLE_LAYER_ADD, PARTICLE_LAYER_BLEND, PARTICLE_LAYER_DEPTH, PARTICLE_LAYER_TEST, type ParticleLayerDraw, PARTICLE_TEXTURE_SIZE, PARTICLE_VERTEX_BUFFERS, ParticleGpu, createParticleLayerLayout, createVfxBindGroupLayout } from './particle_gpu';
import { EnvironmentMap, type EnvironmentPictureOptions } from './environment';
import { cullCode, environmentCode, postfxCode, shaderCode, sunPassCode } from './shaders';
import { GroundPaintGpu, groundPaintLayout, loadPicture } from './ground_paint_gpu';
import type { GroundPaint } from './ground_paint';
import { splitDeckSurfaces, type DeckSurface } from './deck_meshes';
import { bridgeFooting, type DeckMaterial, type DeckMaterials, type DeckScene } from './decks';
import { SHAPE_VERTEX_FLOATS, ShapeList, type ShapeVertices } from './shapes';
import {
  type ChunkInfo,
  OBSTACLE_STRIDE_FLOATS,
  boxFallen,
  OVERLAY_LINE_FLOATS,
  RENDER_UNIT_STRIDE_FLOATS,
  type StructureHud,
  TERRAIN_VERTEX_FLOATS,
  VFX_STRIDE_FLOATS,
  type WasmSim,
} from './wasm';
import { CLOUD_MAP_SIZE, bakeCloudMap, cloudCover, driftClouds, halveCloudMap } from './clouds';
import {
  BIOME_THEMES,
  type BiomeTheme,
  type BiomeThemeName,
  THEME_UNIFORM_FLOATS,
  THEME_UNIFORM_OFFSET,
  resolveBiomeTheme,
  writeThemeUniforms,
} from './theme';
import { Bloom, type BloomPipelines, createBloomPipelines } from './bloom';
import { SunPass, sunPassWanted } from './sun_pass';
import { TONE_TABLE_SIZE, type ColorGrade, toneTable } from './tone';
import type { UnitInterpView } from './unit_interp';
import type { BrokenStructure, DebrisInstance } from './collapse';
import { PropFelling, type Breakable, type PropShape } from './felling';
import type { Blast, GroundHeight } from './bodies';
import type { VisualParticleSystem } from './particles';
import { breakMesh, type MeshPiece } from './fracture';
import { orderForVertexReuse, type IndexRange } from './vertex_order';
import {
  LIGHT_CELL_WORDS,
  LIGHT_FLOATS,
  LightSet,
  MAX_LIGHTS,
  type LightGrid,
  type LightHandle,
  type LightSpec,
  binLights,
  lightGridFor,
  packLight,
} from './lights';
import { type Atmosphere, fixedAtmosphere, skyAt, smoothstep } from './sky';
import { type Weather, WeatherState, foggedRange, overcastOf, weatherSky } from './weather';

export type { GraphicsQuality, GraphicsQualityProfile } from './quality';
export { BIOME_THEMES, SHADER_ABI_VERSION, type BiomeTheme, type BiomeThemeName } from './theme';

export type GridMode = 0 | 1 | 2;

const FALLBACK_ADAPTER_LABEL = 'WebGPU GPU';

/** Older browsers have no `adapter.info`, and any of its fields may be empty. */
function describeAdapter(adapter: GPUAdapter): string {
  const info = (adapter as { info?: Partial<GPUAdapterInfo> }).info;
  return (
    info?.description ||
    info?.device ||
    [info?.vendor, info?.architecture].filter(Boolean).join(' ') ||
    FALLBACK_ADAPTER_LABEL
  );
}

export interface TerrainStats {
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

export interface DragOverlayState {
  facingStart?: [number, number, number];
  facingEnd?: [number, number, number];
  facingAttack?: boolean;
  targetReticle?: [number, number, number];
  targetRadius?: number;
  targetColor?: [number, number, number];
}

export interface FrameRenderStats {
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

/** Everything drawn into the 3D scene pass, all for one number of samples per pixel. */
type ScenePipelines = Record<
  | 'skybox' | 'terrain' | 'terrainPainted' | 'water' | 'decal' | 'contact' | 'unit' | 'skinnedUnit' | 'obstacle' | 'boulder' | 'foliage' | 'staticProp'
  | 'overlay' | 'orderLine' | 'rigGizmo' | 'shapeTriangle' | 'precipitation',
  GPURenderPipeline
>;

interface MsaaPipelines {
  scene: ScenePipelines;
  resolve: GPURenderPipeline;
  resolveLayout: GPUBindGroupLayout;
}

/** The scene with several samples per pixel, before they are averaged into `hdrTexture` and `depthTexture`. */
interface MsaaTargets {
  color: GPUTexture;
  depth: GPUTexture;
  resolveBindGroup: GPUBindGroup;
}

const MSAA_SAMPLES = 4;

interface GpuLodMesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  isSkinned?: boolean;
  /** Set when this mesh has to be drawn once per material. */
  submeshes?: SubmeshDraw[];
}

interface SubmeshDraw {
  firstIndex: number;
  indexCount: number;
  bindGroup: GPUBindGroup;
}

/** One authored material of an asset. `textures` are the ones it owns, possibly shared with its siblings. */
interface UnitMaterial {
  materialIndex: number;
  bindGroup: GPUBindGroup;
  textures: GPUTexture[];
}

interface LoadedDeckMaterial {
  tileSize: number;
  bindGroup: GPUBindGroup;
  textures: GPUTexture[];
}

/** Coarser versions of a PBR asset, authored in the same model space as the asset itself. */
export interface PbrExtraLods {
  lod1?: PbrMeshAsset;
  lod2?: PbrMeshAsset;
}

interface PbrExtraTextures {
  normalTexture?: GPUTexture | null;
  mrTexture?: GPUTexture | null;
  emissiveTexture?: GPUTexture | null;
}

/** Textures already uploaded for the asset being registered; its materials often share images. */
type TextureCache = Map<Uint8Array, Map<GPUTextureFormat, Promise<GPUTexture>>>;

interface UnitMeshEntry {
  lods: [GpuLodMesh, GpuLodMesh, GpuLodMesh];
  /** True when LOD2 follows the unit's real shape rather than being the generic impostor prism. */
  hasAuthoredLod2?: boolean;
  /** What a dead unit of a skinned mesh leaves, which fills its unit box like a static mesh. Others leave their LOD1. */
  wreck?: GpuLodMesh;
  albedoTexture: GPUTexture | null;
  normalTexture: GPUTexture | null;
  mrTexture: GPUTexture | null;
  emissiveTexture: GPUTexture | null;
  /** The only material, or the first of `materials`. */
  bindGroup: GPUBindGroup;
  /** Every material of a multi-material unit; empty for the rest. */
  materials: UnitMaterial[];
  pbrAsset?: PbrMeshAsset;
  /** Clip index for idle, walk, fire and die. */
  clipSlots: readonly number[];
  /** Clip every unit plays regardless of what it is doing, or null to choose per unit. */
  overrideClip: number | null;
  /** How the mesh walks, if it is skinned and has legs that do. */
  gait?: Gait | null;
  animSpeed: number;
  skinScratch?: SkinningScratch;
  animVertices?: Float32Array;
  jointBuffer?: GPUBuffer;
  skinBindGroup?: GPUBindGroup;
  gpuJointMatrices?: Float32Array;
}

interface TerrainChunkGpu {
  info: ChunkInfo;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** Every prop of one kind, drawn with a single instanced call. */
interface PropBatch {
  mesh: GpuLodMesh;
  instanceBuffer: GPUBuffer | null;
  count: number;
  data?: Float32Array;
}

/** One registered mesh for static world props or 3D structures. */
interface StaticPropMeshEntry {
  mesh: GpuLodMesh;
  /** What it was uploaded from, to break it up when a building collapses. */
  geometry: UnitMeshGeometry;
  bindGroup: GPUBindGroup;
  textures: GPUTexture[];
}

/** A mesh in pieces, which share its buffers. */
interface BrokenGpuMesh extends GpuLodMesh {
  pieces: MeshPiece[];
}

/** One instanced 3D static prop, landmark, or base structure placed in the world (no unit slots). */
export interface StaticPropInstance {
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

export interface StructureMeshBinding {
  meshId: number;
  scale?: [number, number, number];
  yaw?: number;
  yOffset?: number;
}

export interface StaticPropBatch {
  meshId: number;
  firstInstance: number;
  count: number;
}

export interface ObstacleBatch {
  variant: number;
  firstInstance: number;
  count: number;
}

/** One slot of the ring that brings the GPU's counters back without waiting for them. */
interface FrameReadback {
  buffer: GPUBuffer;
  busy: boolean;
}

// FrameUniforms layout (std140):
// 4 mat4 (64) + 7 vec4 (28) + 5 vec4 of lights and weather (20) + 16 theme vec4 (64) = 176 floats = 704 bytes
export const STATIC_PROP_INSTANCE_FLOATS = 20;
const UNIFORM_BUFFER_FLOATS = THEME_UNIFORM_OFFSET + THEME_UNIFORM_FLOATS;
const UNIFORM_BUFFER_SIZE = UNIFORM_BUFFER_FLOATS * 4;
const POST_UNIFORM_SIZE = 48; // 3 * vec4<f32>
const BLOOM_INTENSITY = 0.58;
const SSAO_UNIFORM_SIZE = 48; // 3 * vec4<f32>
/** Looks along each half of a cut, see `GraphicsQualityProfile.aoSlices`. */
const AO_STEPS = 3;
const SSAO_RADIUS = 1.8;
const SSAO_POWER = 1.5;
const SSAO_FADE_START = 160;
const SSAO_FADE_END = 340;
const SSAO_STRENGTH = 0.9;
/** The sharp shadows reach at least this far around what the camera looks at, and further as it backs off. */
const SHADOW_NEAR_RADIUS = 38;
/** Their reach for every metre between the camera and what it looks at. */
const SHADOW_NEAR_REACH = 0.62;
/** The reach grows in steps of this, as shadow edges crawl while it changes. */
const SHADOW_NEAR_STEP = 1.2;
const SHADOW_FAR_RADIUS = 145;
/** Far shadow cascade (145m+ static terrain & distant units) refreshes at 30 Hz instead of 144 Hz. */
const FAR_SHADOW_INTERVAL_SEC = 1 / 30;
const OVERLAY_VERTEX_FLOATS = 7;
/** Vertices `order_line_vs` makes of one order line: the line, and a ring of 10 sides at its end. */
const ORDER_LINE_VERTICES = 2 + 10 * 2;
/** Older unit records: without the lean, and without turret yaw, recoil, veterancy and suppression too. */
const OLDER_UNIT_STRIDES = [20, 16];
const POSE_BANK_FLOATS = MAX_SKIN_JOINTS * 16;
/** `SkinPalette` in `tactical.wgsl`: 64 joints for each of 16 pose banks (64 KB), then where each has the turret bone. */
const SKIN_TURRETS_AT = POSE_BANKS * POSE_BANK_FLOATS;
/** Then `gait` and `ground`, and the fixed poses of one walk and one run cycle with their turret bones. */
const SKIN_GAIT_AT = SKIN_TURRETS_AT + POSE_BANKS * 4;
const SKIN_STRIDE_AT = SKIN_GAIT_AT + 8;
const SKIN_STRIDE_TURRETS_AT = SKIN_STRIDE_AT + 2 * STRIDE_POSES * POSE_BANK_FLOATS;
const SKIN_PALETTE_FLOATS = SKIN_STRIDE_TURRETS_AT + 2 * STRIDE_POSES * 4;
/** Instances of the rain and snow draw from here on are snow; `tactical.wgsl` has the same number. */
const SNOW_INSTANCES = 65536;
/** Metres above the ground at which rain and snow start to fade, and are gone. */
const PRECIPITATION_FADE = [90, 190] as const;
/** Metres ahead of the camera of the middle of the box they fall in. */
const PRECIPITATION_AHEAD = 45;
const CULL_WORKGROUP_SIZE = 64; // matches `cull_cs`
const CULL_STATS_BYTES = 8; // visible and culled units, u32 each
const FRAME_TIMESTAMP_BYTES = 16; // start and end of the frame's GPU work, u64 each
const FRAME_READBACK_SLOTS = 4;

const DEFAULT_STRUCTURE_FACTION_COLORS: ReadonlyArray<{
  primary: [number, number, number];
  accent: [number, number, number];
}> = [
  { primary: [0.22, 0.56, 0.94], accent: [0.58, 0.85, 1.0] },
  { primary: [0.92, 0.30, 0.24], accent: [1.0, 0.62, 0.42] },
  { primary: [0.24, 0.82, 0.48], accent: [0.64, 1.0, 0.78] },
  { primary: [0.92, 0.72, 0.22], accent: [1.0, 0.88, 0.55] },
];

/**
 * Partitions 8-float obstacle boxes `[cx, cy, cz, sx, sy, sz, yaw, variant]` into contiguous
 * per-variant batches so each obstacle variant can draw with its own registered mesh.
 */
export function partitionObstaclesByVariant(
  data: Float32Array,
): { data: Float32Array; batches: ObstacleBatch[] } {
  const count = Math.floor(data.length / OBSTACLE_STRIDE_FLOATS);
  if (count === 0) return { data: new Float32Array(0), batches: [] };

  let allDefault = true;
  for (let i = 0; i < count; i++) {
    const v = Math.max(0, Math.round(data[i * OBSTACLE_STRIDE_FLOATS + 7] ?? 0));
    if (v !== 0) {
      allDefault = false;
      break;
    }
  }
  if (allDefault) {
    return {
      data: data.subarray(0, count * OBSTACLE_STRIDE_FLOATS),
      batches: [{ variant: 0, firstInstance: 0, count }],
    };
  }

  const byVariant = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const v = Math.max(0, Math.round(data[i * OBSTACLE_STRIDE_FLOATS + 7] ?? 0));
    const list = byVariant.get(v) ?? [];
    list.push(i);
    byVariant.set(v, list);
  }
  const sorted = new Float32Array(count * OBSTACLE_STRIDE_FLOATS);
  const batches: ObstacleBatch[] = [];
  let cursor = 0;
  for (const [variant, indices] of byVariant) {
    const firstInstance = cursor;
    for (const idx of indices) {
      const src = idx * OBSTACLE_STRIDE_FLOATS;
      sorted.set(data.subarray(src, src + OBSTACLE_STRIDE_FLOATS), cursor * OBSTACLE_STRIDE_FLOATS);
      cursor++;
    }
    batches.push({ variant, firstInstance, count: indices.length });
  }
  return { data: sorted, batches };
}

/**
 * Drops the structure boxes (`-1 - def` in the variant slot) that `hasMesh` says are drawn as a 3D
 * mesh. Returns `data` itself when none are.
 */
export function withoutMeshedStructures(data: Float32Array, hasMesh: (def: number) => boolean): Float32Array {
  const stride = OBSTACLE_STRIDE_FLOATS;
  let out = data;
  let kept = 0;
  for (let at = 0; at + stride <= data.length; at += stride) {
    const variant = Math.round(data[at + 7]!);
    if (variant < 0 && hasMesh(-1 - variant)) {
      if (out === data) out = data.slice();
      continue;
    }
    if (out !== data) out.set(data.subarray(at, at + stride), kept);
    kept += stride;
  }
  return out === data ? data : out.subarray(0, kept);
}

const NO_TURN = [0, 0, 0, 1] as const;

const FORTIFICATION = buildFortificationMesh();
const PIECES_PER_BUILDING = 28;
/** The mesh with every vertex in part 0: the parts of obstacle meshes mean other things than those of props. */
function inOnePart({ vertices, indices }: UnitMeshGeometry): UnitMeshGeometry {
  return { vertices: vertices.map((v, k) => (k % UNIT_VERTEX_FLOATS === 8 ? 0 : v)), indices };
}

/** Broken concrete, for buildings drawn with an obstacle mesh. */
const RUBBLE_COLOR = [0.45, 0.435, 0.4] as const;

/** A prop that is no longer there keeps its place in the buffer, at no size. */
const gone = (p: StaticPropInstance): StaticPropInstance => ({ ...p, sx: 0, sy: 0, sz: 0 });

/** One prop as the GPU reads it, written at float `o`. */
function writeStaticPropInstance(p: StaticPropInstance, data: Float32Array, o: number): void {
  const primary = p.primary ?? [1, 1, 1];
  const accent = p.accent ?? primary;
  data[o] = p.x;
  data[o + 1] = p.y;
  data[o + 2] = p.z;
  data[o + 3] = p.yaw ?? 0;
  data[o + 4] = p.sx ?? 1;
  data[o + 5] = p.sy ?? 1;
  data[o + 6] = p.sz ?? 1;
  data[o + 7] = p.hpFrac ?? 1;
  data[o + 8] = primary[0];
  data[o + 9] = primary[1];
  data[o + 10] = primary[2];
  data[o + 11] = p.flags ?? 0;
  data[o + 12] = accent[0];
  data[o + 13] = accent[1];
  data[o + 14] = accent[2];
  data[o + 15] = p.emissiveBoost ?? 0;
  data.set(p.turn ?? NO_TURN, o + 16);
}

/** Groups static world props by `meshId` and packs them into 80-byte GPU instances. */
export function packStaticPropInstances(
  props: readonly StaticPropInstance[],
): { data: Float32Array; batches: StaticPropBatch[] } {
  if (props.length === 0) return { data: new Float32Array(0), batches: [] };

  const byMesh = new Map<number, StaticPropInstance[]>();
  for (const prop of props) {
    const list = byMesh.get(prop.meshId) ?? [];
    list.push(prop);
    byMesh.set(prop.meshId, list);
  }

  const data = new Float32Array(props.length * STATIC_PROP_INSTANCE_FLOATS);
  const batches: StaticPropBatch[] = [];
  let cursor = 0;
  for (const [meshId, list] of byMesh) {
    const firstInstance = cursor;
    for (const p of list) {
      writeStaticPropInstance(p, data, cursor * STATIC_PROP_INSTANCE_FLOATS);
      cursor++;
    }
    batches.push({ meshId, firstInstance, count: list.length });
  }
  return { data, batches };
}

/** Converts live RTS structures from `HudSnapshot.rts.structures` into 3D static prop instances. */
export function structuresToStaticProps(
  structures: readonly StructureHud[],
  meshMap: Readonly<Record<number, StructureMeshBinding>>,
  originX: number,
  originZ: number,
  fieldWidthWorld: number,
  fieldDepthWorld: number,
  sampleHeight: (x: number, z: number) => number,
  factionPalette = DEFAULT_STRUCTURE_FACTION_COLORS,
): StaticPropInstance[] {
  const out: StaticPropInstance[] = [];
  for (const s of structures) {
    const binding = meshMap[s.def];
    if (!binding) continue;
    const x = originX + s.nx * fieldWidthWorld;
    const z = originZ + s.nz * fieldDepthWorld;
    const y = sampleHeight(x, z) + (binding.yOffset ?? 0);
    const scale = binding.scale ?? [1, 1, 1];
    const buildProgress = s.build_total > 0 ? Math.max(0.2, 1 - s.build_remaining / s.build_total) : 1;
    const hpFrac = s.max_health > 0 ? Math.max(0, Math.min(1, s.health / s.max_health)) : 1;
    const palette = factionPalette[s.faction % factionPalette.length] ?? DEFAULT_STRUCTURE_FACTION_COLORS[0]!;
    out.push({
      meshId: binding.meshId,
      x,
      y,
      z,
      yaw: binding.yaw ?? 0,
      sx: scale[0],
      sy: scale[1] * buildProgress,
      sz: scale[2],
      primary: palette.primary,
      accent: palette.accent,
      hpFrac,
    });
  }
  return out;
}

/** Most structures whose look is remembered. */
const MAX_STRUCTURE_LOOKS = 2048;

/** Terrain cells along one side of a scorch mark at most. Keep in sync with `DECAL_MAX_SIDE` in tactical.wgsl. */
const DECAL_MAX_SIDE = 32;

/** Vertices that cover the terrain cells under a scorch mark of `radius`, wherever in a cell its middle is. */
export function decalVertexCount(radius: number, cellSize: number): number {
  const side = Math.min(DECAL_MAX_SIDE, Math.ceil((2.2 * radius) / cellSize) + 1);
  return 6 * side * side;
}

/** A contact shadow's four triangles: its middle (0) and its corners. See `contact_vs` in tactical.wgsl. */
export const CONTACT_INDICES = new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1]);

function buildChunkIndices(widthSamples: number, depthSamples: number): Uint32Array {
  const qx = widthSamples - 1;
  const qz = depthSamples - 1;
  const indices = new Uint32Array(qx * qz * 6);
  let ptr = 0;
  for (let iz = 0; iz < qz; iz++) {
    for (let ix = 0; ix < qx; ix++) {
      const i00 = iz * widthSamples + ix;
      const i10 = i00 + 1;
      const i01 = i00 + widthSamples;
      const i11 = i01 + 1;
      indices[ptr++] = i00;
      indices[ptr++] = i01;
      indices[ptr++] = i10;
      indices[ptr++] = i10;
      indices[ptr++] = i01;
      indices[ptr++] = i11;
    }
  }
  return indices;
}

/**
 * Extracts the 6 normalized clip-space frustum planes (L, R, B, T, Near, Far)
 * from a column-major WebGPU `[0, 1]` Z view-projection matrix into `out` (24 floats).
 */
function extractFrustumPlanes(m: Float32Array, out: Float32Array): void {
  const m0 = m[0]!, m1 = m[1]!, m2 = m[2]!, m3 = m[3]!;
  const m4 = m[4]!, m5 = m[5]!, m6 = m[6]!, m7 = m[7]!;
  const m8 = m[8]!, m9 = m[9]!, m10 = m[10]!, m11 = m[11]!;
  const m12 = m[12]!, m13 = m[13]!, m14 = m[14]!, m15 = m[15]!;

  // Left: row3 + row0
  writeNormPlane(out, 0, m3 + m0, m7 + m4, m11 + m8, m15 + m12);
  // Right: row3 - row0
  writeNormPlane(out, 4, m3 - m0, m7 - m4, m11 - m8, m15 - m12);
  // Bottom: row3 + row1
  writeNormPlane(out, 8, m3 + m1, m7 + m5, m11 + m9, m15 + m13);
  // Top: row3 - row1
  writeNormPlane(out, 12, m3 - m1, m7 - m5, m11 - m9, m15 - m13);
  // Near (WebGPU z >= 0): row2
  writeNormPlane(out, 16, m2, m6, m10, m14);
  // Far (z <= w): row3 - row2
  writeNormPlane(out, 20, m3 - m2, m7 - m6, m11 - m10, m15 - m14);
}

function writeNormPlane(out: Float32Array, off: number, a: number, b: number, c: number, d: number): void {
  const invLen = 1 / (Math.hypot(a, b, c) || 1);
  out[off] = a * invLen;
  out[off + 1] = b * invLen;
  out[off + 2] = c * invLen;
  out[off + 3] = d * invLen;
}

/**
 * Recovers `[P00, P11, P10, P14]` of a symmetric `[0, 1]`-depth perspective projection from a combined
 * view-projection matrix. A depth-buffer value `d` lies `P14 / (d + P10)` in front of the camera.
 */
export function writeProjectionTerms(viewProj: Float32Array, out: Float32Array): void {
  const row = (r: number): [number, number, number, number] =>
    [viewProj[r]!, viewProj[r + 4]!, viewProj[r + 8]!, viewProj[r + 12]!];
  const [x, y, z, w] = [row(0), row(1), row(2), row(3)];
  // The view rotation has unit rows, and row 3 is minus its third
  out[0] = Math.hypot(x[0], x[1], x[2]);
  out[1] = Math.hypot(y[0], y[1], y[2]);
  const depthScale = -(z[0] * w[0] + z[1] * w[1] + z[2] * w[2]) / (w[0] ** 2 + w[1] ** 2 + w[2] ** 2);
  out[2] = depthScale;
  out[3] = z[3] + depthScale * w[3];
}

function isSphereInFrustum(planes: Float32Array, x: number, y: number, z: number, radius: number): boolean {
  for (let i = 0; i < 24; i += 4) {
    if (planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]! < -radius) {
      return false;
    }
  }
  return true;
}

function isAabbInFrustum(
  planes: Float32Array,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): boolean {
  for (let i = 0; i < 24; i += 4) {
    const a = planes[i]!;
    const b = planes[i + 1]!;
    const c = planes[i + 2]!;
    const d = planes[i + 3]!;
    const px = a >= 0 ? maxX : minX;
    const py = b >= 0 ? maxY : minY;
    const pz = c >= 0 ? maxZ : minZ;
    if (a * px + b * py + c * pz + d < 0) {
      return false;
    }
  }
  return true;
}

function matricesDiffer(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < 16; i++) {
    if (Math.abs(a[i]! - b[i]!) > 1e-5) return true;
  }
  return false;
}

/**
 * How far around its target a camera `distance` away gets sharp shadows: a fixed reach would leave a view
 * from high up with the coarse ones, in which a soldier's is too small to see. Never past `farRadius`.
 */
export function nearShadowRadius(distance: number, farRadius: number): number {
  const steps = Math.ceil(Math.log((distance * SHADOW_NEAR_REACH) / SHADOW_NEAR_RADIUS) / Math.log(SHADOW_NEAR_STEP) - 1e-6);
  return steps > 0 ? Math.min(SHADOW_NEAR_RADIUS * SHADOW_NEAR_STEP ** steps, farRadius) : SHADOW_NEAR_RADIUS;
}

/**
 * Builds a texel-snapped orthographic directional shadow view-projection matrix
 * centered around `(centerX, centerY, centerZ)` to eliminate shadow swimming when panning.
 * `higher` is how far the ground rises above the centre, all of which may cast a shadow there.
 */
function writeTexelSnappedLightViewProj(
  out: Float32Array,
  viewScratch: Float32Array,
  orthoScratch: Float32Array,
  centerX: number,
  centerY: number,
  centerZ: number,
  radius: number,
  sunDir: readonly [number, number, number],
  shadowTileSize: number,
  higher = 0,
): void {
  const sLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
  const sx = sunDir[0] / sLen;
  const sy = sunDir[1] / sLen;
  const sz = sunDir[2] / sLen;

  // Orthonormal light basis
  const zx = sx, zy = sy, zz = sz;
  let xx = zz, xy = 0, xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  // Project target into light space and snap to shadow-map cascade tile texel grid
  const texelWorld = (radius * 2) / shadowTileSize;
  const lx = Math.round((xx * centerX + xy * centerY + xz * centerZ) / texelWorld) * texelWorld;
  const ly = Math.round((yx * centerX + yy * centerY + yz * centerZ) / texelWorld) * texelWorld;
  const lz = zx * centerX + zy * centerY + zz * centerZ;

  // Reconstruct snapped world center
  const snapX = xx * lx + yx * ly + zx * lz;
  const snapY = xy * lx + yy * ly + zy * lz;
  const snapZ = xz * lx + yz * ly + zz * lz;

  const back = higher / Math.max(sy, 0.3);
  const dist = radius * 2.0 + back;
  const eyeX = snapX + sx * dist;
  const eyeY = snapY + sy * dist;
  const eyeZ = snapZ + sz * dist;

  viewScratch[0] = xx; viewScratch[1] = yx; viewScratch[2] = zx; viewScratch[3] = 0;
  viewScratch[4] = xy; viewScratch[5] = yy; viewScratch[6] = zy; viewScratch[7] = 0;
  viewScratch[8] = xz; viewScratch[9] = yz; viewScratch[10] = zz; viewScratch[11] = 0;
  viewScratch[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  viewScratch[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  viewScratch[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  viewScratch[15] = 1;

  const near = 1.0;
  const far = radius * 4.4 + back;
  const invSpan = 1 / (radius * 2);
  const invDepth = 1 / (near - far);

  orthoScratch.fill(0);
  orthoScratch[0] = 2 * invSpan;
  orthoScratch[5] = 2 * invSpan;
  orthoScratch[10] = invDepth;
  orthoScratch[14] = near * invDepth;
  orthoScratch[15] = 1;

  for (let col = 0; col < 4; col++) {
    const b0 = viewScratch[col * 4]!;
    const b1 = viewScratch[col * 4 + 1]!;
    const b2 = viewScratch[col * 4 + 2]!;
    const b3 = viewScratch[col * 4 + 3]!;
    out[col * 4] = orthoScratch[0]! * b0 + orthoScratch[12]! * b3;
    out[col * 4 + 1] = orthoScratch[5]! * b1 + orthoScratch[13]! * b3;
    out[col * 4 + 2] = orthoScratch[10]! * b2 + orthoScratch[14]! * b3;
    out[col * 4 + 3] = b3;
  }
}

function fillIdentityMatrices(out: Float32Array, matrixCount: number): void {
  out.fill(0);
  for (let i = 0; i < matrixCount; i++) {
    const off = i * 16;
    out[off] = 1;
    out[off + 5] = 1;
    out[off + 10] = 1;
    out[off + 15] = 1;
  }
}

/**
 * Re-expresses a static LOD in the normalized space its base mesh is drawn in. Each parsed GLB is
 * normalized to its own bounds, and skinned bases keep their proportions while static ones fill the
 * unit box, so without this an LOD would change size when it switches in. Wrecks of skinned bases are
 * drawn like static ones, without `keepProportions`.
 */
export function alignLodToBase(base: PbrMeshAsset, lod: PbrMeshAsset, keepProportions = isGpuSkinnable(base)): UnitMeshGeometry {
  const { indices } = lod;
  if (!base.normOffset || !base.normScale || !lod.normOffset || !lod.normScale) {
    return { vertices: lod.vertices, indices };
  }
  const uniformSpan = Math.max(...base.normScale, 1e-4);
  const vertices = lod.vertices.slice();
  for (let i = 0; i < vertices.length; i += UNIT_VERTEX_FLOATS) {
    for (let k = 0; k < 3; k++) {
      const model = vertices[i + k]! * lod.normScale[k]! + lod.normOffset[k]!;
      vertices[i + k] = (model - base.normOffset[k]!) / (keepProportions ? uniformSpan : base.normScale[k]!);
    }
    if (vertices[i + 8]! >= PART_BARREL) {
      vertices[i + 8] = barrelPartId((base.recoilTravel ?? lod.recoilTravel ?? 0) / (keepProportions ? uniformSpan : base.normScale[2]));
    }
  }
  return { vertices, indices };
}

/**
 * A rigid LOD of a skinned base in the vertex layout of its skinned meshes: no weights, which the shader
 * takes as rigid. Drawn this way it keeps the proportions and the turret axis of the base.
 */
function packRigidVertices({ vertices }: UnitMeshGeometry): Float32Array {
  const vCount = vertices.length / UNIT_VERTEX_FLOATS;
  const packed = new Float32Array(vCount * SKINNED_UNIT_VERTEX_FLOATS);
  for (let i = 0; i < vCount; i++) {
    packed.set(vertices.subarray(i * UNIT_VERTEX_FLOATS, (i + 1) * UNIT_VERTEX_FLOATS), i * SKINNED_UNIT_VERTEX_FLOATS);
  }
  return packed;
}

/** The far-away prism in the proportions of `base`. */
function buildProportionedImpostor(base: PbrMeshAsset): UnitMeshGeometry {
  const spans = base.normScale ?? [1, 1, 1];
  const longest = Math.max(...spans, 1e-4);
  return buildLod2ImpostorMesh(0.88 * spans[0] / longest, 0.86 * spans[1] / longest, 0.96 * spans[2] / longest);
}

function packSkinnedVertices(asset: PbrMeshAsset, gait: Gait | null): Float32Array {
  const useRawBind = Boolean(asset.rawBindVertices && asset.normOffset && asset.normScale);
  const src = useRawBind ? asset.rawBindVertices! : asset.vertices;
  const vCount = Math.floor(src.length / UNIT_VERTEX_FLOATS);
  const packed = new Float32Array(vCount * SKINNED_UNIT_VERTEX_FLOATS);
  const joints = asset.skinning?.joints;
  const weights = asset.skinning?.weights;
  // Heights of the normalized vertices in the model's skinned space, where its longest side is 1
  const heightScale = (asset.normScale?.[1] ?? 1) / Math.max(...(asset.normScale ?? [1]), 1e-4);

  for (let i = 0; i < vCount; i++) {
    const sOff = i * UNIT_VERTEX_FLOATS;
    const dOff = i * SKINNED_UNIT_VERTEX_FLOATS;
    if (gait) packed[dOff + 17] = groundWeight(gait, asset.vertices[sOff + 1]! * heightScale, legShare(gait, asset, i));
    const jOff = i * 4;
    packed[dOff] = src[sOff]!;
    packed[dOff + 1] = src[sOff + 1]!;
    packed[dOff + 2] = src[sOff + 2]!;
    packed[dOff + 3] = src[sOff + 3]!;
    packed[dOff + 4] = src[sOff + 4]!;
    packed[dOff + 5] = src[sOff + 5]!;
    packed[dOff + 6] = asset.vertices[sOff + 6]!;
    packed[dOff + 7] = asset.vertices[sOff + 7]!;
    packed[dOff + 8] = asset.vertices[sOff + 8]!;
    if (joints && weights && weights[jOff]! + weights[jOff + 1]! + weights[jOff + 2]! + weights[jOff + 3]! > 0) {
      packed[dOff + 9] = joints[jOff] ?? 0;
      packed[dOff + 10] = joints[jOff + 1] ?? 0;
      packed[dOff + 11] = joints[jOff + 2] ?? 0;
      packed[dOff + 12] = joints[jOff + 3] ?? 0;
      packed[dOff + 13] = weights[jOff] ?? 1;
      packed[dOff + 14] = weights[jOff + 1] ?? 0;
      packed[dOff + 15] = weights[jOff + 2] ?? 0;
      packed[dOff + 16] = weights[jOff + 3] ?? 0;
    } else {
      packed[dOff + 9] = 0;
      packed[dOff + 10] = 0;
      packed[dOff + 11] = 0;
      packed[dOff + 12] = 0;
      packed[dOff + 13] = 1;
      packed[dOff + 14] = 0;
      packed[dOff + 15] = 0;
      packed[dOff + 16] = 0;
    }
  }
  return packed;
}

/**
 * Fills all 16 pose banks (`clip * 4 + phase`, see `anim_bank` in `tactical.wgsl`) for one
 * skinned mesh. Phase buckets start a quarter of the clip apart. A pinned `overrideClip` puts the same
 * pose in every bank, so a previewed clip plays in step with its skeleton gizmo. Where each pose has the
 * turret bone follows the joints, for a skeleton that has one.
 */
export function evaluatePoseBanks(
  asset: PbrMeshAsset,
  scratch: SkinningScratch,
  timeSec: number,
  clipSlots: readonly number[],
  overrideClip: number | null,
  out: Float32Array,
): void {
  // Written once, as matching the clip names again every frame would be wasted
  const turretMode = asset.turretNode === undefined ? 0 : out[SKIN_TURRETS_AT + 3] || resolveTurretMode(asset);
  for (let bank = 0; bank < POSE_BANKS; bank++) {
    const phase = bank % ANIM_PHASES;
    const clipIdx = clipSlots[Math.floor(bank / ANIM_PHASES)]!;
    // Slots can share a clip: copy a bank that is already done instead of evaluating it again.
    const twin = overrideClip !== null ? 0 : clipSlots.indexOf(clipIdx) * ANIM_PHASES + phase;
    const turretAt = SKIN_TURRETS_AT + bank * 4;
    if (twin < bank) {
      out.copyWithin(bank * POSE_BANK_FLOATS, twin * POSE_BANK_FLOATS, (twin + 1) * POSE_BANK_FLOATS);
      if (turretMode > 0) out.copyWithin(turretAt, SKIN_TURRETS_AT + twin * 4, SKIN_TURRETS_AT + (twin + 1) * 4);
      continue;
    }
    const clip = asset.animations[overrideClip ?? clipIdx];
    const time = clip ? timeSec + (phase / ANIM_PHASES) * clip.duration : 0;
    writePose(asset, scratch, clip, time, out, bank * POSE_BANK_FLOATS, turretAt, turretMode);
  }
}

/**
 * Writes the joint matrices of `clip` at `timeSec` from float `at` on, and where the turret bone is then
 * from `turretAt` on.
 */
function writePose(
  asset: PbrMeshAsset,
  scratch: SkinningScratch,
  clip: GltfAnimationClip | undefined,
  timeSec: number,
  out: Float32Array,
  at: number,
  turretAt: number,
  turretMode: number,
): void {
  if (clip) sampleAnimationClip(clip, timeSec, scratch.trsPose);
  const worlds = computeNodeWorldMatrices(asset, scratch.trsPose, scratch.worldMatrices);
  computeGpuJointMatrices(asset, worlds, out, at);
  if (turretMode > 0) {
    const longest = Math.max(...(asset.normScale ?? [1]), 1e-4);
    for (let k = 0; k < 3; k++) out[turretAt + k] = (worlds[asset.turretNode! * 16 + 12 + k]! - (asset.normOffset?.[k] ?? 0)) / longest;
    out[turretAt + 3] = turretMode;
  }
}

/** Writes the fixed poses of the walk and run cycles, which units go through by the distance they cover. */
function writeStridePoses(asset: PbrMeshAsset, scratch: SkinningScratch, gait: Gait, out: Float32Array): void {
  const turretMode = asset.turretNode === undefined ? 0 : resolveTurretMode(asset);
  const sets = [[gait.walkClip, 0], [gait.runClip ?? gait.walkClip, gait.runShift]] as const;
  sets.forEach(([clipIndex, shift], set) => {
    const clip = asset.animations[clipIndex]!;
    for (let k = 0; k < STRIDE_POSES; k++) {
      const pose = set * STRIDE_POSES + k;
      const time = ((k / STRIDE_POSES + shift) % 1) * clip.duration;
      writePose(asset, scratch, clip, time, out, SKIN_STRIDE_AT + pose * POSE_BANK_FLOATS, SKIN_STRIDE_TURRETS_AT + pose * 4, turretMode);
    }
  });
}

type Texel = [number, number, number, number];

function unorm8(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

/** glTF factors are linear, but albedo and emissive textures are stored as sRGB. */
function srgb8(linear: number): number {
  return unorm8(linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
}

/**
 * 1x1 stand-ins for the textures a material lacks, so that flat-coloured materials need no shader
 * support. The MR texel's alpha of 255 tells `unit_fs` to use its roughness and metallic as they are.
 */
export function bakeMaterialTexels(mat: PbrMaterialData): { albedo: Texel; mr: Texel; emissive: Texel | null } {
  const [r, g, b] = mat.baseColorFactor;
  const [er, eg, eb] = mat.emissiveFactor;
  return {
    albedo: [srgb8(r), srgb8(g), srgb8(b), 255],
    mr: [255, unorm8(mat.roughnessFactor), unorm8(mat.metallicFactor), 255],
    emissive: er > 0 || eg > 0 || eb > 0 ? [srgb8(er), srgb8(eg), srgb8(eb), 255] : null,
  };
}

/**
 * Pairs each run of `lod`'s triangles with the base mesh's material of the same glTF index. Null when
 * the LOD was not authored with the same materials and has to be drawn with a single one.
 */
export function matchSubmeshes(
  lod: PbrMeshAsset,
  baseMaterialIndices: readonly number[],
): Array<{ firstIndex: number; indexCount: number; material: number }> | null {
  const draws = (lod.submeshes ?? [])
    .filter((s) => s.indexCount > 0)
    .map((s) => ({
      firstIndex: s.firstIndex,
      indexCount: s.indexCount,
      material: baseMaterialIndices.indexOf(s.materialIndex),
    }));
  return draws.length > 0 && draws.every((d) => d.material >= 0) ? draws : null;
}

/** Flashes and shock rings belong to the ground under the smoke; tracers and beams go over it. */
function isUnderParticles(vfxKind: number): boolean {
  return vfxKind === VFX_EXPLOSION || vfxKind === VFX_SHOCK_RING;
}

type ParticlePipelines = Pick<ParticleLayerDraw, 'particle' | 'flash' | 'depth' | 'solid'> & { heat: GPURenderPipeline };

/** Draws the battlefield. `createGame` makes and feeds one: `game.renderer`. */
export class WebGpuRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly device: GPUDevice;

  private readonly uniformBuffer: GPUBuffer;
  private readonly shadowFarUniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_BUFFER_FLOATS);
  private readonly shadowFarUniformData = new Float32Array(UNIFORM_BUFFER_FLOATS);
  private readonly shadowFrameBindGroup: GPUBindGroup;
  private readonly shadowFarBindGroup: GPUBindGroup;
  private readonly frameBgl: GPUBindGroupLayout;
  private readonly decalBgl: GPUBindGroupLayout;
  private frameBindGroup: GPUBindGroup;
  private readonly cloudTexture: GPUTexture;
  private readonly cloudSampler: GPUSampler;
  private readonly cloudDrift: [number, number] = [0, 0];

  private readonly auxBindGroupLayout: GPUBindGroupLayout;
  private readonly unitMatBindGroupLayout: GPUBindGroupLayout;
  private readonly skinBindGroupLayout: GPUBindGroupLayout;
  private readonly emptyBindGroup: GPUBindGroup;
  private readonly linearSampler: GPUSampler;
  /** For the textures of units and static props, which have mip levels and are often seen at a slant. */
  private readonly unitMatSampler: GPUSampler;
  private readonly shadowSampler: GPUSampler;
  private readonly whiteTexture: GPUTexture;
  private readonly defaultNormalTexture: GPUTexture;
  private readonly defaultMrTexture: GPUTexture;
  private readonly defaultEmissiveTexture: GPUTexture;
  /** `UnitMaterial` uniforms of `tactical.wgsl`, one for each kind of material and shared by all of that kind. */
  private readonly unitMaterialBuffers = new Map<string, GPUBuffer>();
  private readonly defaultUnitMatBindGroup: GPUBindGroup;

  private profileOverrides: QualityOverrides = {};
  private quality: GraphicsQuality = DEFAULT_GRAPHICS_QUALITY;
  private profile: GraphicsQualityProfile = GRAPHICS_QUALITY_PROFILES[DEFAULT_GRAPHICS_QUALITY];
  private shadowTexture: GPUTexture;
  private readonly lightViewProj = new Float32Array(16);
  private readonly lightViewProjFar = new Float32Array(16);
  private readonly prevLightViewProjFar = new Float32Array(16);
  private readonly lightViewScratch = new Float32Array(16);
  private readonly lightOrthoScratch = new Float32Array(16);
  private readonly shadowNearFrustumPlanes = new Float32Array(24);
  private readonly shadowFarFrustumPlanes = new Float32Array(24);
  private farShadowDirty = true;
  private lastFarShadowTimeSec = -1;

  private losTexture: GPUTexture;
  private losBindGroup: GPUBindGroup;
  private losWidth = 2;
  private losHeight = 2;

  private fowTexture: GPUTexture;
  private fowWidth = 2;
  private fowHeight = 2;
  private fogOfWarEnabled = false;

  // Shadow pipelines (strictly uniform-only bind group 0!)
  private readonly shadowTerrainPipeline: GPURenderPipeline;
  private readonly shadowObstaclePipeline: GPURenderPipeline;
  private readonly shadowUnitPipeline: GPURenderPipeline;
  private readonly shadowSkinnedUnitPipeline: GPURenderPipeline;
  private readonly shadowPropPipeline: GPURenderPipeline;
  private readonly shadowStaticPropPipeline: GPURenderPipeline;

  // Main HDR scene pipelines
  private readonly singleSamplePipelines: ScenePipelines;
  private readonly createMsaaPipelines: () => Promise<MsaaPipelines>;
  /** Compiled in the background once a preset asks for MSAA. */
  private msaaPipelines: MsaaPipelines | null = null;
  private msaaRequested = false;
  private readonly vfxPipeline: GPURenderPipeline;
  private readonly particleLayerPipeline: GPURenderPipeline;
  /** For drawing into the particle layer. */
  private readonly particlePipelines: ParticlePipelines;


  // Half-resolution ambient occlusion; the textures exist only while the preset uses them
  private readonly ssaoBindGroupLayout: GPUBindGroupLayout;
  private readonly ssaoPipeline: GPURenderPipeline;
  private readonly ssaoBlurPipeline: GPURenderPipeline;
  private readonly ssaoUniformBuffer: GPUBuffer;
  private readonly ssaoUniformData = new Float32Array(SSAO_UNIFORM_SIZE / 4);
  private ssaoTexture: GPUTexture | null = null;
  private ssaoBlurTexture: GPUTexture | null = null;
  private bgSsao: GPUBindGroup | null = null;
  private bgSsaoBlur: GPUBindGroup | null = null;

  // Post-processing (Bloom + FXAA + Tonemapping)
  private readonly postBindGroupLayout: GPUBindGroupLayout;
  private readonly bloomPipelines: BloomPipelines;
  private readonly compositePipeline: GPURenderPipeline;
  private readonly postUniformComposite: GPUBuffer;
  private readonly sunPass: SunPass;
  private readonly environment: EnvironmentMap;
  /** The view of `environment` in `frameBindGroup`. */
  private boundEnvironment: GPUTextureView | null = null;
  /** One colour, unless the theme has a grade. */
  private toneTexture: GPUTexture;
  private grade: ColorGrade | undefined;
  private hdrTexture: GPUTexture | null = null;
  /** Set while the scene is drawn with MSAA. */
  private msaa: MsaaTargets | null = null;
  private msaaAllowed = true;
  private bloom: Bloom | null = null;
  private bgComposite: GPUBindGroup | null = null;
  /** The same while hot air bends the view. */
  private bgCompositeHeat: GPUBindGroup | null = null;

  private terrainChunks: TerrainChunkGpu[] = [];
  public totalChunksRebuilt = 0;

  private readonly meshes = new Map<number, UnitMeshEntry>();
  private readonly fortificationMesh: GpuLodMesh;
  private readonly obstacleMeshes = new Map<number, GpuLodMesh>();
  private readonly staticPropMeshes = new Map<number, StaticPropMeshEntry>();
  private readonly obstacleGeometry = new Map<number, UnitMeshGeometry>();
  /** By static prop id, and by -1 - variant for obstacle meshes. */
  private readonly brokenMeshes = new Map<number, BrokenGpuMesh>();
  /** The latest registration asked for each static prop id; an older one still loading gives way. */
  private readonly staticPropRequests = new Map<number, number>();
  private destroyed = false;
  private readonly vfxQuadBuffer: GPUBuffer;

  // Units, culled and sorted into LOD buckets on the GPU. The buffers grow with the battle.
  private readonly unitPacker = new UnitPacker();
  private unitStride = RENDER_UNIT_STRIDE_FLOATS;
  /** Names over units, damage numbers and labels on the map, drawn over the finished picture. */
  public readonly text: WorldText;
  private readonly unitPlan = new UnitDrawPlan();
  private readonly hasMesh = new Uint8Array(MAX_MESH_SLOTS);
  private unitCount = 0;
  private unitBuffer: GPUBuffer;
  private prevUnitBuffer: GPUBuffer;
  private unitInterpAlpha = 1.0;
  private uploadedUnitsRef: Float32Array | null = null;
  private uploadedUnitsCount = -1;
  private uploadedUnitsKey = -1;
  private uploadedHadPrev = false;
  /** Number of unit buffer uploads performed (one per sim tick when `unitBufferVersion` is passed). */
  public unitBufferUploads = 0;
  private visibleIndexBuffer: GPUBuffer;
  private indirectArgsBuffer: GPUBuffer;
  private readonly bucketTableBuffer: GPUBuffer;
  private readonly cullParamsBuffer: GPUBuffer;
  private readonly cullStatsBuffer: GPUBuffer;
  private readonly cullParams = new ArrayBuffer(CULL_PARAMS_BYTES);
  private readonly cullParamsF32 = new Float32Array(this.cullParams);
  private readonly cullParamsU32 = new Uint32Array(this.cullParams);
  private readonly cullPipeline: GPUComputePipeline;
  private readonly unitBindGroupLayout: GPUBindGroupLayout;
  private unitBindGroup: GPUBindGroup;
  private cullBindGroup: GPUBindGroup;

  // Counters and timestamps on their way back from the GPU
  private readonly timestampQuerySet: GPUQuerySet | null;
  private readonly timestampResolveBuffer: GPUBuffer | null;
  private readonly frameReadbacks: FrameReadback[];
  private gpuFrameMs: number | null = null;

  private obstacleInstanceBuffer: GPUBuffer;
  private obstacleCap = 32;
  private obstacleCount = 0;
  private obstacleBoxes = new Float32Array(0);
  /** Indices of the obstacles that have fallen. */
  private fallenObstacles = new Set<number>();
  private obstacleBatches: ObstacleBatch[] = [];

  // First-class 3D static world props & RTS structure meshes (drawn via static_prop_vs + unit_fs)
  private staticPropInstanceBuffer: GPUBuffer | null = null;
  private staticPropBatches: StaticPropBatch[] = [];
  private readonly felling = new PropFelling((meshId) => this.propShape(meshId));
  /** The props in the instance buffer, and where each breakable one sits: found when one first moves. */
  private uploadedProps: readonly StaticPropInstance[] = [];
  private breakableSlots: Map<StaticPropInstance, number> | null = null;
  private readonly movedProp = new Float32Array(STATIC_PROP_INSTANCE_FLOATS);
  private readonly propShapes = new WeakMap<UnitMeshGeometry, PropShape>();
  private stumpInstanceBuffer: GPUBuffer | null = null;
  private stumpBatches: StaticPropBatch[] = [];
  private landmarkProps: StaticPropInstance[] = [];
  private mapProps: StaticPropInstance[] = [];
  private structureProps: StaticPropInstance[] = [];
  private deckProps: StaticPropInstance[] = [];
  /** Every deck there has been, as the wreckage of a fallen one is still drawn with its mesh. */
  private readonly deckMeshes = new Map<number, UnitMeshGeometry>();
  private deckMaterials: ReadonlyMap<DeckSurface, LoadedDeckMaterial> = new Map();
  private deckMaterialRequest = 0;
  /** Boxes of `DeckScene.cleared`. */
  private deckGround: Float32Array = new Float32Array(0);
  private bridges: DeckScene['bridges'] = [];
  /** Heights the legs are fitted to where there are bridges; `decalTerrain` without. */
  private footingTerrain: GPUTexture | null = null;
  /** How each structure was drawn last, as a destroyed one may have left the props before its pieces are made. */
  private readonly structureLooks = new Map<string, StaticPropInstance>();
  private structureMeshMap: Readonly<Record<number, StructureMeshBinding>> = {};

  // Fading corpses & burning vehicle wrecks (drawn via static_prop_vs using each unit's static LOD)
  private wreckInstanceBuffer: GPUBuffer | null = null;
  private debrisInstanceBuffer: GPUBuffer | null = null;
  private debrisBatches: StaticPropBatch[] = [];
  private wreckBatches: StaticPropBatch[] = [];
  /** Fallen soldiers, drawn along with the wrecks. */
  private ragdollLayer!: RagdollLayer;
  /** The animation time of the last frame drawn. */
  private animClock = 0;

  // Data-driven biome & atmosphere theme
  private theme: BiomeTheme = BIOME_THEMES.temperate;
  private bouldersEnabled = BIOME_THEMES.temperate.bouldersEnabled;
  private foliageEnabled = BIOME_THEMES.temperate.foliageEnabled;

  // Environment props. `scatteredProps` are as first placed; the batches hold them fitted to the
  // current ground and obstacles.
  private readonly propBatches: Record<PropKind, PropBatch>;
  private propsEnabled = true;
  private propField: PropField | null = null;
  private scatteredProps: PropSet | null = null;
  private propsDirty = false;
  private propsRefreshImmediate = true;
  private lastPropRefreshSec = -1;

  // Zero-alloc VFX + persistent ground decal + dynamic point light scratch buffers
  private vfxInstanceBuffer: GPUBuffer;
  private vfxCap = 1024;
  private vfxScratch = new Float32Array(1024 * VFX_STRIDE_FLOATS);
  private vfxCount = 0;
  /** How many of them, first in the buffer, lie under the particles. */
  private vfxUnderCount = 0;

  private decalInstanceBuffer: GPUBuffer;
  private decalCap = 256;
  private decalScratch = new Float32Array(256 * VFX_STRIDE_FLOATS);
  private decalCount = 0;
  /** Of the largest live mark: every mark is drawn with as many. */
  private decalVertices = 0;
  private contactIndexBuffer!: GPUBuffer;
  private decalTerrain: GPUTexture | null = null;
  private decalBindGroup: GPUBindGroup | null = null;

  private readonly particleGpu: ParticleGpu;

  // The game's lights, those of the effects in the last VFX upload, and what is drawn of both
  private readonly lightSet = new LightSet();
  private readonly effectLights = new Float32Array(MAX_LIGHTS * LIGHT_FLOATS);
  private effectLightCount = 0;
  private readonly lightData = new Float32Array(MAX_LIGHTS * LIGHT_FLOATS);
  private readonly lightCells = new Uint32Array(LIGHT_CELL_WORDS);
  private lightGrid: LightGrid = lightGridFor(0, 0, 128, 128);
  private lightCount = 0;
  private lightsStale = true;
  private readonly lampShadows: LightShadows;
  // The instances on the CPU, from which each lamp picks its casters
  private obstacleData: Float32Array = new Float32Array(0);
  private staticPropData: Float32Array = new Float32Array(0);
  private wreckData: Float32Array = new Float32Array(0);
  private debrisData: Float32Array = new Float32Array(0);
  /** Which of `effectLights` are explosions. */
  private readonly explosionLights: number[] = [];
  private readonly lightBuffer: GPUBuffer;
  private readonly lightCellBuffer: GPUBuffer;
  // Time of day, weather, and what they make of the theme in the frame being drawn
  private timeOfDay: number | null = null;
  private readonly weatherState = new WeatherState();
  private lastRenderSec: number | null = null;
  private atmosphere: Atmosphere = fixedAtmosphere(BIOME_THEMES.temperate);
  private exposure = this.atmosphere.exposure;

  // Zero-alloc overlay line vertex scratch
  private overlayVertexBuffer: GPUBuffer;
  private overlayCapVerts = 4096;
  private overlayScratch = new Float32Array(4096 * OVERLAY_VERTEX_FLOATS);
  private overlayFloatCount = 0;
  private overlayVertCount = 0;

  // Order lines, as the simulation wrote them: `order_line_vs` turns each into a line and a ring.
  private orderLineBuffer: GPUBuffer | null = null;
  private orderLineCount = 0;
  private uploadedOrderLines: Float32Array | null = null;
  private uploadedOrderLinesKey = -1;

  // Dedicated 3D Rig Studio skeleton gizmo line buffer (depth-always overlay)
  private rigGizmoVertexBuffer: GPUBuffer;
  private rigGizmoCapVerts = 512;
  private rigGizmoVertCount = 0;

  // Frustum & camera state for culling + LOD distance bucketing
  private readonly lastViewProj = new Float32Array(16);

  private readonly shapePlanes = new Float32Array(24);
  /** Lines, rings, triangles and domes of this frame. Call `shapes.clear()` before adding them. */
  public readonly shapes = new ShapeList(
    (x, y, z, radius) => !this.hasCamera || isSphereInFrustum(this.shapePlanes, x, y, z, radius),
  );
  private readonly shapeLines: { buffer: GPUBuffer | null } = { buffer: null };
  private readonly shapeTriangles: { buffer: GPUBuffer | null } = { buffer: null };
  private readonly lastCameraEye = new Float32Array(3);
  private hasCamera = false;
  private readonly cullFrustumPlanes = new Float32Array(24);
  private readonly renderFrustumPlanes = new Float32Array(24);

  // Per-frame stats for Wave 2 profiler HUD
  private readonly frameStats: FrameRenderStats = {
    drawCalls: 0,
    visibleUnits: 0,
    culledUnits: 0,
    visibleChunks: 0,
    vfx: 0,
    particles: 0,
    particleCapacity: GPU_MAX_PARTICLES,
    decals: 0,
  };

  private adapterLabel = FALLBACK_ADAPTER_LABEL;
  private depthTexture: GPUTexture | null = null;
  private reflections!: Reflections;
  private width = 1;
  private height = 1;
  // The 3D scene may be drawn smaller than the canvas, which the composite pass then scales up
  private renderScale = 1;
  private sceneWidth = 1;
  private sceneHeight = 1;

  private gridMode: GridMode = 0;
  private losOverlayEnabled = false;
  private orderOverlayEnabled = true;
  private waterEnabled = true;
  private waterLevel = -1.8;
  /** Surface of the simulation's own water, which takes the place of the theme's. */
  private simWater: number | null = null;

  private cellSize = 2.0;
  private minHeight = 0.0;
  private maxHeight = 16.0;
  private originX = 0.0;
  private originZ = 0.0;
  private fieldWidthWorld = 128.0;
  private fieldDepthWorld = 128.0;
  private fogStart = 140.0;
  private fogEnd = 380.0;

  private constructor(
    canvas: HTMLCanvasElement,
    context: GPUCanvasContext,
    device: GPUDevice,
    uniformBuffer: GPUBuffer,
    shadowFarUniformBuffer: GPUBuffer,
    shadowFrameBindGroup: GPUBindGroup,
    shadowFarBindGroup: GPUBindGroup,
    frameBgl: GPUBindGroupLayout,
    decalBgl: GPUBindGroupLayout,
    auxBindGroupLayout: GPUBindGroupLayout,
    private readonly groundPaintGpu: GroundPaintGpu,
    unitMatBindGroupLayout: GPUBindGroupLayout,
    skinBindGroupLayout: GPUBindGroupLayout,
    unitBindGroupLayout: GPUBindGroupLayout,
    emptyBindGroup: GPUBindGroup,
    postBindGroupLayout: GPUBindGroupLayout,
    particleGpu: ParticleGpu,
    ssaoBindGroupLayout: GPUBindGroupLayout,
    shadowSampler: GPUSampler,
    linearSampler: GPUSampler,
    singleSamplePipelines: ScenePipelines,
    createMsaaPipelines: () => Promise<MsaaPipelines>,
    pipelines: {
      shadowTerrain: GPURenderPipeline;
      shadowObstacle: GPURenderPipeline;
      shadowUnit: GPURenderPipeline;
      shadowSkinnedUnit: GPURenderPipeline;
      shadowProp: GPURenderPipeline;
      shadowStaticProp: GPURenderPipeline;
      vfx: GPURenderPipeline;
      particleLayer: GPURenderPipeline;
      particle: GPURenderPipeline;
      heat: GPURenderPipeline;
      flash: GPURenderPipeline;
      layerDepth: GPURenderPipeline;
      layerSolid: GPURenderPipeline;
      cull: GPUComputePipeline;
      bloom: BloomPipelines;
      sun: SunPass;
      environment: EnvironmentMap;
      composite: GPURenderPipeline;
      ssao: GPURenderPipeline;
      ssaoBlur: GPURenderPipeline;
    },
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.uniformBuffer = uniformBuffer;
    this.shadowFarUniformBuffer = shadowFarUniformBuffer;
    this.shadowFrameBindGroup = shadowFrameBindGroup;
    this.shadowFarBindGroup = shadowFarBindGroup;
    this.frameBgl = frameBgl;
    const storage = (label: string, size: number): GPUBuffer =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.lightBuffer = storage('Point Lights', MAX_LIGHTS * LIGHT_FLOATS * 4);
    this.lightCellBuffer = storage('Light Grid', LIGHT_CELL_WORDS * 4);
    this.lampShadows = new LightShadows(device, UNIFORM_BUFFER_FLOATS);
    this.decalBgl = decalBgl;
    this.auxBindGroupLayout = auxBindGroupLayout;
    this.unitMatBindGroupLayout = unitMatBindGroupLayout;
    this.skinBindGroupLayout = skinBindGroupLayout;
    this.text = new WorldText(device, navigator.gpu.getPreferredCanvasFormat());
    this.unitBindGroupLayout = unitBindGroupLayout;
    this.emptyBindGroup = emptyBindGroup;
    this.postBindGroupLayout = postBindGroupLayout;
    this.ssaoBindGroupLayout = ssaoBindGroupLayout;
    this.shadowTexture = this.createShadowAtlas();
    this.shadowSampler = shadowSampler;
    this.linearSampler = linearSampler;
    this.unitMatSampler = device.createSampler({
      label: 'Unit Material Sampler',
      // What glTF means when a file names no wrapping
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 4,
    });

    this.shadowTerrainPipeline = pipelines.shadowTerrain;
    this.shadowObstaclePipeline = pipelines.shadowObstacle;
    this.shadowUnitPipeline = pipelines.shadowUnit;
    this.shadowSkinnedUnitPipeline = pipelines.shadowSkinnedUnit;
    this.shadowPropPipeline = pipelines.shadowProp;
    this.shadowStaticPropPipeline = pipelines.shadowStaticProp;
    this.singleSamplePipelines = singleSamplePipelines;
    this.createMsaaPipelines = createMsaaPipelines;
    this.vfxPipeline = pipelines.vfx;
    this.particleLayerPipeline = pipelines.particleLayer;
    this.particlePipelines = { particle: pipelines.particle, flash: pipelines.flash, depth: pipelines.layerDepth, solid: pipelines.layerSolid, heat: pipelines.heat };
    this.particleGpu = particleGpu;
    this.cullPipeline = pipelines.cull;
    this.bloomPipelines = pipelines.bloom;
    this.sunPass = pipelines.sun;
    this.environment = pipelines.environment;
    this.toneTexture = this.createToneTexture(null);
    this.compositePipeline = pipelines.composite;
    this.ssaoPipeline = pipelines.ssao;
    this.ssaoBlurPipeline = pipelines.ssaoBlur;

    this.postUniformComposite = this.createUniformBuffer('Post Composite UB', POST_UNIFORM_SIZE);
    this.ssaoUniformBuffer = this.createUniformBuffer('SSAO UB', SSAO_UNIFORM_SIZE);

    // 1x1 default PBR fallback textures (white albedo, flat normal, A=0 MR sentinel for procedural defaults, black emissive)
    this.whiteTexture = this.createSolid1x1Texture('Default White Albedo', 'rgba8unorm-srgb', [255, 255, 255, 255]);
    this.defaultNormalTexture = this.createSolid1x1Texture('Default Flat Normal', 'rgba8unorm', [128, 128, 255, 255]);
    this.defaultMrTexture = this.createSolid1x1Texture('Default MetallicRoughness', 'rgba8unorm', [255, 140, 40, 0]);
    this.defaultEmissiveTexture = this.createSolid1x1Texture('Default Black Emissive', 'rgba8unorm-srgb', [0, 0, 0, 255]);
    this.defaultUnitMatBindGroup = this.createUnitMatBindGroup(
      this.whiteTexture,
      this.defaultNormalTexture,
      this.defaultMrTexture,
      this.defaultEmissiveTexture,
    );

    this.losTexture = this.createR8Texture('LOS Overlay Texture', 2, 2, 0);
    this.losBindGroup = this.createAuxBindGroup(this.losTexture);

    this.fowTexture = this.createR8Texture('Fog of War Texture', 2, 2, 255);
    this.cloudTexture = this.createCloudTexture();
    this.cloudSampler = this.device.createSampler({
      addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    });
    this.environment.attach(this.cloudTexture.createView(), this.cloudSampler);
    this.frameBindGroup = this.createFrameBindGroup();

    // Built-in 3-tier LOD procedural kitbash meshes (codes 0..5)
    for (let code = 0; code <= 5; code++) {
      this.registerUnitLodSet(code, buildUnitLodSet(code));
    }

    this.fortificationMesh = this.uploadLodMesh('Obstacle Fortification', FORTIFICATION);
    this.propBatches = {
      boulder: { mesh: this.uploadLodMesh('Prop Boulder', buildBoulderMesh()), instanceBuffer: null, count: 0 },
      foliage: { mesh: this.uploadLodMesh('Prop Foliage', buildFoliageTuftMesh()), instanceBuffer: null, count: 0 },
    };

    const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    this.vfxQuadBuffer = this.createVertexBuffer('VFX Quad VB', quadVerts);

    this.unitBuffer = this.createUnitBuffer(256);
    this.prevUnitBuffer = this.createPrevUnitBuffer(256);
    this.visibleIndexBuffer = this.createVisibleIndexBuffer(2048);
    this.contactIndexBuffer = device.createBuffer({
      label: 'Contact Shadow Fan', size: CONTACT_INDICES.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.contactIndexBuffer, 0, CONTACT_INDICES.buffer, 0, CONTACT_INDICES.byteLength);
    this.indirectArgsBuffer = this.createIndirectArgsBuffer(64);
    this.bucketTableBuffer = device.createBuffer({
      label: 'Unit Bucket Table',
      size: BUCKET_TABLE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.cullParamsBuffer = this.createUniformBuffer('Unit Cull UB', CULL_PARAMS_BYTES);
    this.cullStatsBuffer = device.createBuffer({
      label: 'Unit Cull Stats',
      size: CULL_STATS_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.unitBindGroup = this.createUnitBindGroup();
    this.cullBindGroup = this.createCullBindGroup();

    const canTime = device.features.has('timestamp-query');
    this.timestampQuerySet = canTime
      ? device.createQuerySet({ label: 'Frame Timestamps', type: 'timestamp', count: 2 })
      : null;
    this.timestampResolveBuffer = canTime
      ? device.createBuffer({
          label: 'Frame Timestamps Resolved',
          size: FRAME_TIMESTAMP_BYTES,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    this.frameReadbacks = Array.from({ length: FRAME_READBACK_SLOTS }, (_, i) => ({
      buffer: device.createBuffer({
        label: `Frame Readback ${i}`,
        size: CULL_STATS_BYTES + FRAME_TIMESTAMP_BYTES,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
      busy: false,
    }));
    this.obstacleInstanceBuffer = device.createBuffer({
      label: 'Obstacle Instance Buffer',
      size: this.obstacleCap * OBSTACLE_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.vfxInstanceBuffer = device.createBuffer({
      label: 'VFX Instance Buffer',
      size: this.vfxCap * VFX_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.decalInstanceBuffer = device.createBuffer({
      label: 'Decal Instance Buffer',
      size: this.decalCap * VFX_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.overlayVertexBuffer = device.createBuffer({
      label: 'Overlay Vertex Buffer',
      size: this.overlayCapVerts * OVERLAY_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.rigGizmoVertexBuffer = device.createBuffer({
      label: 'Rig Gizmo Vertex Buffer',
      size: this.rigGizmoCapVerts * OVERLAY_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    writeTexelSnappedLightViewProj(
      this.lightViewProj,
      this.lightViewScratch,
      this.lightOrthoScratch,
      0, 4, 0, SHADOW_NEAR_RADIUS, this.theme.sunDir, this.profile.shadowTileSize,
    );
    writeTexelSnappedLightViewProj(
      this.lightViewProjFar,
      this.lightViewScratch,
      this.lightOrthoScratch,
      0, 4, 0, SHADOW_FAR_RADIUS, this.theme.sunDir, this.profile.shadowTileSize,
    );
    this.resize();
  }

  /** Name of the graphics adapter in use, as far as the browser reveals it. */
  public getAdapterLabel(): string {
    return this.adapterLabel;
  }

  /** Painted ground layers, for looks only. */
  public get groundPaint(): GroundPaint {
    return this.groundPaintGpu.paint;
  }

  /** Exposes the underlying WebGPU device for external asset loaders (e.g. AssetManager). */
  public getDevice(): GPUDevice {
    return this.device;
  }

  private createSolid1x1Texture(
    label: string,
    format: GPUTextureFormat,
    rgba: [number, number, number, number],
  ): GPUTexture {
    const tex = this.device.createTexture({
      label,
      size: { width: 1, height: 1 },
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: tex },
      new Uint8Array(rgba),
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1 },
    );
    return tex;
  }

  private createShadowAtlas(): GPUTexture {
    const tile = this.profile.shadowTileSize;
    return this.device.createTexture({
      label: `2-Cascade Directional Shadow Array (${tile}x${tile}x2)`,
      size: { width: tile, height: tile, depthOrArrayLayers: 2 },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  private createUniformBuffer(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  private createUnitBuffer(units: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'Packed Unit Buffer',
      size: units * PACKED_UNIT_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private createPrevUnitBuffer(units: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'Packed Prev-Pose Unit Buffer',
      size: units * PACKED_PREV_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  private createVisibleIndexBuffer(slots: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'Visible Unit Indices',
      size: slots * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX,
    });
  }

  private createIndirectArgsBuffer(draws: number): GPUBuffer {
    return this.device.createBuffer({
      label: 'Unit Indirect Draw Args',
      size: draws * INDIRECT_ARGS_BYTES,
      // COPY_SRC lets `scripts/webgpu-smoke.ts` check the counts
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  private createUnitBindGroup(): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Packed Units + Prev-Pose BG',
      layout: this.unitBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.unitBuffer } },
        { binding: 1, resource: { buffer: this.prevUnitBuffer } },
        // Legs are fitted to it; the one texel stand-in turns that off until there is a terrain
        { binding: 2, resource: (this.footingTerrain ?? this.decalTerrain ?? this.whiteTexture).createView() },
      ],
    });
  }

  private createCullBindGroup(): GPUBindGroup {
    const buffers = [
      this.cullParamsBuffer, this.unitBuffer, this.bucketTableBuffer,
      this.indirectArgsBuffer, this.visibleIndexBuffer, this.cullStatsBuffer,
      this.prevUnitBuffer,
    ];
    return this.device.createBindGroup({
      label: 'Unit Cull BG',
      layout: this.cullPipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  private createR8Texture(label: string, w: number, h: number, fillByte: number): GPUTexture {
    const tex = this.device.createTexture({
      label,
      size: { width: w, height: h },
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const init = new Uint8Array(w * h);
    init.fill(fillByte);
    this.device.queue.writeTexture(
      { texture: tex },
      init,
      { bytesPerRow: w, rowsPerImage: h },
      { width: w, height: h },
    );
    return tex;
  }

  private createCloudTexture(): GPUTexture {
    const levels = Math.log2(CLOUD_MAP_SIZE) - 2;
    const texture = this.device.createTexture({
      label: 'Cloud Map',
      size: { width: CLOUD_MAP_SIZE, height: CLOUD_MAP_SIZE },
      format: 'r8unorm',
      mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    let map = bakeCloudMap();
    for (let level = 0, size = CLOUD_MAP_SIZE; level < levels; level++, size >>= 1) {
      if (level > 0) map = halveCloudMap(map, size * 2);
      this.device.queue.writeTexture({ texture, mipLevel: level }, map, { bytesPerRow: size, rowsPerImage: size }, { width: size, height: size });
    }
    return texture;
  }

  private createFrameBindGroup(): GPUBindGroup {
    this.boundEnvironment = this.environment.view;
    return this.device.createBindGroup({
      label: 'Frame + Shadow + FOW BG',
      layout: this.frameBgl,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.shadowSampler },
        { binding: 2, resource: this.shadowTexture.createView({ dimension: '2d-array', baseArrayLayer: 0, arrayLayerCount: 2 }) },
        { binding: 3, resource: this.linearSampler },
        { binding: 4, resource: this.fowTexture.createView() },
        { binding: 5, resource: { buffer: this.lightBuffer } },
        { binding: 6, resource: { buffer: this.lightCellBuffer } },
        { binding: 7, resource: this.cloudTexture.createView() },
        { binding: 8, resource: this.cloudSampler },
        ...this.lampShadows.bindings(),
        { binding: 11, resource: this.boundEnvironment },
      ],
    });
  }

  private createAuxBindGroup(texture: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Aux Texture BindGroup',
      layout: this.auxBindGroupLayout,
      entries: [
        { binding: 0, resource: this.linearSampler },
        { binding: 1, resource: texture.createView() },
      ],
    });
  }

  private createUnitMatBindGroup(
    albedoTex: GPUTexture,
    normalTex: GPUTexture,
    mrTex: GPUTexture,
    emissiveTex: GPUTexture,
    hasAlbedoMap = false,
    teamColor?: PbrMaterialData['teamColor'],
    occlusion = 0,
  ): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'Unit PBR Material BindGroup',
      layout: this.unitMatBindGroupLayout,
      entries: [
        { binding: 0, resource: this.unitMatSampler },
        { binding: 1, resource: albedoTex.createView() },
        { binding: 2, resource: normalTex.createView() },
        { binding: 3, resource: mrTex.createView() },
        { binding: 4, resource: emissiveTex.createView() },
        { binding: 5, resource: { buffer: this.unitMaterialBuffer(hasAlbedoMap, teamColor, occlusion) } },
      ],
    });
  }

  private unitMaterialBuffer(hasAlbedoMap: boolean, teamColor: PbrMaterialData['teamColor'], occlusion: number): GPUBuffer {
    const kind = `${hasAlbedoMap ? 'textured' : 'plain'}, team colour: ${teamColor ?? 'unmarked'}, occlusion: ${occlusion}`;
    let buffer = this.unitMaterialBuffers.get(kind);
    if (!buffer) {
      buffer = this.device.createBuffer({
        label: `Unit Material (${kind})`,
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(buffer, 0, new Uint32Array([hasAlbedoMap ? 1 : 0, teamColor === 'alpha' ? 2 : teamColor ? 1 : 0]));
      this.device.queue.writeBuffer(buffer, 8, new Float32Array([occlusion]));
      this.unitMaterialBuffers.set(kind, buffer);
    }
    return buffer;
  }

  private createVertexBuffer(label: string, data: Float32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({ label, size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  private createIndexBuffer32(label: string, data: Uint32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({ label, size, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  /** `ranges` are the runs of triangles that get drawn on their own, such as an asset's submeshes. */
  private uploadLodMesh(label: string, geometry: UnitMeshGeometry, ranges?: readonly IndexRange[]): GpuLodMesh {
    const indices = orderForVertexReuse(geometry.indices, geometry.vertices.length / UNIT_VERTEX_FLOATS, ranges);
    return {
      vertexBuffer: this.createVertexBuffer(`${label} VB`, geometry.vertices),
      indexBuffer: this.createIndexBuffer32(`${label} IB`, indices),
      indexCount: geometry.indices.length,
    };
  }

  /** `vertices` are packed by `packSkinnedVertices` or `packRigidVertices`. */
  private uploadSkinnedMesh(label: string, asset: Pick<PbrMeshAsset, 'indices' | 'submeshes'>, vertices: Float32Array): GpuLodMesh {
    const indices = orderForVertexReuse(asset.indices, vertices.length / SKINNED_UNIT_VERTEX_FLOATS, asset.submeshes);
    return {
      vertexBuffer: this.createVertexBuffer(`${label} VB`, vertices),
      indexBuffer: this.createIndexBuffer32(`${label} IB`, indices),
      indexCount: asset.indices.length,
      isSkinned: true,
    };
  }

  private destroyMeshEntry(entry: UnitMeshEntry): void {
    const seenVb = new Set<GPUBuffer>();
    const seenIb = new Set<GPUBuffer>();
    for (const lod of entry.wreck ? [...entry.lods, entry.wreck] : entry.lods) {
      if (!seenVb.has(lod.vertexBuffer)) {
        seenVb.add(lod.vertexBuffer);
        lod.vertexBuffer.destroy();
      }
      if (!seenIb.has(lod.indexBuffer)) {
        seenIb.add(lod.indexBuffer);
        lod.indexBuffer.destroy();
      }
    }
    entry.albedoTexture?.destroy();
    entry.normalTexture?.destroy();
    entry.mrTexture?.destroy();
    entry.emissiveTexture?.destroy();
    for (const texture of new Set(entry.materials.flatMap((m) => m.textures))) texture.destroy();
    entry.jointBuffer?.destroy();
  }

  /**
   * Registers a full 3-tier LOD set for a unit mesh code. An asset with authored materials passes them in
   * `materials` instead of `customTex` and `extraTextures`.
   */
  public registerUnitLodSet(
    meshCode: number,
    lodSet: UnitLodSet,
    customTex: GPUTexture | null = null,
    pbrAsset?: PbrMeshAsset,
    extraTextures?: PbrExtraTextures,
    extraLods: PbrExtraLods = {},
    materials: UnitMaterial[] = [],
  ): void {
    const prev = this.meshes.get(meshCode);
    if (prev) this.destroyMeshEntry(prev);

    const normalTex = extraTextures?.normalTexture ?? null;
    const mrTex = extraTextures?.mrTexture ?? null;
    const emissiveTex = extraTextures?.emissiveTexture ?? null;
    const hasCustomMat = Boolean(customTex || normalTex || mrTex || emissiveTex);
    const bindGroup = hasCustomMat
      ? this.createUnitMatBindGroup(
          customTex ?? this.whiteTexture,
          normalTex ?? this.defaultNormalTexture,
          mrTex ?? this.defaultMrTexture,
          emissiveTex ?? this.defaultEmissiveTexture,
        )
      : materials[0]?.bindGroup ?? this.defaultUnitMatBindGroup;

    const withSubmeshes = (mesh: GpuLodMesh, source: PbrMeshAsset | undefined): GpuLodMesh => {
      const draws = source && materials.length > 1 ? matchSubmeshes(source, materials.map((m) => m.materialIndex)) : null;
      const submeshes = draws?.map(({ material, ...range }) => ({ ...range, bindGroup: materials[material]!.bindGroup }));
      return { ...mesh, submeshes };
    };
    const clipSlots = resolveCanonicalClipIndices(pbrAsset?.animations ?? []);
    const hasAuthoredLod2 = Boolean(extraLods.lod2);
    this.unitPacker.strides.setMesh(meshCode, null);

    if (pbrAsset && isGpuSkinnable(pbrAsset)) {
      const skinScratch = createSkinningScratch(pbrAsset);
      const gait = analyzeGait(pbrAsset, skinScratch, clipSlots[1]!);
      const skinnedLod0 = withSubmeshes(this.uploadSkinnedMesh(`Unit Mesh ${meshCode} Skinned LOD0`, pbrAsset, packSkinnedVertices(pbrAsset, gait)), pbrAsset);
      // LOD1 shares LOD0's joint matrices when its skeleton matches, otherwise it is rigid, like LOD2.
      const sharesSkeleton = extraLods.lod1
        && isGpuSkinnable(extraLods.lod1)
        && extraLods.lod1.skins[0]!.joints.length === pbrAsset.skins[0]!.joints.length;
      const lod1 = !extraLods.lod1
        ? skinnedLod0
        : withSubmeshes(
            sharesSkeleton
              ? this.uploadSkinnedMesh(`Unit Mesh ${meshCode} Skinned LOD1`, extraLods.lod1, packSkinnedVertices(extraLods.lod1, gait))
              : this.uploadSkinnedMesh(`Unit Mesh ${meshCode} LOD1`, extraLods.lod1, packRigidVertices(lodSet.lod1)),
            extraLods.lod1,
          );
      const lod2 = withSubmeshes(
        this.uploadSkinnedMesh(`Unit Mesh ${meshCode} LOD2`, { indices: lodSet.lod2.indices, submeshes: extraLods.lod2?.submeshes }, packRigidVertices(lodSet.lod2)),
        extraLods.lod2,
      );
      // Without far models it is the model itself, as it stands in its bind pose
      const wreckLod = (sharesSkeleton ? extraLods.lod2 : extraLods.lod1 ?? extraLods.lod2) ?? extraLods.lod1 ?? pbrAsset;
      const wreck = withSubmeshes(
        this.uploadLodMesh(`Unit Mesh ${meshCode} Wreck`, alignLodToBase(pbrAsset, wreckLod, false), wreckLod.submeshes),
        wreckLod,
      );

      const jointBuffer = this.device.createBuffer({
        label: `Unit Mesh ${meshCode} Skin Joint Matrices`,
        size: SKIN_PALETTE_FLOATS * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const skinBindGroup = this.device.createBindGroup({
        label: `Unit Mesh ${meshCode} Skin BG`,
        layout: this.skinBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: jointBuffer } }],
      });

      const gpuJointMatrices = new Float32Array(SKIN_PALETTE_FLOATS);
      fillIdentityMatrices(gpuJointMatrices, POSE_BANKS * MAX_SKIN_JOINTS);

      // Initialize every bank so skinned meshes render cleanly immediately (with 0 clips, in bind pose)
      evaluatePoseBanks(pbrAsset, skinScratch, 0, clipSlots, null, gpuJointMatrices);
      if (gait) writeStridePoses(pbrAsset, skinScratch, gait, gpuJointMatrices);

      this.meshes.set(meshCode, {
        lods: [skinnedLod0, lod1, lod2],
        wreck,
        hasAuthoredLod2,
        albedoTexture: customTex,
        normalTexture: normalTex,
        mrTexture: mrTex,
        emissiveTexture: emissiveTex,
        bindGroup,
        materials,
        pbrAsset,
        clipSlots,
        overrideClip: null,
        animSpeed: 1.0,
        skinScratch,
        jointBuffer,
        skinBindGroup,
        gpuJointMatrices,
        gait,
      });
      this.applyGait(meshCode);
      this.device.queue.writeBuffer(jointBuffer, 0, gpuJointMatrices.buffer, gpuJointMatrices.byteOffset, gpuJointMatrices.byteLength);
      return;
    }

    const lod0 = withSubmeshes(this.uploadLodMesh(`Unit Mesh ${meshCode} LOD0`, lodSet.lod0, pbrAsset?.submeshes), pbrAsset);
    const lod1 = withSubmeshes(this.uploadLodMesh(`Unit Mesh ${meshCode} LOD1`, lodSet.lod1, (extraLods.lod1 ?? pbrAsset)?.submeshes), extraLods.lod1 ?? pbrAsset);
    const lod2 = withSubmeshes(this.uploadLodMesh(`Unit Mesh ${meshCode} LOD2`, lodSet.lod2, extraLods.lod2?.submeshes), extraLods.lod2);

    const hasAnim = Boolean(pbrAsset && pbrAsset.animations.length > 0);
    this.meshes.set(meshCode, {
      lods: [lod0, lod1, lod2],
      hasAuthoredLod2,
      albedoTexture: customTex,
      normalTexture: normalTex,
      mrTexture: mrTex,
      emissiveTexture: emissiveTex,
      bindGroup,
      materials,
      pbrAsset,
      clipSlots,
      overrideClip: null,
      animSpeed: 1.0,
      skinScratch: hasAnim ? createSkinningScratch(pbrAsset!) : undefined,
      animVertices: hasAnim ? new Float32Array(pbrAsset!.vertices.length) : undefined,
    });
  }

  public registerUnitMesh(meshCode: number, geometry: UnitMeshGeometry, customTex: GPUTexture | null = null): void {
    const prev = this.meshes.get(meshCode);
    if (prev) this.destroyMeshEntry(prev);

    const lod0 = this.uploadLodMesh(`Unit Mesh ${meshCode} LOD0`, geometry);
    const lod2 = this.uploadLodMesh(`Unit Mesh ${meshCode} LOD2`, buildLod2ImpostorMesh());
    const bindGroup = customTex
      ? this.createUnitMatBindGroup(
          customTex,
          this.defaultNormalTexture,
          this.defaultMrTexture,
          this.defaultEmissiveTexture,
        )
      : this.defaultUnitMatBindGroup;
    this.meshes.set(meshCode, {
      lods: [lod0, lod0, lod2],
      albedoTexture: customTex,
      normalTexture: null,
      mrTexture: null,
      emissiveTexture: null,
      bindGroup,
      materials: [],
      clipSlots: resolveCanonicalClipIndices([]),
      overrideClip: null,
      animSpeed: 1.0,
    });
  }

  /**
   * Registers a full glTF 2.0 PBR asset including all 4 embedded PBR maps, material factors, and animation clips.
   * `extraLods` supply its LOD1 and LOD2, drawn with the asset's own textures; without them LOD1 is the
   * asset itself and LOD2 a generic prism. An asset with several materials is drawn once per material.
   * A material with an albedo map keeps its own colours on every team and part, except where its
   * `teamColor` says otherwise; others take the team's.
   */
  public async registerPbrAsset(meshCode: number, asset: PbrMeshAsset, extraLods: PbrExtraLods = {}): Promise<void> {
    const baseGeom: UnitMeshGeometry = { vertices: asset.vertices, indices: asset.indices };
    const geometry: UnitLodSet = {
      lod0: baseGeom,
      lod1: extraLods.lod1 ? alignLodToBase(asset, extraLods.lod1) : baseGeom,
      lod2: extraLods.lod2 ? alignLodToBase(asset, extraLods.lod2) : isGpuSkinnable(asset) ? buildProportionedImpostor(asset) : buildLod2ImpostorMesh(),
    };
    const textures: TextureCache = new Map();
    const materials = await this.uploadAuthoredMaterials(asset, textures);
    if (materials) {
      this.registerUnitLodSet(meshCode, geometry, null, asset, undefined, extraLods, materials);
      return;
    }
    const [, normalTexture, mrTexture, emissiveTexture] = await this.loadMaterialTextures(asset.material, textures);
    this.registerUnitLodSet(
      meshCode,
      geometry,
      null,
      asset,
      { normalTexture, mrTexture, emissiveTexture },
      extraLods,
    );
  }

  /** Albedo, normal, metallic-roughness and emissive textures, or null for the ones a material lacks. */
  private loadMaterialTextures(mat: PbrMaterialData, cache: TextureCache): Promise<Array<GPUTexture | null>> {
    const load = async (bytes: Uint8Array | undefined, mime: string | undefined, format: GPUTextureFormat) => {
      if (!bytes) return null;
      const byFormat = cache.get(bytes) ?? new Map<GPUTextureFormat, Promise<GPUTexture>>();
      cache.set(bytes, byFormat);
      const texture = byFormat.get(format) ?? createGltfGpuTexture(this.device, bytes, mime, format);
      byFormat.set(format, texture);
      return texture;
    };
    return Promise.all([
      load(mat.albedoImageBytes, mat.albedoMimeType, 'rgba8unorm-srgb'),
      load(mat.normalImageBytes, mat.normalMimeType, 'rgba8unorm'),
      load(mat.metallicRoughnessImageBytes, mat.metallicRoughnessMimeType, 'rgba8unorm'),
      load(mat.emissiveImageBytes, mat.emissiveMimeType, 'rgba8unorm-srgb'),
    ]);
  }

  /**
   * The materials of an asset that `unit_fs` has to take as authored: any with several, or with an albedo
   * map. Null for a single untextured material, which is drawn in its team's colours.
   */
  private uploadAuthoredMaterials(asset: PbrMeshAsset, cache: TextureCache): Promise<UnitMaterial[]> | null {
    const { material, submeshes = [] } = asset;
    if (submeshes.length <= 1 && !material.albedoImageBytes) return null;
    const sources = submeshes.length > 1 ? submeshes : [{ material, materialIndex: submeshes[0]?.materialIndex ?? -1 }];
    return Promise.all(sources.map((s) => this.uploadUnitMaterial(s.material, s.materialIndex, cache)));
  }

  /** Uploads one material of an asset, baking its factors where it has no texture. */
  private async uploadUnitMaterial(mat: PbrMaterialData, materialIndex: number, cache: TextureCache): Promise<UnitMaterial> {
    const [albedo, normal, mr, emissive] = await this.loadMaterialTextures(mat, cache);
    const baked = bakeMaterialTexels(mat);
    const albedoTex = albedo ?? this.createSolid1x1Texture('Baked Albedo', 'rgba8unorm-srgb', baked.albedo);
    const mrTex = mr ?? this.createSolid1x1Texture('Baked MetallicRoughness', 'rgba8unorm', baked.mr);
    const emissiveTex = emissive
      ?? (baked.emissive ? this.createSolid1x1Texture('Baked Emissive', 'rgba8unorm-srgb', baked.emissive) : null);
    return {
      materialIndex,
      bindGroup: this.createUnitMatBindGroup(
        albedoTex,
        normal ?? this.defaultNormalTexture,
        mrTex,
        emissiveTex ?? this.defaultEmissiveTexture,
        albedo !== null,
        mat.teamColor,
        mr ? mat.occlusionStrength : 0,
      ),
      textures: [albedoTex, normal, mrTex, emissiveTex].filter((t) => t !== null && t !== undefined),
    };
  }

  public static async create(
    canvas: HTMLCanvasElement,
    onGpuError?: (message: string) => void,
    onDeviceLost?: (message: string) => void,
  ): Promise<WebGpuRenderer> {
    if (!('gpu' in navigator) || !navigator.gpu) {
      throw new Error('WebGPU is not available in this browser (navigator.gpu is undefined).');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('Failed to acquire a WebGPU graphics adapter.');
    const device = await adapter.requestDevice({
      // Compressed textures stay compressed on the GPU only with these
      requiredFeatures: (['timestamp-query', ...TEXTURE_COMPRESSION_FEATURES] as const).filter((f) => adapter.features.has(f)),
    });
    device.addEventListener('uncapturederror', (event) => {
      const msg = event.error?.message ?? String(event.error);
      console.error('[WebGPU uncapturederror]', msg);
      onGpuError?.(msg);
    });

    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('Failed to acquire a WebGPU canvas context.');
    const swapFormat = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: swapFormat, alphaMode: 'opaque' });

    const [shaderModule, postModule, cullModule] = [
      device.createShaderModule({ label: 'Bloodfront PBR + Shadow WGSL', code: `${shaderCode}\n${sunPassCode}\n${environmentCode}` }),
      device.createShaderModule({ label: 'Bloodfront HDR PostFX WGSL', code: postfxCode }),
      device.createShaderModule({ label: 'Bloodfront Unit Culling WGSL', code: cullCode }),
    ];
    for (const [label, mod] of [
      ['tactical.wgsl', shaderModule],
      ['postfx.wgsl', postModule],
      ['cull_compute.wgsl', cullModule],
    ] as const) {
      const info = await mod.getCompilationInfo();
      const errs = info.messages
        .filter((m) => m.type === 'error')
        .map((m) => `${label} L${m.lineNum}:${m.linePos} ${m.message}`);
      if (errs.length > 0) throw new Error(`WGSL compilation failed:\n${errs.join('\n')}`);
    }

    const uniformBuffer = device.createBuffer({
      label: 'Frame Uniforms (Main + Shadow Near)',
      size: UNIFORM_BUFFER_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const shadowFarUniformBuffer = device.createBuffer({
      label: 'Shadow Far Cascade Uniforms',
      size: UNIFORM_BUFFER_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const shadowSampler = device.createSampler({
      label: 'Shadow Comparison Sampler',
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    const linearSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    // CRITICAL WebGPU rule: shadow pass bind groups are strictly uniform-only (no shadowMap texture!)
    const shadowFrameBgl = device.createBindGroupLayout({
      label: 'Shadow Uniform-Only BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    const shadowFrameBindGroup = device.createBindGroup({
      label: 'Shadow Near Cascade Uniform-Only BG',
      layout: shadowFrameBgl,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
      ],
    });
    const shadowFarBindGroup = device.createBindGroup({
      label: 'Shadow Far Cascade Uniform-Only BG',
      layout: shadowFrameBgl,
      entries: [
        { binding: 0, resource: { buffer: shadowFarUniformBuffer } },
      ],
    });

    const frameBgl = device.createBindGroupLayout({
      label: 'Frame + Shadow + FOW BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 8, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 11, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: 'cube' } },
      ],
    });

    const auxBgl = device.createBindGroupLayout({
      label: 'Aux Texture BGL (Terrain LOS)',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const unitMatBgl = device.createBindGroupLayout({
      label: 'Unit PBR Material BGL (Albedo + Normal + MR + Emissive)',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });

    const skinBgl = device.createBindGroupLayout({
      label: 'GPU Skeletal Skinning Joint Matrices BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    const unitBgl = device.createBindGroupLayout({
      label: 'Packed Units + Prev-Pose BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' } },
      ],
    });

    const decalBgl = device.createBindGroupLayout({
      label: 'Decal BGL (Terrain Heights)',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, texture: { sampleType: 'unfilterable-float' } }],
    });

    const emptyBgl = device.createBindGroupLayout({
      label: 'Empty Placeholder BGL (groups a unit pipeline does not use)',
      entries: [],
    });
    const emptyBindGroup = device.createBindGroup({
      label: 'Empty Placeholder BG',
      layout: emptyBgl,
      entries: [],
    });

    const postBgl = device.createBindGroupLayout({
      label: 'PostFX BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
      ],
    });

    const vfxBgl = createVfxBindGroupLayout(device);
    const particleLayerBgl = createParticleLayerLayout(device);
    const ssaoBgl = device.createBindGroupLayout({
      label: 'SSAO BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const shadowLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowFrameBgl] });
    const shadowUnitLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowFrameBgl, emptyBgl, emptyBgl, unitBgl] });
    const shadowSkinnedLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowFrameBgl, emptyBgl, skinBgl, unitBgl] });
    const paintBgl = groundPaintLayout(device);
    const reflections = new Reflections(device, shaderModule);
    // The pipelines that reflect read last frame's picture from `@group(3)`
    const terrainLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, auxBgl, emptyBgl, reflections.layout] });
    const paintedTerrainLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, auxBgl, paintBgl, reflections.layout] });
    const waterLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, emptyBgl, emptyBgl, reflections.layout] });
    const sharedLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl] });
    const decalLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, decalBgl] });
    const staticPropLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, unitMatBgl] });
    const contactLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, emptyBgl, emptyBgl, unitBgl] });
    const unitLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, unitMatBgl, emptyBgl, unitBgl] });
    const skinnedUnitLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, unitMatBgl, skinBgl, unitBgl] });
    const cullLayout = device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          label: 'Unit Cull BGL',
          entries: (['uniform', 'read-only-storage', 'read-only-storage', 'storage', 'storage', 'storage', 'read-only-storage'] as const).map(
            (type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } }),
          ),
        }),
      ],
    });
    const vfxLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, vfxBgl] });
    const layerLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, vfxBgl, particleLayerBgl] });
    const ssaoLayout = device.createPipelineLayout({ bindGroupLayouts: [ssaoBgl] });
    const postLayout = device.createPipelineLayout({ bindGroupLayouts: [postBgl] });

    const hdrFormat: GPUTextureFormat = 'rgba16float';
    // The scene's alpha is the share of a pixel that still shows the opaque scene: what these two draw
    // over it lowers that share, and the composite applies ambient occlusion to the rest only.
    const coverOpaque: GPUBlendComponent = { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    const additiveBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: coverOpaque,
    };
    const alphaBlend: GPUBlendState = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const overlayBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: coverOpaque,
    };

    const terrainVbLayout: GPUVertexBufferLayout = {
      arrayStride: TERRAIN_VERTEX_FLOATS * 4,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32' },
      ],
    };
    const unitMeshVbLayout: GPUVertexBufferLayout = {
      arrayStride: UNIT_VERTEX_FLOATS * 4,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32' },
      ],
    };
    const skinnedUnitMeshVbLayout: GPUVertexBufferLayout = {
      arrayStride: SKINNED_UNIT_VERTEX_FLOATS * 4,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32' },
        { shaderLocation: 9, offset: 36, format: 'float32x4' },
        { shaderLocation: 10, offset: 52, format: 'float32x4' },
        { shaderLocation: 11, offset: 68, format: 'float32' },
      ],
    };
    /** A bucket's slice of `visibleIndices`: the unit each instance draws. */
    const unitIndexVbLayout: GPUVertexBufferLayout = {
      arrayStride: 4,
      stepMode: 'instance',
      attributes: [{ shaderLocation: 4, offset: 0, format: 'uint32' }],
    };
    const obstacleInstVb: GPUVertexBufferLayout = {
      arrayStride: OBSTACLE_STRIDE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x3' },
        { shaderLocation: 5, offset: 12, format: 'float32x3' },
        { shaderLocation: 6, offset: 24, format: 'float32' },
      ],
    };
    const propInstVb: GPUVertexBufferLayout = {
      arrayStride: PROP_INSTANCE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
      ],
    };
    const staticPropInstVb: GPUVertexBufferLayout = {
      arrayStride: STATIC_PROP_INSTANCE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
        { shaderLocation: 6, offset: 32, format: 'float32x4' },
        { shaderLocation: 7, offset: 48, format: 'float32x4' },
        { shaderLocation: 8, offset: 64, format: 'float32x4' },
      ],
    };
    const vfxInstanceVbLayout: GPUVertexBufferLayout = {
      arrayStride: VFX_STRIDE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 1, offset: 0, format: 'float32x4' },
        { shaderLocation: 2, offset: 16, format: 'float32x4' },
        { shaderLocation: 3, offset: 32, format: 'float32x4' },
      ],
    };
    const vfxBuffers: GPUVertexBufferLayout[] = [
      { arrayStride: 8, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
      vfxInstanceVbLayout,
    ];

    const orderLineVbLayout: GPUVertexBufferLayout = {
      arrayStride: OVERLAY_LINE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x4' },
      ],
    };
    const overlayVbLayout: GPUVertexBufferLayout = {
      arrayStride: OVERLAY_VERTEX_FLOATS * 4,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x4' },
      ],
    };

    const layerDepthPipeline = (entryPoint: 'layer_depth_fs' | 'layer_solid_fs'): Promise<GPURenderPipeline> =>
      device.createRenderPipelineAsync({
        label: `Particle ${entryPoint}`,
        layout: layerLayout,
        vertex: { module: shaderModule, entryPoint: 'particle_layer_vs' },
        fragment: { module: shaderModule, entryPoint, targets: [] },
        primitive: { topology: 'triangle-list' },
        depthStencil: PARTICLE_LAYER_DEPTH,
      });

    const createMsaaPipelines = async (): Promise<MsaaPipelines> => {
      const resolveLayout = device.createBindGroupLayout({
        label: 'MSAA Resolve BGL',
        entries: [
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', multisampled: true } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float', multisampled: true } },
        ],
      });
      const [scene, resolve] = await Promise.all([
        createScenePipelines(MSAA_SAMPLES),
        device.createRenderPipelineAsync({
          label: 'MSAA Resolve Pipeline',
          layout: device.createPipelineLayout({ bindGroupLayouts: [resolveLayout] }),
          vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
          fragment: { module: postModule, entryPoint: 'msaa_resolve_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'always' },
        }),
      ]);
      return { scene, resolve, resolveLayout };
    };
    const createScenePipelines = async (sampleCount: number): Promise<ScenePipelines> => {
      const make = (descriptor: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
        device.createRenderPipelineAsync({ ...descriptor, multisample: { count: sampleCount } });
      const [skybox, terrain, terrainPainted, water, decal, contact, unit, skinnedUnit, obstacle, boulder, foliage, staticProp, overlay, orderLine, rigGizmo, shapeTriangle, precipitation] = await Promise.all([
        make({
          label: 'Atmospheric Skybox Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'skybox_vs' },
          fragment: { module: shaderModule, entryPoint: 'skybox_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
        make({
          label: 'PBR Terrain Pipeline',
          layout: terrainLayout,
          vertex: { module: shaderModule, entryPoint: 'terrain_vs', buffers: [terrainVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'terrain_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Painted Terrain Pipeline',
          layout: paintedTerrainLayout,
          vertex: { module: shaderModule, entryPoint: 'terrain_vs', buffers: [terrainVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'terrain_painted_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Water Surface Pipeline',
          layout: waterLayout,
          vertex: { module: shaderModule, entryPoint: 'water_vs', buffers: [terrainVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'water_fs', targets: [{ format: hdrFormat, blend: alphaBlend }] },
          // Flattened, a steep bank may turn a triangle over.
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Persistent Ground Decal Pipeline',
          layout: decalLayout,
          vertex: { module: shaderModule, entryPoint: 'decal_vs', buffers: [vfxInstanceVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'decal_fs', targets: [{ format: hdrFormat, blend: alphaBlend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: -2, depthBiasSlopeScale: -1.0 },
        }),
        make({
          label: 'Unit Contact Shadow Pipeline',
          layout: contactLayout,
          vertex: { module: shaderModule, entryPoint: 'contact_vs' },
          fragment: { module: shaderModule, entryPoint: 'contact_fs', targets: [{ format: hdrFormat, blend: alphaBlend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal', depthBias: -2, depthBiasSlopeScale: -1.0 },
        }),
        make({
          label: 'PBR Instanced Unit Pipeline',
          layout: unitLayout,
          vertex: { module: shaderModule, entryPoint: 'unit_vs', buffers: [unitMeshVbLayout, unitIndexVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'unit_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'PBR GPU-Skinned Instanced Unit Pipeline',
          layout: skinnedUnitLayout,
          vertex: { module: shaderModule, entryPoint: 'skinned_unit_vs', buffers: [skinnedUnitMeshVbLayout, unitIndexVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'unit_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'PBR Obstacle Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'obstacle_vs', buffers: [unitMeshVbLayout, obstacleInstVb] },
          fragment: { module: shaderModule, entryPoint: 'obstacle_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Boulder Prop Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'boulder_vs', buffers: [unitMeshVbLayout, propInstVb] },
          fragment: { module: shaderModule, entryPoint: 'boulder_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Foliage Prop Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'foliage_vs', buffers: [unitMeshVbLayout, propInstVb] },
          fragment: { module: shaderModule, entryPoint: 'foliage_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Static World Prop & 3D Structure Pipeline',
          layout: staticPropLayout,
          vertex: { module: shaderModule, entryPoint: 'static_prop_vs', buffers: [unitMeshVbLayout, staticPropInstVb] },
          fragment: { module: shaderModule, entryPoint: 'unit_fs', targets: [{ format: hdrFormat }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        make({
          label: 'Overlay Line Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'overlay_vs', buffers: [overlayVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'overlay_fs', targets: [{ format: hdrFormat, blend: overlayBlend }] },
          primitive: { topology: 'line-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
        make({
          label: 'Order Line Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'order_line_vs', buffers: [orderLineVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'overlay_fs', targets: [{ format: hdrFormat, blend: overlayBlend }] },
          primitive: { topology: 'line-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
        make({
          label: 'Rig Skeleton Gizmo Overlay Pipeline (Depth-Always)',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'overlay_vs', buffers: [overlayVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'overlay_fs', targets: [{ format: hdrFormat, blend: overlayBlend }] },
          primitive: { topology: 'line-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
        }),
        make({
          label: 'Shape Triangle Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'overlay_vs', buffers: [overlayVbLayout] },
          fragment: { module: shaderModule, entryPoint: 'overlay_fs', targets: [{ format: hdrFormat, blend: overlayBlend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
        make({
          label: 'Rain and Snow Pipeline',
          layout: sharedLayout,
          vertex: { module: shaderModule, entryPoint: 'precipitation_vs' },
          fragment: { module: shaderModule, entryPoint: 'precipitation_fs', targets: [{ format: hdrFormat, blend: alphaBlend }] },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
      ]);
      return { skybox, terrain, terrainPainted, water, decal, contact, unit, skinnedUnit, obstacle, boulder, foliage, staticProp, overlay, orderLine, rigGizmo, shapeTriangle, precipitation };
    };

    const [
      singleSamplePipelines,
      shadowTerrain,
      shadowObstacle,
      shadowUnit,
      shadowSkinnedUnit,
      shadowProp,
      shadowStaticProp,
      vfx,
      particleLayer,
      particle,
      flash,
      layerDepth,
      layerSolid,
      heat,
      cull,
      bloom,
      sun,
      environment,
      composite,
      ssao,
      ssaoBlur,
    ] = await Promise.all([
      createScenePipelines(1),
      device.createRenderPipelineAsync({
        label: 'Shadow Terrain Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_terrain_vs', buffers: [terrainVbLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Obstacle Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_obstacle_vs', buffers: [unitMeshVbLayout, obstacleInstVb] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Unit Pipeline',
        layout: shadowUnitLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_unit_vs', buffers: [unitMeshVbLayout, unitIndexVbLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Skinned Unit Pipeline',
        layout: shadowSkinnedLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_skinned_unit_vs', buffers: [skinnedUnitMeshVbLayout, unitIndexVbLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Prop Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_prop_vs', buffers: [unitMeshVbLayout, propInstVb] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Static Prop Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_static_prop_vs', buffers: [unitMeshVbLayout, staticPropInstVb] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'HDR VFX Pipeline',
        layout: vfxLayout,
        vertex: { module: shaderModule, entryPoint: 'vfx_vs', buffers: vfxBuffers },
        fragment: { module: shaderModule, entryPoint: 'vfx_fs', targets: [{ format: hdrFormat, blend: additiveBlend }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'Particle Layer Pipeline',
        layout: layerLayout,
        vertex: { module: shaderModule, entryPoint: 'particle_layer_vs' },
        fragment: { module: shaderModule, entryPoint: 'particle_layer_fs', targets: [{ format: hdrFormat, blend: overlayBlend }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        label: 'GPU Particle Pipeline',
        layout: vfxLayout,
        vertex: { module: shaderModule, entryPoint: 'particle_vs', buffers: PARTICLE_VERTEX_BUFFERS },
        fragment: { module: shaderModule, entryPoint: 'particle_fs', targets: [{ format: hdrFormat, blend: PARTICLE_LAYER_BLEND }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
        depthStencil: PARTICLE_LAYER_TEST,
      }),
      device.createRenderPipelineAsync({
        label: 'Particle Layer Flash Pipeline',
        layout: vfxLayout,
        vertex: { module: shaderModule, entryPoint: 'vfx_vs', buffers: vfxBuffers },
        fragment: { module: shaderModule, entryPoint: 'vfx_fs', targets: [{ format: hdrFormat, blend: PARTICLE_LAYER_ADD }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: PARTICLE_LAYER_TEST,
      }),
      layerDepthPipeline('layer_depth_fs'),
      layerDepthPipeline('layer_solid_fs'),
      device.createRenderPipelineAsync({
        label: 'Heat Map Pipeline',
        layout: vfxLayout,
        vertex: { module: shaderModule, entryPoint: 'heat_vs', buffers: PARTICLE_VERTEX_BUFFERS },
        fragment: { module: shaderModule, entryPoint: 'heat_fs', targets: [{ format: HEAT_FORMAT, blend: HEAT_BLEND }] },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
        depthStencil: PARTICLE_LAYER_TEST,
      }),
      device.createComputePipelineAsync({
        label: 'Unit Culling Pipeline',
        layout: cullLayout,
        compute: { module: cullModule, entryPoint: 'cull_cs' },
      }),
      createBloomPipelines(device, postModule),
      SunPass.create(device, shaderModule, frameBgl),
      EnvironmentMap.create(device, shaderModule, UNIFORM_BUFFER_SIZE),
      device.createRenderPipelineAsync({
        label: 'FXAA + Tone Composite Pipeline',
        layout: postLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'composite_fs', targets: [{ format: swapFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        label: 'SSAO Pipeline',
        layout: ssaoLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'ssao_fs', targets: [{ format: 'r8unorm' }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        label: 'SSAO Blur Pipeline',
        layout: ssaoLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'ssao_blur_fs', targets: [{ format: 'r8unorm' }] },
        primitive: { topology: 'triangle-list' },
      }),
    ]);

    const renderer = new WebGpuRenderer(
      canvas,
      context,
      device,
      uniformBuffer,
      shadowFarUniformBuffer,
      shadowFrameBindGroup,
      shadowFarBindGroup,
      frameBgl,
      decalBgl,
      auxBgl,
      new GroundPaintGpu(device, paintBgl),
      unitMatBgl,
      skinBgl,
      unitBgl,
      emptyBindGroup,
      postBgl,
      await ParticleGpu.create(device, vfxBgl, particleLayerBgl),
      ssaoBgl,
      shadowSampler,
      linearSampler,
      singleSamplePipelines,
      createMsaaPipelines,
      {
        shadowTerrain,
        shadowObstacle,
        shadowUnit,
        shadowSkinnedUnit,
        shadowProp,
        shadowStaticProp,
        vfx,
        particleLayer,
        particle,
        heat,
        flash,
        layerDepth,
        layerSolid,
        cull,
        bloom,
        sun,
        environment,
        composite,
        ssao,
        ssaoBlur,
      },
    );
    renderer.adapterLabel = describeAdapter(adapter);
    renderer.reflections = reflections;
    renderer.ragdollLayer = new RagdollLayer(
      device,
      shaderModule,
      hdrFormat,
      { frame: frameBgl, shadowFrame: shadowFrameBgl, unitMaterial: unitMatBgl, empty: emptyBgl },
      skinnedUnitMeshVbLayout,
      emptyBindGroup,
    );
    void device.lost.then((info) => {
      if (renderer.destroyed) return;
      console.error('[WebGPU device lost]', info.message);
      onDeviceLost?.(info.message);
    });
    return renderer;
  }

  private rebuildRenderTargets(w: number, h: number): void {
    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.destroyMsaaTargets();
    this.bloom?.destroy();
    this.ssaoTexture?.destroy();
    this.ssaoBlurTexture?.destroy();

    this.depthTexture = this.device.createTexture({
      label: 'Depth Texture',
      size: { width: w, height: h },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const depthView = this.depthTexture.createView();
    this.particleGpu.resize(depthView, w, h);
    this.hdrTexture = this.device.createTexture({
      label: 'HDR Scene Color',
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const msaaPipelines = this.wantedMsaaPipelines();
    if (msaaPipelines) this.msaa = this.createMsaaTargets(msaaPipelines, w, h);
    this.bloom = this.profile.bloomEnabled ? new Bloom(this.device, this.bloomPipelines, this.linearSampler, this.hdrTexture, w, h) : null;
    this.sunPass.resize(depthView, this.whiteTexture.createView(), w, h, this.profile);
    this.ssaoTexture = null;
    this.ssaoBlurTexture = null;
    this.bgSsao = null;
    this.bgSsaoBlur = null;
    if (this.profile.ssaoEnabled) {
      const makeAoTexture = (label: string): GPUTexture =>
        this.device.createTexture({
          label,
          size: softPassSize(w, h),
          format: 'r8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
      const makeSsaoBg = (ao: GPUTexture): GPUBindGroup =>
        this.device.createBindGroup({
          label: 'SSAO BG',
          layout: this.ssaoBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: this.ssaoUniformBuffer } },
            { binding: 1, resource: depthView },
            { binding: 2, resource: ao.createView() },
          ],
        });
      this.ssaoTexture = makeAoTexture('SSAO Raw');
      this.ssaoBlurTexture = makeAoTexture('SSAO Blurred');
      // The first pass has no occlusion to read yet, and must not bind the texture it writes
      this.bgSsao = makeSsaoBg(this.whiteTexture);
      this.bgSsaoBlur = makeSsaoBg(this.ssaoTexture);
    }

    this.createCompositeBindGroups();
    this.writeCompositeUniform();
  }

  private createCompositeBindGroups(): void {
    // Black and solid: no glow, no bend, nothing added and nothing darkened
    const none = this.defaultEmissiveTexture.createView();
    const group = (heat: GPUTextureView): GPUBindGroup =>
      this.device.createBindGroup({
        layout: this.postBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: this.postUniformComposite } },
          { binding: 1, resource: this.linearSampler },
          { binding: 2, resource: this.hdrTexture!.createView() },
          { binding: 3, resource: this.bloom?.view ?? none },
          { binding: 4, resource: (this.ssaoBlurTexture ?? this.whiteTexture).createView() },
          { binding: 5, resource: heat },
          { binding: 6, resource: this.sunPass.view ?? none },
          { binding: 7, resource: this.toneTexture.createView() },
        ],
      });
    this.bgComposite = group(none);
    this.bgCompositeHeat = group(this.particleGpu.heatView!);
  }

  private createToneTexture(table: Uint8Array<ArrayBuffer> | null): GPUTexture {
    const side = table ? TONE_TABLE_SIZE : 1;
    const size = { width: side, height: side, depthOrArrayLayers: side };
    const texture = this.device.createTexture({
      label: 'Tone Table', size, dimension: '3d', format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    if (table) this.device.queue.writeTexture({ texture }, table, { bytesPerRow: side * 4, rowsPerImage: side }, size);
    return texture;
  }

  /** Makes the table for the theme's grade, if that is another than it was. */
  private updateGrade(): void {
    if (this.theme.grade === this.grade) return;
    this.grade = this.theme.grade;
    this.toneTexture.destroy();
    this.toneTexture = this.createToneTexture(toneTable(this.grade));
    this.createCompositeBindGroups();
    this.writeCompositeUniform();
  }

  private destroyMsaaTargets(): void {
    this.msaa?.color.destroy();
    this.msaa?.depth.destroy();
    this.msaa = null;
  }

  private createMsaaTargets({ resolveLayout }: MsaaPipelines, width: number, height: number): MsaaTargets {
    const make = (label: string, format: GPUTextureFormat): GPUTexture =>
      this.device.createTexture({
        label,
        size: { width, height },
        format,
        sampleCount: MSAA_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
    const color = make('MSAA HDR Color', 'rgba16float');
    const depth = make('MSAA Depth', 'depth24plus');
    const resolveBindGroup = this.device.createBindGroup({
      label: 'MSAA Resolve BG',
      layout: resolveLayout,
      entries: [
        { binding: 1, resource: depth.createView() },
        { binding: 2, resource: color.createView() },
      ],
    });
    return { color, depth, resolveBindGroup };
  }

  /** The pipelines to draw with MSAA, or null if it is off or they are still being compiled. */
  private wantedMsaaPipelines(): MsaaPipelines | null {
    if (!this.profile.msaa || !this.msaaAllowed) return null;
    if (!this.msaaRequested) {
      this.msaaRequested = true;
      this.createMsaaPipelines().then(
        (pipelines) => { this.msaaPipelines = pipelines; },
        (error: unknown) => {
          if (!this.destroyed) console.warn('[WebGPU] MSAA is unavailable:', error);
        },
      );
    }
    return this.msaaPipelines;
  }

  private get scenePipelines(): ScenePipelines {
    return this.msaa ? this.msaaPipelines!.scene : this.singleSamplePipelines;
  }

  private writeCompositeUniform(): void {
    // FXAA looks for edges between the scene's own pixels, whatever size they end up on screen
    const bloom = this.profile.bloomEnabled ? BLOOM_INTENSITY : 0;
    const ao = this.profile.ssaoEnabled ? SSAO_STRENGTH : 0;
    this.device.queue.writeBuffer(
      this.postUniformComposite,
      0,
      new Float32Array([1 / this.sceneWidth, 1 / this.sceneHeight, this.msaa ? 0 : 1, bloom, this.exposure, 0.24, ao, this.renderScale, this.toneTexture.width > 1 ? 1 : 0, 0, 0, 0]),
    );
  }

  public getGraphicsQuality(): GraphicsQuality {
    return this.quality;
  }

  public getGraphicsProfile(): Readonly<GraphicsQualityProfile> {
    return this.profile;
  }

  /** Switches graphics preset between frames; the next `render` draws with it. */
  public setGraphicsQuality(quality: GraphicsQuality): void {
    if (quality === this.quality) return;
    const prevTileSize = this.profile.shadowTileSize;
    this.quality = quality;
    this.profile = { ...GRAPHICS_QUALITY_PROFILES[quality], ...this.profileOverrides[quality] };
    this.applyProfile(prevTileSize);
  }

  /** Changes parts of the presets, such as the LOD distances a large map needs. */
  public setProfileOverrides(overrides: QualityOverrides): void {
    const prevTileSize = this.profile.shadowTileSize;
    this.profileOverrides = overrides;
    this.profile = { ...GRAPHICS_QUALITY_PROFILES[this.quality], ...overrides[this.quality] };
    this.applyProfile(prevTileSize);
  }

  private applyProfile(prevTileSize: number): void {
    if (this.profile.shadowTileSize !== prevTileSize) {
      // Frames already submitted keep the old atlas alive until the GPU is done with them.
      this.shadowTexture.destroy();
      this.shadowTexture = this.createShadowAtlas();
      this.frameBindGroup = this.createFrameBindGroup();
      this.farShadowDirty = true;
    }
    this.lightsStale = true;
    this.particleGpu.limitSlots(this.profile.maxParticles);
    this.frameStats.particleCapacity = this.profile.maxParticles;
    this.writeCompositeUniform();
    this.resize();
  }

  /**
   * Sets the resolution of the 3D scene relative to the canvas, from 0.5 to 1. The canvas, and with it
   * picking and the camera's aspect ratio, stays as it is. `msaa` allows presets that have it to smooth
   * outlines with multisampling, which would be wasted on a scene that gets scaled up.
   */
  public setRenderScale(scale: number, msaa = scale >= 1): void {
    const next = Math.min(1, Math.max(0.5, scale));
    if (next === this.renderScale && msaa === this.msaaAllowed) return;
    this.renderScale = next;
    this.msaaAllowed = msaa;
    this.writeCompositeUniform();
    this.resize();
  }

  /**
   * How far away units change to LOD1 and LOD2, in metres. The preset's distances suit a full-size scene.
   * In a scaled-down one units cover fewer pixels, so LOD1 starts sooner, at the same size in pixels:
   * lowering the resolution alone would not help a GPU that is short of vertex work. LOD2 stays where it
   * is, as it is not animated, which shows at any resolution. With few units both reach further.
   */
  public getLodDistances(): { lod0Dist: number; lod1Dist: number } {
    const { lod0Dist, lod1Dist } = this.profile;
    const stretch = lodStretch(this.unitCount);
    return { lod0Dist: lod0Dist * this.renderScale * stretch, lod1Dist: lod1Dist * stretch };
  }

  /** The render scale in use, the size of the scene's textures in pixels, and whether MSAA is on. */
  public getRenderResolution(): { scale: number; width: number; height: number; msaa: boolean } {
    return { scale: this.renderScale, width: this.sceneWidth, height: this.sceneHeight, msaa: this.msaa !== null };
  }

  /** How long the GPU worked on a recent frame, or null where it cannot tell. */
  public getGpuFrameMs(): number | null {
    return this.gpuFrameMs;
  }

  public resize(): { width: number; height: number; aspect: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, this.profile.maxDpr);
    const rect = this.canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width * dpr));
    const nextH = Math.max(1, Math.round(rect.height * dpr));

    if (nextW !== this.width || nextH !== this.height) {
      this.width = nextW;
      this.height = nextH;
      this.canvas.width = nextW;
      this.canvas.height = nextH;
    }

    const scene = scaledSceneSize(nextW, nextH, this.renderScale);
    const effectsChanged = Boolean(this.ssaoTexture) !== this.profile.ssaoEnabled
      || Boolean(this.bloom) !== this.profile.bloomEnabled
      || Boolean(this.sunPass.view) !== sunPassWanted(this.profile);
    const sceneChanged = scene.width !== this.sceneWidth || scene.height !== this.sceneHeight;
    const msaaChanged = Boolean(this.msaa) !== Boolean(this.wantedMsaaPipelines());
    if (sceneChanged || effectsChanged || msaaChanged || !this.depthTexture || !this.hdrTexture) {
      this.sceneWidth = scene.width;
      this.sceneHeight = scene.height;
      this.rebuildRenderTargets(scene.width, scene.height);
    }
    return { width: this.width, height: this.height, aspect: this.width / this.height };
  }

  public setGridMode(mode: GridMode): void {
    this.gridMode = mode;
  }

  public setLosOverlayEnabled(enabled: boolean): void {
    this.losOverlayEnabled = enabled;
  }

  public setOrderOverlayEnabled(enabled: boolean): void {
    this.orderOverlayEnabled = enabled;
  }

  public setFogOfWarEnabled(enabled: boolean): void {
    this.fogOfWarEnabled = enabled;
  }

  public setWaterEnabled(enabled: boolean, waterLevel = -1.8): void {
    this.waterEnabled = enabled;
    this.waterLevel = waterLevel;
    if (this.propField) this.propField.waterLevel = this.propWaterLevel();
    this.propsDirty = true;
    this.propsRefreshImmediate = true;
  }

  /** Draws the water the simulation has (see `MapLayers.water`), or the theme's again for `null`. */
  public setSimulatedWater(level: number | null): void {
    if (level === this.simWater) return;
    this.simWater = level;
    this.setWaterEnabled(this.waterEnabled, this.waterLevel);
  }

  /** Shows or hides the environment rocks and foliage. */
  public setEnvironmentPropsEnabled(enabled: boolean): void {
    this.propsEnabled = enabled;
  }

  /**
   * Switches the active biome/atmosphere/lighting theme without forking WGSL shaders.
   * Accepts a built-in biome name (`'temperate' | 'arid' | 'arctic' | 'ash'`) or partial overrides.
   */
  public setTheme(
    theme: BiomeThemeName | Partial<BiomeTheme>,
    options?: { applyDefaults?: boolean },
  ): BiomeTheme {
    const resolved = resolveBiomeTheme(theme, 'temperate');
    this.theme = resolved;
    this.bouldersEnabled = resolved.bouldersEnabled;
    this.foliageEnabled = resolved.foliageEnabled;
    if (options?.applyDefaults) {
      this.gridMode = resolved.defaultGridMode;
    }
    this.setWaterEnabled(resolved.waterEnabled, resolved.waterLevel);
    if (resolved.fogStart !== undefined) this.fogStart = resolved.fogStart;
    if (resolved.fogEnd !== undefined) this.fogEnd = resolved.fogEnd;
    this.farShadowDirty = true;
    return resolved;
  }

  /**
   * Lights surfaces with a picture of the game's own in place of the sky, on presets with `environmentMap`
   * (high and ultra): equirectangular, `.hdr` or any image the browser reads, as bytes or a URL. `null` goes
   * back to the sky. The sky behind the scene stays the theme's.
   */
  public setEnvironmentPicture(source: string | Uint8Array | null, options?: EnvironmentPictureOptions): Promise<void> {
    return this.environment.setPicture(source, options);
  }

  /** Returns the currently active biome theme configuration. */
  public getTheme(): Readonly<BiomeTheme> {
    return this.theme;
  }

  /**
   * Registers a custom 3D mesh for obstacle `variant` (slot 7 in obstacle instance floats).
   * Variant 0 overrides the default armored casemate bunker; variants 1+ allow mixed mesas, walls,
   * trenches, or ruins on the same battlefield.
   */
  public registerObstacleMesh(variant: number, geometry: UnitMeshGeometry): void {
    const key = Math.max(0, Math.round(variant));
    const prev = this.obstacleMeshes.get(key);
    if (prev) {
      prev.vertexBuffer.destroy();
      prev.indexBuffer.destroy();
    }
    this.obstacleMeshes.set(key, this.uploadLodMesh(`Obstacle Variant ${key}`, geometry));
    this.obstacleGeometry.set(key, geometry);
    this.forgetBroken(-1 - key);
  }

  /** Registers a procedural mesh for first-class 3D static world props & base structures. */
  public registerStaticPropMesh(
    meshId: number,
    geometry: UnitMeshGeometry,
    customTex: GPUTexture | null = null,
  ): void {
    this.claimStaticProp(meshId);
    const mesh = this.uploadLodMesh(`Static Prop ${meshId}`, geometry);
    const bindGroup = customTex
      ? this.createUnitMatBindGroup(
          customTex,
          this.defaultNormalTexture,
          this.defaultMrTexture,
          this.defaultEmissiveTexture,
        )
      : this.defaultUnitMatBindGroup;
    this.installStaticProp(meshId, { mesh, geometry, bindGroup, textures: customTex ? [customTex] : [] });
  }

  /**
   * Registers a single- or multi-material glTF 2.0 PBR asset as a static world prop or structure mesh.
   * The mesh registered before stays on screen until this one has loaded. Of several registrations of
   * one id, the latest wins.
   */
  public async registerStaticPropPbrAsset(meshId: number, asset: PbrMeshAsset): Promise<void> {
    const request = this.claimStaticProp(meshId);
    const entry = await this.loadStaticPropPbr(meshId, asset);
    if (this.destroyed || this.staticPropRequests.get(meshId) !== request) {
      this.destroyStaticProp(entry);
      return;
    }
    this.installStaticProp(meshId, entry);
  }

  private claimStaticProp(meshId: number): number {
    const request = (this.staticPropRequests.get(meshId) ?? 0) + 1;
    this.staticPropRequests.set(meshId, request);
    return request;
  }

  private installStaticProp(meshId: number, entry: StaticPropMeshEntry): void {
    const prev = this.staticPropMeshes.get(meshId);
    this.staticPropMeshes.set(meshId, entry);
    this.forgetBroken(meshId);
    if (prev) this.destroyStaticProp(prev, entry.textures);
    this.uploadObstacleInstances();
  }

  /** Releases an entry's GPU resources, except the textures in `keep`. */
  private destroyStaticProp(entry: StaticPropMeshEntry, keep: readonly GPUTexture[] = []): void {
    entry.mesh.vertexBuffer.destroy();
    entry.mesh.indexBuffer.destroy();
    for (const tex of entry.textures) {
      if (!keep.includes(tex)) tex.destroy();
    }
  }

  /** Uploads a static prop's mesh and textures without touching the one registered. */
  private async loadStaticPropPbr(meshId: number, asset: PbrMeshAsset): Promise<StaticPropMeshEntry> {
    const baseGeom: UnitMeshGeometry = { vertices: asset.vertices, indices: asset.indices };
    const mesh = this.uploadLodMesh(`Static Prop PBR ${meshId}`, baseGeom, asset.submeshes);
    const textures: TextureCache = new Map();
    try {
      const materials = await this.uploadAuthoredMaterials(asset, textures);
      if (materials) {
        const draws = matchSubmeshes(asset, materials.map((m) => m.materialIndex));
        if (draws) {
          mesh.submeshes = draws.map(({ material, ...range }) => ({ ...range, bindGroup: materials[material]!.bindGroup }));
        }
        return {
          mesh,
          geometry: baseGeom,
          bindGroup: materials[0]?.bindGroup ?? this.defaultUnitMatBindGroup,
          textures: Array.from(new Set(materials.flatMap((m) => m.textures))),
        };
      }
      const [, normalTex, mrTex, emissiveTex] = await this.loadMaterialTextures(asset.material, textures);
      const owned = [normalTex, mrTex, emissiveTex].filter((t): t is GPUTexture => t !== null);
      const bindGroup = owned.length > 0
        ? this.createUnitMatBindGroup(
            this.whiteTexture,
            normalTex ?? this.defaultNormalTexture,
            mrTex ?? this.defaultMrTexture,
            emissiveTex ?? this.defaultEmissiveTexture,
          )
        : this.defaultUnitMatBindGroup;
      return { mesh, geometry: baseGeom, bindGroup, textures: owned };
    } catch (err) {
      mesh.vertexBuffer.destroy();
      mesh.indexBuffer.destroy();
      const loaded = await Promise.allSettled([...textures.values()].flatMap((byFormat) => [...byFormat.values()]));
      for (const result of loaded) {
        if (result.status === 'fulfilled') result.value.destroy();
      }
      throw err;
    }
  }

  /** Draws the bridges and tunnels of `buildDeckScene`, in place of those before. */
  public setDecks({ meshes, props, cleared, bridges }: DeckScene): void {
    for (const { id, geometry } of meshes) this.deckMeshes.set(id, geometry);
    this.registerDeckMeshes(meshes.map((m) => m.id));
    this.deckProps = props;
    this.deckGround = cleared;
    this.bridges = bridges;
    this.refreshPropObstacles();
    this.syncFooting();
    this.uploadCombinedStaticProps();
  }

  /**
   * Gives the built-in bridges and tunnel portals, those standing and those to come, pictures in place of their
   * plain colours. Resolves when they are on screen; of several calls the latest wins.
   */
  public async setDeckMaterials(materials: DeckMaterials): Promise<void> {
    const request = ++this.deckMaterialRequest;
    const loaded = new Map<DeckSurface, LoadedDeckMaterial>();
    const free = (): void => loaded.forEach(({ textures }) => textures.forEach((t) => t.destroy()));
    const results = await Promise.allSettled((['road', 'concrete'] as const).map(async (surface) => {
      const material = materials[surface];
      if (material) loaded.set(surface, await this.loadDeckMaterial(material));
    }));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed || this.destroyed || request !== this.deckMaterialRequest) {
      free();
      if (failed) throw failed.reason;
      return;
    }
    const before = this.deckMaterials;
    this.deckMaterials = loaded;
    this.registerDeckMeshes(this.deckMeshes.keys());
    for (const { textures } of before.values()) for (const t of textures) t.destroy();
  }

  private async loadDeckMaterial({ albedo, normal, orm, tileSize = 3 }: DeckMaterial): Promise<LoadedDeckMaterial> {
    const results = await Promise.allSettled([
      loadPicture(this.device, albedo, 'rgba8unorm-srgb'),
      loadPicture(this.device, normal, 'rgba8unorm'),
      loadPicture(this.device, orm, 'rgba8unorm'),
    ]);
    const textures = results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      for (const t of textures) t.destroy();
      throw failed.reason;
    }
    const [color, bumps, surface] = results.map((r) => (r.status === 'fulfilled' ? r.value : undefined));
    let mr = surface;
    if (!mr) {
      mr = this.createSolid1x1Texture('Deck Roughness', 'rgba8unorm', [255, 217, 0, 255]);
      textures.push(mr);
    }
    return {
      tileSize,
      textures,
      bindGroup: this.createUnitMatBindGroup(
        color!, bumps ?? this.defaultNormalTexture, mr, this.defaultEmissiveTexture, true, undefined, surface ? 1 : 0,
      ),
    };
  }

  private registerDeckMeshes(ids: Iterable<number>): void {
    for (const id of ids) {
      const geometry = this.deckMeshes.get(id)!;
      if (this.deckMaterials.size === 0) {
        this.registerStaticPropMesh(id, geometry);
        continue;
      }
      const tileOf = (surface: DeckSurface): number => this.deckMaterials.get(surface)?.tileSize ?? 1;
      const split = splitDeckSurfaces(geometry, { road: tileOf('road'), concrete: tileOf('concrete'), plain: 1 });
      this.claimStaticProp(id);
      const mesh = this.uploadLodMesh(`Deck ${id}`, split.geometry, split.ranges);
      mesh.submeshes = split.ranges.map(({ surface, firstIndex, indexCount }) => ({
        firstIndex, indexCount, bindGroup: this.deckMaterials.get(surface)?.bindGroup ?? this.defaultUnitMatBindGroup,
      }));
      // The pictures belong to all decks together, so no mesh owns them
      this.installStaticProp(id, { mesh, geometry: split.geometry, bindGroup: this.defaultUnitMatBindGroup, textures: [] });
    }
  }

  /** Scattered props keep clear of the structures and of the decks. */
  private refreshPropObstacles(): void {
    if (this.propField) this.propField.obstacles = this.propObstacles();
    this.propsDirty = true;
    this.propsRefreshImmediate = true;
  }

  private propObstacles(): Float32Array {
    if (this.deckGround.length === 0) return this.obstacleBoxes;
    const both = new Float32Array(this.obstacleBoxes.length + this.deckGround.length);
    both.set(this.obstacleBoxes);
    both.set(this.deckGround, this.obstacleBoxes.length);
    return both;
  }

  /** Replaces the list of static world landmarks / props (separate from synced RTS structures). */
  public setStaticProps(props: readonly StaticPropInstance[]): void {
    this.landmarkProps = props.slice();
    this.felling.setProps([...this.landmarkProps, ...this.mapProps]);
    this.uploadCombinedStaticProps();
  }

  /** The props of a loaded map, beside the game's own of `setStaticProps`. */
  public setMapProps(props: readonly StaticPropInstance[]): void {
    this.mapProps = props.slice();
    this.felling.setProps([...this.landmarkProps, ...this.mapProps]);
    this.uploadCombinedStaticProps();
  }

  /** Binds `StructureDefId` indices to registered static prop mesh IDs for 3D RTS buildings. */
  public setStructureMeshMap(map: Readonly<Record<number, StructureMeshBinding>>): void {
    this.structureMeshMap = { ...map };
    this.noteStructureLooks();
    this.uploadObstacleInstances();
  }

  /** Syncs 3D structure meshes from `HudSnapshot.rts.structures` without touching static landmarks. */
  public syncStructuresFromHud(
    structures: readonly StructureHud[],
    sampleHeight: (x: number, z: number) => number,
    factionPalette?: ReadonlyArray<{ primary: [number, number, number]; accent: [number, number, number] }>,
  ): void {
    this.structureProps = structuresToStaticProps(
      structures,
      this.structureMeshMap,
      this.originX,
      this.originZ,
      this.fieldWidthWorld,
      this.fieldDepthWorld,
      sampleHeight,
      factionPalette,
    );
    this.uploadCombinedStaticProps();
  }

  private noteStructureLooks(): void {
    const meshes = new Set(Object.values(this.structureMeshMap).map((b) => b.meshId));
    for (const props of [this.landmarkProps, this.structureProps]) {
      for (const p of props) {
        if (!meshes.has(p.meshId)) continue;
        const key = `${p.meshId},${p.x},${p.z}`;
        // To the end, so that the first are the longest gone
        this.structureLooks.delete(key);
        this.structureLooks.set(key, p);
      }
    }
    for (const key of this.structureLooks.keys()) {
      if (this.structureLooks.size <= MAX_STRUCTURE_LOOKS) break;
      this.structureLooks.delete(key);
    }
  }

  private uploadCombinedStaticProps(): void {
    const combined = [...this.landmarkProps, ...this.mapProps, ...this.structureProps, ...this.deckProps]
      .filter((p) => p.obstacle === undefined || this.fallenObstacles.has(p.obstacle) === (p.afterFall ?? false));
    this.noteStructureLooks();
    // Until something breaks, props that can are drawn like any other
    const drawn = this.felling.brokenCount === 0
      ? combined
      : combined.map((p) => (p.breakable ? this.felling.drawn(p) ?? gone(p) : p));
    const packed = packStaticPropInstances(drawn);
    this.staticPropBatches = packed.batches;
    this.staticPropData = packed.data;
    this.uploadedProps = combined;
    this.breakableSlots = null;
    this.uploadStumps();
    if (packed.data.length === 0) return;
    const bytes = packed.data.byteLength;
    if (!this.staticPropInstanceBuffer || this.staticPropInstanceBuffer.size < bytes) {
      this.staticPropInstanceBuffer?.destroy();
      this.staticPropInstanceBuffer = this.device.createBuffer({
        label: 'Static Prop Instance Buffer',
        size: Math.max(bytes * 2, STATIC_PROP_INSTANCE_FLOATS * 4 * 16),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.staticPropInstanceBuffer, 0, packed.data.buffer, packed.data.byteOffset, bytes);
    this.farShadowDirty = true;
  }

  /** The foot, height and half width of a prop's mesh. */
  private propShape(meshId: number): PropShape | null {
    const geometry = this.staticPropMeshes.get(meshId)?.geometry;
    if (!geometry) return null;
    const known = this.propShapes.get(geometry);
    if (known) return known;
    const { vertices } = geometry;
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < vertices.length; o += UNIT_VERTEX_FLOATS) {
      for (let k = 0; k < 3; k++) {
        low[k] = Math.min(low[k]!, vertices[o + k]!);
        high[k] = Math.max(high[k]!, vertices[o + k]!);
      }
    }
    // The foot is the middle of what touches the ground, which for a leaning trunk is not the middle of the box
    let [x, z, n] = [0, 0, 0];
    for (let o = 0; o < vertices.length; o += UNIT_VERTEX_FLOATS) {
      if (vertices[o + 1]! > low[1]! + (high[1]! - low[1]!) * 0.04) continue;
      x += vertices[o]!;
      z += vertices[o + 2]!;
      n++;
    }
    const shape: PropShape = {
      foot: [x / Math.max(n, 1), low[1]!, z / Math.max(n, 1)],
      height: high[1]! - low[1]!,
      radius: Math.max(high[0]! - low[0]!, high[2]! - low[2]!) / 2,
    };
    this.propShapes.set(geometry, shape);
    return shape;
  }

  /**
   * Knocks over the `breakable` props that `blasts` (`particles.blasts`) and the heavy vehicles among
   * `units` reach, and moves those on their way down. For looks only. `createGame` calls it each frame.
   */
  public stepProps(
    dtSec: number, blasts: readonly Blast[], ground: GroundHeight, units?: Float32Array, unitCount = 0,
    particles?: VisualParticleSystem,
  ): void {
    this.felling.topple(blasts, ground);
    if (units && dtSec > 0) this.felling.crush(units, unitCount, ground);
    const moved = this.felling.step(dtSec, particles);
    for (const prop of moved) {
      const slot = (this.breakableSlots ??= this.findBreakableSlots()).get(prop);
      if (slot === undefined) continue;
      writeStaticPropInstance(this.felling.drawn(prop) ?? gone(prop), this.movedProp, 0);
      this.device.queue.writeBuffer(this.staticPropInstanceBuffer!, slot * STATIC_PROP_INSTANCE_FLOATS * 4, this.movedProp);
      // Lamps pick what casts a shadow from here
      this.staticPropData.set(this.movedProp, slot * STATIC_PROP_INSTANCE_FLOATS);
    }
    this.uploadStumps();
  }

  /** Stands the broken props up again, as when another battle starts. */
  public resetProps(): void {
    if (this.felling.reset().length > 0) this.uploadCombinedStaticProps();
  }

  /** Props broken so far, and those still on their way down. */
  public getBrokenPropCounts(): { broken: number; falling: number } {
    return { broken: this.felling.brokenCount, falling: this.felling.fallingCount };
  }

  /** `packStaticPropInstances` keeps the props of a mesh in their order. */
  private findBreakableSlots(): Map<StaticPropInstance, number> {
    const next = new Map(this.staticPropBatches.map((b) => [b.meshId, b.firstInstance]));
    const slots = new Map<StaticPropInstance, number>();
    for (const prop of this.uploadedProps) {
      const slot = next.get(prop.meshId)!;
      next.set(prop.meshId, slot + 1);
      if (prop.breakable) slots.set(prop, slot);
    }
    return slots;
  }

  private uploadStumps(): void {
    const stumps = this.felling.takeStumps();
    if (!stumps) return;
    const packed = packStaticPropInstances(stumps);
    this.stumpBatches = packed.batches;
    const bytes = packed.data.byteLength;
    if (bytes === 0) return;
    if (!this.stumpInstanceBuffer || this.stumpInstanceBuffer.size < bytes) {
      this.stumpInstanceBuffer?.destroy();
      this.stumpInstanceBuffer = this.device.createBuffer({
        label: 'Stump Instance Buffer',
        size: Math.max(bytes * 2, STATIC_PROP_INSTANCE_FLOATS * 4 * 64),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.stumpInstanceBuffer, 0, packed.data.buffer, packed.data.byteOffset, bytes);
  }

  /** Uploads client-side fading corpses & burning vehicle wrecks (drawn with each unit's static mesh). */
  public setWrecks(wrecks: readonly StaticPropInstance[]): void {
    const packed = packStaticPropInstances(wrecks);
    this.wreckBatches = packed.batches;
    this.wreckData = packed.data;
    if (packed.data.length === 0) return;
    const bytes = packed.data.byteLength;
    if (!this.wreckInstanceBuffer || this.wreckInstanceBuffer.size < bytes) {
      this.wreckInstanceBuffer?.destroy();
      this.wreckInstanceBuffer = this.device.createBuffer({
        label: 'Wreck Instance Buffer',
        size: Math.max(bytes * 2, STATIC_PROP_INSTANCE_FLOATS * 4 * 32),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.wreckInstanceBuffer, 0, packed.data.buffer, packed.data.byteOffset, bytes);
  }

  /** How a unit was drawn when it died, for its ragdoll; null if its mesh cannot be one. */
  public ragdollPose(unit: FallenUnit): DeathPose | null {
    const entry = this.meshes.get(unit.meshId) ?? this.meshes.get(0);
    return entry ? this.ragdollLayer.pose(entry, unit, this.animClock, this.unitPacker.strides) : null;
  }

  /** Uploads this frame's ragdolls, drawn with each unit's skinned mesh. */
  public setRagdolls(ragdolls: RagdollManager): void {
    this.ragdollLayer.upload(ragdolls, this.meshes);
  }

  private drawWrecks(pass: GPURenderPassEncoder, isShadow: boolean): number {
    const samples = isShadow ? 0 : this.scenePipelines === this.singleSamplePipelines ? 1 : MSAA_SAMPLES;
    const ragdolls = this.ragdollLayer.draw(pass, samples, this.meshes, this.frameBindGroup);
    if (!this.wreckInstanceBuffer || this.wreckBatches.length === 0) return ragdolls;
    pass.setPipeline(isShadow ? this.shadowStaticPropPipeline : this.scenePipelines.staticProp);
    if (!isShadow) pass.setBindGroup(0, this.frameBindGroup);
    let calls = 0;
    for (const batch of this.wreckBatches) {
      if (batch.count <= 0) continue;
      const unitEntry = this.meshes.get(batch.meshId) ?? this.meshes.get(0);
      const staticEntry = !unitEntry ? this.staticPropMeshes.get(batch.meshId) : undefined;
      const mesh = unitEntry ? unitEntry.wreck ?? unitEntry.lods[1] : staticEntry?.mesh;
      const bindGroup = unitEntry?.bindGroup ?? staticEntry?.bindGroup ?? this.defaultUnitMatBindGroup;
      if (!mesh) continue;
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, this.wreckInstanceBuffer, batch.firstInstance * STATIC_PROP_INSTANCE_FLOATS * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      if (!isShadow && mesh.submeshes && mesh.submeshes.length > 0) {
        for (const sub of mesh.submeshes) {
          pass.setBindGroup(1, sub.bindGroup);
          pass.drawIndexed(sub.indexCount, batch.count, sub.firstIndex);
          calls++;
        }
      } else {
        if (!isShadow) pass.setBindGroup(1, bindGroup);
        pass.drawIndexed(mesh.indexCount, batch.count);
        calls++;
      }
    }
    return calls + ragdolls;
  }

  private forgetBroken(source: number): void {
    const broken = this.brokenMeshes.get(source);
    broken?.vertexBuffer.destroy();
    broken?.indexBuffer.destroy();
    this.brokenMeshes.delete(source);
  }

  /**
   * How the structure with this box (one of `uploadObstacles`) is drawn now, and the pieces its mesh
   * breaks into. `CollapseManager` asks for it. Null if it has no mesh yet.
   */
  public breakStructure(box: ArrayLike<number>): BrokenStructure | null {
    const [x, cy, z] = [box[0]!, box[1]!, box[2]!];
    const size: [number, number, number] = [box[3]!, box[4]!, box[5]!];
    const variant = Math.round(box[7]!);
    const binding = variant < 0 ? this.structureMeshMap[-1 - variant] : undefined;
    const entry = binding && this.staticPropMeshes.get(binding.meshId);
    if (!binding || !entry) {
      const key = Math.max(0, variant);
      const broken = this.broken(-1 - key, inOnePart(this.obstacleGeometry.get(key) ?? FORTIFICATION), size);
      return {
        source: -1 - key, pieces: broken.pieces, x, y: cy - size[1] / 2, z, yaw: box[6]!, scale: size,
        primary: [...RUBBLE_COLOR], accent: [...RUBBLE_COLOR],
      };
    }
    const scale = binding.scale ?? [1, 1, 1];
    // As it was drawn last, or as it would be if nobody has told how yet
    const shown = [...this.structureLooks.values()].reverse().find((p) => p.meshId === binding.meshId && Math.hypot(p.x - x, p.z - z) < 1);
    const palette = DEFAULT_STRUCTURE_FACTION_COLORS[0]!;
    return {
      source: binding.meshId,
      pieces: this.broken(binding.meshId, entry.geometry, scale, entry.mesh.submeshes).pieces,
      x, y: shown?.y ?? cy - size[1] / 2 + (binding.yOffset ?? 0), z, yaw: shown?.yaw ?? binding.yaw ?? 0,
      scale: shown ? [shown.sx ?? 1, shown.sy ?? 1, shown.sz ?? 1] : scale,
      primary: shown?.primary ?? palette.primary, accent: shown?.accent ?? palette.accent,
      emissiveBoost: shown?.emissiveBoost,
    };
  }

  private broken(source: number, geometry: UnitMeshGeometry, scale: readonly [number, number, number], ranges?: readonly IndexRange[]): BrokenGpuMesh {
    const known = this.brokenMeshes.get(source);
    if (known) return known;
    const { pieces, geometry: cut } = breakMesh(geometry, scale, PIECES_PER_BUILDING, ranges);
    const broken: BrokenGpuMesh = {
      vertexBuffer: this.createVertexBuffer(`Broken Mesh ${source} VB`, cut.vertices),
      indexBuffer: this.createIndexBuffer32(`Broken Mesh ${source} IB`, cut.indices),
      indexCount: cut.indices.length,
      pieces,
    };
    this.brokenMeshes.set(source, broken);
    return broken;
  }

  /** The same for a prop drawn on its own, such as a bridge. Null if its mesh is not registered. */
  public breakProp(prop: StaticPropInstance): BrokenStructure | null {
    const entry = this.staticPropMeshes.get(prop.meshId);
    if (!entry) return null;
    const scale: [number, number, number] = [prop.sx ?? 1, prop.sy ?? 1, prop.sz ?? 1];
    const primary = prop.primary ?? [1, 1, 1];
    return {
      source: prop.meshId,
      pieces: this.broken(prop.meshId, entry.geometry, scale, entry.mesh.submeshes).pieces,
      x: prop.x, y: prop.y, z: prop.z, yaw: prop.yaw ?? 0, turn: prop.turn, scale,
      primary, accent: prop.accent ?? primary, emissiveBoost: prop.emissiveBoost,
    };
  }

  /** The static props that draw obstacle `index`, fallen or not. `CollapseManager` asks for them. */
  public obstacleProps(index: number): readonly StaticPropInstance[] {
    return [...this.landmarkProps, ...this.mapProps].filter((p) => p.obstacle === index && !p.afterFall);
  }

  /** Uploads the pieces of collapsed buildings to draw, as `CollapseManager.step` returns them. */
  public setDebris(pieces: readonly DebrisInstance[]): void {
    this.debrisBatches = [];
    if (pieces.length === 0) return;
    const packed = packStaticPropInstances(pieces.map((p) => ({ ...p, meshId: p.meshId * PIECES_PER_BUILDING + p.piece })));
    this.debrisBatches = packed.batches;
    this.debrisData = packed.data;
    const bytes = packed.data.byteLength;
    if (!this.debrisInstanceBuffer || this.debrisInstanceBuffer.size < bytes) {
      this.debrisInstanceBuffer?.destroy();
      this.debrisInstanceBuffer = this.device.createBuffer({
        label: 'Debris Instance Buffer',
        size: Math.max(bytes * 2, STATIC_PROP_INSTANCE_FLOATS * 4 * 64),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.debrisInstanceBuffer, 0, packed.data.buffer, packed.data.byteOffset, bytes);
  }

  private drawDebris(pass: GPURenderPassEncoder, isShadow: boolean): number {
    if (!this.debrisInstanceBuffer || this.debrisBatches.length === 0) return 0;
    pass.setPipeline(isShadow ? this.shadowStaticPropPipeline : this.scenePipelines.staticProp);
    if (!isShadow) pass.setBindGroup(0, this.frameBindGroup);
    let calls = 0;
    for (const batch of this.debrisBatches) {
      const source = Math.floor(batch.meshId / PIECES_PER_BUILDING);
      const mesh = this.brokenMeshes.get(source);
      const piece = mesh?.pieces[batch.meshId - source * PIECES_PER_BUILDING];
      if (!mesh || !piece) continue;
      const entry = this.staticPropMeshes.get(source);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, this.debrisInstanceBuffer, batch.firstInstance * STATIC_PROP_INSTANCE_FLOATS * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      for (const draw of piece.draws) {
        if (!isShadow) pass.setBindGroup(1, entry?.mesh.submeshes?.[draw.range]?.bindGroup ?? entry?.bindGroup ?? this.defaultUnitMatBindGroup);
        pass.drawIndexed(draw.indexCount, batch.count, draw.firstIndex);
        calls++;
      }
    }
    return calls;
  }

  private drawObstacles(pass: GPURenderPassEncoder, isShadow: boolean): number {
    if (this.obstacleCount === 0 || this.obstacleBatches.length === 0) return 0;
    pass.setPipeline(isShadow ? this.shadowObstaclePipeline : this.scenePipelines.obstacle);
    if (!isShadow) pass.setBindGroup(0, this.frameBindGroup);
    let calls = 0;
    for (const batch of this.obstacleBatches) {
      if (batch.count <= 0) continue;
      const mesh = this.obstacleMeshes.get(batch.variant) ?? this.fortificationMesh;
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, this.obstacleInstanceBuffer, batch.firstInstance * OBSTACLE_STRIDE_FLOATS * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indexCount, batch.count);
      calls++;
    }
    return calls;
  }

  private drawStaticProps(pass: GPURenderPassEncoder, isShadow: boolean): number {
    return this.drawPropList(pass, isShadow, this.staticPropInstanceBuffer, this.staticPropBatches)
      // Stumps are too low for their shadows to be worth drawing
      + (isShadow ? 0 : this.drawPropList(pass, isShadow, this.stumpInstanceBuffer, this.stumpBatches));
  }

  private drawPropList(
    pass: GPURenderPassEncoder, isShadow: boolean, instances: GPUBuffer | null, batches: readonly StaticPropBatch[],
  ): number {
    if (!instances || batches.length === 0) return 0;
    pass.setPipeline(isShadow ? this.shadowStaticPropPipeline : this.scenePipelines.staticProp);
    if (!isShadow) pass.setBindGroup(0, this.frameBindGroup);
    let calls = 0;
    for (const batch of batches) {
      if (batch.count <= 0) continue;
      const entry = this.staticPropMeshes.get(batch.meshId);
      if (!entry) continue;
      const { mesh } = entry;
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, instances, batch.firstInstance * STATIC_PROP_INSTANCE_FLOATS * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      if (!isShadow && mesh.submeshes && mesh.submeshes.length > 0) {
        for (const sub of mesh.submeshes) {
          pass.setBindGroup(1, sub.bindGroup);
          pass.drawIndexed(sub.indexCount, batch.count, sub.firstIndex);
          calls++;
        }
      } else {
        if (!isShadow) pass.setBindGroup(1, entry.bindGroup);
        pass.drawIndexed(mesh.indexCount, batch.count);
        calls++;
      }
    }
    return calls;
  }

  /**
   * Replaces the scattered props with the caller's own, `[x, y, z, yaw, sx, sy, sz, colorTint]` each.
   * They stay exactly where they are put until the next `initTerrainChunks`, which scatters again. The
   * graphics presets draw a share from the start of each list, so put the important ones first.
   */
  public uploadCustomProps(boulders: Float32Array, foliage: Float32Array): void {
    this.scatteredProps = null;
    this.uploadPropBatch('boulder', boulders);
    this.uploadPropBatch('foliage', foliage);
  }

  /** The surface of the simulation's water, over every part of the ground that dips below it. */
  private drawWater(pass: GPURenderPassEncoder): number {
    const level = this.simWater;
    if (level === null) return 0;
    pass.setPipeline(this.scenePipelines.water);
    pass.setBindGroup(0, this.frameBindGroup);
    pass.setBindGroup(1, this.emptyBindGroup);
    pass.setBindGroup(2, this.emptyBindGroup);
    pass.setBindGroup(3, this.reflections.bindGroup);
    let draws = 0;
    for (const chunk of this.terrainChunks) {
      if (chunk.minY >= level) continue;
      if (!isAabbInFrustum(this.renderFrustumPlanes, chunk.minX, level, chunk.minZ, chunk.maxX, level, chunk.maxZ)) continue;
      pass.setVertexBuffer(0, chunk.vertexBuffer);
      pass.setIndexBuffer(chunk.indexBuffer, 'uint32');
      pass.drawIndexed(chunk.indexCount);
      draws++;
    }
    return draws;
  }

  private propWaterLevel(): number {
    return this.simWater ?? (this.waterEnabled ? this.waterLevel : Number.NEGATIVE_INFINITY);
  }

  private uploadPropBatch(kind: PropKind, data: Float32Array): void {
    const batch = this.propBatches[kind];
    batch.count = Math.floor(data.length / PROP_INSTANCE_FLOATS);
    batch.data = data;
    if (batch.count === 0) return;
    const bytes = batch.count * PROP_INSTANCE_FLOATS * 4;
    if (!batch.instanceBuffer || batch.instanceBuffer.size < bytes) {
      batch.instanceBuffer?.destroy();
      batch.instanceBuffer = this.device.createBuffer({
        label: `Prop Instances (${kind})`,
        size: bytes,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(batch.instanceBuffer, 0, data.buffer, data.byteOffset, bytes);
  }

  /** Refits the scattered props after craters, terrain edits, flooding or construction. */
  private refreshScatteredProps(timeSec: number): void {
    if (!this.propsDirty) return;
    // Rapid artillery cratering edits terrain up to 20x/sec; throttle prop re-grounding to 4 Hz
    // while keeping terrain init, flooding, and obstacle placement immediate.
    if (!this.propsRefreshImmediate && this.lastPropRefreshSec >= 0 && timeSec - this.lastPropRefreshSec < 0.25) {
      return;
    }
    this.propsDirty = false;
    this.propsRefreshImmediate = false;
    this.lastPropRefreshSec = timeSec;
    if (!this.scatteredProps || !this.propField) return;
    const placed = groundProps(this.scatteredProps, this.propField);
    this.uploadPropBatch('boulder', placed.boulder);
    this.uploadPropBatch('foliage', placed.foliage);
  }

  /** Draws the preset's share of one kind of prop. Returns the draw calls made. */
  private drawProps(pass: GPURenderPassEncoder, kind: PropKind, pipeline: GPURenderPipeline): number {
    if (kind === 'boulder' && !this.bouldersEnabled) return 0;
    if (kind === 'foliage' && !this.foliageEnabled) return 0;
    const { mesh, instanceBuffer, count } = this.propBatches[kind];
    const density = kind === 'boulder' ? this.profile.boulderDensity : this.profile.foliageDensity;
    const drawn = Math.round(count * density);
    if (!this.propsEnabled || !instanceBuffer || drawn === 0) return 0;
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, mesh.vertexBuffer);
    pass.setVertexBuffer(1, instanceBuffer);
    pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
    pass.drawIndexed(mesh.indexCount, drawn);
    return 1;
  }

  /**
   * Tells the shader and the unit packer how a mesh walks. A pinned clip plays by the clock, but its
   * feet still follow the ground.
   */
  private applyGait(meshCode: number): void {
    const entry = this.meshes.get(meshCode)!;
    const { gait, gpuJointMatrices: palette, jointBuffer } = entry;
    if (!palette || !jointBuffer) return;
    const walking = gait && entry.overrideClip === null ? gait : null;
    this.unitPacker.strides.setMesh(meshCode, walking);
    const header = palette.subarray(SKIN_GAIT_AT, SKIN_STRIDE_AT);
    header.fill(0);
    if (gait) header.set([gait.walkStride, gait.runStride, gait.turnRadius, walking ? 1 : 0, footReach(gait)]);
    this.device.queue.writeBuffer(jointBuffer, SKIN_GAIT_AT * 4, palette.buffer as ArrayBuffer, SKIN_GAIT_AT * 4, header.byteLength);
  }

  /**
   * Pins every unit of a mesh code to one animation clip, at `speed`. `'auto'` goes back to choosing
   * the clip from what each unit is doing.
   */
  public setActiveClipForMesh(meshCode: number, clipName: string, speed = 1.0): void {
    const entry = this.meshes.get(meshCode);
    if (!entry) return;
    entry.animSpeed = Number.isFinite(speed) ? speed : 1.0;
    const anims = entry.pbrAsset?.animations;
    if (!anims || anims.length === 0) return;

    const target = clipName.trim().toLowerCase();
    if (!target) return;
    if (target === 'auto') {
      entry.overrideClip = null;
      this.applyGait(meshCode);
      return;
    }
    let idx = anims.findIndex((c) => c.name.toLowerCase() === target);
    if (idx < 0) {
      idx = anims.findIndex((c) => c.name.toLowerCase().includes(target));
    }
    if (idx >= 0) {
      entry.overrideClip = idx;
      this.applyGait(meshCode);
    }
  }

  /** Lets each unit of a mesh code play the clip that fits what it is doing again. */
  public clearClipOverrideForMesh(meshCode: number): void {
    const entry = this.meshes.get(meshCode);
    if (!entry) return;
    entry.overrideClip = null;
    this.applyGait(meshCode);
  }

  /** Returns the registered `PbrMeshAsset` for a mesh code (used by Rig Studio inspector). */
  /** Whether units of `meshCode` have a skeleton and no turret bone, so only all of them can turn. */
  public turnsWholeBody(meshCode: number): boolean {
    const asset = (this.meshes.get(meshCode) ?? this.meshes.get(0))?.pbrAsset;
    return asset !== undefined && asset.turretNode === undefined && isGpuSkinnable(asset);
  }

  public getMeshAsset(meshCode: number): PbrMeshAsset | null {
    return this.meshes.get(meshCode)?.pbrAsset ?? null;
  }

  /**
   * Uploads 7-float overlay line vertices (`[x, y, z, r, g, b, a]`) for 3D Rig Studio skeleton
   * bones & joints, rendered on top of scene geometry with the `rigGizmo` pipeline.
   */
  public uploadRigGizmos(lineData: Float32Array, vertexCount: number): void {
    const maxVerts = Math.floor(lineData.length / OVERLAY_VERTEX_FLOATS);
    const count = Math.max(0, Math.min(vertexCount, maxVerts));
    this.rigGizmoVertCount = count;
    if (count <= 0) return;

    if (count > this.rigGizmoCapVerts) {
      this.rigGizmoCapVerts = Math.max(count * 2, 512);
      this.rigGizmoVertexBuffer.destroy();
      this.rigGizmoVertexBuffer = this.device.createBuffer({
        label: 'Rig Gizmo Vertex Buffer',
        size: this.rigGizmoCapVerts * OVERLAY_VERTEX_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(
      this.rigGizmoVertexBuffer,
      0,
      lineData.buffer,
      lineData.byteOffset,
      count * OVERLAY_VERTEX_FLOATS * 4,
    );
  }

  /** Optional early camera hook if a caller wants exact same-frame culling of selection rings. Units are culled in `render`. */
  public setCameraForCulling(viewProj: Float32Array, cameraEye: Float32Array): void {
    this.lastViewProj.set(viewProj);
    this.lastCameraEye[0] = cameraEye[0] ?? 0;
    this.lastCameraEye[1] = cameraEye[1] ?? 0;
    this.lastCameraEye[2] = cameraEye[2] ?? 0;
    this.hasCamera = true;
    extractFrustumPlanes(viewProj, this.shapePlanes);
  }

  /** The battle time of the units next uploaded, which tells how fast they walk. */
  public setUnitTime(seconds: number): void {
    this.unitPacker.seconds = seconds;
  }

  /** Returns live per-frame render telemetry for the profiler HUD. */
  public getFrameStats(): FrameRenderStats {
    return { ...this.frameStats };
  }

  public initTerrainChunks(sim: WasmSim, initialHeights: Float32Array): TerrainStats {
    for (const chunk of this.terrainChunks) {
      chunk.vertexBuffer.destroy();
      chunk.indexBuffer.destroy();
    }
    this.terrainChunks = [];
    this.totalChunksRebuilt = 0;

    this.cellSize = sim.cellSize;
    this.originX = sim.originX;
    this.originZ = sim.originZ;
    this.fieldWidthWorld = sim.worldWidth;
    this.fieldDepthWorld = sim.worldDepth;
    this.groundPaint.setMap({ originX: this.originX, originZ: this.originZ, width: this.fieldWidthWorld, depth: this.fieldDepthWorld });

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < initialHeights.length; i++) {
      const h = initialHeights[i] ?? 0;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    if (!Number.isFinite(minH)) { minH = 0; maxH = 1; }
    this.minHeight = minH;
    this.maxHeight = maxH;
    const maxSpan = Math.max(this.fieldWidthWorld, this.fieldDepthWorld);
    this.lightGrid = lightGridFor(this.originX, this.originZ, this.fieldWidthWorld, this.fieldDepthWorld);
    this.lightsStale = true;
    this.fogStart = this.theme.fogStart ?? Math.max(maxSpan * 1.1, 140);
    this.fogEnd = this.theme.fogEnd ?? Math.max(maxSpan * 3.0, 380);

    const centerX = this.originX + this.fieldWidthWorld * 0.5;
    const centerY = (minH + maxH) * 0.5;
    const centerZ = this.originZ + this.fieldDepthWorld * 0.5;
    writeTexelSnappedLightViewProj(
      this.lightViewProj,
      this.lightViewScratch,
      this.lightOrthoScratch,
      centerX, centerY, centerZ, SHADOW_NEAR_RADIUS, this.theme.sunDir, this.profile.shadowTileSize,
    );
    writeTexelSnappedLightViewProj(
      this.lightViewProjFar,
      this.lightViewScratch,
      this.lightOrthoScratch,
      centerX, centerY, centerZ, Math.max(SHADOW_FAR_RADIUS, maxSpan * 0.65), this.theme.sunDir, this.profile.shadowTileSize,
    );

    if (this.losWidth !== sim.gridWidth || this.losHeight !== sim.gridDepth) {
      this.losTexture.destroy();
      this.losWidth = sim.gridWidth;
      this.losHeight = sim.gridDepth;
      this.losTexture = this.createR8Texture('LOS Overlay Texture', sim.gridWidth, sim.gridDepth, 0);
      this.losBindGroup = this.createAuxBindGroup(this.losTexture);
    }

    if (this.fowWidth !== sim.gridWidth || this.fowHeight !== sim.gridDepth) {
      this.fowTexture.destroy();
      this.fowWidth = sim.gridWidth;
      this.fowHeight = sim.gridDepth;
      this.fowTexture = this.createR8Texture('Fog of War Texture', sim.gridWidth, sim.gridDepth, 255);
      this.frameBindGroup = this.createFrameBindGroup();
    }

    const chunkCount = sim.chunkCount();
    for (let i = 0; i < chunkCount; i++) {
      const info = sim.readChunkInfo(i);
      if (!info) continue;
      const verts = sim.readChunkVertices(i, info.vertexCount);
      const indices = buildChunkIndices(info.maxX - info.minX + 1, info.maxZ - info.minZ + 1);
      const cMinX = this.originX + info.minX * this.cellSize;
      const cMaxX = this.originX + info.maxX * this.cellSize;
      const cMinZ = this.originZ + info.minZ * this.cellSize;
      const cMaxZ = this.originZ + info.maxZ * this.cellSize;
      let cMinY = minH - 1.0;
      let cMaxY = maxH + 1.0;
      if (verts.length >= TERRAIN_VERTEX_FLOATS) {
        cMinY = Number.POSITIVE_INFINITY;
        cMaxY = Number.NEGATIVE_INFINITY;
        for (let v = 1; v < verts.length; v += TERRAIN_VERTEX_FLOATS) {
          const y = verts[v]!;
          if (y < cMinY) cMinY = y;
          if (y > cMaxY) cMaxY = y;
        }
        cMinY -= 1.0;
        cMaxY += 1.0;
      }
      this.terrainChunks.push({
        info,
        vertexBuffer: this.createVertexBuffer(`Terrain Chunk ${i} VB`, verts),
        indexBuffer: this.createIndexBuffer32(`Terrain Chunk ${i} IB`, indices),
        indexCount: indices.length,
        minX: cMinX,
        minY: cMinY,
        minZ: cMinZ,
        maxX: cMaxX,
        maxY: cMaxY,
        maxZ: cMaxZ,
      });
      this.totalChunksRebuilt++;
    }

    this.uploadObstacles(sim.readObstacles());
    this.propField = {
      heights: initialHeights.slice(),
      gridWidth: sim.gridWidth,
      gridDepth: sim.gridDepth,
      cellSize: this.cellSize,
      originX: this.originX,
      originZ: this.originZ,
      waterLevel: this.propWaterLevel(),
      obstacles: this.propObstacles(),
    };
    this.syncParticleTerrain();
    this.scatteredProps = scatterEnvironmentProps(this.propField);
    this.propsDirty = true;
    this.propsRefreshImmediate = true;
    this.farShadowDirty = true;
    return {
      centerX,
      centerY,
      centerZ,
      spanX: this.fieldWidthWorld,
      spanZ: this.fieldDepthWorld,
      minHeight: minH,
      maxHeight: maxH,
      originX: this.originX,
      originZ: this.originZ,
    };
  }

  public syncDirtyTerrainChunks(sim: WasmSim): number {
    let rebuilt = 0;
    for (let i = 0; i < this.terrainChunks.length; i++) {
      const info = sim.readChunkInfo(i);
      if (!info || !info.dirty) continue;
      const verts = sim.readChunkVertices(i, info.vertexCount);
      const gpuChunk = this.terrainChunks[i]!;
      this.device.queue.writeBuffer(gpuChunk.vertexBuffer, 0, verts.buffer, verts.byteOffset, verts.byteLength);
      gpuChunk.info = info;
      let cMinY = Number.POSITIVE_INFINITY;
      let cMaxY = Number.NEGATIVE_INFINITY;
      for (let v = 1; v < verts.length; v += TERRAIN_VERTEX_FLOATS) {
        const y = verts[v]!;
        if (y < cMinY) cMinY = y;
        if (y > cMaxY) cMaxY = y;
      }
      if (Number.isFinite(cMinY)) {
        gpuChunk.minY = cMinY - 1.0;
        gpuChunk.maxY = cMaxY + 1.0;
      }
      if (this.propField) {
        const { heights, gridWidth } = this.propField;
        const width = info.maxX - info.minX + 1;
        for (let v = 0; v * TERRAIN_VERTEX_FLOATS < verts.length; v++) {
          const at = (info.minZ + Math.floor(v / width)) * gridWidth + info.minX + (v % width);
          heights[at] = verts[v * TERRAIN_VERTEX_FLOATS + 1]!;
        }
        this.propsDirty = true;
      }
      rebuilt++;
      this.totalChunksRebuilt++;
    }
    if (rebuilt > 0) {
      this.farShadowDirty = true;
      this.syncParticleTerrain();
    }
    return rebuilt;
  }

  private syncParticleTerrain(): void {
    if (!this.propField) return;
    const { heights, gridWidth, gridDepth, cellSize, originX, originZ } = this.propField;
    this.particleGpu.setTerrain(heights, gridWidth, gridDepth, cellSize, originX, originZ);
    this.syncFooting();
    const terrain = this.particleGpu.getTerrain();
    if (terrain === this.decalTerrain) return;
    this.decalTerrain = terrain;
    this.unitBindGroup = this.createUnitBindGroup();
    this.decalBindGroup = this.device.createBindGroup({
      label: 'Decal BG',
      layout: this.decalBgl,
      entries: [{ binding: 0, resource: terrain.createView() }],
    });
  }

  /** Brings the heights that legs are fitted to up to date with the ground and the bridges. */
  private syncFooting(): void {
    if (!this.propField || this.bridges.length === 0) {
      if (!this.footingTerrain) return;
      this.footingTerrain.destroy();
      this.footingTerrain = null;
      this.unitBindGroup = this.createUnitBindGroup();
      return;
    }
    const size = { width: this.propField.gridWidth, height: this.propField.gridDepth };
    if (this.footingTerrain?.width !== size.width || this.footingTerrain.height !== size.height) {
      this.footingTerrain?.destroy();
      this.footingTerrain = this.device.createTexture({
        label: 'Unit Footing Heights', size, format: 'r32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.unitBindGroup = this.createUnitBindGroup();
    }
    const heights = bridgeFooting(this.bridges, this.propField);
    this.device.queue.writeTexture(
      { texture: this.footingTerrain }, heights as unknown as BufferSource, { bytesPerRow: size.width * 4, rowsPerImage: size.height }, size,
    );
  }

  public uploadLosOverlay(bytes: Uint8Array, width: number, height: number): void {
    if (width !== this.losWidth || height !== this.losHeight) return;
    this.device.queue.writeTexture(
      { texture: this.losTexture },
      bytes as unknown as BufferSource,
      { bytesPerRow: width, rowsPerImage: height },
      { width, height },
    );
  }

  /** Uploads Fog-of-War shroud bytes (0 = Unexplored, 128 = Explored, 255 = Visible). */
  public uploadVisionOverlay(bytes: Uint8Array, width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    if (width !== this.fowWidth || height !== this.fowHeight) {
      this.fowTexture.destroy();
      this.fowWidth = width;
      this.fowHeight = height;
      this.fowTexture = this.createR8Texture('Fog of War Texture', width, height, 255);
      this.frameBindGroup = this.createFrameBindGroup();
    }
    this.device.queue.writeTexture(
      { texture: this.fowTexture },
      bytes as unknown as BufferSource,
      { bytesPerRow: width, rowsPerImage: height },
      { width, height },
    );
  }

  public uploadObstacles(data: Float32Array): void {
    const count = Math.floor(data.length / OBSTACLE_STRIDE_FLOATS);
    const kept = new Float32Array(count * OBSTACLE_STRIDE_FLOATS);
    const fallen = new Set<number>();
    let length = 0;
    for (let i = 0; i < count; i++) {
      const o = i * OBSTACLE_STRIDE_FLOATS;
      if (boxFallen(data, o)) fallen.add(i);
      else {
        kept.set(data.subarray(o, o + OBSTACLE_STRIDE_FLOATS), length);
        length += OBSTACLE_STRIDE_FLOATS;
      }
    }
    this.obstacleBoxes = kept.slice(0, length);
    const changed = fallen.size !== this.fallenObstacles.size || [...fallen].some((i) => !this.fallenObstacles.has(i));
    this.fallenObstacles = fallen;
    if (changed) this.uploadCombinedStaticProps();
    this.refreshPropObstacles();
    this.uploadObstacleInstances();
  }

  /** Uploads the boxes to draw: all but the structures that have their own 3D mesh. */
  private uploadObstacleInstances(): void {
    this.farShadowDirty = true;
    const drawn = withoutMeshedStructures(
      this.obstacleBoxes,
      (def) => {
        const binding = this.structureMeshMap[def];
        return binding !== undefined && this.staticPropMeshes.has(binding.meshId);
      },
    );
    const count = drawn.length / OBSTACLE_STRIDE_FLOATS;
    this.obstacleCount = count;
    const partitioned = partitionObstaclesByVariant(drawn);
    this.obstacleBatches = partitioned.batches;
    this.obstacleData = partitioned.data;
    if (count <= 0) return;
    if (count > this.obstacleCap) {
      this.obstacleCap = Math.max(count * 2, 32);
      this.obstacleInstanceBuffer.destroy();
      this.obstacleInstanceBuffer = this.device.createBuffer({
        label: 'Obstacle Instance Buffer',
        size: this.obstacleCap * OBSTACLE_STRIDE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(
      this.obstacleInstanceBuffer,
      0,
      partitioned.data.buffer,
      partitioned.data.byteOffset,
      count * OBSTACLE_STRIDE_FLOATS * 4,
    );
  }

  /**
   * Packs and uploads the units, which `render` culls and sorts by LOD on the GPU, and the overlay lines.
   * Accepts both the unit record of this version and its older ones of 20 and 16 floats. When `unitBufferVersion` is passed
   * (incremented only on new sim packets, ~30 Hz), intermediate 144 Hz display frames skip re-packing
   * and re-uploading unit storage buffers completely and interpolate on the GPU via `interp.alpha`.
   */
  public uploadUnitsAndOverlays(
    unitData: Float32Array,
    unitCount: number,
    orderLineData: Float32Array,
    orderLineCount: number,
    dragOverlay?: DragOverlayState,
    unitStrideFloats?: number,
    interp: UnitInterpView | null = null,
    unitBufferVersion?: number,
  ): void {
    this.overlayFloatCount = 0;
    this.unitCount = Math.max(0, unitCount);
    const alpha = interp ? interp.alpha : 1.0;
    this.unitInterpAlpha = alpha;

    if (this.unitCount > 0) {
      const hasPrev = Boolean(interp);
      const sameTick = unitBufferVersion !== undefined
        && unitBufferVersion === this.uploadedUnitsKey
        && unitData === this.uploadedUnitsRef
        && this.unitCount === this.uploadedUnitsCount
        // Previous poses already uploaded serve a settled frame too: at alpha 1 they are not seen.
        && (!hasPrev || this.uploadedHadPrev);

      if (!sameTick) {
        const stride = unitStrideFloats
          ?? [RENDER_UNIT_STRIDE_FLOATS, ...OLDER_UNIT_STRIDES].find((floats) => unitData.length >= unitCount * floats)
          ?? 16;
        for (let code = 0; code < MAX_MESH_SLOTS; code++) this.hasMesh[code] = this.meshes.has(code) ? 1 : 0;
        this.unitPacker.packTick(unitData, unitCount, stride, this.hasMesh, interp);
        this.unitStride = stride;

        const unitBytes = unitCount * PACKED_UNIT_BYTES;
        const prevBytes = unitCount * PACKED_PREV_BYTES;
        let resized = false;
        if (unitBytes > this.unitBuffer.size) {
          this.unitBuffer.destroy();
          this.unitBuffer = this.createUnitBuffer(unitCount * 2);
          resized = true;
        }
        if (prevBytes > this.prevUnitBuffer.size) {
          this.prevUnitBuffer.destroy();
          this.prevUnitBuffer = this.createPrevUnitBuffer(unitCount * 2);
          resized = true;
        }
        if (resized) {
          this.unitBindGroup = this.createUnitBindGroup();
          this.cullBindGroup = this.createCullBindGroup();
        }
        this.device.queue.writeBuffer(this.unitBuffer, 0, this.unitPacker.f32.buffer, 0, unitBytes);
        this.device.queue.writeBuffer(this.prevUnitBuffer, 0, this.unitPacker.prevF32.buffer, 0, prevBytes);
        this.uploadedUnitsRef = unitData;
        this.uploadedUnitsCount = this.unitCount;
        this.uploadedUnitsKey = unitBufferVersion ?? -1;
        this.uploadedHadPrev = hasPrev;
        this.unitBufferUploads++;
      }
      this.pushUnitRings(alpha);
      this.text.trackUnits(unitData, this.unitCount, this.unitStride, !sameTick);
    } else {
      this.text.trackUnits(unitData, 0, this.unitStride, true);
      this.uploadedUnitsRef = null;
      this.uploadedUnitsCount = 0;
      this.uploadedUnitsKey = -1;
      this.uploadedHadPrev = false;
      this.frameStats.visibleUnits = 0;
      this.frameStats.culledUnits = 0;
    }

    this.uploadOrderLines(orderLineData, this.orderOverlayEnabled ? orderLineCount : 0, unitBufferVersion);

    if (dragOverlay?.facingStart && dragOverlay.facingEnd) {
      const s = dragOverlay.facingStart, e = dragOverlay.facingEnd;
      const cr = dragOverlay.facingAttack ? 1.0 : 0.32;
      const cg = dragOverlay.facingAttack ? 0.42 : 0.94;
      const cb = dragOverlay.facingAttack ? 0.22 : 0.68;
      this.pushGroundRing(s[0], s[1] + 0.25, s[2], 1.6, 16, cr, cg, cb, 0.95);
      this.pushLine(s[0], s[1] + 0.35, s[2], e[0], e[1] + 0.35, e[2], cr, cg, cb, 0.95);
      const dx = e[0] - s[0], dz = e[2] - s[2], len = Math.hypot(dx, dz);
      if (len > 1.2) {
        const nx = dx / len, nz = dz / len, wing = Math.min(2.6, len * 0.35);
        this.pushLine(e[0], e[1] + 0.35, e[2], e[0] - (nx * 0.8 + nz * 0.55) * wing, e[1] + 0.35, e[2] - (nz * 0.8 - nx * 0.55) * wing, cr, cg, cb, 0.95);
        this.pushLine(e[0], e[1] + 0.35, e[2], e[0] - (nx * 0.8 - nz * 0.55) * wing, e[1] + 0.35, e[2] - (nz * 0.8 + nx * 0.55) * wing, cr, cg, cb, 0.95);
      }
    }

    if (dragOverlay?.targetReticle) {
      const p = dragOverlay.targetReticle;
      const rad = dragOverlay.targetRadius ?? 8.0;
      const c = dragOverlay.targetColor ?? [1.0, 0.66, 0.24];
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad, 32, c[0], c[1], c[2], 0.95);
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad * 0.32, 16, c[0], c[1], c[2], 0.95);
      this.pushLine(p[0] - rad * 1.2, p[1] + 0.35, p[2], p[0] + rad * 1.2, p[1] + 0.35, p[2], c[0], c[1], c[2], 0.95);
      this.pushLine(p[0], p[1] + 0.35, p[2] - rad * 1.2, p[0], p[1] + 0.35, p[2] + rad * 1.2, c[0], c[1], c[2], 0.95);
      this.pushLine(p[0], p[1] + 0.35, p[2], p[0], p[1] + 45.0, p[2], c[0], c[1], c[2], 0.55);
    }

    const vertCount = Math.floor(this.overlayFloatCount / OVERLAY_VERTEX_FLOATS);
    this.overlayVertCount = vertCount;
    if (vertCount > 0) {
      if (vertCount > this.overlayCapVerts) {
        this.overlayCapVerts = Math.max(vertCount * 2, 4096);
        this.overlayVertexBuffer.destroy();
        this.overlayVertexBuffer = this.device.createBuffer({
          label: 'Overlay Vertex Buffer',
          size: this.overlayCapVerts * OVERLAY_VERTEX_FLOATS * 4,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      this.device.queue.writeBuffer(
        this.overlayVertexBuffer,
        0,
        this.overlayScratch.buffer,
        0,
        vertCount * OVERLAY_VERTEX_FLOATS * 4,
      );
    }
  }

  /** Uploads the order lines, unless `version` says the same ones are on the GPU already. */
  private uploadOrderLines(data: Float32Array, count: number, version: number | undefined): void {
    this.orderLineCount = Math.max(0, count);
    if (this.orderLineCount === 0) return;
    if (version !== undefined && version === this.uploadedOrderLinesKey && data === this.uploadedOrderLines) return;
    const bytes = this.orderLineCount * OVERLAY_LINE_FLOATS * 4;
    if (!this.orderLineBuffer || this.orderLineBuffer.size < bytes) {
      this.orderLineBuffer?.destroy();
      this.orderLineBuffer = this.device.createBuffer({
        label: 'Order Line Buffer',
        size: Math.max(bytes * 2, 256 * OVERLAY_LINE_FLOATS * 4),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.orderLineBuffer, 0, data.buffer, data.byteOffset, bytes);
    this.uploadedOrderLines = data;
    this.uploadedOrderLinesKey = version ?? -1;
  }

  /** Rings under the selected and hovered units in view (O(selected), GPU-matched interpolation). */
  private pushUnitRings(alpha: number): void {
    const { f32, u32, prevF32, ringUnitIndices } = this.unitPacker;
    if (ringUnitIndices.length === 0) return;
    if (this.hasCamera) extractFrustumPlanes(this.lastViewProj, this.cullFrustumPlanes);
    const lerp = alpha < 0.999;
    for (let k = 0; k < ringUnitIndices.length; k++) {
      const idx = ringUnitIndices[k]!;
      const at = idx * PACKED_UNIT_WORDS;
      const flags = (u32[at + PACKED_FLAGS_WORD]! >>> PACKED_FLAGS_SHIFT) & 3;
      if (flags === 0) continue;
      let x = f32[at]!;
      let y = f32[at + 1]!;
      let z = f32[at + 2]!;
      if (lerp) {
        const p = idx * PACKED_PREV_WORDS;
        const px = prevF32[p]!;
        const py = prevF32[p + 1]!;
        const pz = prevF32[p + 2]!;
        x = px + (x - px) * alpha;
        y = py + (y - py) * alpha;
        z = pz + (z - pz) * alpha;
      }
      const ringR = Math.max(f32[at + 4]!, f32[at + 6]!) * 0.62 + 0.45;
      if (this.hasCamera && !isSphereInFrustum(this.cullFrustumPlanes, x, y, z, ringR)) continue;
      if ((flags & 1) !== 0) {
        this.pushGroundRing(x, y + 0.18, z, ringR, 20, 0.35, 1.0, 0.68, 0.92);
      } else {
        this.pushGroundRing(x, y + 0.18, z, ringR, 20, 0.88, 0.95, 1.0, 0.62);
      }
    }
  }

  /**
   * Splits incoming VFX stream into additive HDR VFX + alpha-blended persistent ground decals
   * AND takes point lights from explosions, muzzle flashes, and orbital beams.
   */
  public uploadVfx(data: Float32Array, count: number): void {
    let vCount = 0;
    let underCount = 0;
    let dCount = 0;
    let largestDecal = 0;
    let lCount = 0;
    this.explosionLights.length = 0;

    if (count > 0) {
      if (count > this.vfxCap) {
        this.vfxCap = Math.max(count * 2, 1024);
        this.vfxScratch = new Float32Array(this.vfxCap * VFX_STRIDE_FLOATS);
        this.vfxInstanceBuffer.destroy();
        this.vfxInstanceBuffer = this.device.createBuffer({
          label: 'VFX Instance Buffer',
          size: this.vfxCap * VFX_STRIDE_FLOATS * 4,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }

      for (let i = 0; i < count; i++) {
        if (isUnderParticles(Math.round(data[i * VFX_STRIDE_FLOATS + 11] ?? 0))) underCount++;
      }
      let under = 0;
      let over = underCount;

      for (let i = 0; i < count; i++) {
        const srcOff = i * VFX_STRIDE_FLOATS;
        const kind = data[srcOff + 11] ?? 0;
        const kRound = Math.round(kind);

        if (kRound === VFX_KIND_DECAL) {
          if (dCount >= this.decalCap) {
            this.decalCap = Math.max(dCount * 2, 256);
            const nextDecal = new Float32Array(this.decalCap * VFX_STRIDE_FLOATS);
            nextDecal.set(this.decalScratch);
            this.decalScratch = nextDecal;
            this.decalInstanceBuffer.destroy();
            this.decalInstanceBuffer = this.device.createBuffer({
              label: 'Decal Instance Buffer',
              size: this.decalCap * VFX_STRIDE_FLOATS * 4,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }
          const dstOff = dCount * VFX_STRIDE_FLOATS;
          for (let k = 0; k < VFX_STRIDE_FLOATS; k++) {
            this.decalScratch[dstOff + k] = data[srcOff + k]!;
          }
          largestDecal = Math.max(largestDecal, data[srcOff + 10]!);
          dCount++;
        } else {
          const dstOff = (isUnderParticles(kRound) ? under++ : over++) * VFX_STRIDE_FLOATS;
          for (let k = 0; k < VFX_STRIDE_FLOATS; k++) {
            this.vfxScratch[dstOff + k] = data[srcOff + k]!;
          }
          vCount++;

          // Dynamic point lights from explosions (2), sky beams (6), and muzzle flashes (1)
          if (lCount < MAX_LIGHTS) {
            const alpha = data[srcOff + 9] ?? 0;
            const rad = data[srcOff + 10] ?? 1;
            const isExplosion = kRound === VFX_EXPLOSION && alpha > 0.35;
            const isSkyBeam = kRound === VFX_SKY_BEAM && alpha > 0.20;
            const isFlash = kRound === VFX_MUZZLE && alpha > 0.65 && rad >= 0.3;
            if (isExplosion || isSkyBeam || isFlash) {
              if (isExplosion) this.explosionLights.push(lCount);
              packLight(this.effectLights, lCount * LIGHT_FLOATS, {
                position: [data[srcOff]!, data[srcOff + 1]! + (isSkyBeam ? 4.0 : 1.4), data[srcOff + 2]!],
                color: [data[srcOff + 6]!, data[srcOff + 7]!, data[srcOff + 8]!],
                intensity: (isSkyBeam ? 18.0 : isExplosion ? 10.5 : 4.2) * alpha,
                radius: isSkyBeam ? Math.max(28.0, rad * 8.5) : isExplosion ? Math.max(14.0, rad * 4.5) : 9.0,
              });
              lCount++;
            }
          }
        }
      }
    }

    this.vfxCount = vCount;
    this.vfxUnderCount = underCount;
    this.decalCount = dCount;
    this.decalVertices = decalVertexCount(largestDecal, this.cellSize);
    // Without effect lights before or now, the game's own stay binned as they are
    if (lCount > 0 || this.effectLightCount > 0) this.lightsStale = true;
    this.effectLightCount = lCount;
    this.frameStats.vfx = vCount;
    this.frameStats.decals = dCount;

    if (vCount > 0) {
      this.device.queue.writeBuffer(
        this.vfxInstanceBuffer,
        0,
        this.vfxScratch.buffer,
        0,
        vCount * VFX_STRIDE_FLOATS * 4,
      );
    }
    if (dCount > 0) {
      this.device.queue.writeBuffer(
        this.decalInstanceBuffer,
        0,
        this.decalScratch.buffer,
        0,
        dCount * VFX_STRIDE_FLOATS * 4,
      );
    }
  }

  /** Uploads only the particles spawned since the last frame; `render` then simulates and draws all. */
  public uploadParticles(frame: GpuParticleFrame): void {
    this.particleGpu.upload(frame, this.profile.maxParticles);
    this.frameStats.particles = frame.liveCount;
  }

  /**
   * Stores a picture or flipbook under the name a particle layer's `texture` refers to. It is stretched
   * to a square of `PARTICLE_TEXTURE_SIZE` pixels; transparent parts do not show.
   */
  public async registerParticleTexture(name: string, picture: ImageBitmapSource): Promise<void> {
    const size = PARTICLE_TEXTURE_SIZE;
    const bitmap = await createImageBitmap(picture, { resizeWidth: size, resizeHeight: size, resizeQuality: 'high', premultiplyAlpha: 'none' });
    this.particleGpu.registerTexture(name, bitmap);
    bitmap.close();
  }

  /** Wind over the ground in m/s, which carries smoke and embers and leans rain and snow. */
  public setWind(x: number, z: number): void {
    this.weatherState.set({ wind: [x, z] });
    this.particleGpu.setWind(x, z);
  }

  /**
   * Lights the scene for `hours` on a 24-hour clock, with the sun or the moon, blended with the theme.
   * `null`, the default, is the theme's own fixed sun and sky. The game runs the clock.
   */
  public setTimeOfDay(hours: number | null): void {
    this.timeOfDay = hours;
  }

  /** What `setTimeOfDay` was last given. */
  public getTimeOfDay(): number | null {
    return this.timeOfDay;
  }

  /**
   * Blends what `weather` names over `blendSeconds` of render time; the rest stays. Everything is 0 to 1
   * but the wind, in m/s, and all is 0 until set.
   */
  public setWeather(weather: Partial<Weather>, blendSeconds = 0): void {
    this.weatherState.set(weather, blendSeconds);
  }

  /** The weather as it is now, part way through a blend. */
  public getWeather(): Readonly<Weather> {
    return this.weatherState.current;
  }

  /** Lightning: lights everything for a moment from `direction` (above without). It casts no shadows. */
  public flash(strength: number, direction?: readonly [number, number, number]): void {
    this.weatherState.flash(strength, direction);
  }

  /**
   * Adds a point light, or a spotlight with `cone`, which stays until removed. Lights cast no shadows.
   * How many are drawn at once is `maxLights` of the quality preset, shared with battle effects.
   */
  public addLight(light: LightSpec): LightHandle {
    return this.lightSet.add(light);
  }

  private ensureOverlayCapacity(additionalFloats: number): void {
    const needed = this.overlayFloatCount + additionalFloats;
    if (needed <= this.overlayScratch.length) return;
    const nextCapVerts = Math.max(Math.ceil(needed / OVERLAY_VERTEX_FLOATS) * 2, 4096);
    const next = new Float32Array(nextCapVerts * OVERLAY_VERTEX_FLOATS);
    next.set(this.overlayScratch);
    this.overlayScratch = next;
  }

  private pushLine(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r: number, g: number, b: number, a: number,
  ): void {
    this.ensureOverlayCapacity(14);
    const buf = this.overlayScratch;
    let o = this.overlayFloatCount;
    buf[o++] = ax; buf[o++] = ay; buf[o++] = az;
    buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
    buf[o++] = bx; buf[o++] = by; buf[o++] = bz;
    buf[o++] = r; buf[o++] = g; buf[o++] = b; buf[o++] = a;
    this.overlayFloatCount = o;
  }

  private pushGroundRing(
    cx: number, cy: number, cz: number,
    radius: number, segments: number,
    r: number, g: number, b: number, a: number,
  ): void {
    const step = (Math.PI * 2) / segments;
    for (let i = 0; i < segments; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      this.pushLine(
        cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius,
        cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius,
        r, g, b, a,
      );
    }
  }

  /**
   * Evaluates active glTF animation clips:
   * - GPU-skinned meshes: computes 16 small joint matrix palettes (64 KB) on CPU, one per clip and
   *   phase, and uploads them to `entry.jointBuffer`; the vertex shader picks one per unit.
   * - Rigid animated meshes: evaluates hierarchical TRS transforms and updates vertex buffers.
   */
  private updateAnimatedPbrMeshes(timeSec: number): void {
    this.animClock = timeSec;
    for (const entry of this.meshes.values()) {
      const asset = entry.pbrAsset;
      if (!asset || asset.animations.length === 0) {
        continue;
      }
      const animTime = timeSec * entry.animSpeed;

      if (entry.jointBuffer && entry.gpuJointMatrices && entry.skinScratch) {
        evaluatePoseBanks(asset, entry.skinScratch, animTime, entry.clipSlots, entry.overrideClip, entry.gpuJointMatrices);
        // The stride poses behind them never change
        this.device.queue.writeBuffer(entry.jointBuffer, 0, entry.gpuJointMatrices.buffer as ArrayBuffer, 0, SKIN_GAIT_AT * 4);
        continue;
      }

      // One vertex buffer serves every unit here, so they all play the same clip.
      const clipIdx = entry.overrideClip ?? 0;
      if (!entry.animVertices || asset.animations[clipIdx]!.tracks.length === 0) continue;
      const out = evaluateSkinnedVertices(asset, animTime, entry.animVertices, clipIdx, entry.skinScratch);
      this.device.queue.writeBuffer(entry.lods[0].vertexBuffer, 0, out.buffer, out.byteOffset, out.byteLength);
      // Only when LOD1 is a second copy of LOD0; an authored LOD1 has its own, smaller vertex buffer.
      const [lod0, lod1] = entry.lods;
      if (lod1.vertexBuffer !== lod0.vertexBuffer && lod1.vertexBuffer.size === lod0.vertexBuffer.size) {
        this.device.queue.writeBuffer(entry.lods[1].vertexBuffer, 0, out.buffer, out.byteOffset, out.byteLength);
      }
    }
  }

  /** Updates texel-snapped 2-cascade directional shadow frustums around `focus`, or what the camera looks at. */
  private updateShadowFrustum(invViewProj: Float32Array, cameraEye: Float32Array, focus?: readonly [number, number, number]): void {
    const camX = cameraEye[0] ?? 0;
    const camY = cameraEye[1] ?? 40;
    const camZ = cameraEye[2] ?? 0;
    const midY = (this.minHeight + this.maxHeight) * 0.5;

    // Unproject NDC (0, 0, 1) to get camera forward ray direction
    const fx = invViewProj[8]! + invViewProj[12]!;
    const fy = invViewProj[9]! + invViewProj[13]!;
    const fz = invViewProj[10]! + invViewProj[14]!;
    const fw = invViewProj[11]! + invViewProj[15]!;
    const farX = fx / (fw || 1);
    const farY = fy / (fw || 1);
    const farZ = fz / (fw || 1);

    const dx = farX - camX;
    const dy = farY - camY;
    const dz = farZ - camZ;

    const fieldCenterX = this.originX + this.fieldWidthWorld * 0.5;
    const fieldCenterZ = this.originZ + this.fieldDepthWorld * 0.5;
    let targetX = focus?.[0] ?? fieldCenterX;
    const targetY = focus?.[1] ?? midY;
    let targetZ = focus?.[2] ?? fieldCenterZ;
    if (!focus && Math.abs(dy) > 1e-4) {
      const t = (midY - camY) / dy;
      if (t > 0 && t < 1200) {
        targetX = Math.min(this.originX + this.fieldWidthWorld, Math.max(this.originX, camX + dx * t));
        targetZ = Math.min(this.originZ + this.fieldDepthWorld, Math.max(this.originZ, camZ + dz * t));
      }
    }

    const maxSpan = Math.max(this.fieldWidthWorld, this.fieldDepthWorld);
    const farRadius = Math.max(SHADOW_FAR_RADIUS, maxSpan * 0.65);

    // Cascade 0 (Near): texel-snapped around what the camera looks at, as wide as it is far away
    const nearRadius = nearShadowRadius(Math.hypot(camX - targetX, camY - targetY, camZ - targetZ), farRadius);
    writeTexelSnappedLightViewProj(
      this.lightViewProj,
      this.lightViewScratch,
      this.lightOrthoScratch,
      targetX, targetY, targetZ, nearRadius, this.atmosphere.shadowDir, this.profile.shadowTileSize,
      Math.max(this.maxHeight - Math.max(targetY, midY), 0),
    );

    // Cascade 1 (Far): texel-snapped 145m radius covering the full battlefield
    writeTexelSnappedLightViewProj(
      this.lightViewProjFar,
      this.lightViewScratch,
      this.lightOrthoScratch,
      fieldCenterX, midY, fieldCenterZ, farRadius, this.atmosphere.shadowDir, this.profile.shadowTileSize,
    );
  }

  private drawShadowCasters(shadowPass: GPURenderPassEncoder, cascade: 'near' | 'far'): number {
    let calls = 0;
    if (this.terrainChunks.length > 0) {
      const planes = cascade === 'near' ? this.shadowNearFrustumPlanes : this.shadowFarFrustumPlanes;
      shadowPass.setPipeline(this.shadowTerrainPipeline);
      for (let i = 0; i < this.terrainChunks.length; i++) {
        const chunk = this.terrainChunks[i]!;
        if (!isAabbInFrustum(planes, chunk.minX, chunk.minY, chunk.minZ, chunk.maxX, chunk.maxY, chunk.maxZ)) {
          continue;
        }
        shadowPass.setVertexBuffer(0, chunk.vertexBuffer);
        shadowPass.setIndexBuffer(chunk.indexBuffer, 'uint32');
        shadowPass.drawIndexed(chunk.indexCount);
        calls++;
      }
    }
    calls += this.drawObstacles(shadowPass, true);
    calls += this.drawStaticProps(shadowPass, true);
    calls += this.drawWrecks(shadowPass, true);
    calls += this.drawDebris(shadowPass, true);
    calls += this.drawProps(shadowPass, 'boulder', this.shadowPropPipeline);
    return calls + this.drawUnits(shadowPass, cascade);
  }

  /** Draws the buckets that `cull_cs` filled for one view. Returns the draw calls made. */
  /** Uploads one kind of this frame's shapes and draws them. Returns the draw calls made. */
  private drawShapes(
    pass: GPURenderPassEncoder,
    stream: { buffer: GPUBuffer | null },
    vertices: ShapeVertices,
    pipeline: GPURenderPipeline,
  ): number {
    if (vertices.count === 0) return 0;
    const bytes = vertices.count * SHAPE_VERTEX_FLOATS * 4;
    if (!stream.buffer || stream.buffer.size < bytes) {
      stream.buffer?.destroy();
      stream.buffer = this.device.createBuffer({
        label: 'Shape Vertex Buffer',
        size: Math.max(bytes * 2, 1024 * SHAPE_VERTEX_FLOATS * 4),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(stream.buffer, 0, vertices.data.buffer, 0, bytes);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.frameBindGroup);
    pass.setVertexBuffer(0, stream.buffer);
    pass.draw(vertices.count);
    return 1;
  }

  private drawUnits(pass: GPURenderPassEncoder, view: CullView): number {
    if (this.unitCount === 0) return 0;
    const isShadow = view !== 'camera';
    const [staticPipeline, skinnedPipeline] = isShadow
      ? [this.shadowUnitPipeline, this.shadowSkinnedUnitPipeline]
      : [this.scenePipelines.unit, this.scenePipelines.skinnedUnit];
    let calls = 0;
    let activeSkinned: boolean | null = null;
    if (isShadow) pass.setBindGroup(1, this.emptyBindGroup);
    pass.setBindGroup(3, this.unitBindGroup);
    for (const bucket of this.unitPlan.buckets[view]) {
      const entry = this.meshes.get(bucket.meshCode)!;
      const mesh = entry.lods[bucket.tier];
      const useSkinned = Boolean(mesh.isSkinned && entry.skinBindGroup);
      if (activeSkinned !== useSkinned) {
        pass.setPipeline(useSkinned ? skinnedPipeline : staticPipeline);
        if (!useSkinned) pass.setBindGroup(2, this.emptyBindGroup);
        activeSkinned = useSkinned;
      }
      if (useSkinned) pass.setBindGroup(2, entry.skinBindGroup!);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, this.visibleIndexBuffer, bucket.visibleBase * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      for (let i = 0; i < bucket.drawCount; i++) {
        if (!isShadow) pass.setBindGroup(1, mesh.submeshes?.[i]?.bindGroup ?? entry.bindGroup);
        pass.drawIndexedIndirect(this.indirectArgsBuffer, (bucket.firstDraw + i) * INDIRECT_ARGS_BYTES);
        calls++;
      }
    }
    return calls;
  }

  /** PASS 0.5: culls the units against the camera and active shadow cascades, and counts their draws. */
  private encodeUnitCulling(
    encoder: GPUCommandEncoder,
    timestampWrites: GPUComputePassTimestampWrites | undefined,
    updateFarShadow: boolean,
  ): void {
    const { unitPlan: plan, device } = this;
    plan.build(this.unitPacker.meshCounts, this.meshes);

    const argsBytes = plan.drawCount * INDIRECT_ARGS_BYTES;
    const visibleBytes = plan.visibleSlots * 4;
    if (argsBytes > this.indirectArgsBuffer.size || visibleBytes > this.visibleIndexBuffer.size) {
      if (argsBytes > this.indirectArgsBuffer.size) {
        this.indirectArgsBuffer.destroy();
        this.indirectArgsBuffer = this.createIndirectArgsBuffer(plan.drawCount * 2);
      }
      if (visibleBytes > this.visibleIndexBuffer.size) {
        this.visibleIndexBuffer.destroy();
        this.visibleIndexBuffer = this.createVisibleIndexBuffer(plan.visibleSlots * 2);
      }
      this.cullBindGroup = this.createCullBindGroup();
    }

    const params = this.cullParamsF32;
    params.set(this.renderFrustumPlanes, 0);
    params.set(this.shadowNearFrustumPlanes, 24);
    params.set(this.shadowFarFrustumPlanes, 48);
    params.set(this.lastCameraEye, 72);
    const { lod0Dist, lod1Dist } = this.getLodDistances();
    params[75] = lod0Dist ** 2;
    params[76] = lod1Dist ** 2;
    this.cullParamsU32[77] = this.unitCount;
    params[78] = this.unitInterpAlpha;
    this.cullParamsU32[79] = updateFarShadow ? 0 : CULL_FLAG_SKIP_FAR;
    device.queue.writeBuffer(this.cullParamsBuffer, 0, this.cullParams);
    device.queue.writeBuffer(this.bucketTableBuffer, 0, plan.table, 0, plan.tableWords);
    device.queue.writeBuffer(this.indirectArgsBuffer, 0, plan.args, 0, plan.drawCount * (INDIRECT_ARGS_BYTES / 4));
    encoder.clearBuffer(this.cullStatsBuffer);

    const pass = encoder.beginComputePass({ label: 'GPU Unit Culling', timestampWrites });
    pass.setPipeline(this.cullPipeline);
    pass.setBindGroup(0, this.cullBindGroup);
    pass.dispatchWorkgroups(Math.ceil(this.unitCount / CULL_WORKGROUP_SIZE));
    pass.end();
  }

  /** Copies the frame's counters into a free readback slot; skips the frame if all are in flight. */
  private encodeReadback(encoder: GPUCommandEncoder): FrameReadback | null {
    const slot = this.frameReadbacks.find((s) => !s.busy);
    if (!slot || (this.unitCount === 0 && !this.timestampQuerySet)) return null;
    if (this.unitCount > 0) encoder.copyBufferToBuffer(this.cullStatsBuffer, 0, slot.buffer, 0, CULL_STATS_BYTES);
    if (this.timestampQuerySet && this.timestampResolveBuffer) {
      encoder.resolveQuerySet(this.timestampQuerySet, 0, 2, this.timestampResolveBuffer, 0);
      encoder.copyBufferToBuffer(this.timestampResolveBuffer, 0, slot.buffer, CULL_STATS_BYTES, FRAME_TIMESTAMP_BYTES);
    }
    return slot;
  }

  /** Publishes a slot's counters once the GPU has written them. Never waited for. */
  private async collectReadback(slot: FrameReadback, hadUnits: boolean): Promise<void> {
    slot.busy = true;
    try {
      await slot.buffer.mapAsync(GPUMapMode.READ);
      const mapped = slot.buffer.getMappedRange();
      // A frame without units has reset the counts in the meantime
      if (hadUnits && this.unitCount > 0) {
        const [visible, culled] = new Uint32Array(mapped, 0, 2);
        this.frameStats.visibleUnits = visible!;
        this.frameStats.culledUnits = culled!;
      }
      if (this.timestampQuerySet) {
        const [start, end] = new BigUint64Array(mapped, CULL_STATS_BYTES, 2);
        // Timestamps can jump when the GPU changes power state
        if (end! > start!) this.gpuFrameMs = Number(end! - start!) / 1e6;
      }
      slot.buffer.unmap();
      slot.busy = false;
    } catch {
      // The device was lost or destroyed: the slot stays out of use.
    }
  }

  /** `focus` is the point the camera looks at, which gets the sharpest shadows; without it, one is worked out. */
  public render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    cameraEye: Float32Array,
    timeSec: number,
    focus?: readonly [number, number, number],
  ): void {
    if (!this.depthTexture || !this.hdrTexture || !this.bgComposite || !this.particleGpu.sceneBindGroup) return;

    // Keep the camera for the next frame's selection rings, and extract planes for unit & chunk culling
    this.lastViewProj.set(viewProj);
    this.lastCameraEye[0] = cameraEye[0] ?? 0;
    this.lastCameraEye[1] = cameraEye[1] ?? 0;
    this.lastCameraEye[2] = cameraEye[2] ?? 0;
    this.hasCamera = true;
    extractFrustumPlanes(viewProj, this.renderFrustumPlanes);

    this.updateAtmosphere(timeSec);
    this.updateGrade();
    const { theme, shadowStrength, daylight } = this.atmosphere;
    const weather = this.weatherState.current;
    this.updateLights(this.lastCameraEye);

    // Update texel-snapped shadow frustums & animated glTF meshes
    this.updateShadowFrustum(invViewProj, cameraEye, focus);
    extractFrustumPlanes(this.lightViewProj, this.shadowNearFrustumPlanes);
    extractFrustumPlanes(this.lightViewProjFar, this.shadowFarFrustumPlanes);
    this.updateAnimatedPbrMeshes(timeSec);
    this.refreshScatteredProps(timeSec);
    writeProjectionTerms(viewProj, this.ssaoUniformData);
    this.reflections.prepare(this.profile.reflections, viewProj, this.lastCameraEye, this.ssaoUniformData[2]!, this.ssaoUniformData[3]!, this.sceneWidth, this.sceneHeight);

    const u = this.uniformData;
    u.set(viewProj, 0);
    u.set(this.lightViewProj, 16);
    u.set(this.lightViewProjFar, 32);
    u.set(invViewProj, 48);
    u[64] = this.lastCameraEye[0]!;
    u[65] = this.lastCameraEye[1]!;
    u[66] = this.lastCameraEye[2]!;
    u[67] = theme.unitRim ?? 1;

    u[68] = theme.sunDir[0];
    u[69] = theme.sunDir[1];
    u[70] = theme.sunDir[2];
    u[71] = this.profile.softShadows ? 1.0 : 0.0;

    u[72] = this.gridMode;
    u[73] = this.cellSize;
    u[74] = this.minHeight;
    u[75] = this.maxHeight;

    u[76] = this.losOverlayEnabled ? 1.0 : 0.0;
    u[77] = timeSec;
    [u[78], u[79]] = foggedRange(this.fogStart, this.fogEnd, weather.fog);

    u[80] = this.originX;
    u[81] = this.originZ;
    u[82] = this.fieldWidthWorld;
    u[83] = this.fieldDepthWorld;

    u[84] = shadowStrength;
    u[85] = 0.0011; // shadowBias
    u[86] = this.fogOfWarEnabled ? 1.0 : 0.0;
    u[87] = this.lightCount;

    u[88] = this.simWater ?? this.waterLevel;
    u[89] = this.simWater !== null ? 2.0 : this.waterEnabled ? 1.0 : 0.0;
    u[90] = this.ssaoUniformData[2]!;
    u[91] = this.ssaoUniformData[3]!;

    const precipitation = this.writePrecipitationUniforms(u, 100, invViewProj, viewProj);
    u[92] = this.lightGrid.originX;
    u[93] = this.lightGrid.originZ;
    u[94] = 1 / this.lightGrid.cellSize;
    u[96] = weather.wetness;
    u[97] = weather.snowCover;
    u[98] = 0.25 + 0.75 * daylight;
    u[104] = weather.wind[0];
    u[105] = weather.wind[1];
    u[106] = this.weatherState.drift[0];
    u[107] = this.weatherState.drift[1];
    u.set(this.weatherState.flashDir, 108);
    u[111] = this.weatherState.flashLevel;
    writeThemeUniforms(theme, u, THEME_UNIFORM_OFFSET);
    // Pack GPU sub-tick unit interpolation alpha into fogColor.w (zero extra uniform floats)
    u[THEME_UNIFORM_OFFSET + 3] = this.unitInterpAlpha;
    const clouds = cloudCover(theme.clouds ?? 0, overcastOf(weather));
    u[THEME_UNIFORM_OFFSET + 7] = clouds.cover;
    u[THEME_UNIFORM_OFFSET + 11] = clouds.shade;
    u[THEME_UNIFORM_OFFSET + 55] = this.cloudDrift[0];
    u[THEME_UNIFORM_OFFSET + 59] = this.cloudDrift[1];
    u[95] = theme.horizon?.level ?? 0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, u.buffer, u.byteOffset, u.byteLength);

    // Whatever dirties the far cascade has changed what the lamps' layers show too
    if (this.farShadowDirty) this.lampShadows.invalidate();
    const updateFarShadow = this.farShadowDirty
      || this.lastFarShadowTimeSec < 0
      || timeSec < this.lastFarShadowTimeSec
      || timeSec - this.lastFarShadowTimeSec >= FAR_SHADOW_INTERVAL_SEC
      || matricesDiffer(this.lightViewProjFar, this.prevLightViewProjFar);

    if (updateFarShadow) {
      // Shadow Far Cascade uniform buffer: identical layout with lightViewProj slot [16..31] set to Cascade 1
      this.shadowFarUniformData.set(u);
      this.shadowFarUniformData.set(this.lightViewProjFar, 16);
      this.device.queue.writeBuffer(
        this.shadowFarUniformBuffer,
        0,
        this.shadowFarUniformData.buffer,
        this.shadowFarUniformData.byteOffset,
        this.shadowFarUniformData.byteLength,
      );
      this.prevLightViewProjFar.set(this.lightViewProjFar);
      this.farShadowDirty = false;
      this.lastFarShadowTimeSec = timeSec;
    }

    let drawCalls = 0;
    let visibleChunks = 0;

    // Submits uploads of its own, so it comes before the frame's encoder
    const paintBindGroup = this.groundPaintGpu.sync(this.profile.groundPaintDetail);
    const encoder = this.device.createCommandEncoder({ label: 'Bloodfront PBR + 2-CSM + Bloom + FXAA Frame' });
    const shadowNearView = this.shadowTexture.createView({ dimension: '2d', baseArrayLayer: 0, arrayLayerCount: 1 });
    const { shadowTileSize } = this.profile;
    const querySet = this.timestampQuerySet;
    const frameStart = querySet ? { querySet, beginningOfPassWriteIndex: 0 } : undefined;
    const hasUnits = this.unitCount > 0;
    if (hasUnits) this.encodeUnitCulling(encoder, frameStart, updateFarShadow);

    // PASS 1A: Cascade 0 (Near, 38m radius) -> Layer 0 (uniform-only bind group 0!)
    const shadowNearPass = encoder.beginRenderPass({
      label: 'Directional Shadow Pass (Cascade 0 Near)',
      timestampWrites: hasUnits ? undefined : frameStart,
      colorAttachments: [],
      depthStencilAttachment: {
        view: shadowNearView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    shadowNearPass.setViewport(0, 0, shadowTileSize, shadowTileSize, 0, 1);
    shadowNearPass.setScissorRect(0, 0, shadowTileSize, shadowTileSize);
    shadowNearPass.setBindGroup(0, this.shadowFrameBindGroup);
    drawCalls += this.drawShadowCasters(shadowNearPass, 'near');
    shadowNearPass.end();

    // PASS 1B: Cascade 1 (Far, 145m radius) -> Layer 1 (throttled to 30 Hz; layer 1 persists between updates)
    if (updateFarShadow) {
      const shadowFarView = this.shadowTexture.createView({ dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 });
      const shadowFarPass = encoder.beginRenderPass({
        label: 'Directional Shadow Pass (Cascade 1 Far)',
        colorAttachments: [],
        depthStencilAttachment: {
          view: shadowFarView,
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      shadowFarPass.setViewport(0, 0, shadowTileSize, shadowTileSize, 0, 1);
      shadowFarPass.setScissorRect(0, 0, shadowTileSize, shadowTileSize);
      shadowFarPass.setBindGroup(0, this.shadowFarBindGroup);
      drawCalls += this.drawShadowCasters(shadowFarPass, 'far');
      shadowFarPass.end();
    }

    // Shadows of the lamps, for the lights that ask for them
    drawCalls += this.lampShadows.encode(encoder, this.profile, {
      lights: this.lightSet,
      effects: this.effectLights,
      explosions: this.explosionLights,
      ownCount: this.lightSet.shown.length,
      lightCount: this.lightCount,
      eye: this.lastCameraEye,
      view: this.renderFrustumPlanes,
      seconds: timeSec,
      uniforms: u,
      groundHeight: (x, z) => (this.propField ? sampleFieldHeight(this.propField, x, z) : this.minHeight),
    }, () => this.lampScene(), () => { this.frameBindGroup = this.createFrameBindGroup(); });
    // The sky cube that surfaces reflect, a part a frame while the sky changes
    drawCalls += this.environment.update(encoder, u, this.profile.environmentMap, this.weatherState.flashLevel > 0);
    if (this.environment.view !== this.boundEnvironment) this.frameBindGroup = this.createFrameBindGroup();

    // PASS 1C: GPU particle simulation. Its storage writes must stay outside the pass that draws the particles.
    this.particleGpu.encodeSimulation(encoder, this.renderFrustumPlanes, this.lastCameraEye, timeSec);

    // PASS 2: Main HDR 3D Scene Pass (Skybox + Frustum-Culled Terrain + Decals + Obstacles + Static Props + Env Props + LOD Units + Overlays)
    const [clearR, clearG, clearB] = theme.fogColor;
    const scenePass = encoder.beginRenderPass({
      label: 'HDR Tactical 3D Pass',
      colorAttachments: [
        {
          view: (this.msaa?.color ?? this.hdrTexture).createView(),
          clearValue: { r: clearR, g: clearG, b: clearB, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: (this.msaa?.depth ?? this.depthTexture).createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    if (this.terrainChunks.length > 0) {
      scenePass.setPipeline(paintBindGroup ? this.scenePipelines.terrainPainted : this.scenePipelines.terrain);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setBindGroup(1, this.losBindGroup);
      scenePass.setBindGroup(2, paintBindGroup ?? this.emptyBindGroup);
      scenePass.setBindGroup(3, this.reflections.bindGroup);
      for (let i = 0; i < this.terrainChunks.length; i++) {
        const chunk = this.terrainChunks[i]!;
        if (!isAabbInFrustum(this.renderFrustumPlanes, chunk.minX, chunk.minY, chunk.minZ, chunk.maxX, chunk.maxY, chunk.maxZ)) {
          continue;
        }
        scenePass.setVertexBuffer(0, chunk.vertexBuffer);
        scenePass.setIndexBuffer(chunk.indexBuffer, 'uint32');
        scenePass.drawIndexed(chunk.indexCount);
        visibleChunks++;
        drawCalls++;
      }
    }

    if (this.decalCount > 0 && this.decalBindGroup) {
      scenePass.setPipeline(this.scenePipelines.decal);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setBindGroup(1, this.decalBindGroup);
      scenePass.setVertexBuffer(0, this.decalInstanceBuffer);
      scenePass.draw(this.decalVertices, this.decalCount);
      drawCalls++;
    }

    drawCalls += this.drawObstacles(scenePass, false);
    drawCalls += this.drawStaticProps(scenePass, false);
    drawCalls += this.drawWrecks(scenePass, false);
    drawCalls += this.drawDebris(scenePass, false);

    scenePass.setBindGroup(0, this.frameBindGroup);
    drawCalls += this.drawProps(scenePass, 'boulder', this.scenePipelines.boulder);
    drawCalls += this.drawProps(scenePass, 'foliage', this.scenePipelines.foliage);

    if (this.unitCount > 0) {
      scenePass.setPipeline(this.scenePipelines.contact);
      scenePass.setBindGroup(1, this.emptyBindGroup);
      scenePass.setBindGroup(2, this.emptyBindGroup);
      scenePass.setBindGroup(3, this.unitBindGroup);
      scenePass.setIndexBuffer(this.contactIndexBuffer, 'uint16');
      scenePass.drawIndexed(CONTACT_INDICES.length, this.unitCount);
      drawCalls++;
    }
    drawCalls += this.drawUnits(scenePass, 'camera');

    // After all that is solid, so that it costs only the pixels where the sky shows
    scenePass.setPipeline(this.scenePipelines.skybox);
    scenePass.setBindGroup(0, this.frameBindGroup);
    scenePass.draw(3);
    drawCalls++;

    const waterDraws = this.drawWater(scenePass);
    drawCalls += waterDraws;

    if (precipitation.rain + precipitation.snow > 0) {
      scenePass.setPipeline(this.scenePipelines.precipitation);
      scenePass.setBindGroup(0, this.frameBindGroup);
      if (precipitation.rain > 0) scenePass.draw(6, precipitation.rain);
      if (precipitation.snow > 0) scenePass.draw(6, precipitation.snow, 0, SNOW_INSTANCES);
      drawCalls += Number(precipitation.rain > 0) + Number(precipitation.snow > 0);
    }

    if (this.orderLineCount > 0 && this.orderLineBuffer) {
      scenePass.setPipeline(this.scenePipelines.orderLine);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.orderLineBuffer);
      scenePass.draw(ORDER_LINE_VERTICES, this.orderLineCount);
      drawCalls++;
    }

    if (this.overlayVertCount > 0) {
      scenePass.setPipeline(this.scenePipelines.overlay);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.overlayVertexBuffer);
      scenePass.draw(this.overlayVertCount);
      drawCalls++;
    }

    drawCalls += this.drawShapes(scenePass, this.shapeTriangles, this.shapes.triangles, this.scenePipelines.shapeTriangle);
    drawCalls += this.drawShapes(scenePass, this.shapeLines, this.shapes.lines, this.scenePipelines.overlay);

    if (this.rigGizmoVertCount > 0) {
      scenePass.setPipeline(this.scenePipelines.rigGizmo);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.rigGizmoVertexBuffer);
      scenePass.draw(this.rigGizmoVertCount);
      drawCalls++;
    }

    scenePass.end();

    // PASS 2.1: Averages the samples of each pixel, and keeps one depth for the passes that read it
    if (this.msaa) {
      const resolvePass = encoder.beginRenderPass({
        label: 'MSAA Resolve',
        colorAttachments: [{ view: this.hdrTexture.createView(), loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: {
          view: this.depthTexture.createView(),
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      resolvePass.setPipeline(this.msaaPipelines!.resolve);
      resolvePass.setBindGroup(0, this.msaa.resolveBindGroup);
      resolvePass.draw(3);
      resolvePass.end();
      drawCalls++;
    }

    // PASS 2.5: Particles, and the simulation's flashes and shock rings under them, into their own
    // half-resolution layer
    const drawLayer = this.particleGpu.active || this.vfxUnderCount > 0;
    if (drawLayer) {
      drawCalls += this.particleGpu.encodeLayer(encoder, {
        frameGroup: this.frameBindGroup,
        ...this.particlePipelines,
        heat: this.profile.heatShimmer ? this.particlePipelines.heat : null,
        quad: this.vfxQuadBuffer,
        flashes: this.vfxInstanceBuffer,
        flashCount: this.vfxUnderCount,
      });
    }

    // PASS 2.6: That layer over the scene, and the rest of the simulation's VFX on top: tracers and
    // beams stay readable through smoke.
    if (this.vfxCount > 0 || drawLayer) {
      const vfxPass = encoder.beginRenderPass({
        label: 'HDR Particles & VFX Pass',
        colorAttachments: [{ view: this.hdrTexture.createView(), loadOp: 'load', storeOp: 'store' }],
      });
      vfxPass.setBindGroup(0, this.frameBindGroup);
      vfxPass.setBindGroup(1, this.particleGpu.sceneBindGroup);
      if (drawLayer) {
        vfxPass.setPipeline(this.particleLayerPipeline);
        vfxPass.setBindGroup(2, this.particleGpu.layerBindGroup);
        vfxPass.draw(3);
        drawCalls++;
      }
      const overCount = this.vfxCount - this.vfxUnderCount;
      if (overCount > 0) {
        vfxPass.setPipeline(this.vfxPipeline);
        vfxPass.setVertexBuffer(0, this.vfxQuadBuffer);
        vfxPass.setVertexBuffer(1, this.vfxInstanceBuffer);
        vfxPass.draw(6, overCount, 0, this.vfxUnderCount);
        drawCalls++;
      }
      vfxPass.end();
    }

    // Only if something in view can reflect it: the simulation's water, the theme's in a low basin, or puddles
    const reflects = waterDraws > 0
      || (this.simWater === null && this.waterEnabled && this.minHeight < this.waterLevel)
      || (this.profile.reflections === 3 && weather.wetness > 0);
    this.reflections.capture(encoder, this.hdrTexture, this.depthTexture, reflects);

    // PASS 3: Half-resolution ambient occlusion from the depth buffer, then a depth-aware blur
    if (this.ssaoTexture && this.ssaoBlurTexture && this.bgSsao && this.bgSsaoBlur) {
      this.ssaoUniformData.set([SSAO_RADIUS, SSAO_POWER, SSAO_FADE_START, SSAO_FADE_END, this.profile.aoSlices, AO_STEPS], 4);
      this.device.queue.writeBuffer(this.ssaoUniformBuffer, 0, this.ssaoUniformData);
      for (const [label, target, pipeline, bindGroup] of [
        ['SSAO', this.ssaoTexture, this.ssaoPipeline, this.bgSsao],
        ['SSAO Blur', this.ssaoBlurTexture, this.ssaoBlurPipeline, this.bgSsaoBlur],
      ] as const) {
        const aoPass = encoder.beginRenderPass({
          label,
          colorAttachments: [{ view: target.createView(), clearValue: { r: 1, g: 1, b: 1, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        });
        aoPass.setPipeline(pipeline);
        aoPass.setBindGroup(0, bindGroup);
        aoPass.draw(3);
        aoPass.end();
        drawCalls++;
      }
    }

    // PASS 4: Contact shadows and light in the mist, then the glow of what is bright
    drawCalls += this.sunPass.encode(encoder, this.frameBindGroup, theme, this.profile, shadowStrength);
    if (this.bloom) drawCalls += this.bloom.encode(encoder);

    // PASS 5: FXAA + what passes 3 and 4 found + tone curve -> Swapchain
    const compPass = encoder.beginRenderPass({
      label: 'FXAA + Tone Composite',
      timestampWrites: querySet ? { querySet, endOfPassWriteIndex: 1 } : undefined,
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    compPass.setPipeline(this.compositePipeline);
    compPass.setBindGroup(0, this.particleGpu.bendsView && this.profile.heatShimmer ? this.bgCompositeHeat! : this.bgComposite);
    compPass.draw(3);
    drawCalls++;

    // Text goes over the finished picture in the same pass, at the canvas's own resolution
    if (this.text.active) {
      drawCalls += this.text.draw(compPass, {
        viewProj,
        eye: this.lastCameraEye,
        width: this.canvas.width,
        height: this.canvas.height,
        pixelRatio: this.canvas.clientWidth > 0 ? this.canvas.width / this.canvas.clientWidth : window.devicePixelRatio || 1,
        time: timeSec,
        projection: this.ssaoUniformData,
        interpAlpha: this.unitInterpAlpha,
        depth: this.depthTexture,
        units: this.unitBuffer,
        prevUnits: this.prevUnitBuffer,
      });
    }
    compPass.end();

    this.frameStats.drawCalls = drawCalls;
    this.frameStats.visibleChunks = visibleChunks;

    const readback = this.encodeReadback(encoder);
    this.device.queue.submit([encoder.finish()]);
    if (readback) void this.collectReadback(readback, hasUnits);
  }

  /** What the time of day and the weather make of the theme at `timeSec`. */
  private updateAtmosphere(timeSec: number): void {
    const dt = this.lastRenderSec === null ? 0 : Math.max(0, timeSec - this.lastRenderSec);
    this.lastRenderSec = timeSec;
    this.weatherState.advance(dt);
    driftClouds(this.cloudDrift, this.weatherState.current.wind, dt);
    const wind = this.weatherState.takeWind();
    if (wind) this.particleGpu.setWind(wind[0], wind[1]);
    const sky = this.timeOfDay === null ? fixedAtmosphere(this.theme) : skyAt(this.theme, this.timeOfDay);
    this.atmosphere = weatherSky(sky, this.weatherState.current, this.weatherState.flashLevel);
    if (this.atmosphere.exposure !== this.exposure) {
      this.exposure = this.atmosphere.exposure;
      this.writeCompositeUniform();
    }
  }

  /** What can cast a shadow in a lamp's light, drawn as for the sun. */
  private lampScene(): LampScene {
    const groups: CasterGroup[] = [];
    const add = (
      pipeline: GPURenderPipeline,
      mesh: { vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; indexCount: number },
      instances: GPUBuffer | null,
      data: Float32Array,
      stride: number,
      first: number,
      count: number,
      sizeAt: number,
      reach: number,
      draws: readonly DrawRange[] = [{ firstIndex: 0, indexCount: mesh.indexCount }],
    ): void => {
      if (instances && count > 0) {
        groups.push({ pipeline, vertices: mesh.vertexBuffer, indices: mesh.indexBuffer, instances, data, stride, first, count, sizeAt, reach, draws });
      }
    };
    const prop = this.shadowStaticPropPipeline;
    const PROP = STATIC_PROP_INSTANCE_FLOATS;
    for (const b of this.obstacleBatches) {
      const mesh = this.obstacleMeshes.get(b.variant) ?? this.fortificationMesh;
      add(this.shadowObstaclePipeline, mesh, this.obstacleInstanceBuffer, this.obstacleData, OBSTACLE_STRIDE_FLOATS, b.firstInstance, b.count, 3, 1);
    }
    for (const b of this.staticPropBatches) {
      const entry = this.staticPropMeshes.get(b.meshId);
      if (entry) add(prop, entry.mesh, this.staticPropInstanceBuffer, this.staticPropData, PROP, b.firstInstance, b.count, 4, meshReach(entry.geometry));
    }
    for (const b of this.wreckBatches) {
      const unit = this.meshes.get(b.meshId) ?? this.meshes.get(0);
      const entry = unit ? undefined : this.staticPropMeshes.get(b.meshId);
      const mesh = unit ? unit.wreck ?? unit.lods[1] : entry?.mesh;
      if (mesh) add(prop, mesh, this.wreckInstanceBuffer, this.wreckData, PROP, b.firstInstance, b.count, 4, entry ? meshReach(entry.geometry) : 1);
    }
    for (const b of this.debrisBatches) {
      const source = Math.floor(b.meshId / PIECES_PER_BUILDING);
      const mesh = this.brokenMeshes.get(source);
      const piece = mesh?.pieces[b.meshId - source * PIECES_PER_BUILDING];
      const geometry = this.staticPropMeshes.get(source)?.geometry;
      if (mesh && piece) add(prop, mesh, this.debrisInstanceBuffer, this.debrisData, PROP, b.firstInstance, b.count, 4, geometry ? meshReach(geometry) : 1, piece.draws);
    }
    const boulder = this.propBatches.boulder;
    if (this.propsEnabled && this.bouldersEnabled && boulder.data) {
      const drawn = Math.round(boulder.count * this.profile.boulderDensity);
      add(this.shadowPropPipeline, boulder.mesh, boulder.instanceBuffer, boulder.data, PROP_INSTANCE_FLOATS, 0, drawn, 4, 1);
    }
    return {
      terrain: { pipeline: this.shadowTerrainPipeline, chunks: this.terrainChunks },
      groups,
      units: {
        count: this.unitCount,
        f32: this.unitPacker.f32,
        u32: this.unitPacker.u32,
        bindGroup: this.unitBindGroup,
        empty: this.emptyBindGroup,
        mesh: (code) => {
          const entry = this.meshes.get(code);
          if (!entry) return undefined;
          const mesh = entry.lods[1];
          const skin = mesh.isSkinned ? entry.skinBindGroup ?? null : null;
          const pipeline = skin ? this.shadowSkinnedUnitPipeline : this.shadowUnitPipeline;
          return { pipeline, vertices: mesh.vertexBuffer, indices: mesh.indexBuffer, indexCount: mesh.indexCount, skin };
        },
      },
      ragdolls: this.ragdollLayer.active ? (pass) => this.ragdollLayer.draw(pass, 0, this.meshes, this.frameBindGroup) : null,
    };
  }

  /** Uploads the lights and which of them reach each cell of the ground, if anything has changed. */
  private updateLights(eye: ArrayLike<number>): void {
    if (!this.lightsStale && !this.lightSet.dirty && !this.lightSet.crowded) return;
    this.lightsStale = false;
    this.lightCount = this.lightSet.compose(this.lightData, this.effectLights, this.effectLightCount, this.profile.maxLights, eye);
    if (this.lightCount === 0) return;
    const words = binLights(this.lightData, this.lightCount, this.lightGrid, this.lightCells);
    this.device.queue.writeBuffer(this.lightBuffer, 0, this.lightData, 0, this.lightCount * LIGHT_FLOATS);
    this.device.queue.writeBuffer(this.lightCellBuffer, 0, this.lightCells, 0, words);
  }

  /** The box rain and snow fall in, at `u[at]`. Returns how many drops and flakes to draw. */
  private writePrecipitationUniforms(
    u: Float32Array,
    at: number,
    invViewProj: Float32Array,
    viewProj: Float32Array,
  ): { rain: number; snow: number } {
    const { rain, snow } = this.weatherState.current;
    const eye = this.lastCameraEye;
    const height = eye[1]! - (this.minHeight + this.maxHeight) * 0.5;
    const shown = 1 - smoothstep(PRECIPITATION_FADE[0], PRECIPITATION_FADE[1], height);
    u[99] = shown;
    // Metres a pixel covers at one metre, which the sky reads too
    const focal = Math.hypot(viewProj[1]!, viewProj[5]!, viewProj[9]!) || 1;
    u[at + 3] = 2 / (focal * Math.max(this.sceneHeight, 1));
    if (shown <= 0 || rain + snow <= 0) return { rain: 0, snow: 0 };
    // Toward the middle of the view: the far plane's centre, unprojected
    const w = invViewProj[11]! + invViewProj[15]! || 1;
    const ahead = [0, 1, 2].map((k) => (invViewProj[8 + k]! + invViewProj[12 + k]!) / w - eye[k]!);
    const length = Math.hypot(...ahead) || 1;
    for (let k = 0; k < 3; k++) u[at + k] = eye[k]! + (ahead[k]! / length) * PRECIPITATION_AHEAD;
    const count = (amount: number): number => Math.min(SNOW_INSTANCES, Math.round(this.profile.maxPrecipitation * amount));
    return { rain: count(rain), snow: count(snow) };
  }

  public destroy(): void {
    this.destroyed = true;
    this.lightBuffer.destroy();
    this.lightCellBuffer.destroy();
    this.lampShadows.destroy();
    this.text.destroy();
    for (const chunk of this.terrainChunks) {
      chunk.vertexBuffer.destroy();
      chunk.indexBuffer.destroy();
    }
    for (const entry of this.meshes.values()) {
      this.destroyMeshEntry(entry);
    }
    for (const mesh of [
      this.fortificationMesh,
      ...this.obstacleMeshes.values(),
      this.propBatches.boulder.mesh,
      this.propBatches.foliage.mesh,
    ]) {
      mesh.vertexBuffer.destroy();
      mesh.indexBuffer.destroy();
    }
    for (const entry of this.staticPropMeshes.values()) {
      entry.mesh.vertexBuffer.destroy();
      entry.mesh.indexBuffer.destroy();
      for (const tex of entry.textures) tex.destroy();
    }
    this.footingTerrain?.destroy();
    this.stumpInstanceBuffer?.destroy();
    this.staticPropInstanceBuffer?.destroy();
    this.ragdollLayer.destroy();
    this.wreckInstanceBuffer?.destroy();
    this.debrisInstanceBuffer?.destroy();
    for (const source of [...this.brokenMeshes.keys()]) this.forgetBroken(source);
    this.propBatches.boulder.instanceBuffer?.destroy();
    this.propBatches.foliage.instanceBuffer?.destroy();
    this.vfxQuadBuffer.destroy();
    for (const buffer of [
      this.unitBuffer, this.prevUnitBuffer, this.visibleIndexBuffer, this.indirectArgsBuffer, this.bucketTableBuffer,
      this.cullParamsBuffer, this.cullStatsBuffer, this.contactIndexBuffer, ...this.frameReadbacks.map((slot) => slot.buffer),
    ]) buffer.destroy();
    this.timestampResolveBuffer?.destroy();
    this.timestampQuerySet?.destroy();
    this.obstacleInstanceBuffer.destroy();
    this.vfxInstanceBuffer.destroy();
    this.decalInstanceBuffer.destroy();
    this.particleGpu.destroy();
    this.groundPaintGpu.destroy();
    this.orderLineBuffer?.destroy();
    this.shapeLines.buffer?.destroy();
    this.shapeTriangles.buffer?.destroy();
    this.overlayVertexBuffer.destroy();
    this.rigGizmoVertexBuffer.destroy();
    this.whiteTexture.destroy();
    this.defaultNormalTexture.destroy();
    this.defaultMrTexture.destroy();
    this.defaultEmissiveTexture.destroy();
    for (const buffer of this.unitMaterialBuffers.values()) buffer.destroy();
    for (const { textures } of this.deckMaterials.values()) for (const t of textures) t.destroy();
    this.shadowTexture.destroy();
    this.losTexture.destroy();
    this.fowTexture.destroy();
    this.destroyMsaaTargets();
    this.reflections.destroy();
    this.hdrTexture?.destroy();
    this.bloom?.destroy();
    this.sunPass.destroy();
    this.environment.destroy();
    this.toneTexture.destroy();
    this.depthTexture?.destroy();
    this.ssaoTexture?.destroy();
    this.ssaoBlurTexture?.destroy();
    this.ssaoUniformBuffer.destroy();
    this.uniformBuffer.destroy();
    this.shadowFarUniformBuffer.destroy();
    this.postUniformComposite.destroy();
    this.device.destroy();
  }
}
