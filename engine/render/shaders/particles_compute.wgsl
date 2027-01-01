// Bloodfront GPU particles: moves them, drops the ones the camera cannot see, and sorts the rest
// from far to near so that smoke and fire cover each other correctly.
//
// The host writes each new particle into the ring once (`queue.writeBuffer`); from then on
// `particles_cs` moves it. All of this runs in its own compute pass before the HDR scene pass, which
// reads the ring and the sorted order (`particle_vs` in tactical.wgsl). Purely visual: nothing here
// feeds back into the deterministic simulation.

struct ParticleParams {
  // Frustum planes of the camera: xyz inward normal, w distance
  planes: array<vec4<f32>, 6>,
  // xyz: camera position, w: seconds to advance
  eyeDt: vec4<f32>,
  // xy: wind over the ground (x, z) in m/s, z: time in seconds
  windTime: vec4<f32>,
  // Ring slots that may hold a live particle; everything past them is unused.
  slotCount: u32,
  // `slotCount` rounded up to a power of two: what the sort works on.
  sortCount: u32,
  pad0: u32,
  pad1: u32,
}

// 64 bytes, mirrored by `GPU_PARTICLE_FLOATS` in particles.ts and by `GpuParticle` in tactical.wgsl.
struct GpuParticle {
  pos: vec3<f32>,
  age: f32,
  vel: vec3<f32>,
  // Seconds; 0 marks a dead slot.
  life: f32,
  startSize: f32,
  endSize: f32,
  // Downward acceleration: positive falls (sparks), negative rises (smoke, embers, ions).
  gravity: f32,
  drag: f32,
  // rgba8unorm
  color: u32,
  // What `particle_fs` draws.
  kind: f32,
  // Ground height under the spawn point; only used by particles that bounce.
  floorY: f32,
  // Vertical speed kept by a bounce; 0 never collides.
  restitution: f32,
}

struct DrawArgs {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
}

@group(0) @binding(0) var<uniform> params: ParticleParams;
@group(0) @binding(1) var<storage, read_write> particles: array<GpuParticle>;
// x: sort key, ascending is far to near; y: ring slot
@group(0) @binding(2) var<storage, read_write> order: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read_write> drawArgs: DrawArgs;
// Size of the blocks a sort step works on
@group(1) @binding(0) var<uniform> blockSize: u32;

const BOUNCE_FRICTION: f32 = 0.7;
const FIRST_PUFF_KIND: f32 = 7.5;
const NOT_DRAWN: u32 = 0xffffffffu;

/// Slow swirls in the air. Each axis depends only on the other two, so the flow never bunches up.
fn swirl(p: vec3<f32>, time: f32) -> vec3<f32> {
  let a = p * 0.55;
  let b = p * 1.35;
  return vec3<f32>(
    sin(a.y + time * 0.9) + cos(a.z - time * 0.6) + 0.5 * sin(b.z + b.y * 0.7 + time * 1.7),
    sin(a.z + time * 0.7) + cos(a.x - time * 0.8) + 0.5 * sin(b.x + b.z * 0.7 - time * 1.5),
    sin(a.x + time * 0.8) + cos(a.y - time * 0.7) + 0.5 * sin(b.y + b.x * 0.7 + time * 1.6),
  );
}

fn in_view(pos: vec3<f32>, radius: f32) -> bool {
  for (var k = 0; k < 6; k++) {
    if (dot(params.planes[k].xyz, pos) + params.planes[k].w < -radius) {
      return false;
    }
  }
  return true;
}

