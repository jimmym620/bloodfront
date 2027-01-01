// Bloodfront GPU particles: moves them, drops the ones the camera cannot see, and sorts the rest
// from near to far: once the smoke in front is solid, what lies behind it need not be drawn.
//
// The host writes each new particle into the ring once (`queue.writeBuffer`); from then on
// `particles_cs` moves it. All of this runs in its own compute pass before the HDR scene pass, which
// reads the ring and the sorted order (`particle_vs` in tactical.wgsl). Purely visual: nothing here
// feeds back into the deterministic simulation.
//
// Three things are kept here without the host: particles born where others hit the ground or end
// (`spawn_cs`, into slots of their own), ribbons, whose pieces are put in order with the particles, and
// the list of hot air, which is drawn apart and in any order.

struct ParticleParams {
  // Frustum planes of the camera: xyz inward normal, w distance
  planes: array<vec4<f32>, 6>,
  // xyz: camera position, w: seconds to advance
  eyeDt: vec4<f32>,
  // xy: wind over the ground (x, z) in m/s, z: time in seconds, w: seconds the particles have moved for
  windTime: vec4<f32>,
  // Ring slots that may hold a live particle; everything past them is unused.
  slotCount: u32,
  // Counts the frames, for random numbers that differ between them
  frame: u32,
  // Cells of the terrain along x and z; 0 when there is none to collide with.
  terrainCells: vec2<u32>,
  // xy: where the terrain starts (x, z), z: its cells per metre
  terrainOrigin: vec4<f32>,
  // x: invocations for the ring, those after it go to the slots that follow it, y: how many of those,
  // z: slots for particles born here, w: ribbons of the host's that may be in use
  own: vec4<u32>,
}

// The ring of the host's particles, then the leaders of its emitters' ribbons, then what is born here:
// `GPU_MAX_PARTICLES`, `MAX_RIBBON_LEADERS` and `MAX_BORN` in particles.ts and particle_gpu.ts.
const RING_SLOTS: u32 = 131072u;
const LEADER_SLOTS: u32 = 256u;
const FIRST_BORN: u32 = RING_SLOTS + LEADER_SLOTS;
// `MAX_RIBBONS` and `MAX_GPU_RIBBONS` in particles.ts
const HOST_RIBBONS: u32 = 1536u;
const BORN_RIBBONS: u32 = 512u;
// Places in `order`: what is sorted, then hot air. What finds no room is not drawn.
const MAX_IN_VIEW: u32 = 131072u;
const MAX_HEAT: u32 = 4096u;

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
  // `packLink` in particles.ts: bits 0-7 row in `styles`, 8-23 ribbon from 1, 24-31 scale
  link: u32,
  angle: f32,
}

// What the particles of one layer share: 512 bytes, packed by particle_styles.ts, also in tactical.wgsl.
struct ParticleStyle {
  // wind share, turbulence speed, swirls per metre, collision (0 none, 1 bounce, 2 slide, 3 die)
  air: vec4<f32>,
  // bounciness, friction, slowest and fastest spin in radians a second
  touch: vec4<f32>,
  look: vec4<f32>,
  frames: vec4<f32>,
  // z: row of its ribbon, -1 for none, w: what it is drawn as
  light: vec4<f32>,
  sizes: array<vec4<f32>, 4>,
  colors: array<vec4<f32>, 16>,
  // For those born here. First rows of onHit and onEnd and the next row of its own list, -1 for none;
  // cosine of the cone
  links: vec4<f32>,
  // count, most of them, shape (0 disc, 1 ring, 2 ball, 3 box), radius
  amount: vec4<f32>,
  // Lowest and highest: height and outward speed, upward and forward speed, life and delay
  heightOutward: vec4<f32>,
  riseForward: vec4<f32>,
  lifeDelay: vec4<f32>,
  // start size, end size, gravity, drag
  body: vec4<f32>,
  // colour, below 0 for that of the particle it comes from, and how far brightness strays
  tint: vec4<f32>,
}

