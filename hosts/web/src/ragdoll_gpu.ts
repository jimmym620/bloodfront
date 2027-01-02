// Draws the ragdolls of `ragdoll.ts`: each has 64 joint matrices of its own in one shared buffer, and is
// skinned with its unit's skinned mesh and materials (`ragdoll_vs` in `tactical.wgsl`). Also works out
// how a unit was drawn when it died, which its ragdoll starts from.

import { resolveTurretMode, selectUnitAnimation, ANIM_PHASES } from './clips';
import type { Gait, StrideOdometer } from './gait';
import {
  MAX_SKIN_JOINTS,
  computeGpuJointMatrices,
  computeNodeWorldMatrices,
  sampleAnimationClip,
  type PbrMeshAsset,
  type SkinningScratch,
} from './gltf_pbr';
import { buildRagdollRig, type DeathPose, type FallenUnit, type RagdollManager, type RagdollRig } from './ragdoll';

/** Floats of one instance: slot, health, and how to tell a vertex's height; primary colour; accent colour. */
const INSTANCE_FLOATS = 12;

interface Mesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  isSkinned?: boolean;
  submeshes?: { firstIndex: number; indexCount: number; bindGroup: GPUBindGroup }[];
}

/** What of a registered unit mesh a ragdoll needs. */
export interface RagdollMeshEntry {
  lods: readonly Mesh[];
  bindGroup: GPUBindGroup;
  pbrAsset?: PbrMeshAsset;
  clipSlots: readonly number[];
  overrideClip: number | null;
  animSpeed: number;
  skinScratch?: SkinningScratch;
  gait?: Gait | null;
}

export interface RagdollLayouts {
  frame: GPUBindGroupLayout;
  shadowFrame: GPUBindGroupLayout;
  unitMaterial: GPUBindGroupLayout;
  empty: GPUBindGroupLayout;
}

interface Batch {
  meshId: number;
  first: number;
  count: number;
}

export class RagdollLayer {
  private readonly jointLayout: GPUBindGroupLayout;
  private joints: GPUBuffer | null = null;
  private jointGroup: GPUBindGroup | null = null;
  private instances: GPUBuffer | null = null;
  private batches: Batch[] = [];
  /** The palette the joint buffer was filled from, to fill a new one completely. */
  private source: Float32Array | null = null;
  /** Scene pipelines by samples per pixel; null while one is compiled. */
  private readonly scene = new Map<number, GPURenderPipeline | null>();
  private shadow: GPURenderPipeline | null = null;
  private readonly rigs = new WeakMap<PbrMeshAsset, RagdollRig | null>();

