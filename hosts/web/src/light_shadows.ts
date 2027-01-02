// Shadows of point lights and spotlights: which lights cast this frame, what stands in their reach and
// when their picture of it is drawn again. The shader side is the "Lamp shadows" block of `tactical.wgsl`.
//
// Every casting light has one layer of a depth array and one view: a spotlight its cone, a point light a
// wide view straight down. A view from above gives the ground an even texel size and holds every caster of
// anything it can see, and needs one pass where a cube needs six. The price: nothing is shadowed higher
// than about `MAX_HALF_ANGLE` from straight down, and a light that hangs low casts as if it hung higher.
//
// Casters are picked per light on the CPU and drawn with the sun's own depth pipelines. The CPU has to know
// who stands in a light's reach anyway, to tell whether its layer can be kept.

import type { LightSet, LightSpec } from './lights';
import { LIGHT_FLOATS, MAX_LIGHTS } from './lights';
import type { UnitMeshGeometry } from './meshes';
import { UNIT_VERTEX_FLOATS } from './meshes';
import type { GraphicsQualityProfile } from './quality';

/** Most lights that can cast at once, whatever a preset asks for. `LampShadows` in `tactical.wgsl`. */
export const MAX_LAMP_SHADOWS = 8;
/** Bytes of `LampShadows`: a byte per light that names its layer, then five `vec4` per layer. */
const SLOT_WORDS = MAX_LIGHTS / 4;
const TILE_FLOATS = 20;
const UNIFORM_BYTES = SLOT_WORDS * 4 + MAX_LAMP_SHADOWS * TILE_FLOATS * 4;
/** Seconds for a shadow to come or go as its light enters or leaves the budget. */
const FADE_SECONDS = 0.4;
/** How often a layer is looked at for what has moved in its light's reach, and how many are in one frame, the longest left first. */
const LOOK_SECONDS = 1 / 30;
const LOOKS_PER_FRAME = 2;
/** How much brighter another light has to be to take a layer from the one that holds it. */
const HOLD = 1.3;
/** Widest view of a light: a point light's ground beyond about 3.7 times its height has no shadows. */
const MAX_HALF_ANGLE = (75 * Math.PI) / 180;
const MIN_HALF_ANGLE = (30 * Math.PI) / 180;
/** A point light lower than this share of its radius casts as if it hung that high. */
const MIN_HEIGHT_SHARE = 0.3;
/** Nearest caster, so that the lamp's own housing does not swallow its light. */
const NEAR_METRES = 0.8;

export interface ShadowCandidate {
  /** The light itself, or for a light of an effect where it is. */
  key: LightSpec | string;
  /** Its place in the light buffer. */
  index: number;
  /** How much its shadows matter now. At 0 it only fades out. */
  score: number;
  /** Starts at full strength: a light that has only just appeared has nothing to fade from. */
  instant?: boolean;
}

export interface ShadowSlot {
  key: LightSpec | string | null;
  /** Place of its light in the light buffer. */
  index: number;
  /** 0 to 1: how much of its shadows shows. */
  strength: number;
}

/** Which light has which layer, and the fading between them. */
export class ShadowSlots {
  public readonly slots: ShadowSlot[] = [];

  /**
   * Gives the layers to the `budget` candidates with the highest scores. A light that loses its layer
   * fades out before another gets it; one that is no longer among the candidates is gone, and frees it.
   */
  public update(candidates: readonly ShadowCandidate[], budget: number, seconds: number, instant = false): void {
    while (this.slots.length < budget) this.slots.push({ key: null, index: -1, strength: 0 });
    this.slots.length = budget;
    const byKey = new Map(candidates.map((c) => [c.key, c]));
    const held = new Set(this.slots.map((s) => s.key));
    const rank = (c: ShadowCandidate): number => c.score * (held.has(c.key) ? HOLD : 1);
    const wanted = new Set(candidates.filter((c) => c.score > 0).sort((a, b) => rank(b) - rank(a)).slice(0, budget).map((c) => c.key));
    const step = seconds / FADE_SECONDS;
    for (const slot of this.slots) {
      if (slot.key === null) continue;
      const candidate = byKey.get(slot.key);
      if (candidate) {
        slot.index = candidate.index;
        slot.strength = Math.min(1, Math.max(0, slot.strength + (wanted.has(slot.key) ? step : -step)));
      }
      if (!candidate || (slot.strength === 0 && !wanted.has(slot.key))) this.free(slot);
    }
    const holding = new Set(this.slots.map((s) => s.key));
    for (const key of wanted) {
      if (holding.has(key)) continue;
      const slot = this.slots.find((s) => s.key === null);
      if (!slot) break;
      const candidate = byKey.get(key)!;
      slot.key = key;
      slot.index = candidate.index;
      slot.strength = instant || candidate.instant ? 1 : Math.min(1, step);
    }
  }