const RIBBON_POINTS: u32 = 30u;

/// A strip behind a particle. Its pieces are equally long in time, and points[n % 30] is where piece `n`
/// starts; the last point moves with the leader. Also in tactical.wgsl.
struct Ribbon {
  // x: when its leader was born, in `params.windTime.w`, y: age of the leader when it was last there,
  // z: scale, w: age of the ribbon now
  clock: vec4<f32>,
  // x: leader's slot + 1, 0 for none, y: row in `styles`, z: colour, w: frame its leader was last there in
  owner: vec4<u32>,
  points: array<vec4<f32>, RIBBON_POINTS>,
}

/// Particles of one layer to be born in one place.
struct Birth {
  pos: vec3<f32>,
  scale: f32,
  // Where `forward` goes
  dir: vec3<f32>,
  row: u32,
  color: u32,
  first: u32,
  count: u32,
  pad: u32,
}

const MAX_BIRTHS: u32 = 4096u;
// Of one layer in one place: a workgroup of `spawn_cs`
const MOST_BORN: u32 = 64u;

struct Births {
  // Of this frame. The host sets it to 0 before every one.
  count: atomic<u32>,
  // Slots and ribbons handed out so far, which go round
  slots: atomic<u32>,
  ribbons: atomic<u32>,
  pad: u32,
  list: array<Birth, MAX_BIRTHS>,
}

struct DrawArgs {
  vertexCount: u32,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
}

