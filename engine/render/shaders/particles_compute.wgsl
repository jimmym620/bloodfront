// Bloodfront GPU particle integrator: sparks, embers, smoke, muzzle debris, ion & re-entry sparks.
// Shared between `hosts/web` (WebGPU) and `hosts/native` (wgpu-native).
//
// The host writes each new particle into the ring once (`queue.writeBuffer`); from then on this pass
// moves it. It runs in its own compute pass before the HDR scene pass, which reads the same buffer
// as an instance vertex buffer (`gpu_particle_vs` in tactical.wgsl), so no pass both reads and
// writes it. Purely visual: nothing here feeds back into the deterministic simulation.

struct ParticleParams {
  dt: f32,
  // Ring slots that may hold a live particle; everything past them is unused.
  slotCount: u32,
  pad0: u32,
  pad1: u32,
}

// 64 bytes, mirrored by `GPU_PARTICLE_FLOATS` in particles.ts and by the vertex layout in renderer.ts.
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
  // VFX kind drawn by `vfx_fs`.
  kind: f32,
  // Ground height under the spawn point; only used by particles that bounce.
  floorY: f32,
  // Vertical speed kept by a bounce; 0 never collides.
  restitution: f32,
}

@group(0) @binding(0) var<uniform> params: ParticleParams;
@group(0) @binding(1) var<storage, read_write> particles: array<GpuParticle>;

const BOUNCE_FRICTION: f32 = 0.7;

@compute @workgroup_size(64)
fn particles_cs(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= min(params.slotCount, arrayLength(&particles))) {
    return;
  }
  var p = particles[i];
  if (p.life <= 0.0) {
    return;
  }

  let dt = params.dt;
  p.age += dt;
  if (p.age >= p.life) {
    particles[i].life = 0.0;
    return;
  }

  p.vel.y -= p.gravity * dt;
  p.vel *= max(0.0, 1.0 - p.drag * dt);
  p.pos += p.vel * dt;

  if (p.restitution > 0.0 && p.pos.y < p.floorY && p.vel.y < 0.0) {
    p.pos.y = p.floorY;
    p.vel = vec3<f32>(p.vel.x * BOUNCE_FRICTION, -p.vel.y * p.restitution, p.vel.z * BOUNCE_FRICTION);
  }

  particles[i] = p;
}
