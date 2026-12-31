import shaderCode from './shaders.wgsl?raw';
import { INSTANCE_STRIDE_FLOATS } from './wasm';

export type GridMode = 0 | 1 | 2; // 0 = Contours + 10m Grid, 1 = Wireframe + Contours, 2 = Clean

export interface TerrainStats {
  centerX: number;
  centerY: number;
  centerZ: number;
  span: number;
  minHeight: number;
  maxHeight: number;
  originX: number;
  originZ: number;
}

const UNIFORM_BUFFER_SIZE = 128; // 8 * vec4<f32>

function pushBox(
  vertices: number[],
  indices: number[],
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  partId: number,
): void {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;

  const faces: Array<{ n: [number, number, number]; corners: Array<[number, number, number]> }> = [
    // +Z (front)
    {
      n: [0, 0, 1],
      corners: [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
      ],
    },
    // -Z (back)
    {
      n: [0, 0, -1],
      corners: [
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
        [-hx, hy, -hz],
        [hx, hy, -hz],
      ],
    },
    // +X (right)
    {
      n: [1, 0, 0],
      corners: [
        [hx, -hy, hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
      ],
    },
    // -X (left)
    {
      n: [-1, 0, 0],
      corners: [
        [-hx, -hy, -hz],
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
      ],
    },
    // +Y (top)
    {
      n: [0, 1, 0],
      corners: [
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
      ],
    },
    // -Y (bottom)
    {
      n: [0, -1, 0],
      corners: [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
      ],
    },
  ];

  for (const face of faces) {
    const baseIndex = vertices.length / 7;
    for (const [px, py, pz] of face.corners) {
      vertices.push(cx + px, cy + py, cz + pz, face.n[0], face.n[1], face.n[2], partId);
    }
    indices.push(
      baseIndex,
      baseIndex + 1,
      baseIndex + 2,
      baseIndex,
      baseIndex + 2,
      baseIndex + 3,
    );
  }
}

/**
 * Builds a single faceted composite unit mesh (vertices: [px, py, pz, nx, ny, nz, partId]).
 * Base sits at y = 0, top at y = 1. Local +Z is forward.
 * - Part 0: armored hull (tank) / lead trooper (squad)
 * - Part 1: sloped upper turret (tank) / left flanker trooper (squad)
 * - Part 2: forward gun barrel + nose heading stripe (tank) / forward chevron (squad)
 * - Part 3: right flanker trooper (squad; collapsed inside hull for tanks)
 */
function buildCompositeUnitMesh(): { vertices: Float32Array; indices: Uint16Array } {
  const vertices: number[] = [];
  const indices: number[] = [];

  // Part 0: Low armored hull chassis
  pushBox(vertices, indices, 0.0, 0.26, 0.0, 0.96, 0.52, 1.06, 0.0);

  // Part 1: Upper turret
  pushBox(vertices, indices, 0.0, 0.72, -0.05, 0.64, 0.40, 0.66, 1.0);

  // Part 2: Forward gun barrel (+Z) & bright top-front directional heading bar
  pushBox(vertices, indices, 0.0, 0.74, 0.58, 0.14, 0.12, 0.76, 2.0);
  pushBox(vertices, indices, 0.0, 0.54, 0.48, 0.54, 0.08, 0.16, 2.0);

  // Part 3: Extra trooper block (morphed into right-rear squad member in vertex shader)
  pushBox(vertices, indices, 0.0, 0.72, -0.05, 0.64, 0.40, 0.66, 3.0);

  return {
    vertices: new Float32Array(vertices),
    indices: new Uint16Array(indices),
  };
}

export class WebGpuRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: GPUCanvasContext;
  private readonly device: GPUDevice;

  private readonly uniformBuffer: GPUBuffer;
  private readonly uniformData = new Float32Array(UNIFORM_BUFFER_SIZE / 4);
  private readonly bindGroup: GPUBindGroup;

  private readonly terrainPipeline: GPURenderPipeline;
  private readonly unitPipeline: GPURenderPipeline;

  private terrainVertexBuffer: GPUBuffer | null = null;
  private terrainIndexBuffer: GPUBuffer | null = null;
  private terrainIndexCount = 0;

  private readonly unitVertexBuffer: GPUBuffer;
  private readonly unitIndexBuffer: GPUBuffer;
  private readonly unitIndexCount: number;

  private instanceBuffer: GPUBuffer;
  private instanceCapacityUnits = 128;
  private activeInstanceCount = 0;

  private depthTexture: GPUTexture | null = null;
  private width = 1;
  private height = 1;

  private gridMode: GridMode = 0;
  private cellSize = 2.0;
  private minHeight = 0.0;
  private maxHeight = 16.0;
  private unitYOffset = 0.0;
  private fogStart = 125.0;
  private fogEnd = 360.0;

  private constructor(
    canvas: HTMLCanvasElement,
    context: GPUCanvasContext,
    device: GPUDevice,
    uniformBuffer: GPUBuffer,
    bindGroup: GPUBindGroup,
    terrainPipeline: GPURenderPipeline,
    unitPipeline: GPURenderPipeline,
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.uniformBuffer = uniformBuffer;
    this.bindGroup = bindGroup;
    this.terrainPipeline = terrainPipeline;
    this.unitPipeline = unitPipeline;

    const unitMesh = buildCompositeUnitMesh();
    this.unitVertexBuffer = device.createBuffer({
      label: 'Unit Vertex Buffer',
      size: unitMesh.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(
      this.unitVertexBuffer,
      0,
      unitMesh.vertices.buffer,
      unitMesh.vertices.byteOffset,
      unitMesh.vertices.byteLength,
    );

    this.unitIndexBuffer = device.createBuffer({
      label: 'Unit Index Buffer',
      size: Math.ceil(unitMesh.indices.byteLength / 4) * 4,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(
      this.unitIndexBuffer,
      0,
      unitMesh.indices.buffer,
      unitMesh.indices.byteOffset,
      unitMesh.indices.byteLength,
    );
    this.unitIndexCount = unitMesh.indices.length;

    this.instanceBuffer = device.createBuffer({
      label: 'Unit Instance Buffer',
      size: this.instanceCapacityUnits * INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this.resize();
  }

  public static async create(
    canvas: HTMLCanvasElement,
    onGpuError?: (message: string) => void,
  ): Promise<WebGpuRenderer> {
    if (!('gpu' in navigator) || !navigator.gpu) {
      throw new Error(
        'WebGPU is not available in this browser (navigator.gpu is undefined). ' +
          'Use a WebGPU-enabled browser such as Chrome, Edge, Arc, or Safari Technology Preview.',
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
    context.configure({
      device,
      format,
      alphaMode: 'opaque',
    });

    const shaderModule = device.createShaderModule({
      label: 'Bloodfront Tactical Shaders',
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

    const bindGroupLayout = device.createBindGroupLayout({
      label: 'Frame BindGroupLayout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });

    const bindGroup = device.createBindGroup({
      label: 'Frame BindGroup',
      layout: bindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });

    const pipelineLayout = device.createPipelineLayout({
      label: 'Shared Tactical PipelineLayout',
      bindGroupLayouts: [bindGroupLayout],
    });

    const [terrainPipeline, unitPipeline] = await Promise.all([
      device.createRenderPipelineAsync({
        label: 'Terrain Pipeline',
        layout: pipelineLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'terrain_vs',
          buffers: [
            {
              arrayStride: 8 * Float32Array.BYTES_PER_ELEMENT, // pos(3) + normal(3) + gridUv(2)
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
                { shaderLocation: 2, offset: 24, format: 'float32x2' },
              ],
            },
          ],
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'terrain_fs',
          targets: [{ format }],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'back',
          frontFace: 'ccw',
        },
        depthStencil: {
          format: 'depth24plus',
          depthWriteEnabled: true,
          depthCompare: 'less',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'Instanced Unit Pipeline',
        layout: pipelineLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'unit_vs',
          buffers: [
            {
              arrayStride: 7 * Float32Array.BYTES_PER_ELEMENT, // pos(3) + normal(3) + partId(1)
              stepMode: 'vertex',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
                { shaderLocation: 2, offset: 24, format: 'float32' },
              ],
            },
            {
              // Direct 8-float stride from WASM memory: [x, y, z, yaw, sx, sy, sz, meta]
              arrayStride: INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 3, offset: 0, format: 'float32x3' },
                { shaderLocation: 4, offset: 12, format: 'float32' },
                { shaderLocation: 5, offset: 16, format: 'float32x3' },
                { shaderLocation: 6, offset: 28, format: 'float32' },
              ],
            },
          ],
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'unit_fs',
          targets: [{ format }],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'back',
          frontFace: 'ccw',
        },
        depthStencil: {
          format: 'depth24plus',
          depthWriteEnabled: true,
          depthCompare: 'less',
        },
      }),
    ]);

    return new WebGpuRenderer(
      canvas,
      context,
      device,
      uniformBuffer,
      bindGroup,
      terrainPipeline,
      unitPipeline,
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

  public setUnitYOffset(offset: number): void {
    this.unitYOffset = offset;
  }

  public uploadTerrain(
    heights: Float32Array,
    gridSize: number,
    cellSize: number,
    centeredOrigin: boolean,
  ): TerrainStats {
    this.cellSize = cellSize;
    const span = (gridSize - 1) * cellSize;
    const originX = centeredOrigin ? -span * 0.5 : 0;
    const originZ = centeredOrigin ? -span * 0.5 : 0;

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i] ?? 0;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
    if (!Number.isFinite(minH)) {
      minH = 0;
      maxH = 1;
    }
    this.minHeight = minH;
    this.maxHeight = maxH;
    this.fogStart = Math.max(span * 1.05, 110);
    this.fogEnd = Math.max(span * 2.85, 320);

    const vertexCount = gridSize * gridSize;
    const vertices = new Float32Array(vertexCount * 8);

    const hAt = (x: number, z: number): number => {
      const cx = Math.min(gridSize - 1, Math.max(0, x));
      const cz = Math.min(gridSize - 1, Math.max(0, z));
      return heights[cz * gridSize + cx] ?? 0;
    };

    for (let iz = 0; iz < gridSize; iz++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const idx = iz * gridSize + ix;
        const wx = originX + ix * cellSize;
        const wy = heights[idx] ?? 0;
        const wz = originZ + iz * cellSize;

        // Central-difference terrain normal
        const hL = hAt(ix - 1, iz);
        const hR = hAt(ix + 1, iz);
        const hD = hAt(ix, iz - 1);
        const hU = hAt(ix, iz + 1);

        const stepX = (ix === 0 || ix === gridSize - 1 ? 1 : 2) * cellSize;
        const stepZ = (iz === 0 || iz === gridSize - 1 ? 1 : 2) * cellSize;

        const dhdx = (hR - hL) / stepX;
        const dhdz = (hU - hD) / stepZ;

        let nx = -dhdx;
        let ny = 1.0;
        let nz = -dhdz;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;

        const base = idx * 8;
        vertices[base] = wx;
        vertices[base + 1] = wy;
        vertices[base + 2] = wz;
        vertices[base + 3] = nx;
        vertices[base + 4] = ny;
        vertices[base + 5] = nz;
        vertices[base + 6] = ix;
        vertices[base + 7] = iz;
      }
    }

    const quadCount = (gridSize - 1) * (gridSize - 1);
    const indices = new Uint32Array(quadCount * 6);
    let ptr = 0;
    for (let iz = 0; iz < gridSize - 1; iz++) {
      for (let ix = 0; ix < gridSize - 1; ix++) {
        const i00 = iz * gridSize + ix;
        const i10 = i00 + 1;
        const i01 = i00 + gridSize;
        const i11 = i01 + 1;

        // CCW winding when viewed from +Y
        indices[ptr++] = i00;
        indices[ptr++] = i01;
        indices[ptr++] = i10;

        indices[ptr++] = i10;
        indices[ptr++] = i01;
        indices[ptr++] = i11;
      }
    }

    this.terrainVertexBuffer?.destroy();
    this.terrainIndexBuffer?.destroy();

    this.terrainVertexBuffer = this.device.createBuffer({
      label: 'Terrain Vertex Buffer',
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      this.terrainVertexBuffer,
      0,
      vertices.buffer,
      vertices.byteOffset,
      vertices.byteLength,
    );

    this.terrainIndexBuffer = this.device.createBuffer({
      label: 'Terrain Index Buffer',
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(
      this.terrainIndexBuffer,
      0,
      indices.buffer,
      indices.byteOffset,
      indices.byteLength,
    );
    this.terrainIndexCount = indices.length;

    return {
      centerX: originX + span * 0.5,
      centerY: (minH + maxH) * 0.5,
      centerZ: originZ + span * 0.5,
      span,
      minHeight: minH,
      maxHeight: maxH,
      originX,
      originZ,
    };
  }

  public uploadInstances(instanceView: Float32Array, count: number): void {
    this.activeInstanceCount = count;
    if (count <= 0) return;

    if (count > this.instanceCapacityUnits) {
      this.instanceCapacityUnits = Math.max(count * 2, 128);
      this.instanceBuffer.destroy();
      this.instanceBuffer = this.device.createBuffer({
        label: 'Unit Instance Buffer',
        size: this.instanceCapacityUnits * INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }

    const byteLength = count * INSTANCE_STRIDE_FLOATS * Float32Array.BYTES_PER_ELEMENT;
    this.device.queue.writeBuffer(
      this.instanceBuffer,
      0,
      instanceView.buffer,
      instanceView.byteOffset,
      byteLength,
    );
  }

  public render(viewProj: Float32Array, cameraEye: Float32Array, timeSec: number): void {
    if (!this.depthTexture) return;

    // Pack FrameUniforms (128 bytes)
    this.uniformData.set(viewProj, 0);
    this.uniformData[16] = cameraEye[0] ?? 0;
    this.uniformData[17] = cameraEye[1] ?? 0;
    this.uniformData[18] = cameraEye[2] ?? 0;
    this.uniformData[19] = 1.0;

    // Warm angled tactical sun direction
    this.uniformData[20] = 0.56;
    this.uniformData[21] = 0.72;
    this.uniformData[22] = 0.41;
    this.uniformData[23] = 0.0;

    this.uniformData[24] = this.gridMode;
    this.uniformData[25] = this.cellSize;
    this.uniformData[26] = this.minHeight;
    this.uniformData[27] = this.maxHeight;

    this.uniformData[28] = this.unitYOffset;
    this.uniformData[29] = timeSec;
    this.uniformData[30] = this.fogStart;
    this.uniformData[31] = this.fogEnd;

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

    pass.setBindGroup(0, this.bindGroup);

    if (this.terrainVertexBuffer && this.terrainIndexBuffer && this.terrainIndexCount > 0) {
      pass.setPipeline(this.terrainPipeline);
      pass.setVertexBuffer(0, this.terrainVertexBuffer);
      pass.setIndexBuffer(this.terrainIndexBuffer, 'uint32');
      pass.drawIndexed(this.terrainIndexCount);
    }

    if (this.activeInstanceCount > 0) {
      pass.setPipeline(this.unitPipeline);
      pass.setVertexBuffer(0, this.unitVertexBuffer);
      pass.setVertexBuffer(1, this.instanceBuffer);
      pass.setIndexBuffer(this.unitIndexBuffer, 'uint16');
      pass.drawIndexed(this.unitIndexCount, this.activeInstanceCount);
    }

    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  public destroy(): void {
    this.terrainVertexBuffer?.destroy();
    this.terrainIndexBuffer?.destroy();
    this.unitVertexBuffer.destroy();
    this.unitIndexBuffer.destroy();
    this.instanceBuffer.destroy();
    this.uniformBuffer.destroy();
    this.depthTexture?.destroy();
    this.device.destroy();
  }
}