struct ParticleDraws {
  // Particles and pieces of ribbon in view, and hot air. The host sets them to 0 before every frame.
  inView: atomic<u32>,
  heatInView: atomic<u32>,
  // One draw for each batch, the nearest first
  batches: array<DrawArgs, BATCHES>,
  heat: DrawArgs,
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
@group(0) @binding(5) var<storage, read_write> births: Births;
@group(0) @binding(6) var<storage, read_write> ribbons: array<Ribbon>;
// Size of the blocks a sort step works on
@group(1) @binding(0) var<uniform> blockSize: u32;
@group(2) @binding(0) var<storage, read_write> draws: ParticleDraws;
// Workgroups of the sort steps for blocks of LOCAL, LOCAL * 2, and so on, then of `spawn_cs`: 3 numbers each
@group(2) @binding(1) var<storage, read_write> sortArgs: array<u32, 33>;

const NOT_DRAWN: u32 = 0u;
// Slower than this after a bounce, a particle stays where it is.
const REST_SPEED: f32 = 1.2;
// Slower than this into the ground is rolling or sliding, not a hit
const HIT_SPEED: f32 = 1.0;
const KIND_RIBBON: f32 = 12.0;
const KIND_HEAT: f32 = 13.0;
// An entry of `order` with this bit is piece `n` of ribbon `r`, as r * 32 + n
const RIBBON_BIT: u32 = 0x80000000u;
const TAU: f32 = 6.2831853;

var<private> rng: u32;

fn rand() -> f32 {
  rng = rng * 747796405u + 2891336453u;
  let word = ((rng >> ((rng >> 28u) + 4u)) ^ rng) * 277803737u;
  return f32(((word >> 22u) ^ word) >> 8u) / 16777216.0;
}

fn pick(range: vec2<f32>) -> f32 {
  return mix(range.x, range.y, rand());
}

fn scale_of(link: u32) -> f32 {
  return exp2((f32(link >> 24u) - 128.0) / 16.0);
}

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

/// Share of an effect's particles that is enough this far from the camera: `detailAt` in particles.ts.
fn detail_at(pos: vec3<f32>) -> f32 {
  return clamp(70.0 / max(distance(pos, params.eyeDt.xyz), 1.0), 0.3, 1.0);
}

/// Asks for the layers from `firstRow` on to be born where `p` is.
fn give_birth(firstRow: f32, p: GpuParticle, dir: vec3<f32>) {
  var row = i32(firstRow);
  let scale = scale_of(p.link);
  for (var k = 0u; k < 32u && row >= 0; k++) {
    let amount = styles[row].amount;
    let wanted = min(amount.x * scale, amount.y) * detail_at(p.pos);
    let count = min(u32(wanted + rand()), MOST_BORN);
    if (count > 0u) {
      let at = atomicAdd(&births.count, 1u);
      if (at >= MAX_BIRTHS) {
        return;
      }
      births.list[at] = Birth(p.pos, scale, dir, u32(row), p.color, atomicAdd(&births.slots, count), count, 0u);
    }
    row = i32(styles[row].links.z);
  }
}

/// Seconds one piece of a ribbon takes: two of the points are the moving end and the one being replaced.
fn ribbon_step(row: u32) -> f32 {
  return styles[row].lifeDelay.y / f32(RIBBON_POINTS - 2u);
}

/// Lengthens ribbon `r` along the way its leader took in this frame.
fn lead_ribbon(r: u32, slot: u32, row: u32, p: GpuParticle, before: vec3<f32>, ageBefore: f32) {
  let step = ribbon_step(row);
  var last = 0;
  if (ageBefore <= 0.0) {
    ribbons[r].owner = vec4<u32>(slot + 1u, row, p.color, params.frame);
    ribbons[r].points[0] = vec4<f32>(before, 0.0);
  } else if (ribbons[r].owner.x != slot + 1u) {
    return;
  } else {
    last = i32(ageBefore / step);
  }
  let now = i32(p.age / step);
  for (var n = max(last + 1, now - i32(RIBBON_POINTS) + 1); n <= now; n++) {
    let share = clamp((f32(n) * step - ageBefore) / max(p.age - ageBefore, 1e-6), 0.0, 1.0);
    ribbons[r].points[u32(n) % RIBBON_POINTS] = vec4<f32>(mix(before, p.pos, share), 0.0);
  }
  ribbons[r].points[u32(now + 1) % RIBBON_POINTS] = vec4<f32>(p.pos, 0.0);
  ribbons[r].owner.w = params.frame;
  ribbons[r].clock = vec4<f32>(params.windTime.w - p.age, p.age, scale_of(p.link), p.age);
}

/// Advances the particle in slot `i`; returns its sort key.
fn advance(i: u32) -> u32 {
  var p = particles[i];
  if (p.life <= 0.0) {
    return NOT_DRAWN;
  }
  let dt = params.eyeDt.w;
  let style = p.link & 0xffu;
  let ribbon = (p.link >> 8u) & 0xffffu;
  let before = p.pos;
  let ageBefore = p.age;
  rng = (i * 1664525u) ^ (params.frame * 22695477u);
  p.age += dt;
  if (p.age < 0.0) {
    particles[i].age = p.age;
    return NOT_DRAWN;
  }
  if (p.age >= p.life) {
    particles[i].life = 0.0;
    if (styles[style].links.y >= 0.0) {
      let speed = length(p.vel);
      give_birth(styles[style].links.y, p, select(vec3<f32>(0.0, 1.0, 0.0), p.vel / max(speed, 1e-4), speed > 0.1));
    }
    return NOT_DRAWN;
  }
  if (p.kind == KIND_RIBBON) {
    // The unseen head of an emitter's ribbon: the host says where it goes
    p.pos += p.vel * dt;
    particles[i] = p;
    if (ribbon > 0u) {
      lead_ribbon(ribbon - 1u, i, style, p, before, ageBefore);
    }
    return NOT_DRAWN;
  }

  let air = styles[style].air;
  let touch = styles[style].touch;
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
      if (styles[style].links.x >= 0.0 && (into < -HIT_SPEED || air.w > 2.5)) {
        give_birth(styles[style].links.x, p, normal);
      }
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
  if (ribbon > 0u && styles[style].light.z >= 0.0) {
    lead_ribbon(ribbon - 1u, i, u32(styles[style].light.z), p, before, ageBefore);
  }

  // Streaks trail behind the particle by a fraction of its speed.
  let reach = max(p.startSize, p.endSize) * 1.5 + length(p.vel) * 0.06;
  if (!in_view(p.pos, reach)) {
    return NOT_DRAWN;
  }
  if (p.kind == KIND_HEAT) {
    let at = atomicAdd(&draws.heatInView, 1u);
    if (at < MAX_HEAT) {
      order[MAX_IN_VIEW + at] = vec2<u32>(0u, i);
    }
    return NOT_DRAWN;
  }
  return near_first(p.pos);
}

/// Positive floats order like their bits. The nearest gets the largest key.
fn near_first(pos: vec3<f32>) -> u32 {
  return 0x7fffffffu - bitcast<u32>(distance(pos, params.eyeDt.xyz));
}

fn list(key: u32, entry: u32) {
  let at = atomicAdd(&draws.inView, 1u);
  if (at < MAX_IN_VIEW) {
    order[at] = vec2<u32>(key, entry);
  }
}

@compute @workgroup_size(64)
fn particles_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  var slot = gid.x;
  if (slot >= params.own.x) {
    slot = slot - params.own.x;
    if (slot >= params.own.y) {
      return;
    }
    slot += RING_SLOTS;
  } else if (slot >= params.slotCount) {
    return;
  }
  let key = advance(slot);
  if (key != NOT_DRAWN) {
    list(key, slot);
  }
}

