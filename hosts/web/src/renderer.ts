import shaderCode from '../../../engine/render/shaders/tactical.wgsl?raw';
import {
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

export type GridMode = 0 | 1 | 2; // 0 = Contours + 10m Grid, 1 = Wireframe + Contours, 2 = Clean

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
  /** Active drag-facing arrow: start world pos -> end world pos + yaw */
  facingStart?: [number, number, number];
  facingEnd?: [number, number, number];
  facingAttack?: boolean;
  /** Active orbital / support targeting reticle on ground */
  targetReticle?: [number, number, number];
  targetRadius?: number;
  targetColor?: [number, number, number];
}

interface GpuMesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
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

// FrameUniforms = 160 bytes (10 * vec4<f32>)
const UNIFORM_BUFFER_SIZE = 160;
const OVERLAY_VERTEX_FLOATS = 7; // pos(3) + rgba(4)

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

export class WebGpuRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly device: GPUDevice;

  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_BUFFER_SIZE / 4);
  private readonly frameBindGroup: GPUBindGroup;
  private readonly losBindGroupLayout: GPUBindGroupLayout;
  private readonly losSampler: GPUSampler;
  private losTexture: GPUTexture;
  private losBindGroup: GPUBindGroup;
  private losWidth = 2;
  private losHeight = 2;

  private readonly terrainPipeline: GPURenderPipeline;
  private readonly unitPipeline: GPURenderPipeline;
  private readonly obstaclePipeline: GPURenderPipeline;
  private readonly vfxPipeline: GPURenderPipeline;
  private readonly overlayPipeline: GPURenderPipeline;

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
  private vfxCap = 256;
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
    frameBindGroup: GPUBindGroup,
    losBindGroupLayout: GPUBindGroupLayout,
    terrainPipeline: GPURenderPipeline,
    unitPipeline: GPURenderPipeline,
    obstaclePipeline: GPURenderPipeline,
    vfxPipeline: GPURenderPipeline,
    overlayPipeline: GPURenderPipeline,
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.uniformBuffer = uniformBuffer;
    this.frameBindGroup = frameBindGroup;
    this.losBindGroupLayout = losBindGroupLayout;
    this.terrainPipeline = terrainPipeline;
    this.unitPipeline = unitPipeline;
    this.obstaclePipeline = obstaclePipeline;
    this.vfxPipeline = vfxPipeline;
    this.overlayPipeline = overlayPipeline;

    this.losSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.losTexture = this.createLosTexture(2, 2);
    this.losBindGroup = this.createLosBindGroup(this.losTexture);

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

    const quadVerts = new Float32Array([
      -1, -1, 1, -1, 1, 1,
      -1, -1, 1, 1, -1, 1,
    ]);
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

    this.resize();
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

  private createLosBindGroup(texture: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'LOS BindGroup',
      layout: this.losBindGroupLayout,
      entries: [
        { binding: 0, resource: this.losSampler },
        { binding: 1, resource: texture.createView() },
      ],
    });
  }

  private createVertexBuffer(label: string, data: Float32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  private createIndexBuffer16(label: string, data: Uint16Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  private createIndexBuffer32(label: string, data: Uint32Array): GPUBuffer {
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
    return buf;
  }

  /** Registers or hot-swaps a unit mesh (built-in kitbash or loaded glTF/GLB static mesh). */
  public registerUnitMesh(meshCode: number, geometry: UnitMeshGeometry): void {
    const prev = this.meshes.get(meshCode);
    if (prev) {
      prev.vertexBuffer.destroy();
      prev.indexBuffer.destroy();
    }
    this.meshes.set(meshCode, {
      vertexBuffer: this.createVertexBuffer(`Unit Mesh ${meshCode} VB`, geometry.vertices),
      indexBuffer: this.createIndexBuffer32(`Unit Mesh ${meshCode} IB`, geometry.indices),
      indexCount: geometry.indices.length,
    });
  }

  public static async create(
    canvas: HTMLCanvasElement,
    onGpuError?: (message: string) => void,
  ): Promise<WebGpuRenderer> {
    if (!('gpu' in navigator) || !navigator.gpu) {
      throw new Error(
        'WebGPU is not available in this browser (navigator.gpu is undefined). ' +
          'Use Chrome, Edge, Arc, or Safari Technology Preview with WebGPU enabled.',
      );
    }

    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('Failed to acquire a WebGPU graphics adapter.');
    }

    const device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', (event) => {
      const msg = event.error?.message ?? String(event.error);
      console.error('[WebGPU uncapturederror]', msg);
      onGpuError?.(msg);
    });

    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Failed to acquire a WebGPU canvas context.');
    }

    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });

    const shaderModule = device.createShaderModule({
      label: 'Bloodfront Shared Tactical WGSL',
      code: shaderCode,
    });
    const compInfo = await shaderModule.getCompilationInfo();
    const shaderErrors = compInfo.messages
      .filter((m) => m.type === 'error')
      .map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`);
    if (shaderErrors.length > 0) {
      throw new Error(`WGSL shader compilation failed:\n${shaderErrors.join('\n')}`);
    }

    const uniformBuffer = device.createBuffer({
      label: 'Frame Uniforms',
      size: UNIFORM_BUFFER_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const frameBgl = device.createBindGroupLayout({
      label: 'Frame BindGroupLayout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const frameBindGroup = device.createBindGroup({
      label: 'Frame BindGroup',
      layout: frameBgl,
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });

    const losBgl = device.createBindGroupLayout({
      label: 'LOS BindGroupLayout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });

    const terrainLayout = device.createPipelineLayout({
      label: 'Terrain PipelineLayout',
      bindGroupLayouts: [frameBgl, losBgl],
    });
    const sharedLayout = device.createPipelineLayout({
      label: 'Shared Frame PipelineLayout',
      bindGroupLayouts: [frameBgl],
    });

    const additiveBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const alphaBlend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const [terrainPipeline, unitPipeline, obstaclePipeline, vfxPipeline, overlayPipeline] =
      await Promise.all([
        device.createRenderPipelineAsync({
          label: 'Chunked Terrain Pipeline',
          layout: terrainLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'terrain_vs',
            buffers: [
              {
                arrayStride: TERRAIN_VERTEX_FLOATS * 4,
                stepMode: 'vertex',
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                  { shaderLocation: 2, offset: 24, format: 'float32x2' },
                  { shaderLocation: 3, offset: 32, format: 'float32' },
                ],
              },
            ],
          },
          fragment: { module: shaderModule, entryPoint: 'terrain_fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'Instanced Unit Pipeline',
          layout: sharedLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'unit_vs',
            buffers: [
              {
                arrayStride: 7 * 4,
                stepMode: 'vertex',
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                  { shaderLocation: 2, offset: 24, format: 'float32' },
                ],
              },
              {
                arrayStride: RENDER_UNIT_STRIDE_FLOATS * 4,
                stepMode: 'instance',
                attributes: [
                  { shaderLocation: 3, offset: 0, format: 'float32x4' },
                  { shaderLocation: 4, offset: 16, format: 'float32x4' },
                  { shaderLocation: 5, offset: 32, format: 'float32x4' },
                  { shaderLocation: 6, offset: 48, format: 'float32x4' },
                ],
              },
            ],
          },
          fragment: { module: shaderModule, entryPoint: 'unit_fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'Rigid Obstacle Pipeline',
          layout: sharedLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'obstacle_vs',
            buffers: [
              {
                arrayStride: 6 * 4,
                stepMode: 'vertex',
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                ],
              },
              {
                arrayStride: OBSTACLE_STRIDE_FLOATS * 4,
                stepMode: 'instance',
                attributes: [
                  { shaderLocation: 2, offset: 0, format: 'float32x3' },
                  { shaderLocation: 3, offset: 12, format: 'float32x3' },
                ],
              },
            ],
          },
          fragment: { module: shaderModule, entryPoint: 'obstacle_fs', targets: [{ format }] },
          primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'Volumetric VFX Pipeline',
          layout: sharedLayout,
          vertex: {
            module: shaderModule,
            entryPoint: 'vfx_vs',
            buffers: [
              {
                arrayStride: 2 * 4,
                stepMode: 'vertex',
                attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
              },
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
          fragment: {
            module: shaderModule,
            entryPoint: 'vfx_fs',
            targets: [{ format, blend: additiveBlend }],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
        }),
        device.createRenderPipelineAsync({
          label: 'Tactical Overlay Lines Pipeline',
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
          fragment: {
            module: shaderModule,
            entryPoint: 'overlay_fs',
            targets: [{ format, blend: alphaBlend }],
          },
          primitive: { topology: 'line-list' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        }),
      ]);

    return new WebGpuRenderer(
      canvas,
      context,
      device,
      uniformBuffer,
      frameBindGroup,
      losBgl,
      terrainPipeline,
      unitPipeline,
      obstaclePipeline,
      vfxPipeline,
      overlayPipeline,
    );
  }

  public resize(): { width: number; height: number; aspect: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width * dpr));
    const nextH = Math.max(1, Math.round(rect.height * dpr));

    if (nextW !== this.width || nextH !== this.height || !this.depthTexture) {
      this.width = nextW;
      this.height = nextH;
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      this.depthTexture?.destroy();
      this.depthTexture = this.device.createTexture({
        label: 'Depth Texture',
        size: { width: nextW, height: nextH },
        format: 'depth24plus',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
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

  /**
   * Initializes chunked GPU buffers for an arbitrary rectangular heightfield and uploads
   * initial chunk vertices & rigid obstacles.
   */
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
    if (!Number.isFinite(minH)) {
      minH = 0;
      maxH = 1;
    }
    this.minHeight = minH;
    this.maxHeight = maxH;
    const maxSpan = Math.max(this.fieldWidthWorld, this.fieldDepthWorld);
    this.fogStart = Math.max(maxSpan * 1.05, 130);
    this.fogEnd = Math.max(maxSpan * 2.9, 360);

    // Resize LOS overlay texture to match heightfield dimensions.
    if (this.losWidth !== sim.gridWidth || this.losHeight !== sim.gridDepth) {
      this.losTexture.destroy();
      this.losTexture = this.createLosTexture(sim.gridWidth, sim.gridDepth);
      this.losBindGroup = this.createLosBindGroup(this.losTexture);
    }

    const chunkCount = sim.chunkCount();
    for (let i = 0; i < chunkCount; i++) {
      const info = sim.readChunkInfo(i);
      if (!info) continue;
      const verts = sim.readChunkVertices(i, info.vertexCount);
      const wSamples = info.maxX - info.minX + 1;
      const dSamples = info.maxZ - info.minZ + 1;
      const indices = buildChunkIndices(wSamples, dSamples);
      this.terrainChunks.push({
        info,
        vertexBuffer: this.createVertexBuffer(`Terrain Chunk ${i} VB`, verts),
        indexBuffer: this.createIndexBuffer32(`Terrain Chunk ${i} IB`, indices),
        indexCount: indices.length,
      });
      this.totalChunksRebuilt++;
    }

    // Upload rigid obstacle boxes.
    this.uploadObstacles(sim.readObstacles());

    return {
      centerX: this.originX + this.fieldWidthWorld * 0.5,
      centerY: (minH + maxH) * 0.5,
      centerZ: this.originZ + this.fieldDepthWorld * 0.5,
      spanX: this.fieldWidthWorld,
      spanZ: this.fieldDepthWorld,
      minHeight: minH,
      maxHeight: maxH,
      originX: this.originX,
      originZ: this.originZ,
    };
  }

  /**
   * Checks every terrain chunk for dirtiness (local craters) and ONLY re-uploads the
   * affected chunk vertex buffers! Returns number of chunks rebuilt.
   */
  public syncDirtyTerrainChunks(sim: WasmSim): number {
    let rebuilt = 0;
    for (let i = 0; i < this.terrainChunks.length; i++) {
      const info = sim.readChunkInfo(i);
      if (!info || !info.dirty) continue;
      const verts = sim.readChunkVertices(i, info.vertexCount);
      const gpuChunk = this.terrainChunks[i]!;
      this.device.queue.writeBuffer(
        gpuChunk.vertexBuffer,
        0,
        verts.buffer,
        verts.byteOffset,
        verts.byteLength,
      );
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

  /**
   * Groups rich unit instances by meshKind into contiguous GPU ranges for instanced draws,
   * and populates ground selection rings & health ticks into the overlay vertex list.
   */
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

      // Bucket indices by meshCode.
      const byMesh = new Map<number, number[]>();
      for (let i = 0; i < unitCount; i++) {
        const base = i * RENDER_UNIT_STRIDE_FLOATS;
        const meshCode = Math.round(unitData[base + 11] ?? 0);
        const resolved = this.meshes.has(meshCode) ? meshCode : 0;
        let list = byMesh.get(resolved);
        if (!list) {
          list = [];
          byMesh.set(resolved, list);
        }
        list.push(i);

        // Emit crisp ground selection/hover ring + subtle damage bar for selected/hovered units.
        const flags = Math.round(unitData[base + 15] ?? 0);
        const isSelected = (flags & 1) !== 0;
        const isHovered = (flags & 2) !== 0;
        if (isSelected || isHovered) {
          const ux = unitData[base]!;
          const uy = unitData[base + 1]! + 0.18;
          const uz = unitData[base + 2]!;
          const sx = unitData[base + 4]!;
          const sz = unitData[base + 6]!;
          const ringR = Math.max(sx, sz) * 0.62 + 0.45;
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

    // Order debug overlay lines.
    if (this.orderOverlayEnabled && orderLineCount > 0) {
      for (let i = 0; i < orderLineCount; i++) {
        const b = i * OVERLAY_LINE_FLOATS;
        const r = orderLineData[b + 6]!;
        const g = orderLineData[b + 7]!;
        const bl = orderLineData[b + 8]!;
        const a = orderLineData[b + 9]!;
        this.pushLine(
          orderLineData[b]!,
          orderLineData[b + 1]!,
          orderLineData[b + 2]!,
          orderLineData[b + 3]!,
          orderLineData[b + 4]!,
          orderLineData[b + 5]!,
          [r, g, bl, a],
        );
        this.pushGroundRing(orderLineData[b + 3]!, orderLineData[b + 4]!, orderLineData[b + 5]!, 0.9, 10, [
          r,
          g,
          bl,
          a * 0.8,
        ]);
      }
    }

    // Live right-click drag-facing arrow preview.
    if (dragOverlay?.facingStart && dragOverlay.facingEnd) {
      const s = dragOverlay.facingStart;
      const e = dragOverlay.facingEnd;
      const col: [number, number, number, number] = dragOverlay.facingAttack
        ? [1.0, 0.42, 0.22, 0.95]
        : [0.32, 0.94, 0.68, 0.95];
      this.pushGroundRing(s[0], s[1] + 0.25, s[2], 1.6, 16, col);
      this.pushLine(s[0], s[1] + 0.35, s[2], e[0], e[1] + 0.35, e[2], col);
      // Arrowhead wings
      const dx = e[0] - s[0];
      const dz = e[2] - s[2];
      const len = Math.hypot(dx, dz);
      if (len > 1.2) {
        const nx = dx / len;
        const nz = dz / len;
        const wing = Math.min(2.6, len * 0.35);
        const lx = e[0] - (nx * 0.8 + nz * 0.55) * wing;
        const lz = e[2] - (nz * 0.8 - nx * 0.55) * wing;
        const rx = e[0] - (nx * 0.8 - nz * 0.55) * wing;
        const rz = e[2] - (nz * 0.8 + nx * 0.55) * wing;
        this.pushLine(e[0], e[1] + 0.35, e[2], lx, e[1] + 0.35, lz, col);
        this.pushLine(e[0], e[1] + 0.35, e[2], rx, e[1] + 0.35, rz, col);
      }
    }

    // Live orbital / support targeting reticle.
    if (dragOverlay?.targetReticle) {
      const p = dragOverlay.targetReticle;
      const rad = dragOverlay.targetRadius ?? 8.0;
      const c = dragOverlay.targetColor ?? [1.0, 0.66, 0.24];
      const col: [number, number, number, number] = [c[0], c[1], c[2], 0.95];
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad, 32, col);
      this.pushGroundRing(p[0], p[1] + 0.35, p[2], rad * 0.32, 16, col);
      this.pushLine(p[0] - rad * 1.2, p[1] + 0.35, p[2], p[0] + rad * 1.2, p[1] + 0.35, p[2], col);
      this.pushLine(p[0], p[1] + 0.35, p[2] - rad * 1.2, p[0], p[1] + 0.35, p[2] + rad * 1.2, col);
      // Sky beacon column preview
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
      this.vfxCap = Math.max(count * 2, 256);
      this.vfxInstanceBuffer.destroy();
      this.vfxInstanceBuffer = this.device.createBuffer({
        label: 'VFX Instance Buffer',
        size: this.vfxCap * VFX_STRIDE_FLOATS * 4,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(
      this.vfxInstanceBuffer,
      0,
      data.buffer,
      data.byteOffset,
      count * VFX_STRIDE_FLOATS * 4,
    );
  }

  private pushLine(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    col: [number, number, number, number],
  ): void {
    this.overlayScratch.push(ax, ay, az, col[0], col[1], col[2], col[3]);
    this.overlayScratch.push(bx, by, bz, col[0], col[1], col[2], col[3]);
  }

  private pushGroundRing(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    segments: number,
    col: [number, number, number, number],
  ): void {
    const step = (Math.PI * 2) / segments;
    for (let i = 0; i < segments; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      this.pushLine(
        cx + Math.cos(a0) * radius,
        cy,
        cz + Math.sin(a0) * radius,
        cx + Math.cos(a1) * radius,
        cy,
        cz + Math.sin(a1) * radius,
        col,
      );
    }
  }

  public render(viewProj: Float32Array, cameraEye: Float32Array, timeSec: number): void {
    if (!this.depthTexture) return;

    this.uniformData.set(viewProj, 0);
    this.uniformData[16] = cameraEye[0] ?? 0;
    this.uniformData[17] = cameraEye[1] ?? 0;
    this.uniformData[18] = cameraEye[2] ?? 0;
    this.uniformData[19] = 1.0;

    this.uniformData[20] = 0.56;
    this.uniformData[21] = 0.72;
    this.uniformData[22] = 0.41;
    this.uniformData[23] = 0.0;

    this.uniformData[24] = this.gridMode;
    this.uniformData[25] = this.cellSize;
    this.uniformData[26] = this.minHeight;
    this.uniformData[27] = this.maxHeight;

    this.uniformData[28] = this.losOverlayEnabled ? 1.0 : 0.0;
    this.uniformData[29] = timeSec;
    this.uniformData[30] = this.fogStart;
    this.uniformData[31] = this.fogEnd;

    this.uniformData[32] = this.originX;
    this.uniformData[33] = this.originZ;
    this.uniformData[34] = this.fieldWidthWorld;
    this.uniformData[35] = this.fieldDepthWorld;

    this.device.queue.writeBuffer(
      this.uniformBuffer,
      0,
      this.uniformData.buffer,
      this.uniformData.byteOffset,
      this.uniformData.byteLength,
    );

    const encoder = this.device.createCommandEncoder({ label: 'Bloodfront Frame Encoder' });
    const colorView = this.context.getCurrentTexture().createView();

    const pass = encoder.beginRenderPass({
      label: 'Tactical 3D Pass',
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0.043, g: 0.067, b: 0.094, a: 1.0 },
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

    // 1. Chunked terrain
    if (this.terrainChunks.length > 0) {
      pass.setPipeline(this.terrainPipeline);
      pass.setBindGroup(0, this.frameBindGroup);
      pass.setBindGroup(1, this.losBindGroup);
      for (const chunk of this.terrainChunks) {
        pass.setVertexBuffer(0, chunk.vertexBuffer);
        pass.setIndexBuffer(chunk.indexBuffer, 'uint32');
        pass.drawIndexed(chunk.indexCount);
      }
    }

    // 2. Rigid obstacles
    if (this.obstacleCount > 0) {
      pass.setPipeline(this.obstaclePipeline);
      pass.setBindGroup(0, this.frameBindGroup);
      pass.setVertexBuffer(0, this.cubeVertexBuffer);
      pass.setVertexBuffer(1, this.obstacleInstanceBuffer);
      pass.setIndexBuffer(this.cubeIndexBuffer, 'uint16');
      pass.drawIndexed(this.cubeIndexCount, this.obstacleCount);
    }

    // 3. Instanced units (bucketed by procedural kitbash or custom glTF/GLB mesh)
    if (this.unitBuckets.length > 0) {
      pass.setPipeline(this.unitPipeline);
      pass.setBindGroup(0, this.frameBindGroup);
      pass.setVertexBuffer(1, this.unitInstanceBuffer);
      for (const bucket of this.unitBuckets) {
        const mesh = this.meshes.get(bucket.meshCode) ?? this.meshes.get(0);
        if (!mesh) continue;
        pass.setVertexBuffer(0, mesh.vertexBuffer);
        pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
        pass.drawIndexed(mesh.indexCount, bucket.instanceCount, 0, 0, bucket.firstInstance);
      }
    }

    // 4. Tactical overlays (selection rings, order lines, drag-facing arrow, targeting reticle)
    if (this.overlayVertCount > 0) {
      pass.setPipeline(this.overlayPipeline);
      pass.setBindGroup(0, this.frameBindGroup);
      pass.setVertexBuffer(0, this.overlayVertexBuffer);
      pass.draw(this.overlayVertCount);
    }

    // 5. Volumetric VFX (tracers, muzzle flashes, explosions, shock rings, shield ripples, sky beams)
    if (this.vfxCount > 0) {
      pass.setPipeline(this.vfxPipeline);
      pass.setBindGroup(0, this.frameBindGroup);
      pass.setVertexBuffer(0, this.vfxQuadBuffer);
      pass.setVertexBuffer(1, this.vfxInstanceBuffer);
      pass.draw(6, this.vfxCount);
    }

    pass.end();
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
    }
    this.cubeVertexBuffer.destroy();
    this.cubeIndexBuffer.destroy();
    this.vfxQuadBuffer.destroy();
    this.unitInstanceBuffer.destroy();
    this.obstacleInstanceBuffer.destroy();
    this.vfxInstanceBuffer.destroy();
    this.overlayVertexBuffer.destroy();
    this.losTexture.destroy();
    this.uniformBuffer.destroy();
    this.depthTexture?.destroy();
    this.device.destroy();
  }
}
