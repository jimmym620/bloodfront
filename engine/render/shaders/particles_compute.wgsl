// Bloodfront GPU particles: moves them, drops the ones the camera cannot see, and sorts the rest
// from near to far: once the smoke in front is solid, what lies behind it need not be drawn.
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
  pad: u32,
  // Cells of the terrain along x and z; 0 when there is none to collide with.
  terrainCells: vec2<u32>,
  // xy: where the terrain starts (x, z), z: its cells per metre
  terrainOrigin: vec4<f32>,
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
  // Row in `styles`
  style: u32,
  angle: f32,
}

// What the particles of one layer share: 400 bytes, packed by particle_styles.ts, also in tactical.wgsl.
struct ParticleStyle {
  // wind share, turbulence speed, swirls per metre, collision (0 none, 1 bounce, 2 slide, 3 die)
  air: vec4<f32>,
  // bounciness, friction, slowest and fastest spin in radians a second
  touch: vec4<f32>,
  look: vec4<f32>,
  frames: vec4<f32>,
  light: vec4<f32>,
  sizes: array<vec4<f32>, 4>,
  colors: array<vec4<f32>, 16>,
}

struct DrawArgs {
  vertexCount: u32,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
}

struct ParticleDraws {
  // Particles in view. The host sets it to 0 before every frame.
  inView: atomic<u32>,
  // One draw for each batch, the nearest first
  batches: array<DrawArgs, BATCHES>,
}

// Where each batch starts in `order`: `PARTICLE_BATCH_STARTS` in particle_gpu.ts.
const BATCHES: u32 = 6u;
const BATCH_STARTS = array<u32, BATCHES + 1u>(0u, 512u, 1536u, 4096u, 12288u, 36864u, 0xffffffffu);

@group(0) @binding(0) var<uniform> params: ParticleParams;
@group(0) @binding(1) var<storage, read_write> particles: array<GpuParticle>;
// What is in view, from near to far once sorted. x: sort key, 0 for an unused entry; y: ring slot.
// The host clears it before every frame.
@group(0) @binding(2) var<storage, read_write> order: array<vec2<u32>>;
@group(0) @binding(3) var<storage, read> styles: array<ParticleStyle>;
@group(0) @binding(4) var terrain: texture_2d<f32>;
// Size of the blocks a sort step works on
@group(1) @binding(0) var<uniform> blockSize: u32;
@group(2) @binding(0) var<storage, read_write> draws: ParticleDraws;
// Workgroups of the sort steps for blocks of LOCAL, LOCAL * 2, and so on: 3 numbers each
@group(2) @binding(1) var<storage, read_write> sortArgs: array<u32, 30>;

const NOT_DRAWN: u32 = 0u;
// Slower than this after a bounce, a particle stays where it is.
const REST_SPEED: f32 = 1.2;

/// Slow swirls in the air. Each axis depends only on the other two, so the flow never bunches up.
fn swirl(p: vec3<f32>, time: f32, perMetre: f32) -> vec3<f32> {
  let a = p * perMetre;
  let b = a * 2.45;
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

/// x: height of the terrain at a place, yz: how much it rises per metre along x and z.
fn ground(at: vec2<f32>) -> vec3<f32> {
  let cells = vec2<f32>(params.terrainCells);
  let g = clamp((at - params.terrainOrigin.xy) * params.terrainOrigin.z, vec2<f32>(0.0), cells - 0.001);
  let c = vec2<i32>(g);
  let f = g - vec2<f32>(c);
  let h00 = textureLoad(terrain, c, 0).x;
  let h10 = textureLoad(terrain, c + vec2<i32>(1, 0), 0).x;
  let h01 = textureLoad(terrain, c + vec2<i32>(0, 1), 0).x;
  let h11 = textureLoad(terrain, c + vec2<i32>(1, 1), 0).x;
  let near = mix(h00, h10, f.x);
  let far = mix(h01, h11, f.x);
  return vec3<f32>(mix(near, far, f.y), mix(h10 - h00, h11 - h01, f.y) * params.terrainOrigin.z, (far - near) * params.terrainOrigin.z);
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
  if (p.age < 0.0) {
    particles[i].age = p.age;
    return NOT_DRAWN;
  }
  if (p.age >= p.life) {
    particles[i].life = 0.0;
    return NOT_DRAWN;
  }

  let air = styles[p.style].air;
  let touch = styles[p.style].touch;
  var flow = vec3<f32>(params.windTime.x, 0.0, params.windTime.y) * air.x;
  if (air.y > 0.0) {
    flow += swirl(p.pos, params.windTime.z, air.z) * air.y;
  }
  p.vel.y -= p.gravity * dt;
  p.vel = flow + (p.vel - flow) * exp(-p.drag * dt);
  p.pos += p.vel * dt;
  let seed = fract(f32(i) * 0.61803399 + p.life * 7.31);
  var spin = mix(touch.z, touch.w, seed);

  if (air.w > 0.5 && params.terrainCells.x > 0u) {
    let land = ground(p.pos.xz);
    // Puffs keep some of their width off the ground, and chunks lie on it
    let lift = mix(p.startSize, p.endSize, p.age / p.life) * 0.5;
    if (p.pos.y < land.x + lift) {
      let normal = normalize(vec3<f32>(-land.y, 1.0, -land.z));
      let into = dot(p.vel, normal);
      p.pos.y = land.x + lift;
      if (air.w > 2.5) {
        particles[i].life = 0.0;
        return NOT_DRAWN;
      }
      if (into < 0.0) {
        let along = p.vel - normal * into;
        if (air.w > 1.5) {
          p.vel = along;
        } else {
          p.vel = along * touch.y - normal * into * touch.x;
          if (length(p.vel) < REST_SPEED) {
            p.vel = vec3<f32>(0.0);
          }
        }
      }
    }
    if (air.w < 1.5) {
      // Chunks tumble while they fly and lie still on the ground
      spin *= min(1.0, length(p.vel) * 0.25);
    }
  }
  p.angle += spin * dt;
  particles[i] = p;

  // Streaks trail behind the particle by a fraction of its speed.
  let reach = max(p.startSize, p.endSize) * 1.5 + length(p.vel) * 0.06;
  if (!in_view(p.pos, reach)) {
    return NOT_DRAWN;
  }
  // Positive floats order like their bits. The nearest gets the largest key.
  return 0x7fffffffu - bitcast<u32>(distance(p.pos, params.eyeDt.xyz));
}

@compute @workgroup_size(64)
fn particles_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let key = advance(gid.x);
  if (key != NOT_DRAWN) {
    order[atomicAdd(&draws.inView, 1u)] = vec2<u32>(key, gid.x);
  }
}

/// Shares what is in view out among the batches, and sizes the sort for it: steps for larger blocks
/// than that get no workgroups.
@compute @workgroup_size(1)
fn prepare_cs() {
  let drawn = atomicLoad(&draws.inView);
  for (var k = 0u; k < BATCHES; k++) {
    let start = BATCH_STARTS[k];
    draws.batches[k] = DrawArgs(4u, min(max(drawn, start), BATCH_STARTS[k + 1u]) - start, 0u, 0u);
  }
  var count = LOCAL;
  while (count < drawn) {
    count <<= 1u;
  }
  for (var level = 0u; level < 10u; level++) {
    sortArgs[level * 3u] = select(0u, count / LOCAL, (LOCAL << level) <= count);
    sortArgs[level * 3u + 1u] = 1u;
    sortArgs[level * 3u + 2u] = 1u;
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
  return a.x < b.x || (a.x == b.x && a.y > b.y);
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
