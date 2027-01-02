// General-Purpose Asset Manager for `hosts/web`.
// Manages `.glb` PBR meshes, textures, and audio clips by URI or logical manifest key with:
// - Deduplicated in-flight promise cache + refcounting (`acquire`, `release`, `evictUnused`)
// - JSON asset manifest loader (`loadManifest(urlOrObj)` with LOD hints)
// - Graceful fallback to procedural meshes, textures, and audio when external URIs fail or are offline
// - Cache invalidation & live hot-reload hooks (`invalidate(uri)`, `reloadAll()`) for `DevBridgeClient`

import { createGltfGpuTexture, loadGlbPbrAsset, type PbrMeshAsset } from './gltf_pbr';
import { isKtx2, ktx2Size } from './ktx2';
import {
  buildArtilleryCarrierMesh,
  buildEmplacementMesh,
  buildScoutVehicleMesh,
  buildShipMesh,
  buildSquadTrooperMesh,
  buildTrackedArmorMesh,
  type UnitMeshGeometry,
} from './meshes';

export type AssetKind = 'mesh' | 'texture' | 'audio';

export interface LodHint {
  lod0?: string;
  lod1?: string;
  lod2?: string;
  /** Optional world-space switch distances `[lod0->lod1, lod1->lod2]`. */
  distances?: [number, number];
}

export interface ManifestEntry {
  uri: string;
  kind: AssetKind;
  lod?: LodHint;
  /** Procedural fallback mesh kind index (0..4) for meshes when offline/missing. */
  fallbackKind?: number;
}

export interface AssetManifest {
  version?: number;
  baseUrl?: string;
  assets: Record<string, string | ManifestEntry>;
}

export interface MeshAsset extends PbrMeshAsset {
  isFallback: boolean;
  lod?: LodHint;
}

export interface MeshLodSet {
  lod0: MeshAsset;
  lod1?: MeshAsset;
  lod2?: MeshAsset;
}

export interface TextureAsset {
  bitmap: ImageBitmap | null;
  width: number;
  height: number;
  bytes: Uint8Array | null;
  mimeType: string;
  gpuTexture?: GPUTexture;
  isFallback: boolean;
}

export interface AudioClipAsset {
  buffer: AudioBuffer | null;
  rawBytes: ArrayBuffer | null;
  isFallback: boolean;
}

export interface AssetPayloadMap {
  mesh: MeshAsset;
  texture: TextureAsset;
  audio: AudioClipAsset;
}

export interface AcquireOptions {
  lodLevel?: 0 | 1 | 2;
  fallbackKind?: number;
  bypassCache?: boolean;
}

export interface AssetManagerOptions {
  gpuDevice?: GPUDevice | null;
  audioContext?: AudioContext | (() => AudioContext | null);
  onHotReload?: (uri: string, kind: AssetKind) => void;
  proceduralMeshFallback?: (keyOrUri: string, fallbackKind?: number) => PbrMeshAsset;
  proceduralAudioFallback?: (keyOrUri: string, ctx: AudioContext | null) => AudioBuffer | null;
}

export interface AssetManagerStats {
  cached: number;
  inFlight: number;
  totalRefs: number;
  manifestEntries: number;
}

interface CacheRecord<K extends AssetKind = AssetKind> {
  cacheKey: string;
  uri: string;
  kind: K;
  data: AssetPayloadMap[K];
  refCount: number;
  loadedAt: number;
  version: number;
  fallbackKind?: number;
  lod?: LodHint;
}

function inferAssetKind(uri: string): AssetKind {
  const clean = uri.split('?')[0]?.split('#')[0]?.toLowerCase() ?? '';
  if (clean.endsWith('.glb') || clean.endsWith('.gltf')) return 'mesh';
  if (
    clean.endsWith('.wav') ||
    clean.endsWith('.ogg') ||
    clean.endsWith('.mp3') ||
    clean.endsWith('.flac') ||
    clean.endsWith('.m4a')
  ) {
    return 'audio';
  }
  return 'texture';
}

