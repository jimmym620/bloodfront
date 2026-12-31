import postfxCode from '../../../engine/render/shaders/postfx.wgsl?raw';
import shaderCode from '../../../engine/render/shaders/tactical.wgsl?raw';
import { type PbrMeshAsset, createGltfGpuTexture } from './gltf_pbr';
import {
  UNIT_VERTEX_FLOATS,
  type UnitMeshGeometry,
  buildArtilleryCarrierMesh,
  buildEmplacementMesh,
  buildScoutVehicleMesh,
  buildSquadTrooperMesh,
  buildTrackedArmorMesh,
  buildUnitCubeMesh,
} from './meshes';
import {
  type ChunkInfo,
  OBSTACLE_STRIDE_FLOATS,
  OVERLAY_LINE_FLOATS,
  RENDER_UNIT_STRIDE_FLOATS,
  TERRAIN_VERTEX_FLOATS,
  VFX_STRIDE_FLOATS,
  type WasmSim,
} from './wasm';

export type GridMode = 0 | 1 | 2;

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

interface GpuMesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  albedoTexture: GPUTexture | null;
  bindGroup: GPUBindGroup;
}

interface TerrainChunkGpu {
  info: ChunkInfo;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
}

interface UnitBucketDraw {
  meshCode: number;
  firstInstance: number;
  instanceCount: number;
}

// FrameUniforms: 3 mat4 (48 floats) + 6 vec4 (24 floats) = 72 floats = 288 bytes
const UNIFORM_BUFFER_SIZE = 288;
const POST_UNIFORM_SIZE = 32; // 2 * vec4<f32>
const SHADOW_MAP_SIZE = 2048;
const OVERLAY_VERTEX_FLOATS = 7;
const SUN_DIR: [number, number, number] = [0.56, 0.72, 0.41];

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

function buildLightViewProj(
  centerX: number,
  centerY: number,
  centerZ: number,
  radius: number,
  sunDir: [number, number, number],
): Float32Array<ArrayBuffer> {
  const sLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
  const sx = sunDir[0] / sLen;
  const sy = sunDir[1] / sLen;
  const sz = sunDir[2] / sLen;

  const dist = radius * 1.9;
  const eyeX = centerX + sx * dist;
  const eyeY = centerY + sy * dist;
  const eyeZ = centerZ + sz * dist;

  // LookAt view matrix
  const zx = sx, zy = sy, zz = sz;
  let xx = zz, xy = 0, xz = -zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xz /= xLen;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const view = new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eyeX + xy * eyeY + xz * eyeZ),
    -(yx * eyeX + yy * eyeY + yz * eyeZ),
    -(zx * eyeX + zy * eyeY + zz * eyeZ),
    1,
  ]);

  // Orthographic WebGPU [0, 1] Z projection
  const l = -radius, r = radius, b = -radius, t = radius;
  const near = 1.0;
  const far = radius * 4.2;
  const ortho = new Float32Array([
    2 / (r - l), 0, 0, 0,
    0, 2 / (t - b), 0, 0,
    0, 0, 1 / (near - far), 0,
    -(r + l) / (r - l), -(t + b) / (t - b), near / (near - far), 1,
  ]);

  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = view[col * 4]!, b1 = view[col * 4 + 1]!, b2 = view[col * 4 + 2]!, b3 = view[col * 4 + 3]!;
    out[col * 4] = ortho[0]! * b0 + ortho[4]! * b1 + ortho[8]! * b2 + ortho[12]! * b3;
    out[col * 4 + 1] = ortho[1]! * b0 + ortho[5]! * b1 + ortho[9]! * b2 + ortho[13]! * b3;
    out[col * 4 + 2] = ortho[2]! * b0 + ortho[6]! * b1 + ortho[10]! * b2 + ortho[14]! * b3;
    out[col * 4 + 3] = ortho[3]! * b0 + ortho[7]! * b1 + ortho[11]! * b2 + ortho[15]! * b3;
  }
  return out;
}