/// One ribbon: lets the air carry its points, and lists the pieces in view.
@compute @workgroup_size(32)
fn ribbons_cs(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) i: u32) {
  let r = select(HOST_RIBBONS + group.x - params.own.w, group.x, group.x < params.own.w);
  let clock = ribbons[r].clock;
  let row = ribbons[r].owner.y;
  let life = styles[row].lifeDelay.y;
  let step = ribbon_step(row);
  let age = params.windTime.w - clock.x;
  // The point that moves with the leader, and the last piece that ends in slot `i`
  let head = i32(clock.y / step) + 1;
  let n = head - (head - i32(i) + 2 * i32(RIBBON_POINTS)) % i32(RIBBON_POINTS);
  let since = age - min(f32(n) * step, clock.y);
  let inUse = i < RIBBON_POINTS && ribbons[r].owner.x != 0u && n >= 0 && since < life + step;
  let isLed = ribbons[r].owner.w == params.frame;
  if (inUse && !(n == head && isLed)) {
    let point = ribbons[r].points[i].xyz;
    let air = styles[row].air;
    let body = styles[row].body;
    var flow = vec3<f32>(params.windTime.x, 0.0, params.windTime.y) * air.x;
    if (air.y > 0.0) {
      flow += swirl(point, params.windTime.z, air.z) * air.y;
    }
    // The air takes hold of it little by little, as `drag` says
    flow *= 1.0 - exp(-body.w * since);
    flow.y -= body.z * (1.0 - exp(-body.w * since)) / max(body.w, 0.05);
    ribbons[r].points[i] = vec4<f32>(point + flow * params.eyeDt.w, 0.0);
  }
  storageBarrier();
  if (i == 0u) {
    ribbons[r].clock.w = age;
  }
  if (inUse && n < head) {
    let a = ribbons[r].points[i].xyz;
    let b = ribbons[r].points[u32(n + 1) % RIBBON_POINTS].xyz;
    let middle = (a + b) * 0.5;
    if (in_view(middle, distance(a, b) * 0.5 + max(styles[row].body.x, styles[row].body.y) * sqrt(clock.z))) {
      list(near_first(middle), RIBBON_BIT | (r * 32u + i));
    }
  }
}

/// A direction up to the angle with this cosine away from a unit one: `stray` in particles.ts.
fn stray(dir: vec3<f32>, cosCone: f32) -> vec3<f32> {
  let c = 1.0 - rand() * (1.0 - cosCone);
  let s = sqrt(max(0.0, 1.0 - c * c));
  let around = rand() * TAU;
  let a = normalize(cross(dir, select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(dir.y) > 0.9)));
  return dir * c + (a * cos(around) + cross(dir, a) * sin(around)) * s;
}