function joinBaseUrl(baseUrl: string | undefined, uri: string): string {
  if (!baseUrl) return uri;
  if (/^(https?:|data:|blob:|\/)/i.test(uri)) return uri;
  const trimmedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  return `${trimmedBase}/${uri}`;
}

/**
 * Where to look for the manifest of a custom mesh: beside an importer-written `<name>_lod0.glb`, or
 * beside the page for a bare manifest key. Any other `.glb` stands alone and needs none.
 */
export function manifestUrlForMesh(keyOrUri: string): string | null {
  if (inferAssetKind(keyOrUri) === 'mesh' && !/_lod0\.glb$/i.test(keyOrUri)) return null;
  return `${keyOrUri.slice(0, keyOrUri.lastIndexOf('/') + 1)}manifest.json`;
}

function withCacheBust(uri: string, version: number): string {
  if (version <= 0 || /^(data:|blob:)/i.test(uri)) return uri;
  const sep = uri.includes('?') ? '&' : '?';
  return `${uri}${sep}_bfv=${version}`;
}

function buildFallbackMeshGeometry(keyOrUri: string, fallbackKind?: number): UnitMeshGeometry {
  if (fallbackKind !== undefined) {
    const idx = ((Math.round(fallbackKind) % 6) + 6) % 6;
    if (idx === 1) return buildSquadTrooperMesh();
    if (idx === 2) return buildArtilleryCarrierMesh();
    if (idx === 3) return buildEmplacementMesh();
    if (idx === 4) return buildScoutVehicleMesh();
    if (idx === 5) return buildShipMesh();
    return buildTrackedArmorMesh();
  }
  const lower = keyOrUri.toLowerCase();
  if (lower.includes('squad') || lower.includes('infantry') || lower.includes('trooper')) {
    return buildSquadTrooperMesh();
  }
  if (lower.includes('artillery') || lower.includes('mortar') || lower.includes('howitzer')) {
    return buildArtilleryCarrierMesh();
  }
  if (lower.includes('turret') || lower.includes('emplacement') || lower.includes('radar')) {
    return buildEmplacementMesh();
  }
  if (lower.includes('scout') || lower.includes('recon') || lower.includes('buggy')) {
    return buildScoutVehicleMesh();
  }
  return buildTrackedArmorMesh();
}

function defaultProceduralMesh(keyOrUri: string, fallbackKind?: number): PbrMeshAsset {
  const geom = buildFallbackMeshGeometry(keyOrUri, fallbackKind);
  return {
    vertices: geom.vertices,
    indices: geom.indices,
    material: {
      baseColorFactor: [0.82, 0.85, 0.88, 1],
      metallicFactor: 0.35,
      roughnessFactor: 0.55,
      emissiveFactor: [0, 0, 0],
    },
    animations: [],
    hasUvs: true,
    skins: [],
    nodeCount: 1,
  };
}

function defaultProceduralAudio(ctx: AudioContext | null): AudioBuffer | null {
  if (!ctx) return null;
  const sampleRate = ctx.sampleRate || 44100;
  const frames = Math.max(1, Math.floor(sampleRate * 0.14));
  const buf = ctx.createBuffer(2, frames, sampleRate);
  const chL = buf.getChannelData(0);
  const chR = buf.getChannelData(1);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const env = Math.exp(-t * 28);
    const sig = (Math.sin(2 * Math.PI * 190 * t) * 0.55 + Math.sin(2 * Math.PI * 380 * t) * 0.25) * env * 0.35;
    chL[i] = sig;
    chR[i] = sig;
  }
  return buf;
}