  public get active(): boolean {
    return this.slots.some((s) => s.key !== null);
  }

  private free(slot: ShadowSlot): void {
    slot.key = null;
    slot.index = -1;
    slot.strength = 0;
  }
}

export interface DrawRange {
  firstIndex: number;
  indexCount: number;
}

/** Instances of one mesh that can cast a shadow, as the sun's pass draws them. */
export interface CasterGroup {
  pipeline: GPURenderPipeline;
  vertices: GPUBuffer;
  indices: GPUBuffer;
  instances: GPUBuffer;
  /** The instances on the CPU, `stride` floats each, which begin with their position. */
  data: Float32Array;
  stride: number;
  first: number;
  count: number;
  /** Where an instance has its three sizes. */
  sizeAt: number;
  /** How far the mesh reaches from its origin at size 1. */
  reach: number;
  draws: readonly DrawRange[];
}

/** One unit mesh with the level of detail that casts. */
export interface UnitCasterMesh {
  pipeline: GPURenderPipeline;
  vertices: GPUBuffer;
  indices: GPUBuffer;
  indexCount: number;
  skin: GPUBindGroup | null;
}

/** What the renderer has to offer as casters in a frame. */
export interface LampScene {
  terrain: { pipeline: GPURenderPipeline; chunks: readonly TerrainCaster[] };
  groups: readonly CasterGroup[];
  units: {
    count: number;
    /** Packed units as `UnitPacker` writes them. */
    f32: Float32Array;
    u32: Uint32Array;
    mesh(code: number): UnitCasterMesh | undefined;
    bindGroup: GPUBindGroup;
    empty: GPUBindGroup;
  };
  /** Draws the fallen that move; null when there are none. */
  ragdolls: ((pass: GPURenderPassEncoder) => number) | null;
}

export interface TerrainCaster {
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

export interface LampFrame {
  lights: LightSet;
  /** The lights of battle effects as `packLight` wrote them, and which of them are explosions. */
  effects: Float32Array;
  explosions: readonly number[];
  /** Lights the game has in the buffer, and all in it: effects follow the game's. */
  ownCount: number;
  lightCount: number;
  eye: ArrayLike<number>;
  /** Planes of the camera's view, normals inward, four floats each. */
  view: Float32Array;
  seconds: number;
  /** The frame's uniforms; a light's pass reads a copy with its own view in `lightViewProj`. */
  uniforms: Float32Array;
  groundHeight(x: number, z: number): number;
}

const reaches = new WeakMap<UnitMeshGeometry, number>();

/** How far a static mesh reaches from its origin, which is what an instance of size 1 takes up. */
export function meshReach(geometry: UnitMeshGeometry): number {
  let reach = reaches.get(geometry);
  if (reach === undefined) {
    const { vertices } = geometry;
    reach = 0;
    for (let o = 0; o < vertices.length; o += UNIT_VERTEX_FLOATS) {
      reach = Math.max(reach, Math.hypot(vertices[o]!, vertices[o + 1]!, vertices[o + 2]!));
    }
    reaches.set(geometry, reach);
  }
  return reach;
}

interface View {
  origin: [number, number, number];
  forward: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  tanHalf: number;
  near: number;
  far: number;
}

/** Where a light looks from and how wide: straight down for a point light, along its cone otherwise. */
export function lightView({ position, radius, cone }: LightSpec, ground: number): View {
  const origin: View['origin'] = [position[0], position[1], position[2]];
  let forward: View['forward'] = [0, -1, 0];
  let half: number;
  if (cone) {
    const length = Math.hypot(...cone.direction) || 1;
    forward = [cone.direction[0] / length, cone.direction[1] / length, cone.direction[2] / length];
    half = Math.min(Math.max(cone.angle, 0.05), MAX_HALF_ANGLE);
  } else {
    const height = Math.max(position[1] - ground, radius * MIN_HEIGHT_SHARE);
    origin[1] = Math.max(position[1], ground + height);
    // Wide enough for the circle of ground the light reaches
    half = Math.atan(Math.sqrt(Math.max(radius * radius - height * height, 0)) / height);
    half = Math.min(Math.max(half, MIN_HALF_ANGLE), MAX_HALF_ANGLE);
  }
  // forward x (0, 1, 0), or the x axis when the light points straight up or down
  let right: View['right'] = [-forward[2], 0, forward[0]];
  const flat = Math.hypot(right[0], right[2]);
  right = flat > 1e-3 ? [right[0] / flat, 0, right[2] / flat] : [1, 0, 0];
  const up: View['up'] = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0],
  ];
  return { origin, forward, right, up, tanHalf: Math.tan(half), near: Math.min(NEAR_METRES, radius * 0.1), far: radius * 2 };
}