/// Brings one `Birth` into the world, a particle for each invocation, as `spawnLayer` in particles.ts does.
/// They are drawn from the next frame on.
@compute @workgroup_size(64)
fn spawn_cs(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) i: u32) {
  let birth = births.list[group.x];
  if (i >= birth.count) {
    return;
  }
  let row = birth.row;
  let slot = FIRST_BORN + (birth.first + i) % params.own.z;
  rng = (slot * 1664525u) ^ (params.frame * 69069u);
  let scale = birth.scale;
  let slower = sqrt(scale);
  let look = styles[row].amount;
  let speeds = styles[row].riseForward;
  let kind = styles[row].light.w;

  let angle = (f32(i) + rand()) / f32(birth.count) * TAU + f32(birth.first) * 2.4;
  let around = vec2<f32>(cos(angle), sin(angle));
  var place = vec3<f32>(around.x, 0.0, around.y);
  if (look.z < 0.5) {
    place *= sqrt(rand());
  } else if (look.z > 2.5) {
    place = vec3<f32>(rand(), rand(), rand()) * 2.0 - 1.0;
  } else if (look.z > 1.5) {
    let up = rand() * 2.0 - 1.0;
    let out = pow(rand(), 1.0 / 3.0);
    place = vec3<f32>(around.x * sqrt(1.0 - up * up), up, around.y * sqrt(1.0 - up * up)) * out;
  }

  var p: GpuParticle;
  p.pos = birth.pos + place * look.w * scale;
  p.pos.y += pick(styles[row].heightOutward.xy) * scale;
  p.vel = vec3<f32>(around.x, 0.0, around.y) * pick(styles[row].heightOutward.zw);
  p.vel.y += pick(speeds.xy);
  p.vel += stray(birth.dir, styles[row].links.w) * pick(speeds.zw);
  p.vel *= slower;
  p.life = pick(styles[row].lifeDelay.xy) * slower;
  p.age = -pick(styles[row].lifeDelay.zw);
  // Fewer puffs are larger ones, so that a distant cloud is as big as a near one
  let size = select(slower, scale / sqrt(detail_at(birth.pos)), kind > 7.5 && kind < 9.5);
  p.startSize = styles[row].body.x * size;
  p.endSize = styles[row].body.y * size;
  p.gravity = styles[row].body.z;
  p.drag = styles[row].body.w;
  let own = styles[row].tint;
  let shade = 1.0 + (rand() * 2.0 - 1.0) * own.w;
  p.color = pack4x8unorm(vec4<f32>(select(own.rgb, unpack4x8unorm(birth.color).rgb, own.r < 0.0) * shade, 1.0));
  p.kind = kind;
  var ribbon = 0u;
  if (styles[row].light.z >= 0.0) {
    ribbon = HOST_RIBBONS + atomicAdd(&births.ribbons, 1u) % BORN_RIBBONS + 1u;
  }
  p.link = row | (ribbon << 8u) | (u32(clamp(round(log2(scale) * 16.0 + 128.0), 0.0, 255.0)) << 24u);
  p.angle = rand() * TAU;
  particles[slot] = p;
}

/// Shares what is in view out among the batches, and sizes the sort for it: steps for larger blocks
/// than that get no workgroups. Then the draw of the hot air and the workgroups of `spawn_cs`.
@compute @workgroup_size(1)
fn prepare_cs() {
  let drawn = min(atomicLoad(&draws.inView), MAX_IN_VIEW);
  draws.heat = DrawArgs(4u, min(atomicLoad(&draws.heatInView), MAX_HEAT), 0u, 0u);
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
  sortArgs[30] = min(atomicLoad(&births.count), MAX_BIRTHS);
  sortArgs[31] = 1u;
  sortArgs[32] = 1u;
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