export class WebGpuRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly device: GPUDevice;

  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_BUFFER_SIZE / 4);
  private readonly shadowFrameBindGroup: GPUBindGroup;
  private readonly frameBindGroup: GPUBindGroup;

  private readonly auxBindGroupLayout: GPUBindGroupLayout;
  private readonly linearSampler: GPUSampler;
  private readonly whiteTexture: GPUTexture;
  private readonly whiteBindGroup: GPUBindGroup;

  private readonly shadowTexture: GPUTexture;
  private lightViewProj = new Float32Array(16);

  private losTexture: GPUTexture;
  private losBindGroup: GPUBindGroup;
  private losWidth = 2;
  private losHeight = 2;

  // Shadow pipelines
  private readonly shadowTerrainPipeline: GPURenderPipeline;
  private readonly shadowObstaclePipeline: GPURenderPipeline;
  private readonly shadowUnitPipeline: GPURenderPipeline;

  // Main HDR scene pipelines
  private readonly skyboxPipeline: GPURenderPipeline;
  private readonly terrainPipeline: GPURenderPipeline;
  private readonly unitPipeline: GPURenderPipeline;
  private readonly obstaclePipeline: GPURenderPipeline;
  private readonly vfxPipeline: GPURenderPipeline;
  private readonly overlayPipeline: GPURenderPipeline;

  // Post-processing (Bloom + ACES Filmic Tonemapping)
  private readonly postBindGroupLayout: GPUBindGroupLayout;
  private readonly bloomExtractPipeline: GPURenderPipeline;
  private readonly bloomBlurPipeline: GPURenderPipeline;
  private readonly compositePipeline: GPURenderPipeline;
  private readonly postUniformExtract: GPUBuffer;
  private readonly postUniformBlurH: GPUBuffer;
  private readonly postUniformBlurV: GPUBuffer;
  private readonly postUniformComposite: GPUBuffer;
  private hdrTexture: GPUTexture | null = null;
  private bloomTexA: GPUTexture | null = null;
  private bloomTexB: GPUTexture | null = null;
  private bgExtract: GPUBindGroup | null = null;
  private bgBlurH: GPUBindGroup | null = null;
  private bgBlurV: GPUBindGroup | null = null;
  private bgComposite: GPUBindGroup | null = null;

  private terrainChunks: TerrainChunkGpu[] = [];
  public totalChunksRebuilt = 0;

  private readonly meshes = new Map<number, GpuMesh>();
  private readonly cubeVertexBuffer: GPUBuffer;
  private readonly cubeIndexBuffer: GPUBuffer;
  private readonly cubeIndexCount: number;
  private readonly vfxQuadBuffer: GPUBuffer;

  private unitInstanceBuffer: GPUBuffer;
  private unitInstanceCap = 128;
  private unitBuckets: UnitBucketDraw[] = [];
  private sortedUnitScratch = new Float32Array(128 * RENDER_UNIT_STRIDE_FLOATS);

  private obstacleInstanceBuffer: GPUBuffer;
  private obstacleCap = 32;
  private obstacleCount = 0;

  private vfxInstanceBuffer: GPUBuffer;
  private vfxCap = 512;
  private vfxCount = 0;

  private overlayVertexBuffer: GPUBuffer;
  private overlayCapVerts = 2048;
  private overlayVertCount = 0;
  private overlayScratch: number[] = [];

  private depthTexture: GPUTexture | null = null;
  private width = 1;
  private height = 1;

  private gridMode: GridMode = 0;
  private losOverlayEnabled = false;
  private orderOverlayEnabled = true;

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
    shadowFrameBindGroup: GPUBindGroup,
    frameBindGroup: GPUBindGroup,
    auxBindGroupLayout: GPUBindGroupLayout,
    postBindGroupLayout: GPUBindGroupLayout,
    shadowTexture: GPUTexture,
    linearSampler: GPUSampler,
    pipelines: {
      shadowTerrain: GPURenderPipeline;
      shadowObstacle: GPURenderPipeline;
      shadowUnit: GPURenderPipeline;
      skybox: GPURenderPipeline;
      terrain: GPURenderPipeline;
      unit: GPURenderPipeline;
      obstacle: GPURenderPipeline;
      vfx: GPURenderPipeline;
      overlay: GPURenderPipeline;
      bloomExtract: GPURenderPipeline;
      bloomBlur: GPURenderPipeline;
      composite: GPURenderPipeline;
    },
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.uniformBuffer = uniformBuffer;
    this.shadowFrameBindGroup = shadowFrameBindGroup;
    this.frameBindGroup = frameBindGroup;
    this.auxBindGroupLayout = auxBindGroupLayout;
    this.postBindGroupLayout = postBindGroupLayout;
    this.shadowTexture = shadowTexture;
    this.linearSampler = linearSampler;

    this.shadowTerrainPipeline = pipelines.shadowTerrain;
    this.shadowObstaclePipeline = pipelines.shadowObstacle;
    this.shadowUnitPipeline = pipelines.shadowUnit;
    this.skyboxPipeline = pipelines.skybox;
    this.terrainPipeline = pipelines.terrain;
    this.unitPipeline = pipelines.unit;
    this.obstaclePipeline = pipelines.obstacle;
    this.vfxPipeline = pipelines.vfx;
    this.overlayPipeline = pipelines.overlay;
    this.bloomExtractPipeline = pipelines.bloomExtract;
    this.bloomBlurPipeline = pipelines.bloomBlur;
    this.compositePipeline = pipelines.composite;

    this.postUniformExtract = this.createUniformBuffer('Post Extract UB', POST_UNIFORM_SIZE);
    this.postUniformBlurH = this.createUniformBuffer('Post BlurH UB', POST_UNIFORM_SIZE);
    this.postUniformBlurV = this.createUniformBuffer('Post BlurV UB', POST_UNIFORM_SIZE);
    this.postUniformComposite = this.createUniformBuffer('Post Composite UB', POST_UNIFORM_SIZE);

    // 1x1 white fallback albedo texture for procedural kitbash meshes
    this.whiteTexture = device.createTexture({
      label: 'Default White Albedo',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.whiteTexture },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1 },
    );
    this.whiteBindGroup = this.createAuxBindGroup(this.whiteTexture);

    this.losTexture = this.createLosTexture(2, 2);
    this.losBindGroup = this.createAuxBindGroup(this.losTexture);

    // Built-in procedural kitbash meshes (codes 0..4)
    this.registerUnitMesh(0, buildTrackedArmorMesh());
    this.registerUnitMesh(1, buildSquadTrooperMesh());
    this.registerUnitMesh(2, buildArtilleryCarrierMesh());
    this.registerUnitMesh(3, buildEmplacementMesh());
    this.registerUnitMesh(4, buildScoutVehicleMesh());

    const cube = buildUnitCubeMesh();
    this.cubeVertexBuffer = this.createVertexBuffer('Obstacle Cube VB', cube.vertices);
    this.cubeIndexBuffer = this.createIndexBuffer16('Obstacle Cube IB', cube.indices);
    this.cubeIndexCount = cube.indices.length;

    const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    this.vfxQuadBuffer = this.createVertexBuffer('VFX Quad VB', quadVerts);

    this.unitInstanceBuffer = device.createBuffer({
      label: 'Unit Instance Buffer',
      size: this.unitInstanceCap * RENDER_UNIT_STRIDE_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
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
    this.overlayVertexBuffer = device.createBuffer({
      label: 'Overlay Vertex Buffer',
      size: this.overlayCapVerts * OVERLAY_VERTEX_FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this.lightViewProj = buildLightViewProj(0, 4, 0, 96, SUN_DIR);
    this.resize();
  }

  private createUniformBuffer(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  private createLosTexture(w: number, h: number): GPUTexture {
    this.losWidth = w;
    this.losHeight = h;
    return this.device.createTexture({
      label: 'LOS Overlay Texture',
      size: { width: w, height: h },
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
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

  private createVertexBuffer(label: string, data: Float32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({ label, size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  private createIndexBuffer16(label: string, data: Uint16Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({ label, size, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  private createIndexBuffer32(label: string, data: Uint32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({ label, size, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  public registerUnitMesh(meshCode: number, geometry: UnitMeshGeometry, customTex: GPUTexture | null = null): void {
    const prev = this.meshes.get(meshCode);
    if (prev) {
      prev.vertexBuffer.destroy();
      prev.indexBuffer.destroy();
      prev.albedoTexture?.destroy();
    }
    this.meshes.set(meshCode, {
      vertexBuffer: this.createVertexBuffer(`Unit Mesh ${meshCode} VB`, geometry.vertices),
      indexBuffer: this.createIndexBuffer32(`Unit Mesh ${meshCode} IB`, geometry.indices),
      indexCount: geometry.indices.length,
      albedoTexture: customTex,
      bindGroup: customTex ? this.createAuxBindGroup(customTex) : this.whiteBindGroup,
    });
  }

  /** Registers a full glTF 2.0 PBR asset including its embedded PNG/JPEG albedo texture if present. */
  public async registerPbrAsset(meshCode: number, asset: PbrMeshAsset): Promise<void> {
    let tex: GPUTexture | null = null;
    if (asset.material.albedoImageBytes) {
      tex = await createGltfGpuTexture(
        this.device,
        asset.material.albedoImageBytes,
        asset.material.albedoMimeType,
      );
    }
    this.registerUnitMesh(meshCode, { vertices: asset.vertices, indices: asset.indices }, tex);
  }

  public static async create(
    canvas: HTMLCanvasElement,
    onGpuError?: (message: string) => void,
  ): Promise<WebGpuRenderer> {
    if (!('gpu' in navigator) || !navigator.gpu) {
      throw new Error('WebGPU is not available in this browser (navigator.gpu is undefined).');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('Failed to acquire a WebGPU graphics adapter.');
    const device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', (event) => {
      const msg = event.error?.message ?? String(event.error);
      console.error('[WebGPU uncapturederror]', msg);
      onGpuError?.(msg);
    });

    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('Failed to acquire a WebGPU canvas context.');
    const swapFormat = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: swapFormat, alphaMode: 'opaque' });

    const [shaderModule, postModule] = [
      device.createShaderModule({ label: 'Bloodfront PBR + Shadow WGSL', code: shaderCode }),
      device.createShaderModule({ label: 'Bloodfront HDR PostFX WGSL', code: postfxCode }),
    ];
    for (const [label, mod] of [
      ['tactical.wgsl', shaderModule],
      ['postfx.wgsl', postModule],
    ] as const) {
      const info = await mod.getCompilationInfo();
      const errs = info.messages
        .filter((m) => m.type === 'error')
        .map((m) => `${label} L${m.lineNum}:${m.linePos} ${m.message}`);
      if (errs.length > 0) throw new Error(`WGSL compilation failed:\n${errs.join('\n')}`);
    }

    const uniformBuffer = device.createBuffer({
      label: 'Frame Uniforms',
      size: UNIFORM_BUFFER_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const shadowTexture = device.createTexture({
      label: 'Directional Shadow Map',
      size: { width: SHADOW_MAP_SIZE, height: SHADOW_MAP_SIZE },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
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

    const shadowFrameBgl = device.createBindGroupLayout({
      label: 'Shadow Uniform-Only BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    const shadowFrameBindGroup = device.createBindGroup({
      label: 'Shadow Uniform-Only BG',
      layout: shadowFrameBgl,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
      ],
    });

    const frameBgl = device.createBindGroupLayout({
      label: 'Frame + Shadow BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const frameBindGroup = device.createBindGroup({
      label: 'Frame + Shadow BG',
      layout: frameBgl,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: shadowSampler },
        { binding: 2, resource: shadowTexture.createView() },
      ],
    });

    const auxBgl = device.createBindGroupLayout({
      label: 'Aux Texture BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const postBgl = device.createBindGroupLayout({
      label: 'PostFX BGL',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const shadowLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowFrameBgl] });
    const sharedLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl] });
    const texturedLayout = device.createPipelineLayout({ bindGroupLayouts: [frameBgl, auxBgl] });
    const postLayout = device.createPipelineLayout({ bindGroupLayouts: [postBgl] });

    const hdrFormat: GPUTextureFormat = 'rgba16float';
    const additiveBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const alphaBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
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
    const unitInstVbLayout: GPUVertexBufferLayout = {
      arrayStride: RENDER_UNIT_STRIDE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
        { shaderLocation: 6, offset: 32, format: 'float32x4' },
        { shaderLocation: 7, offset: 48, format: 'float32x4' },
      ],
    };
    const obstacleCubeVb: GPUVertexBufferLayout = {
      arrayStride: 6 * 4,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
      ],
    };
    const obstacleInstVb: GPUVertexBufferLayout = {
      arrayStride: OBSTACLE_STRIDE_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 2, offset: 0, format: 'float32x3' },
        { shaderLocation: 3, offset: 12, format: 'float32x3' },
      ],
    };

    const [
      shadowTerrain,
      shadowObstacle,
      shadowUnit,
      skybox,
      terrain,
      unit,
      obstacle,
      vfx,
      overlay,
      bloomExtract,
      bloomBlur,
      composite,
    ] = await Promise.all([
      device.createRenderPipelineAsync({
        label: 'Shadow Terrain Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_terrain_vs', buffers: [terrainVbLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Obstacle Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_obstacle_vs', buffers: [obstacleCubeVb, obstacleInstVb] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
      }),
      device.createRenderPipelineAsync({
        label: 'Shadow Unit Pipeline',
        layout: shadowLayout,
        vertex: { module: shaderModule, entryPoint: 'shadow_unit_vs', buffers: [unitMeshVbLayout, unitInstVbLayout] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.0 },
      }),
      device.createRenderPipelineAsync({
        label: 'Atmospheric Skybox Pipeline',
        layout: sharedLayout,
        vertex: { module: shaderModule, entryPoint: 'skybox_vs' },
        fragment: { module: shaderModule, entryPoint: 'skybox_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'PBR Terrain Pipeline',
        layout: texturedLayout,
        vertex: { module: shaderModule, entryPoint: 'terrain_vs', buffers: [terrainVbLayout] },
        fragment: { module: shaderModule, entryPoint: 'terrain_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'PBR Instanced Unit Pipeline',
        layout: texturedLayout,
        vertex: { module: shaderModule, entryPoint: 'unit_vs', buffers: [unitMeshVbLayout, unitInstVbLayout] },
        fragment: { module: shaderModule, entryPoint: 'unit_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'PBR Obstacle Pipeline',
        layout: sharedLayout,
        vertex: { module: shaderModule, entryPoint: 'obstacle_vs', buffers: [obstacleCubeVb, obstacleInstVb] },
        fragment: { module: shaderModule, entryPoint: 'obstacle_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'HDR VFX Pipeline',
        layout: sharedLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'vfx_vs',
          buffers: [
            { arrayStride: 8, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
            {
              arrayStride: VFX_STRIDE_FLOATS * 4,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 1, offset: 0, format: 'float32x4' },
                { shaderLocation: 2, offset: 16, format: 'float32x4' },
                { shaderLocation: 3, offset: 32, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: { module: shaderModule, entryPoint: 'vfx_fs', targets: [{ format: hdrFormat, blend: additiveBlend }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
      }),
      device.createRenderPipelineAsync({
        label: 'Overlay Line Pipeline',
        layout: sharedLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'overlay_vs',
          buffers: [
            {
              arrayStride: OVERLAY_VERTEX_FLOATS * 4,
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: { module: shaderModule, entryPoint: 'overlay_fs', targets: [{ format: hdrFormat, blend: alphaBlend }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      }),
      device.createRenderPipelineAsync({
        label: 'Bloom Extract Pipeline',
        layout: postLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'bloom_extract_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        label: 'Bloom Blur Pipeline',
        layout: postLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'bloom_blur_fs', targets: [{ format: hdrFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        label: 'ACES Composite Pipeline',
        layout: postLayout,
        vertex: { module: postModule, entryPoint: 'fullscreen_vs' },
        fragment: { module: postModule, entryPoint: 'composite_fs', targets: [{ format: swapFormat }] },
        primitive: { topology: 'triangle-list' },
      }),
    ]);

    return new WebGpuRenderer(
      canvas,
      context,
      device,
      uniformBuffer,
      shadowFrameBindGroup,
      frameBindGroup,
      auxBgl,
      postBgl,
      shadowTexture,
      linearSampler,
      {
        shadowTerrain,
        shadowObstacle,
        shadowUnit,
        skybox,
        terrain,
        unit,
        obstacle,
        vfx,
        overlay,
        bloomExtract,
        bloomBlur,
        composite,
      },
    );
  }

  private rebuildRenderTargets(w: number, h: number): void {
    this.depthTexture?.destroy();
    this.hdrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();

    this.depthTexture = this.device.createTexture({
      label: 'Depth Texture',
      size: { width: w, height: h },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.hdrTexture = this.device.createTexture({
      label: 'HDR Scene Color',
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const bw = Math.max(1, Math.floor(w / 2));
    const bh = Math.max(1, Math.floor(h / 2));
    this.bloomTexA = this.device.createTexture({
      label: 'Bloom A',
      size: { width: bw, height: bh },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.bloomTexB = this.device.createTexture({
      label: 'Bloom B',
      size: { width: bw, height: bh },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const makePostBg = (ub: GPUBuffer, src: GPUTexture, bloom: GPUTexture): GPUBindGroup =>
      this.device.createBindGroup({
        layout: this.postBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: ub } },
          { binding: 1, resource: this.linearSampler },
          { binding: 2, resource: src.createView() },
          { binding: 3, resource: bloom.createView() },
        ],
      });

    this.bgExtract = makePostBg(this.postUniformExtract, this.hdrTexture, this.bloomTexB);
    this.bgBlurH = makePostBg(this.postUniformBlurH, this.bloomTexA, this.bloomTexA);
    this.bgBlurV = makePostBg(this.postUniformBlurV, this.bloomTexB, this.bloomTexB);
    this.bgComposite = makePostBg(this.postUniformComposite, this.hdrTexture, this.bloomTexA);

    const texW = 1 / bw;
    const texH = 1 / bh;
    this.device.queue.writeBuffer(this.postUniformExtract, 0, new Float32Array([texW, texH, 0.92, 0.58, 1.05, 0.22, 0, 0]));
    this.device.queue.writeBuffer(this.postUniformBlurH, 0, new Float32Array([texW, texH, 0.92, 0.58, 1.05, 0.22, 1.35, 0]));
    this.device.queue.writeBuffer(this.postUniformBlurV, 0, new Float32Array([texW, texH, 0.92, 0.58, 1.05, 0.22, 0, 1.35]));
    this.device.queue.writeBuffer(this.postUniformComposite, 0, new Float32Array([texW, texH, 0.92, 0.58, 1.08, 0.22, 0, 0]));
  }

  public resize(): { width: number; height: number; aspect: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width * dpr));
    const nextH = Math.max(1, Math.round(rect.height * dpr));

    if (nextW !== this.width || nextH !== this.height || !this.depthTexture || !this.hdrTexture) {
      this.width = nextW;
      this.height = nextH;
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      this.rebuildRenderTargets(nextW, nextH);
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
    this.fogStart = Math.max(maxSpan * 1.1, 140);
    this.fogEnd = Math.max(maxSpan * 3.0, 380);

    const centerX = this.originX + this.fieldWidthWorld * 0.5;
    const centerY = (minH + maxH) * 0.5;
    const centerZ = this.originZ + this.fieldDepthWorld * 0.5;
    this.lightViewProj = buildLightViewProj(centerX, centerY, centerZ, maxSpan * 0.72, SUN_DIR);

    if (this.losWidth !== sim.gridWidth || this.losHeight !== sim.gridDepth) {
      this.losTexture.destroy();
      this.losTexture = this.createLosTexture(sim.gridWidth, sim.gridDepth);
      this.losBindGroup = this.createAuxBindGroup(this.losTexture);
    }

    const chunkCount = sim.chunkCount();
    for (let i = 0; i < chunkCount; i++) {
      const info = sim.readChunkInfo(i);
      if (!info) continue;
      const verts = sim.readChunkVertices(i, info.vertexCount);
      const indices = buildChunkIndices(info.maxX - info.minX + 1, info.maxZ - info.minZ + 1);
      this.terrainChunks.push({
        info,
        vertexBuffer: this.createVertexBuffer(`Terrain Chunk ${i} VB`, verts),
        indexBuffer: this.createIndexBuffer32(`Terrain Chunk ${i} IB`, indices),
        indexCount: indices.length,
      });
      this.totalChunksRebuilt++;
    }

    this.uploadObstacles(sim.readObstacles());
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
      rebuilt++;
      this.totalChunksRebuilt++;
    }
    return rebuilt;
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

  public uploadObstacles(data: Float32Array): void {
    const count = Math.floor(data.length / OBSTACLE_STRIDE_FLOATS);
    this.obstacleCount = count;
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
      data.buffer,
      data.byteOffset,
      count * OBSTACLE_STRIDE_FLOATS * 4,
    );
  }

  public uploadUnitsAndOverlays(
    unitData: Float32Array,
    unitCount: number,
    orderLineData: Float32Array,
    orderLineCount: number,
    dragOverlay?: DragOverlayState,
  ): void {
    this.unitBuckets = [];
    this.overlayScratch.length = 0;

    if (unitCount > 0) {
      if (unitCount > this.unitInstanceCap) {
        this.unitInstanceCap = Math.max(unitCount * 2, 128);
        this.unitInstanceBuffer.destroy();
        this.unitInstanceBuffer = this.device.createBuffer({
          label: 'Unit Instance Buffer',
          size: this.unitInstanceCap * RENDER_UNIT_STRIDE_FLOATS * 4,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.sortedUnitScratch = new Float32Array(this.unitInstanceCap * RENDER_UNIT_STRIDE_FLOATS);
      }

      const byMesh = new Map<number, number[]>();
      for (let i = 0; i < unitCount; i++) {
        const base = i * RENDER_UNIT_STRIDE_FLOATS;
        const meshCode = Math.round(unitData[base + 11] ?? 0);
        const resolved = this.meshes.has(meshCode) ? meshCode : 0;
        let list = byMesh.get(resolved);
        if (!list) { list = []; byMesh.set(resolved, list); }
        list.push(i);

        const flags = Math.round(unitData[base + 15] ?? 0);
        const isSelected = (flags & 1) !== 0;
        const isHovered = (flags & 2) !== 0;
        if (isSelected || isHovered) {
          const ux = unitData[base]!;
          const uy = unitData[base + 1]! + 0.18;
          const uz = unitData[base + 2]!;
          const ringR = Math.max(unitData[base + 4]!, unitData[base + 6]!) * 0.62 + 0.45;
          const col: [number, number, number, number] = isSelected
            ? [0.35, 1.0, 0.68, 0.92]
            : [0.88, 0.95, 1.0, 0.62];
          this.pushGroundRing(ux, uy, uz, ringR, 20, col);
        }
      }

      let cursor = 0;
      for (const [meshCode, indices] of byMesh.entries()) {
        const firstInstance = cursor;
        for (const srcIdx of indices) {
          const srcOff = srcIdx * RENDER_UNIT_STRIDE_FLOATS;
          const dstOff = cursor * RENDER_UNIT_STRIDE_FLOATS;
          for (let k = 0; k < RENDER_UNIT_STRIDE_FLOATS; k++) {
            this.sortedUnitScratch[dstOff + k] = unitData[srcOff + k]!;
          }
          cursor++;
        }
        this.unitBuckets.push({ meshCode, firstInstance, instanceCount: indices.length });
      }

      this.device.queue.writeBuffer(
        this.unitInstanceBuffer,
        0,
        this.sortedUnitScratch.buffer,
        0,
        cursor * RENDER_UNIT_STRIDE_FLOATS * 4,
      );
    }

    if (this.orderOverlayEnabled && orderLineCount > 0) {
      for (let i = 0; i < orderLineCount; i++) {
        const b = i * OVERLAY_LINE_FLOATS;
        const r = orderLineData[b + 6]!, g = orderLineData[b + 7]!, bl = orderLineData[b + 8]!, a = orderLineData[b + 9]!;
        this.pushLine(orderLineData[b]!, orderLineData[b + 1]!, orderLineData[b + 2]!, orderLineData[b + 3]!, orderLineData[b + 4]!, orderLineData[b + 5]!, [r, g, bl, a]);
        this.pushGroundRing(orderLineData[b + 3]!, orderLineData[b + 4]!, orderLineData[b + 5]!, 0.9, 10, [r, g, bl, a * 0.8]);
      }
    }

    if (dragOverlay?.facingStart && dragOverlay.facingEnd) {
      const s = dragOverlay.facingStart, e = dragOverlay.facingEnd;
      const col: [number, number, number, number] = dragOverlay.facingAttack ? [1.0, 0.42, 0.22, 0.95] : [0.32, 0.94, 0.68, 0.95];
      this.pushGroundRing(s[0], s[1] + 0.25, s[2], 1.6, 16, col);
      this.pushLine(s[0], s[1] + 0.35, s[2], e[0], e[1] + 0.35, e[2], col);
      const dx = e[0] - s[0], dz = e[2] - s[2], len = Math.hypot(dx, dz);
      if (len > 1.2) {
        const nx = dx / len, nz = dz / len, wing = Math.min(2.6, len * 0.35);
        this.pushLine(e[0], e[1] + 0.35, e[2], e[0] - (nx * 0.8 + nz * 0.55) * wing, e[1] + 0.35, e[2] - (nz * 0.8 - nx * 0.55) * wing, col);
        this.pushLine(e[0], e[1] + 0.35, e[2], e[0] - (nx * 0.8 - nz * 0.55) * wing, e[1] + 0.35, e[2] - (nz * 0.8 + nx * 0.55) * wing, col);
      }
    }

    if (dragOverlay?.targetReticle) {
      const p = dragOverlay.targetReticle;
      const rad = dragOverlay.targetRadius ?? 8.0;
      const c = dragOverlay.targetColor ?? [1.0, 0.66, 0.24];
      const col: [number, number, number, number] = [c[0], c[1], c[2], 0.95];
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad, 32, col);
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad * 0.32, 16, col);
      this.pushLine(p[0] - rad * 1.2, p[1] + 0.35, p[2], p[0] + rad * 1.2, p[1] + 0.35, p[2], col);
      this.pushLine(p[0], p[1] + 0.35, p[2] - rad * 1.2, p[0], p[1] + 0.35, p[2] + rad * 1.2, col);
      this.pushLine(p[0], p[1] + 0.35, p[2], p[0], p[1] + 45.0, p[2], [c[0], c[1], c[2], 0.55]);
    }

    const vertCount = Math.floor(this.overlayScratch.length / OVERLAY_VERTEX_FLOATS);
    this.overlayVertCount = vertCount;
    if (vertCount > 0) {
      if (vertCount > this.overlayCapVerts) {
        this.overlayCapVerts = Math.max(vertCount * 2, 2048);
        this.overlayVertexBuffer.destroy();
        this.overlayVertexBuffer = this.device.createBuffer({
          label: 'Overlay Vertex Buffer',
          size: this.overlayCapVerts * OVERLAY_VERTEX_FLOATS * 4,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
      }
      const arr = new Float32Array(this.overlayScratch);
      this.device.queue.writeBuffer(this.overlayVertexBuffer, 0, arr.buffer, 0, arr.byteLength);
    }
  }

  public uploadVfx(data: Float32Array, count: number): void {
    this.vfxCount = count;
    if (count <= 0) return;
    if (count > this.vfxCap) {
      this.vfxCap = Math.max(count * 2, 512);
      this.vfxInstanceBuffer.destroy();
      this.vfxInstanceBuffer = this.device.createBuffer({
        label: 'VFX Instance Buffer',
        size: this.vfxCap * VFX_STRIDE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.vfxInstanceBuffer, 0, data.buffer, data.byteOffset, count * VFX_STRIDE_FLOATS * 4);
  }

  private pushLine(ax: number, ay: number, az: number, bx: number, by: number, bz: number, col: [number, number, number, number]): void {
    this.overlayScratch.push(ax, ay, az, col[0], col[1], col[2], col[3], bx, by, bz, col[0], col[1], col[2], col[3]);
  }

  private pushGroundRing(cx: number, cy: number, cz: number, radius: number, segments: number, col: [number, number, number, number]): void {
    const step = (Math.PI * 2) / segments;
    for (let i = 0; i < segments; i++) {
      const a0 = i * step, a1 = (i + 1) * step;
      this.pushLine(cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius, cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius, col);
    }
  }

  public render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    cameraEye: Float32Array,
    timeSec: number,
  ): void {
    if (!this.depthTexture || !this.hdrTexture || !this.bloomTexA || !this.bloomTexB) return;
    if (!this.bgExtract || !this.bgBlurH || !this.bgBlurV || !this.bgComposite) return;

    this.uniformData.set(viewProj, 0);
    this.uniformData.set(this.lightViewProj, 16);
    this.uniformData.set(invViewProj, 32);
    this.uniformData[48] = cameraEye[0] ?? 0;
    this.uniformData[49] = cameraEye[1] ?? 0;
    this.uniformData[50] = cameraEye[2] ?? 0;
    this.uniformData[51] = 1.0;

    this.uniformData[52] = SUN_DIR[0];
    this.uniformData[53] = SUN_DIR[1];
    this.uniformData[54] = SUN_DIR[2];
    this.uniformData[55] = 0.0;

    this.uniformData[56] = this.gridMode;
    this.uniformData[57] = this.cellSize;
    this.uniformData[58] = this.minHeight;
    this.uniformData[59] = this.maxHeight;

    this.uniformData[60] = this.losOverlayEnabled ? 1.0 : 0.0;
    this.uniformData[61] = timeSec;
    this.uniformData[62] = this.fogStart;
    this.uniformData[63] = this.fogEnd;

    this.uniformData[64] = this.originX;
    this.uniformData[65] = this.originZ;
    this.uniformData[66] = this.fieldWidthWorld;
    this.uniformData[67] = this.fieldDepthWorld;

    this.uniformData[68] = 0.85; // shadow strength
    this.uniformData[69] = 0.0012; // shadow depth bias
    this.uniformData[70] = 0.0;
    this.uniformData[71] = 0.0;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData.buffer, this.uniformData.byteOffset, this.uniformData.byteLength);

    const encoder = this.device.createCommandEncoder({ label: 'Bloodfront PBR + Shadow + Bloom Frame' });

    // PASS 1: 2048x2048 Directional Shadow Map
    const shadowPass = encoder.beginRenderPass({
      label: 'Directional Shadow Pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    shadowPass.setBindGroup(0, this.shadowFrameBindGroup);
    if (this.terrainChunks.length > 0) {
      shadowPass.setPipeline(this.shadowTerrainPipeline);
      for (const chunk of this.terrainChunks) {
        shadowPass.setVertexBuffer(0, chunk.vertexBuffer);
        shadowPass.setIndexBuffer(chunk.indexBuffer, 'uint32');
        shadowPass.drawIndexed(chunk.indexCount);
      }
    }
    if (this.obstacleCount > 0) {
      shadowPass.setPipeline(this.shadowObstaclePipeline);
      shadowPass.setVertexBuffer(0, this.cubeVertexBuffer);
      shadowPass.setVertexBuffer(1, this.obstacleInstanceBuffer);
      shadowPass.setIndexBuffer(this.cubeIndexBuffer, 'uint16');
      shadowPass.drawIndexed(this.cubeIndexCount, this.obstacleCount);
    }
    if (this.unitBuckets.length > 0) {
      shadowPass.setPipeline(this.shadowUnitPipeline);
      shadowPass.setVertexBuffer(1, this.unitInstanceBuffer);
      for (const bucket of this.unitBuckets) {
        const mesh = this.meshes.get(bucket.meshCode) ?? this.meshes.get(0);
        if (!mesh) continue;
        shadowPass.setVertexBuffer(0, mesh.vertexBuffer);
        shadowPass.setIndexBuffer(mesh.indexBuffer, 'uint32');
        shadowPass.drawIndexed(mesh.indexCount, bucket.instanceCount, 0, 0, bucket.firstInstance);
      }
    }
    shadowPass.end();

    // PASS 2: Main HDR 3D Scene Pass (Skybox + PBR Terrain + Obstacles + Units + Overlays + VFX)
    const scenePass = encoder.beginRenderPass({
      label: 'HDR Tactical 3D Pass',
      colorAttachments: [
        {
          view: this.hdrTexture.createView(),
          clearValue: { r: 0.022, g: 0.042, b: 0.068, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: this.depthTexture.createView(),
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    scenePass.setPipeline(this.skyboxPipeline);
    scenePass.setBindGroup(0, this.frameBindGroup);
    scenePass.draw(3);

    if (this.terrainChunks.length > 0) {
      scenePass.setPipeline(this.terrainPipeline);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setBindGroup(1, this.losBindGroup);
      for (const chunk of this.terrainChunks) {
        scenePass.setVertexBuffer(0, chunk.vertexBuffer);
        scenePass.setIndexBuffer(chunk.indexBuffer, 'uint32');
        scenePass.drawIndexed(chunk.indexCount);
      }
    }

    if (this.obstacleCount > 0) {
      scenePass.setPipeline(this.obstaclePipeline);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.cubeVertexBuffer);
      scenePass.setVertexBuffer(1, this.obstacleInstanceBuffer);
      scenePass.setIndexBuffer(this.cubeIndexBuffer, 'uint16');
      scenePass.drawIndexed(this.cubeIndexCount, this.obstacleCount);
    }

    if (this.unitBuckets.length > 0) {
      scenePass.setPipeline(this.unitPipeline);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(1, this.unitInstanceBuffer);
      for (const bucket of this.unitBuckets) {
        const mesh = this.meshes.get(bucket.meshCode) ?? this.meshes.get(0);
        if (!mesh) continue;
        scenePass.setBindGroup(1, mesh.bindGroup);
        scenePass.setVertexBuffer(0, mesh.vertexBuffer);
        scenePass.setIndexBuffer(mesh.indexBuffer, 'uint32');
        scenePass.drawIndexed(mesh.indexCount, bucket.instanceCount, 0, 0, bucket.firstInstance);
      }
    }

    if (this.overlayVertCount > 0) {
      scenePass.setPipeline(this.overlayPipeline);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.overlayVertexBuffer);
      scenePass.draw(this.overlayVertCount);
    }

    if (this.vfxCount > 0) {
      scenePass.setPipeline(this.vfxPipeline);
      scenePass.setBindGroup(0, this.frameBindGroup);
      scenePass.setVertexBuffer(0, this.vfxQuadBuffer);
      scenePass.setVertexBuffer(1, this.vfxInstanceBuffer);
      scenePass.draw(6, this.vfxCount);
    }
    scenePass.end();

    // PASS 3: Bloom Bright Extract (HDR -> BloomA)
    const extractPass = encoder.beginRenderPass({
      label: 'Bloom Extract',
      colorAttachments: [{ view: this.bloomTexA.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    extractPass.setPipeline(this.bloomExtractPipeline);
    extractPass.setBindGroup(0, this.bgExtract);
    extractPass.draw(3);
    extractPass.end();

    // PASS 4: Bloom Horizontal Blur (BloomA -> BloomB)
    const blurHPass = encoder.beginRenderPass({
      label: 'Bloom Blur H',
      colorAttachments: [{ view: this.bloomTexB.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    blurHPass.setPipeline(this.bloomBlurPipeline);
    blurHPass.setBindGroup(0, this.bgBlurH);
    blurHPass.draw(3);
    blurHPass.end();

    // PASS 5: Bloom Vertical Blur (BloomB -> BloomA)
    const blurVPass = encoder.beginRenderPass({
      label: 'Bloom Blur V',
      colorAttachments: [{ view: this.bloomTexA.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    blurVPass.setPipeline(this.bloomBlurPipeline);
    blurVPass.setBindGroup(0, this.bgBlurV);
    blurVPass.draw(3);
    blurVPass.end();

    // PASS 6: ACES Filmic Tonemap + Bloom Composite -> Swapchain
    const compPass = encoder.beginRenderPass({
      label: 'ACES Composite',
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
    compPass.setBindGroup(0, this.bgComposite);
    compPass.draw(3);
    compPass.end();

    this.device.queue.submit([encoder.finish()]);
  }

  public destroy(): void {
    for (const chunk of this.terrainChunks) {
      chunk.vertexBuffer.destroy();
      chunk.indexBuffer.destroy();
    }
    for (const mesh of this.meshes.values()) {
      mesh.vertexBuffer.destroy();
      mesh.indexBuffer.destroy();
      mesh.albedoTexture?.destroy();
    }
    this.cubeVertexBuffer.destroy();
    this.cubeIndexBuffer.destroy();
    this.vfxQuadBuffer.destroy();
    this.unitInstanceBuffer.destroy();
    this.obstacleInstanceBuffer.destroy();
    this.vfxInstanceBuffer.destroy();
    this.overlayVertexBuffer.destroy();
    this.whiteTexture.destroy();
    this.shadowTexture.destroy();
    this.losTexture.destroy();
    this.hdrTexture?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.depthTexture?.destroy();
    this.uniformBuffer.destroy();
    this.postUniformExtract.destroy();
    this.postUniformBlurH.destroy();
    this.postUniformBlurV.destroy();
    this.postUniformComposite.destroy();
    this.device.destroy();
  }
}