  constructor(
    private readonly device: GPUDevice,
    private readonly module: GPUShaderModule,
    private readonly format: GPUTextureFormat,
    private readonly layouts: RagdollLayouts,
    private readonly vertexLayout: GPUVertexBufferLayout,
    private readonly emptyBindGroup: GPUBindGroup,
  ) {
    this.jointLayout = device.createBindGroupLayout({
      label: 'Ragdoll Joint Matrices BGL',
      entries: [{ binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }],
    });
    void this.device
      .createRenderPipelineAsync({
        label: 'Shadow Ragdoll Pipeline',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layouts.shadowFrame, layouts.empty, this.jointLayout] }),
        vertex: { module, entryPoint: 'shadow_ragdoll_vs', buffers: [vertexLayout, instanceLayout()] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
      })
      .then((pipeline) => {
        this.shadow = pipeline;
      });
    this.compile(1);
  }

  private compile(samples: number): void {
    this.scene.set(samples, null);
    void this.device
      .createRenderPipelineAsync({
        label: 'Ragdoll Pipeline',
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layouts.frame, this.layouts.unitMaterial, this.jointLayout] }),
        vertex: { module: this.module, entryPoint: 'ragdoll_vs', buffers: [this.vertexLayout, instanceLayout()] },
        fragment: { module: this.module, entryPoint: 'unit_fs', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: samples },
      })
      .then((pipeline) => this.scene.set(samples, pipeline));
  }

  /**
   * How `unit` is drawn: the clip it plays at battle animation time `seconds`, or the place of `strides`
   * in its walk. Null for a mesh that cannot be a ragdoll.
   */
  public pose(entry: RagdollMeshEntry, unit: FallenUnit, seconds: number, strides: StrideOdometer): DeathPose | null {
    const { pbrAsset: asset, skinScratch: scratch } = entry;
    if (!asset || !scratch || !entry.lods[0]!.isSkinned) return null;
    let rig = this.rigs.get(asset);
    if (rig === undefined) this.rigs.set(asset, rig = buildRagdollRig(asset));
    if (!rig) return null;

    const { clipSlot, phase } = selectUnitAnimation(unit.flags, unit.hpFrac, unit.recoil, resolveTurretMode(asset));
    let clip = asset.animations[entry.overrideClip ?? entry.clipSlots[clipSlot]!];
    let time = seconds * entry.animSpeed + (clip ? (phase / ANIM_PHASES) * clip.duration : 0);
    const stride = strides.at(unit.tag);
    if (clipSlot === 1 && entry.gait && entry.overrideClip === null && stride) {
      const run = stride.run > 0.5;
      clip = asset.animations[run ? entry.gait.runClip ?? entry.gait.walkClip : entry.gait.walkClip];
      time = (stride.cycle + (run ? entry.gait.runShift : 0)) % 1 * (clip?.duration ?? 0);
    }
    // Without a clip it stands in its bind pose
    const pose = clip ? sampleAnimationClip(clip, time, scratch.trsPose) : new Map();
    const nodeWorlds = computeNodeWorldMatrices(asset, pose, new Float32Array(Math.max(asset.nodeCount, 1) * 16));
    const joints = new Float32Array(MAX_SKIN_JOINTS * 16);
    computeGpuJointMatrices(asset, nodeWorlds, joints);
    return { rig, nodeWorlds, joints };
  }

  /** Takes this frame's ragdolls, and uploads the joint matrices that changed. */
  public upload(ragdolls: RagdollManager, meshes: ReadonlyMap<number, RagdollMeshEntry>): void {
    this.batches = [];
    const list = ragdolls.instances;
    const { palette } = ragdolls;
    if (list.length === 0) return;

    if (!this.joints || this.joints.size < palette.byteLength) {
      this.joints?.destroy();
      this.joints = this.device.createBuffer({
        label: 'Ragdoll Joint Matrices',
        size: palette.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.jointGroup = this.device.createBindGroup({
        label: 'Ragdoll Joint Matrices BG',
        layout: this.jointLayout,
        entries: [{ binding: 1, resource: { buffer: this.joints } }],
      });
      this.source = null;
    }
    const slotFloats = MAX_SKIN_JOINTS * 16;
    if (this.source !== palette) {
      this.source = palette;
      for (const { slot } of list) ragdolls.dirty.add(slot);
    }
    for (const slot of ragdolls.dirty) {
      this.device.queue.writeBuffer(this.joints, slot * slotFloats * 4, palette.buffer as ArrayBuffer, slot * slotFloats * 4, slotFloats * 4);
    }
    ragdolls.dirty.clear();

    const sorted = [...list].sort((a, b) => a.meshId - b.meshId);
    const data = new Float32Array(sorted.length * INSTANCE_FLOATS);
    sorted.forEach((doll, i) => {
      const entry = meshes.get(doll.meshId) ?? meshes.get(0);
      const rig = entry?.pbrAsset ? this.rigs.get(entry.pbrAsset) : null;
      data.set(
        [doll.slot, doll.hpFrac, rig?.offset[1] ?? 0, 1 / (rig?.span ?? 1), ...doll.primary, 0, ...doll.accent, 0],
        i * INSTANCE_FLOATS,
      );
      const last = this.batches[this.batches.length - 1];
      if (last?.meshId === doll.meshId) last.count++;
      else this.batches.push({ meshId: doll.meshId, first: i, count: 1 });
    });
    if (!this.instances || this.instances.size < data.byteLength) {
      this.instances?.destroy();
      this.instances = this.device.createBuffer({
        label: 'Ragdoll Instances',
        size: data.byteLength * 2,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    this.device.queue.writeBuffer(this.instances, 0, data.buffer, 0, data.byteLength);
  }

  /** Whether any are on screen to draw. */
  public get active(): boolean {
    return this.batches.length > 0;
  }

  /** Draws them into the scene pass of `samples` per pixel, or a shadow pass with `samples` 0. Returns the draw calls. */
  public draw(
    pass: GPURenderPassEncoder,
    samples: number,
    meshes: ReadonlyMap<number, RagdollMeshEntry>,
    frameBindGroup: GPUBindGroup,
  ): number {
    if (this.batches.length === 0 || !this.instances) return 0;
    if (samples > 0 && !this.scene.has(samples)) this.compile(samples);
    const pipeline = samples > 0 ? this.scene.get(samples) : this.shadow;
    if (!pipeline) return 0;
    pass.setPipeline(pipeline);
    if (samples > 0) pass.setBindGroup(0, frameBindGroup);
    else pass.setBindGroup(1, this.emptyBindGroup);
    pass.setBindGroup(2, this.jointGroup!);
    let calls = 0;
    for (const batch of this.batches) {
      const entry = meshes.get(batch.meshId) ?? meshes.get(0);
      const mesh = entry?.lods[0];
      if (!entry || !mesh?.isSkinned) continue;
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, this.instances, batch.first * INSTANCE_FLOATS * 4);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      const parts = samples > 0 && mesh.submeshes?.length
        ? mesh.submeshes
        : [{ firstIndex: 0, indexCount: mesh.indexCount, bindGroup: entry.bindGroup }];
      for (const part of parts) {
        if (samples > 0) pass.setBindGroup(1, part.bindGroup);
        pass.drawIndexed(part.indexCount, batch.count, part.firstIndex);
        calls++;
      }
    }
    return calls;
  }

  public destroy(): void {
    this.joints?.destroy();
    this.instances?.destroy();
    this.joints = this.instances = null;
    this.batches = [];
  }
}

function instanceLayout(): GPUVertexBufferLayout {
  return {
    arrayStride: INSTANCE_FLOATS * 4,
    stepMode: 'instance',
    attributes: [
      { shaderLocation: 4, offset: 0, format: 'float32x4' },
      { shaderLocation: 5, offset: 16, format: 'float32x4' },
      { shaderLocation: 6, offset: 32, format: 'float32x4' },
    ],
  };
}
