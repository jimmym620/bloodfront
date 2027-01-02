// Test support: a WebGPU stand-in that does no drawing but throws, as a real device would reject,
// when a destroyed buffer or texture is written, bound, drawn with or submitted.

export class FakeResource {
  public destroyed = false;

  constructor(public readonly label: string, public readonly size = 0) {}

  public destroy(): void {
    this.destroyed = true;
  }

  public use(how: string): void {
    if (this.destroyed) throw new Error(`destroyed resource "${this.label}" ${how}`);
  }

  public createView(): { texture: FakeResource } {
    return { texture: this };
  }
}

interface FakeBindGroup {
  resources: FakeResource[];
}

/** Records what a pass has bound and what the command buffer refers to. */
class FakePass {
  private readonly groups = new Map<number, FakeBindGroup>();
  private readonly buffers = new Map<number | string, FakeResource>();

  constructor(private readonly referenced: Set<FakeResource>) {}

  public setPipeline(): void {}

  public setViewport(): void {}

  public setScissorRect(): void {}

  public setBindGroup(slot: number, group: FakeBindGroup): void {
    this.groups.set(slot, group);
    for (const r of group.resources) this.refer(r, 'bound');
  }

  public setVertexBuffer(slot: number, buffer: FakeResource): void {
    this.buffers.set(slot, buffer);
    this.refer(buffer, 'bound as a vertex buffer');
  }

  public setIndexBuffer(buffer: FakeResource): void {
    this.buffers.set('index', buffer);
    this.refer(buffer, 'bound as an index buffer');
  }

  public draw(): void {
    this.check();
  }

  public drawIndexed(): void {
    this.check();
  }

  public drawIndexedIndirect(args: FakeResource): void {
    this.refer(args, 'read for an indirect draw');
    this.check();
  }

  public drawIndirect(args: FakeResource): void {
    this.refer(args, 'read for an indirect draw');
    this.check();
  }

  public dispatchWorkgroups(): void {
    this.check();
  }

  public dispatchWorkgroupsIndirect(args: FakeResource): void {
    this.refer(args, 'read for an indirect dispatch');
    this.check();
  }

  public end(): void {}

  private refer(resource: FakeResource, how: string): void {
    resource.use(how);
    this.referenced.add(resource);
  }

  private check(): void {
    for (const buffer of this.buffers.values()) buffer.use('drawn with');
    for (const group of this.groups.values()) for (const r of group.resources) r.use('drawn with');
  }
}

function fakeEncoder() {
  const referenced = new Set<FakeResource>();
  const attach = (view: { texture: FakeResource } | undefined): void => {
    if (!view) return;
    view.texture.use('attached to a pass');
    referenced.add(view.texture);
  };
  return {
    beginRenderPass(desc: GPURenderPassDescriptor): FakePass {
      for (const color of desc.colorAttachments) {
        attach(color?.view as unknown as { texture: FakeResource } | undefined);
      }
      attach(desc.depthStencilAttachment?.view as unknown as { texture: FakeResource } | undefined);
      return new FakePass(referenced);
    },
    beginComputePass: (): FakePass => new FakePass(referenced),
    clearBuffer: (buffer: FakeResource) => void referenced.add(buffer),
    copyBufferToBuffer: (from: FakeResource, _a: number, to: FakeResource) => void referenced.add(from).add(to),
    copyTextureToTexture: (from: { texture: FakeResource }, to: { texture: FakeResource }) => {
      from.texture.use('copied from');
      to.texture.use('copied to');
      referenced.add(from.texture).add(to.texture);
    },
    resolveQuerySet: () => {},
    finish: () => ({ referenced }),
  };
}

export class FakeGpu {
  /** Every buffer and texture made so far. */
  public readonly resources: FakeResource[] = [];
  public deviceDestroyed = false;
  private resolveLost!: (info: { reason: string; message: string }) => void;

  /** Live buffers and textures whose label contains `label`. */
  public live(label: string): FakeResource[] {
    return this.resources.filter((r) => !r.destroyed && r.label.includes(label));
  }

  public loseDevice(message: string): void {
    this.resolveLost({ reason: 'unknown', message });
  }

  private make(label: string, size = 0): FakeResource {
    const resource = new FakeResource(label, size);
    this.resources.push(resource);
    return resource;
  }

  private readonly device = {
    features: new Set<string>(),
    lost: new Promise<{ reason: string; message: string }>((resolve) => {
      this.resolveLost = resolve;
    }),
    addEventListener: () => {},
    createBuffer: (desc: GPUBufferDescriptor) => this.make(desc.label ?? 'buffer', desc.size),
    createTexture: (desc: GPUTextureDescriptor) =>
      Object.assign(this.make(desc.label ?? 'texture'), { height: (desc.size as GPUExtent3DDict).height }),
    createSampler: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: (desc: GPUBindGroupDescriptor): FakeBindGroup => {
      const resources: FakeResource[] = [];
      for (const { resource } of desc.entries) {
        const held = resource as unknown as { buffer?: FakeResource; texture?: FakeResource };
        const target = held.buffer ?? held.texture;
        if (target) resources.push(target);
      }
      return { resources };
    },
    createCommandEncoder: fakeEncoder,
    queue: {
      writeBuffer: (buffer: FakeResource, offset: number, data: ArrayBuffer | ArrayBufferView, dataOffset = 0, size?: number) => {
        buffer.use('written');
        const element = ArrayBuffer.isView(data) ? (data as Float32Array).BYTES_PER_ELEMENT : 1;
        const bytes = size === undefined ? data.byteLength - dataOffset * element : size * element;
        if (offset + bytes > buffer.size) {
          throw new Error(`write of ${bytes} bytes overruns "${buffer.label}" (${buffer.size} bytes)`);
        }
      },
      writeTexture: (to: { texture: FakeResource }) => to.texture.use('written'),
      copyExternalImageToTexture: (_from: unknown, to: { texture: FakeResource }) => to.texture.use('written'),
      submit: (commands: { referenced: Set<FakeResource> }[]) => {
        for (const command of commands) for (const r of command.referenced) r.use('submitted');
      },
      onSubmittedWorkDone: async () => {},
    },
    destroy: () => {
      this.deviceDestroyed = true;
      this.resolveLost({ reason: 'destroyed', message: '' });
    },
  };

  /**
   * Puts the globals a `WebGpuRenderer` needs in place. Returns the canvas to create it on and a
   * function that takes the globals away again.
   */
  public install(): { canvas: HTMLCanvasElement; restore: () => void } {
    const flags = () => new Proxy({}, { get: () => 1 });
    const globals: Record<string, unknown> = {
      GPUBufferUsage: flags(),
      GPUTextureUsage: flags(),
      GPUShaderStage: flags(),
      GPUMapMode: flags(),
      window: { devicePixelRatio: 1 },
      navigator: {
        gpu: {
          requestAdapter: async () => ({ features: new Set<string>(), requestDevice: async () => this.device }),
          getPreferredCanvasFormat: () => 'bgra8unorm',
        },
      },
    };
    const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    const screen = this.make('Screen');
    const canvas = {
      width: 0,
      height: 0,
      getBoundingClientRect: () => ({ width: 320, height: 200 }),
      getContext: () => ({ configure: () => {}, getCurrentTexture: () => screen }),
    } as unknown as HTMLCanvasElement;
    return {
      canvas,
      restore: () => {
        for (const [key, descriptor] of saved) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete (globalThis as Record<string, unknown>)[key];
        }
      },
    };
  }
}