function buildFallbackGpuTexture(device: GPUDevice): GPUTexture {
  const tex = device.createTexture({
    label: 'AssetManager Procedural Fallback Texture',
    size: { width: 2, height: 2 },
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const pixels = new Uint8Array([
    196, 204, 212, 255, 168, 176, 184, 255,
    168, 176, 184, 255, 196, 204, 212, 255,
  ]);
  device.queue.writeTexture(
    { texture: tex },
    pixels,
    { bytesPerRow: 8, rowsPerImage: 2 },
    { width: 2, height: 2 },
  );
  return tex;
}

function disposePayload(kind: AssetKind, data: AssetPayloadMap[AssetKind]): void {
  if (kind === 'texture') {
    const tex = data as TextureAsset;
    tex.bitmap?.close();
    tex.gpuTexture?.destroy();
  }
}

export class AssetManager {
  private gpuDevice: GPUDevice | null;
  private audioContextProvider: AudioContext | (() => AudioContext | null) | null;
  private readonly proceduralMeshFallback: (keyOrUri: string, fallbackKind?: number) => PbrMeshAsset;
  private readonly proceduralAudioFallback: (keyOrUri: string, ctx: AudioContext | null) => AudioBuffer | null;

  private readonly manifest = new Map<string, ManifestEntry>();
  private readonly cache = new Map<string, CacheRecord>();
  private readonly inFlight = new Map<string, Promise<AssetPayloadMap[AssetKind]>>();
  private readonly pendingRefCounts = new Map<string, number>();
  private readonly reloadVersions = new Map<string, number>();
  private readonly reloadListeners = new Set<(uri: string, kind: AssetKind) => void>();

  constructor(options: AssetManagerOptions = {}) {
    this.gpuDevice = options.gpuDevice ?? null;
    this.audioContextProvider = options.audioContext ?? null;
    this.proceduralMeshFallback = options.proceduralMeshFallback ?? defaultProceduralMesh;
    this.proceduralAudioFallback = options.proceduralAudioFallback ?? ((_k, ctx) => defaultProceduralAudio(ctx));
    if (options.onHotReload) {
      this.reloadListeners.add(options.onHotReload);
    }
  }

  public setGpuDevice(device: GPUDevice | null): void {
    this.gpuDevice = device;
  }

  public setAudioContext(ctx: AudioContext | (() => AudioContext | null) | null): void {
    this.audioContextProvider = ctx;
  }

  private getAudioContext(): AudioContext | null {
    if (!this.audioContextProvider) return null;
    return typeof this.audioContextProvider === 'function'
      ? this.audioContextProvider()
      : this.audioContextProvider;
  }

  public onReload(listener: (uri: string, kind: AssetKind) => void): () => void {
    this.reloadListeners.add(listener);
    return () => {
      this.reloadListeners.delete(listener);
    };
  }

  private emitReload(uri: string, kind: AssetKind): void {
    for (const listener of this.reloadListeners) {
      try {
        listener(uri, kind);
      } catch {
        // isolate listener failures
      }
    }
  }

  /**
   * Loads an asset manifest from a JSON URL or in-memory object, mapping logical asset keys
   * to concrete URIs and optional LOD hints. Relative URIs in a fetched manifest without a `baseUrl`
   * resolve against the manifest's own directory.
   */
  public async loadManifest(urlOrObj: string | AssetManifest): Promise<AssetManifest> {
    let parsed: AssetManifest;
    if (typeof urlOrObj === 'string') {
      const resp = await fetch(urlOrObj, { cache: 'no-cache' });
      if (!resp.ok) {
        throw new Error(`Failed to load asset manifest (${resp.status}): ${urlOrObj}`);
      }
      parsed = (await resp.json()) as AssetManifest;
    } else {
      parsed = urlOrObj;
    }

    const baseUrl = parsed.baseUrl
      ?? (typeof urlOrObj === 'string' ? urlOrObj.slice(0, urlOrObj.lastIndexOf('/') + 1) : undefined);
    const entries = parsed.assets ?? {};
    for (const [key, raw] of Object.entries(entries)) {
      if (typeof raw === 'string') {
        const uri = joinBaseUrl(baseUrl, raw);
        this.manifest.set(key, { uri, kind: inferAssetKind(uri) });
      } else if (raw && typeof raw.uri === 'string') {
        const uri = joinBaseUrl(baseUrl, raw.uri);
        const lod: LodHint | undefined = raw.lod
          ? {
              lod0: raw.lod.lod0 ? joinBaseUrl(baseUrl, raw.lod.lod0) : undefined,
              lod1: raw.lod.lod1 ? joinBaseUrl(baseUrl, raw.lod.lod1) : undefined,
              lod2: raw.lod.lod2 ? joinBaseUrl(baseUrl, raw.lod.lod2) : undefined,
              distances: raw.lod.distances,
            }
          : undefined;
        this.manifest.set(key, {
          uri,
          kind: raw.kind ?? inferAssetKind(uri),
          lod,
          fallbackKind: raw.fallbackKind,
        });
      }
    }
    return parsed;
  }

  public getManifestEntry(key: string): ManifestEntry | undefined {
    return this.manifest.get(key);
  }

  public listManifestKeys(): string[] {
    return Array.from(this.manifest.keys());
  }

  public resolveUri(keyOrUri: string, lodLevel?: 0 | 1 | 2): { uri: string; entry?: ManifestEntry } {
    const entry = this.manifest.get(keyOrUri);
    if (!entry) return { uri: keyOrUri };
    if (lodLevel === 2 && entry.lod?.lod2) return { uri: entry.lod.lod2, entry };
    if (lodLevel === 1 && entry.lod?.lod1) return { uri: entry.lod.lod1, entry };
    if (lodLevel === 0 && entry.lod?.lod0) return { uri: entry.lod.lod0, entry };
    return { uri: entry.uri, entry };
  }

  private makeCacheKey(kind: AssetKind, uri: string): string {
    return `${kind}:${uri}`;
  }

  /**
   * Acquires an asset by logical manifest key or direct URI, deduplicating concurrent in-flight
   * requests, incrementing its refcount, and falling back to procedural data if offline/failed.
   */
  public async acquire<K extends AssetKind>(
    kind: K,
    keyOrUri: string,
    options: AcquireOptions = {},
  ): Promise<AssetPayloadMap[K]> {
    const { uri, entry } = this.resolveUri(keyOrUri, options.lodLevel);
    const cacheKey = this.makeCacheKey(kind, uri);
    const fallbackKind = options.fallbackKind ?? entry?.fallbackKind;

    if (!options.bypassCache) {
      const existing = this.cache.get(cacheKey);
      if (existing) {
        existing.refCount++;
        return existing.data as AssetPayloadMap[K];
      }

      const active = this.inFlight.get(cacheKey);
      if (active) {
        this.pendingRefCounts.set(cacheKey, (this.pendingRefCounts.get(cacheKey) ?? 0) + 1);
        return (await active) as AssetPayloadMap[K];
      }
    }

    const version = this.reloadVersions.get(uri) ?? 0;
    this.pendingRefCounts.set(cacheKey, (this.pendingRefCounts.get(cacheKey) ?? 0) + 1);

    const loadPromise = this.fetchAndDecode(kind, uri, keyOrUri, version, fallbackKind, entry?.lod)
      .then((data) => {
        const refs = this.pendingRefCounts.get(cacheKey) ?? 1;
        this.pendingRefCounts.delete(cacheKey);
        const prev = this.cache.get(cacheKey);
        if (prev && prev.data !== data) {
          disposePayload(prev.kind, prev.data);
        }
        this.cache.set(cacheKey, {
          cacheKey,
          uri,
          kind,
          data,
          refCount: (prev?.refCount ?? 0) + refs,
          loadedAt: Date.now(),
          version,
          fallbackKind,
          lod: entry?.lod,
        });
        return data;
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, loadPromise);
    return (await loadPromise) as AssetPayloadMap[K];
  }

  public acquireMesh(keyOrUri: string, lodLevel?: 0 | 1 | 2, fallbackKind?: number): Promise<MeshAsset> {
    return this.acquire('mesh', keyOrUri, { lodLevel, fallbackKind });
  }

  /**
   * Acquires every LOD tier the manifest lists for a key, or for the `.glb` URI of its LOD0, in
   * parallel. Tiers that are missing or fail to load are left out, so only `lod0` can be a fallback.
   */
  public async acquireMeshLodSet(keyOrUri: string, fallbackKind?: number): Promise<MeshLodSet> {
    const key = this.manifest.has(keyOrUri)
      ? keyOrUri
      : this.listManifestKeys().find((k) => this.resolveUri(k, 0).uri === keyOrUri) ?? keyOrUri;
    const entry = this.manifest.get(key);
    const kind = entry?.fallbackKind ?? fallbackKind;
    const [lod0, lod1, lod2] = await Promise.all([
      this.acquireMesh(key, 0, kind),
      entry?.lod?.lod1 ? this.acquireMesh(key, 1, kind) : undefined,
      entry?.lod?.lod2 ? this.acquireMesh(key, 2, kind) : undefined,
    ]);
    const keep = (mesh: MeshAsset | undefined, lodLevel: 1 | 2): MeshAsset | undefined => {
      if (!mesh || (!mesh.isFallback && !lod0.isFallback)) return mesh;
      this.release(key, 'mesh', lodLevel);
      return undefined;
    };
    return { lod0, lod1: keep(lod1, 1), lod2: keep(lod2, 2) };
  }

  public acquireTexture(keyOrUri: string): Promise<TextureAsset> {
    return this.acquire('texture', keyOrUri);
  }

  public acquireAudio(keyOrUri: string): Promise<AudioClipAsset> {
    return this.acquire('audio', keyOrUri);
  }

  /** Decrements refcount for a cached asset (clamped at 0). Returns remaining refcount. */
  public release(keyOrUri: string, kind?: AssetKind, lodLevel?: 0 | 1 | 2): number {
    const { uri, entry } = this.resolveUri(keyOrUri, lodLevel);
    const resolvedKind = kind ?? entry?.kind ?? inferAssetKind(uri);
    const cacheKey = this.makeCacheKey(resolvedKind, uri);
    const rec = this.cache.get(cacheKey);
    if (!rec) return 0;
    rec.refCount = Math.max(0, rec.refCount - 1);
    return rec.refCount;
  }

  public getRefCount(keyOrUri: string, kind?: AssetKind, lodLevel?: 0 | 1 | 2): number {
    const { uri, entry } = this.resolveUri(keyOrUri, lodLevel);
    const resolvedKind = kind ?? entry?.kind ?? inferAssetKind(uri);
    return this.cache.get(this.makeCacheKey(resolvedKind, uri))?.refCount ?? 0;
  }

  /** Evicts all cached assets whose refcount has dropped to 0, releasing GPU/bitmap resources. */
  public evictUnused(): number {
    let evicted = 0;
    for (const [cacheKey, rec] of this.cache.entries()) {
      if (rec.refCount <= 0) {
        disposePayload(rec.kind, rec.data);
        this.cache.delete(cacheKey);
        evicted++;
      }
    }
    return evicted;
  }

  /**
   * Invalidates a URI or manifest key from the cache and increments its cache-bust version
   * so the next `acquire()` fetches fresh data. Designed for `DevBridgeClient` hot-reload hooks.
   */
  public invalidate(keyOrUri: string): boolean {
    const { uri, entry } = this.resolveUri(keyOrUri);
    const targets = new Set<string>([uri]);
    if (entry?.lod?.lod0) targets.add(entry.lod.lod0);
    if (entry?.lod?.lod1) targets.add(entry.lod.lod1);
    if (entry?.lod?.lod2) targets.add(entry.lod.lod2);

    let removed = false;
    for (const targetUri of targets) {
      this.reloadVersions.set(targetUri, (this.reloadVersions.get(targetUri) ?? 0) + 1);
      for (const kind of ['mesh', 'texture', 'audio'] as const) {
        const cacheKey = this.makeCacheKey(kind, targetUri);
        const rec = this.cache.get(cacheKey);
        if (rec) {
          disposePayload(rec.kind, rec.data);
          this.cache.delete(cacheKey);
          this.inFlight.delete(cacheKey);
          removed = true;
          this.emitReload(targetUri, kind);
        }
      }
    }
    return removed;
  }

  /**
   * Live hot-reloads every currently cached asset in-place (preserving refcounts),
   * bumping cache-bust query parameters and notifying reload listeners.
   */
  public async reloadAll(): Promise<{ reloaded: number; failed: number }> {
    const records = Array.from(this.cache.values());
    let reloaded = 0;
    let failed = 0;

    await Promise.all(
      records.map(async (rec) => {
        const nextVersion = (this.reloadVersions.get(rec.uri) ?? 0) + 1;
        this.reloadVersions.set(rec.uri, nextVersion);
        try {
          const fresh = await this.fetchAndDecode(
            rec.kind,
            rec.uri,
            rec.uri,
            nextVersion,
            rec.fallbackKind,
            rec.lod,
          );
          disposePayload(rec.kind, rec.data);
          rec.data = fresh;
          rec.version = nextVersion;
          rec.loadedAt = Date.now();
          reloaded++;
          this.emitReload(rec.uri, rec.kind);
        } catch {
          failed++;
        }
      }),
    );

    return { reloaded, failed };
  }

  public getStats(): AssetManagerStats {
    let totalRefs = 0;
    for (const rec of this.cache.values()) totalRefs += rec.refCount;
    return {
      cached: this.cache.size,
      inFlight: this.inFlight.size,
      totalRefs,
      manifestEntries: this.manifest.size,
    };
  }

  public destroy(): void {
    for (const rec of this.cache.values()) {
      disposePayload(rec.kind, rec.data);
    }
    this.cache.clear();
    this.inFlight.clear();
    this.pendingRefCounts.clear();
    this.manifest.clear();
    this.reloadVersions.clear();
    this.reloadListeners.clear();
  }

  private async fetchAndDecode<K extends AssetKind>(
    kind: K,
    uri: string,
    keyOrUri: string,
    version: number,
    fallbackKind?: number,
    lod?: LodHint,
  ): Promise<AssetPayloadMap[K]> {
    const requestUrl = withCacheBust(uri, version);

    if (kind === 'mesh') {
      try {
        const resp = await fetch(requestUrl, version > 0 ? { cache: 'no-store' } : undefined);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        const parsed = await loadGlbPbrAsset(buf);
        const mesh: MeshAsset = { ...parsed, isFallback: false, lod };
        return mesh as AssetPayloadMap[K];
      } catch {
        const fallback = this.proceduralMeshFallback(keyOrUri, fallbackKind);
        const mesh: MeshAsset = { ...fallback, isFallback: true, lod };
        return mesh as AssetPayloadMap[K];
      }
    }

    if (kind === 'texture') {
      try {
        const resp = await fetch(requestUrl, version > 0 ? { cache: 'no-store' } : undefined);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const mimeType = resp.headers.get('content-type') ?? 'image/png';
        const arrayBuf = await resp.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        const blob = new Blob([bytes], { type: mimeType });
        // The browser cannot decode KTX2: only its GPU texture is there
        const ktx2 = isKtx2(bytes) ? ktx2Size(bytes) : null;
        const bitmap = !ktx2 && typeof createImageBitmap === 'function' ? await createImageBitmap(blob) : null;
        let gpuTexture: GPUTexture | undefined;
        if (this.gpuDevice) {
          gpuTexture = await createGltfGpuTexture(this.gpuDevice, bytes, mimeType);
        }
        const tex: TextureAsset = {
          bitmap,
          width: ktx2?.width ?? bitmap?.width ?? 0,
          height: ktx2?.height ?? bitmap?.height ?? 0,
          bytes,
          mimeType,
          gpuTexture,
          isFallback: false,
        };
        return tex as AssetPayloadMap[K];
      } catch {
        const tex: TextureAsset = {
          bitmap: null,
          width: 2,
          height: 2,
          bytes: null,
          mimeType: 'application/octet-stream',
          gpuTexture: this.gpuDevice ? buildFallbackGpuTexture(this.gpuDevice) : undefined,
          isFallback: true,
        };
        return tex as AssetPayloadMap[K];
      }
    }

    // kind === 'audio'
    const ctx = this.getAudioContext();
    try {
      const resp = await fetch(requestUrl, version > 0 ? { cache: 'no-store' } : undefined);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const rawBytes = await resp.arrayBuffer();
      const buffer = ctx ? await ctx.decodeAudioData(rawBytes.slice(0)) : null;
      const clip: AudioClipAsset = { buffer, rawBytes, isFallback: false };
      return clip as AssetPayloadMap[K];
    } catch {
      const buffer = this.proceduralAudioFallback(keyOrUri, ctx);
      const clip: AudioClipAsset = { buffer, rawBytes: null, isFallback: true };
      return clip as AssetPayloadMap[K];
    }
  }
}