/// Advances the particle in slot `i`; returns its sort key.
fn advance(i: u32) -> u32 {
  if (i >= min(params.slotCount, arrayLength(&particles))) {
    return NOT_DRAWN;
  }
  var p = particles[i];
  if (p.life <= 0.0) {
    return NOT_DRAWN;
  }
  let dt = params.eyeDt.w;
  p.age += dt;
  if (p.age >= p.life) {
    particles[i].life = 0.0;
    return NOT_DRAWN;
  }

  // Smoke, and embers light enough to rise, drift with the wind and the air's swirls.
  var air = vec3<f32>(0.0);
  if (p.kind > FIRST_PUFF_KIND || (p.gravity < 0.0 && p.restitution == 0.0 && p.kind > 0.5)) {
    air = vec3<f32>(params.windTime.x, 0.0, params.windTime.y) + swirl(p.pos, params.windTime.z) * 0.55;
  }
  p.vel.y -= p.gravity * dt;
  p.vel = air + (p.vel - air) * exp(-p.drag * dt);
  p.pos += p.vel * dt;

  if (p.restitution > 0.0 && p.pos.y < p.floorY && p.vel.y < 0.0) {
    p.pos.y = p.floorY;
    p.vel = vec3<f32>(p.vel.x * BOUNCE_FRICTION, -p.vel.y * p.restitution, p.vel.z * BOUNCE_FRICTION);
  }
  particles[i] = p;

  // Streaks trail behind the particle by a fraction of its speed.
  let reach = max(p.startSize, p.endSize) * 1.5 + length(p.vel) * 0.06;
  if (!in_view(p.pos, reach)) {
    return NOT_DRAWN;
  }
  // Positive floats order like their bits.
  return 0x7fffffffu - bitcast<u32>(distance(p.pos, params.eyeDt.xyz));
}

@compute @workgroup_size(64)
fn particles_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let key = advance(gid.x);
  order[gid.x] = vec2<u32>(key, gid.x);
  if (key != NOT_DRAWN) {
    atomicAdd(&drawArgs.instanceCount, 1u);
  }
}

// ----------------------------------------------------------------------------
// Bitonic merge sort of `order`. Blocks of up to LOCAL entries are sorted inside one workgroup;
// larger ones are first merged by steps across the whole buffer. Ties go by slot, so equal
// distances never swap from frame to frame.
// ----------------------------------------------------------------------------

const LOCAL: u32 = 256u; // `SORT_LOCAL` in particle_gpu.ts
var<workgroup> held: array<vec2<u32>, LOCAL>;

fn after(a: vec2<u32>, b: vec2<u32>) -> bool {
  return a.x > b.x || (a.x == b.x && a.y > b.y);
}

fn swap_held(a: u32, b: u32) {
  let x = held[a];
  let y = held[b];
  if (after(x, y)) {
    held[a] = y;
    held[b] = x;
  }
}

/// Pair `n` of a step that compares entries `size / 2` apart.
fn straight_pair(n: u32, size: u32) -> vec2<u32> {
  let half = size >> 1u;
  let low = (n / half) * size + n % half;
  return vec2<u32>(low, low + half);
}

/// Pair `n` of a step that compares each block's first entry with its last, and so on inwards.
fn mirrored_pair(n: u32, size: u32) -> vec2<u32> {
  let half = size >> 1u;
  let start = (n / half) * size;
  return vec2<u32>(start + n % half, start + size - 1u - n % half);
}

fn swap_order(pair: vec2<u32>) {
  let x = order[pair.x];
  let y = order[pair.y];
  if (after(x, y)) {
    order[pair.x] = y;
    order[pair.y] = x;
  }
}

@compute @workgroup_size(128)
fn sort_blocks_cs(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) n: u32) {
  let base = group.x * LOCAL;
  held[n] = order[base + n];
  held[n + 128u] = order[base + n + 128u];
  for (var size = 2u; size <= LOCAL; size <<= 1u) {
    workgroupBarrier();
    let mirrored = mirrored_pair(n, size);
    swap_held(mirrored.x, mirrored.y);
    for (var inner = size >> 1u; inner > 1u; inner >>= 1u) {
      workgroupBarrier();
      let pair = straight_pair(n, inner);
      swap_held(pair.x, pair.y);
    }
  }
  workgroupBarrier();
  order[base + n] = held[n];
  order[base + n + 128u] = held[n + 128u];
}

@compute @workgroup_size(128)
fn merge_blocks_cs(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) n: u32) {
  let base = group.x * LOCAL;
  held[n] = order[base + n];
  held[n + 128u] = order[base + n + 128u];
  for (var size = LOCAL; size > 1u; size >>= 1u) {
    workgroupBarrier();
    let pair = straight_pair(n, size);
    swap_held(pair.x, pair.y);
  }
  workgroupBarrier();
  order[base + n] = held[n];
  order[base + n + 128u] = held[n + 128u];
}

@compute @workgroup_size(128)
fn merge_mirrored_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  swap_order(mirrored_pair(gid.x, blockSize));
}

@compute @workgroup_size(128)
fn merge_straight_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  swap_order(straight_pair(gid.x, blockSize));
}
