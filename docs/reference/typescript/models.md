<!-- Written by scripts/gen-reference.ts from the source. Do not edit. -->

# Models and assets

From `import ... from 'bloodfront'`. [All subjects](../README.md).

[`AssetManager`](#assetmanager) · [`PbrMaterialData`](#pbrmaterialdata) · [`PbrMeshAsset`](#pbrmeshasset) · [`SkinningScratch`](#skinningscratch) · [`createSkinningScratch`](#createskinningscratch) · [`evaluateSkinnedVertices`](#evaluateskinnedvertices) · [`loadGlbPbrAsset`](#loadglbpbrasset) · [`manifestUrlForMesh`](#manifesturlformesh) · [`parseGlbPbrAsset`](#parseglbpbrasset) · [`sampleAnimationClip`](#sampleanimationclip)

## AssetManager

```ts
class AssetManager {
  constructor(options: AssetManagerOptions = {});
  setGpuDevice(device: GPUDevice | null): void;
  setAudioContext(ctx: AudioContext | (() => AudioContext | null) | null): void;
  onReload(listener: (uri: string, kind: AssetKind) => void): () => void;
  /**
   * Loads an asset manifest from a JSON URL or in-memory object, mapping logical asset keys
   * to concrete URIs and optional LOD hints. Relative URIs in a fetched manifest without a `baseUrl`
   * resolve against the manifest's own directory.
   */
  async loadManifest(urlOrObj: string | AssetManifest): Promise<AssetManifest>;
  getManifestEntry(key: string): ManifestEntry | undefined;
  listManifestKeys(): string[];
  resolveUri(keyOrUri: string, lodLevel?: 0 | 1 | 2): { uri: string; entry?: ManifestEntry };
  /**
   * Acquires an asset by logical manifest key or direct URI, deduplicating concurrent in-flight
   * requests, incrementing its refcount, and falling back to procedural data if offline/failed.
   */
  async acquire<K extends AssetKind>(
    kind: K,
    keyOrUri: string,
    options: AcquireOptions = {},
  ): Promise<AssetPayloadMap[K]>;
  acquireMesh(keyOrUri: string, lodLevel?: 0 | 1 | 2, fallbackKind?: number): Promise<MeshAsset>;
  /**
   * Acquires every LOD tier the manifest lists for a key, or for the `.glb` URI of its LOD0, in
   * parallel. Tiers that are missing or fail to load are left out, so only `lod0` can be a fallback.
   */
  async acquireMeshLodSet(keyOrUri: string, fallbackKind?: number): Promise<MeshLodSet>;
  acquireTexture(keyOrUri: string): Promise<TextureAsset>;
  acquireAudio(keyOrUri: string): Promise<AudioClipAsset>;
  /** Decrements refcount for a cached asset (clamped at 0). Returns remaining refcount. */
  release(keyOrUri: string, kind?: AssetKind, lodLevel?: 0 | 1 | 2): number;
  getRefCount(keyOrUri: string, kind?: AssetKind, lodLevel?: 0 | 1 | 2): number;
  /** Evicts all cached assets whose refcount has dropped to 0, releasing GPU/bitmap resources. */
  evictUnused(): number;
  /**
   * Invalidates a URI or manifest key from the cache and increments its cache-bust version
   * so the next `acquire()` fetches fresh data. Designed for `DevBridgeClient` hot-reload hooks.
   */
  invalidate(keyOrUri: string): boolean;
  /**
   * Live hot-reloads every currently cached asset in-place (preserving refcounts),
   * bumping cache-bust query parameters and notifying reload listeners.
   */
  async reloadAll(): Promise<{ reloaded: number; failed: number }>;
  getStats(): AssetManagerStats;
  destroy(): void;
}
```

## PbrMaterialData

```ts
interface PbrMaterialData {
  baseColorFactor: [number, number, number, number];
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor: [number, number, number];
  albedoImageBytes?: Uint8Array;
  albedoMimeType?: string;
  normalImageBytes?: Uint8Array;
  normalMimeType?: string;
  metallicRoughnessImageBytes?: Uint8Array;
  metallicRoughnessMimeType?: string;
  /**
   * How strongly the red of the metallic-roughness picture darkens corners in ambient light, 0 to 1. Set for a
   * glTF material whose `occlusionTexture` is that same picture, as exporters pack them; one of its own is not read.
   */
  occlusionStrength?: number;
  emissiveImageBytes?: Uint8Array;
  emissiveMimeType?: string;
  /**
   * What takes the team's colour, from `extras.teamColor` of the glTF material: `true` for all of it,
   * `'alpha'` for where the base colour texture's alpha is high. Left out, a textured material keeps its own.
   */
  teamColor?: true | 'alpha';
}
```

## PbrMeshAsset

```ts
interface PbrMeshAsset {
  /** Interleaved 9 floats per vertex: [px, py, pz, nx, ny, nz, u, v, partId] */
  vertices: Float32Array;
  indices: Uint32Array;
  /** The first submesh's material. */
  material: PbrMaterialData;
  /** One per material, covering `indices` in order. Absent on procedurally built assets. */
  submeshes?: PbrSubmesh[];
  animations: GltfAnimationClip[];
  hasUvs: boolean;
  skins: GltfSkinData[];
  skinning?: GltfSkinningAttributes;
  /** Source scene node index per vertex (for rigid node TRS animation) */
  vertexNodeIndices?: Int32Array;
  nodeCount: number;
  /** Names of the nodes, where they have one. */
  nodeNames?: (string | undefined)[];
  /** Scene graph hierarchy and rest local TRS for parent->child world matrix propagation. */
  hierarchy?: GltfNodeHierarchy;
  /** Un-normalized mesh-local bind vertices (9 floats/vertex) for exact skinning/TRS before unit-box normalization. */
  rawBindVertices?: Float32Array;
  /** Unit-box normalization offset `[cx, minY, cz]` applied by `parseGlbPbrAsset`. */
  normOffset?: [number, number, number];
  /** Unit-box normalization scale `[sx, sy, sz]` applied by `parseGlbPbrAsset`. */
  normScale?: [number, number, number];
  /** The node of the bone called `turret`, which the engine turns to the unit's aim. */
  turretNode?: number;
  /** How far its barrels recoil, in the model's own units. Absent without barrels. */
  recoilTravel?: number;
  /** From `extras.groundFeet`: fits the legs to the ground, or never does. */
  groundFeet?: boolean;
}
```

## SkinningScratch

```ts
interface SkinningScratch {
  trsPose: Map<number, NodeTrsTransform>;
  worldMatrices: Float32Array;
  jointMatrices: Float32Array;
}
```

## createSkinningScratch

```ts
function createSkinningScratch(asset: PbrMeshAsset): SkinningScratch
```

Creates reusable zero-allocation scratch buffers for per-frame `evaluateSkinnedVertices`.

## evaluateSkinnedVertices

```ts
function evaluateSkinnedVertices(
  asset: PbrMeshAsset,
  timeSec: number,
  outVerts?: Float32Array,
  clipIndex = 0,
  scratch?: SkinningScratch,
): Float32Array
```

Evaluates hierarchical TRS animation at `timeSec` AND applies linear-blend skeletal skinning
(`JOINTS_0`, `WEIGHTS_0`, `inverseBindMatrices`) to vertex positions & normals, falling back
to rigid hierarchical node transforms when unskinned.

## loadGlbPbrAsset

```ts
async function loadGlbPbrAsset(buffer: ArrayBuffer): Promise<PbrMeshAsset>
```

`parseGlbPbrAsset` for any file: first loads the decoder that a compressed one needs.

## manifestUrlForMesh

```ts
function manifestUrlForMesh(keyOrUri: string): string | null
```

Where to look for the manifest of a custom mesh: beside an importer-written `<name>_lod0.glb`, or
beside the page for a bare manifest key. Any other `.glb` stands alone and needs none.

## parseGlbPbrAsset

```ts
function parseGlbPbrAsset(buffer: ArrayBuffer): PbrMeshAsset
```

Parses a full glTF 2.0 `.glb` binary asset including node hierarchy transforms,
UV coordinates, PBR material properties & textures (albedo, normal, metallic-roughness, emissive),
skeletal skinning (`JOINTS_0`, `WEIGHTS_0`, `inverseBindMatrices`), and keyframe TRS animations.

## sampleAnimationClip

```ts
function sampleAnimationClip(
  clip: GltfAnimationClip,
  timeSec: number,
  out: Map<number, NodeTrsTransform> = new Map(),
): Map<number, NodeTrsTransform>
```

Evaluates a `GltfAnimationClip` at `timeSec` (looping over `clip.duration`) and writes
per-node TRS + composed 4x4 matrices into `out` (reusing existing entries to avoid per-frame allocations).