/** The view as a column-major matrix with depth 0 to 1. */
function viewMatrix(out: Float32Array, at: number, { origin, forward, right, up, tanHalf, near, far }: View): void {
  const a = far / (far - near);
  const dot = (v: readonly number[]): number => v[0]! * origin[0] + v[1]! * origin[1] + v[2]! * origin[2];
  for (let k = 0; k < 3; k++) {
    out[at + k * 4] = right[k]! / tanHalf;
    out[at + k * 4 + 1] = up[k]! / tanHalf;
    out[at + k * 4 + 2] = forward[k]! * a;
    out[at + k * 4 + 3] = forward[k]!;
  }
  out[at + 12] = -dot(right) / tanHalf;
  out[at + 13] = -dot(up) / tanHalf;
  out[at + 14] = -dot(forward) * a - near * a;
  out[at + 15] = -dot(forward);
}

const inView = (planes: Float32Array, x: number, y: number, z: number, radius: number): boolean => {
  for (let o = 0; o < planes.length; o += 4) {
    if (planes[o]! * x + planes[o + 1]! * y + planes[o + 2]! * z + planes[o + 3]! < -radius) return false;
  }
  return true;
};

/** What stands in one light's reach. */
interface Casters {
  chunks: TerrainCaster[];
  /** Runs of instances, `[first, count]` pairs, by group. */
  runs: { group: CasterGroup; runs: number[] }[];
  /** Unit indices by mesh code. */
  units: Map<number, number[]>;
  /** Tells apart what would draw differently, apart from units. */
  signature: number;
}

interface Layer {
  buffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  view: View | null;
  /** What the layer was last drawn from; empty before it is drawn. */
  drawn: string;
  /** When it was last looked at, and how the light shone then. */
  lookedAt: number;
  pose: string;
}

const signatureBits = new DataView(new ArrayBuffer(4));
const mix = (hash: number, value: number): number => {
  signatureBits.setFloat32(0, value);
  return Math.imul(hash ^ signatureBits.getUint32(0), 16777619) >>> 0;
};

export class LightShadows {
  private readonly slotState = new ShadowSlots();
  private readonly uniform: GPUBuffer;
  private readonly uniformData = new ArrayBuffer(UNIFORM_BYTES);
  private readonly slotWords = new Uint32Array(this.uniformData, 0, SLOT_WORDS);
  private readonly tileData = new Float32Array(this.uniformData, SLOT_WORDS * 4);
  private readonly layout: GPUBindGroupLayout;
  private readonly layers: Layer[] = [];
  private atlas: GPUTexture;
  private tileSize = 1;
  private layerCount = 1;
  private unitIndices: GPUBuffer | null = null;
  private unitCapacity = 0;
  private lastSeconds: number | null = null;
  private written = false;
  /** Layers drawn in the last frame. */
  public tilesDrawn = 0;

  constructor(private readonly device: GPUDevice, private readonly uniformFloats: number) {
    this.uniform = device.createBuffer({ label: 'Lamp Shadows', size: UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // The same as the sun's depth passes have, so its pipelines take these bind groups
    this.layout = device.createBindGroupLayout({
      label: 'Lamp Shadow Frame BGL',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    this.atlas = this.createAtlas(1, 1);
  }

  /** Bindings 9 and 10 of the frame's bind group. */
  public bindings(): GPUBindGroupEntry[] {
    return [
      { binding: 9, resource: { buffer: this.uniform } },
      { binding: 10, resource: this.atlas.createView({ dimension: '2d-array' }) },
    ];
  }

  /** What was drawn no longer stands: terrain, buildings or props have changed. */
  public invalidate(): void {
    for (const layer of this.layers) layer.drawn = '';
  }

  /**
   * Chooses the casting lights and draws the layers that need it. Returns the draw calls made, and
   * calls `rebind` when the atlas was replaced, before which the frame's bind group must not be used.
   */
  public encode(
    encoder: GPUCommandEncoder,
    profile: Readonly<GraphicsQualityProfile>,
    frame: LampFrame,
    scene: () => LampScene,
    rebind: () => void,
  ): number {
    this.tilesDrawn = 0;
    const elapsed = this.lastSeconds === null ? 0 : Math.min(Math.max(frame.seconds - this.lastSeconds, 0), 0.1);
    const first = this.lastSeconds === null;
    this.lastSeconds = frame.seconds;
    const budget = Math.min(profile.lightShadows, MAX_LAMP_SHADOWS);
    const candidates = budget > 0 ? this.candidates(frame, profile.explosionShadows) : [];
    this.slotState.update(candidates, budget, elapsed, first);
    if (!this.slotState.active) {
      // Tells the shader once that no light has a layer any more
      if (this.written) {
        this.slotWords.fill(0);
        this.device.queue.writeBuffer(this.uniform, 0, this.uniformData);
        this.written = false;
        this.invalidate();
      }
      if (budget === 0 && this.tileSize > 1) {
        this.replaceAtlas(1, 1);
        rebind();
      }
      return 0;
    }

    const tileSize = Math.max(1, profile.shadowTileSize >> 1);
    if (tileSize !== this.tileSize || budget !== this.layerCount) {
      this.replaceAtlas(tileSize, budget);
      rebind();
    }

    this.slotWords.fill(0);
    const looks: { i: number; layer: Layer; spec: LightSpec; view: View; pose: string }[] = [];
    for (const [i, slot] of this.slotState.slots.entries()) {
      const spec = this.specOf(slot, frame);
      const layer = this.layer(i);
      if (!spec) {
        layer.drawn = '';
        continue;
      }
      this.slotWords[slot.index >> 2]! |= (i + 1) << ((slot.index & 3) * 8);
      const view = lightView(spec, frame.groundHeight(spec.position[0], spec.position[2]));
      looks.push({ i, layer, spec, view, pose: `${view.origin},${view.forward},${view.tanHalf},${view.far}` });
    }

    // A new or moved light is drawn at once. The others take turns, which costs the same on a fast screen.
    const isNew = ({ layer, pose }: (typeof looks)[number]): boolean => layer.drawn === '' || layer.pose !== pose;
    const turn = looks
      .filter((l) => !isNew(l) && frame.seconds - l.layer.lookedAt > LOOK_SECONDS - 0.002)
      .sort((a, b) => a.layer.lookedAt - b.layer.lookedAt)
      .slice(0, LOOKS_PER_FRAME);
    const now = [...looks.filter(isNew), ...turn];
    let calls = 0;
    if (now.length > 0) {
      const casting = scene();
      this.ensureUnitIndices(casting.units.count);
      for (const { i, layer, spec, view, pose } of now) {
        const casters = this.gather(casting, spec);
        const dynamic = casters.units.size > 0 || casting.ragdolls !== null;
        // `dynamic` too: a layer is drawn once more when the last mover has left, or its shadow would stay
        const state = `${pose},${casters.signature},${dynamic}`;
        layer.lookedAt = frame.seconds;
        if (layer.drawn === state && !dynamic) continue;
        calls += this.draw(encoder, i, layer, view, casting, casters, frame.uniforms);
        layer.drawn = state;
        layer.pose = pose;
        layer.view = view;
        this.tilesDrawn++;
      }
    }
    for (const { i, layer } of looks) this.writeTile(i, layer.view!, this.slotState.slots[i]!.strength);
    this.device.queue.writeBuffer(this.uniform, 0, this.uniformData);
    this.written = true;
    return calls;
  }

  public destroy(): void {
    this.uniform.destroy();
    this.atlas.destroy();
    this.unitIndices?.destroy();
    for (const layer of this.layers) layer.buffer.destroy();
  }

  private replaceAtlas(size: number, layers: number): void {
    this.atlas.destroy();
    this.atlas = this.createAtlas(size, layers);
    this.invalidate();
  }

  private createAtlas(size: number, layers: number): GPUTexture {
    this.tileSize = size;
    this.layerCount = layers;
    return this.device.createTexture({
      label: `Lamp Shadow Atlas (${size}x${size}x${layers})`,
      size: { width: size, height: size, depthOrArrayLayers: layers },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  private candidates({ lights, effects, explosions, ownCount, lightCount, eye, view }: LampFrame, explosionsToo: boolean): ShadowCandidate[] {
    const held = new Set(this.slotState.slots.map((s) => s.key));
    const score = (position: ArrayLike<number>, radius: number, brightness: number): number => {
      const [x, y, z] = [position[0]!, position[1]!, position[2]!];
      const away = Math.max(Math.hypot(x - eye[0]!, y - eye[1]!, z - eye[2]!), radius);
      // Out of view a light keeps its layer only while nothing in view wants it
      return brightness * (radius / away) ** 2 * (inView(view, x, y, z, radius) ? 1 : 1e-6);
    };
    const out: ShadowCandidate[] = [];
    for (let index = 0; index < ownCount; index++) {
      const light = lights.shown[index]!;
      const casts = light.castShadow === true && light.intensity > 0;
      if (!casts && !held.has(light)) continue;
      out.push({ key: light, index, score: casts ? score(light.position, light.radius, light.intensity * Math.max(...light.color)) : 0 });
    }
    if (!explosionsToo) return out;
    for (const effect of explosions) {
      const index = ownCount + effect;
      if (index >= lightCount) continue;
      const at = effect * LIGHT_FLOATS;
      const brightness = effects[at + 7]! * Math.max(effects[at + 4]!, effects[at + 5]!, effects[at + 6]!);
      // Behind every light of the game's own, however bright
      out.push({
        key: `${effects[at]},${effects[at + 2]}`,
        index,
        score: score(effects.subarray(at, at + 3), effects[at + 3]!, brightness) * 1e-9,
        instant: true,
      });
    }
    return out;
  }

  private specOf(slot: ShadowSlot, { effects, ownCount }: LampFrame): LightSpec | null {
    if (slot.key === null) return null;
    if (typeof slot.key !== 'string') return slot.key;
    const at = (slot.index - ownCount) * LIGHT_FLOATS;
    return { position: [effects[at]!, effects[at + 1]!, effects[at + 2]!], color: [1, 1, 1], intensity: 1, radius: effects[at + 3]! };
  }

  private gather(scene: LampScene, { position, radius }: LightSpec): Casters {
    const [x, y, z] = position;
    const chunks = scene.terrain.chunks.filter((c) => {
      const dx = Math.max(c.minX - x, 0, x - c.maxX);
      const dy = Math.max(c.minY - y, 0, y - c.maxY);
      const dz = Math.max(c.minZ - z, 0, z - c.maxZ);
      return dx * dx + dy * dy + dz * dz < radius * radius;
    });
    let signature = 2166136261;
    const runs: Casters['runs'] = [];
    for (const group of scene.groups) {
      const { data, stride, first, count, sizeAt, reach } = group;
      const found: number[] = [];
      for (let i = first; i < first + count; i++) {
        const o = i * stride;
        const size = Math.max(data[o + sizeAt]!, data[o + sizeAt + 1]!, data[o + sizeAt + 2]!);
        const limit = radius + reach * size;
        const dx = data[o]! - x;
        const dy = data[o + 1]! - y;
        const dz = data[o + 2]! - z;
        if (dx * dx + dy * dy + dz * dz >= limit * limit) continue;
        if (found.length > 0 && found[found.length - 2]! + found[found.length - 1]! === i) found[found.length - 1]!++;
        else found.push(i, 1);
        for (let k = 0; k < stride; k++) signature = mix(signature, data[o + k]!);
        signature = mix(signature, group.draws[0]?.indexCount ?? 0);
      }
      if (found.length > 0) runs.push({ group, runs: found });
    }
    const units = new Map<number, number[]>();
    const { count, f32, u32 } = scene.units;
    for (let i = 0; i < count; i++) {
      const o = i * 12;
      const limit = radius + Math.max(f32[o + 4]!, f32[o + 5]!, f32[o + 6]!);
      const dx = f32[o]! - x;
      const dz = f32[o + 2]! - z;
      if (dx * dx + dz * dz >= limit * limit) continue;
      const code = u32[o + 10]! & 0xffff;
      const list = units.get(code);
      if (list) list.push(i);
      else units.set(code, [i]);
    }
    for (const chunk of chunks) signature = mix(signature, chunk.indexCount);
    return { chunks, runs, units, signature };
  }

  private draw(
    encoder: GPUCommandEncoder,
    index: number,
    layer: Layer,
    view: View,
    scene: LampScene,
    casters: Casters,
    uniforms: Float32Array,
  ): number {
    const data = uniforms.slice(0, this.uniformFloats);
    viewMatrix(data, 16, view);
    this.device.queue.writeBuffer(layer.buffer, 0, data);
    const pass = encoder.beginRenderPass({
      label: 'Lamp Shadow Pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.atlas.createView({ dimension: '2d', baseArrayLayer: index, arrayLayerCount: 1 }),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pass.setBindGroup(0, layer.bindGroup);
    let calls = 0;

    if (casters.chunks.length > 0) pass.setPipeline(scene.terrain.pipeline);
    for (const chunk of casters.chunks) {
      pass.setVertexBuffer(0, chunk.vertexBuffer);
      pass.setIndexBuffer(chunk.indexBuffer, 'uint32');
      pass.drawIndexed(chunk.indexCount);
      calls++;
    }
    for (const { group, runs } of casters.runs) {
      pass.setPipeline(group.pipeline);
      pass.setVertexBuffer(0, group.vertices);
      pass.setVertexBuffer(1, group.instances);
      pass.setIndexBuffer(group.indices, 'uint32');
      for (let r = 0; r < runs.length; r += 2) {
        for (const { firstIndex, indexCount } of group.draws) {
          pass.drawIndexed(indexCount, runs[r + 1]!, firstIndex, 0, runs[r]!);
          calls++;
        }
      }
    }

    if (casters.units.size > 0) {
      const { units } = scene;
      pass.setBindGroup(1, units.empty);
      pass.setBindGroup(3, units.bindGroup);
      let at = index * this.unitCapacity;
      for (const [code, list] of casters.units) {
        const mesh = units.mesh(code);
        if (!mesh) continue;
        this.device.queue.writeBuffer(this.unitIndices!, at * 4, new Uint32Array(list));
        pass.setPipeline(mesh.pipeline);
        pass.setBindGroup(2, mesh.skin ?? units.empty);
        pass.setVertexBuffer(0, mesh.vertices);
        pass.setVertexBuffer(1, this.unitIndices!, at * 4, list.length * 4);
        pass.setIndexBuffer(mesh.indices, 'uint32');
        pass.drawIndexed(mesh.indexCount, list.length);
        at += list.length;
        calls++;
      }
    }
    if (scene.ragdolls) calls += scene.ragdolls(pass);
    pass.end();
    return calls;
  }

  private layer(index: number): Layer {
    let layer = this.layers[index];
    if (!layer) {
      const buffer = this.device.createBuffer({
        label: `Lamp Shadow View ${index}`,
        size: this.uniformFloats * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = this.device.createBindGroup({ label: `Lamp Shadow View ${index} BG`, layout: this.layout, entries: [{ binding: 0, resource: { buffer } }] });
      layer = this.layers[index] = { buffer, bindGroup, view: null, drawn: '', lookedAt: 0, pose: '' };
    }
    return layer;
  }

  private ensureUnitIndices(units: number): void {
    if (this.unitIndices && units <= this.unitCapacity) return;
    this.unitIndices?.destroy();
    this.unitCapacity = Math.max(units * 2, 256);
    this.unitIndices = this.device.createBuffer({
      label: 'Lamp Shadow Unit Indices',
      size: this.unitCapacity * MAX_LAMP_SHADOWS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }

  private writeTile(index: number, view: View, strength: number): void {
    const { origin, forward, right, up, tanHalf, near, far } = view;
    const a = far / (far - near);
    this.tileData.set(
      [...origin, strength, ...right, tanHalf, ...up, this.tileSize, ...forward, near, a, -a * near, 0, 0],
      index * TILE_FLOATS,
    );
  }
}
