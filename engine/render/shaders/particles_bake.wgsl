// Bloodfront puff atlas: the shapes of smoke and fire, baked once when the renderer starts.
//
// Each of the 8 variants is a small cloud of noise. Light is marched through it from six sides, and
// the result is flattened into two textures, so that one flat quad can later be lit from anywhere
// (`particle_fs` in tactical.wgsl):
//   atlas A: light from the right, from above, from the camera's side; opacity
//   atlas B: light from the left, from below, from behind; how hot the cloud is inside

struct BakeParams {
  variant: u32,
}

const SIDE: u32 = 128u; // texels of a variant's cell, `PUFF_CELL` in particle_gpu.ts
const DEPTH: u32 = 64u;
const COLUMNS: u32 = 4u;
// How quickly the cloud swallows light, per unit of its [-1, 1] box.
const LIGHT_EXTINCTION: f32 = 5.5;
const VIEW_EXTINCTION: f32 = 4.5;

@group(0) @binding(0) var<uniform> params: BakeParams;
// xy: opacity per unit and heat of each voxel
@group(0) @binding(1) var<storage, read_write> cloud: array<vec2<f32>>;
// Light reaching each voxel along +x, -x, +y, -y, +z, -z, as six runs of SIDE * SIDE * DEPTH
@group(0) @binding(2) var<storage, read_write> light: array<f32>;
@group(0) @binding(3) var atlasA: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(4) var atlasB: texture_storage_2d<rgba8unorm, write>;

fn voxel(p: vec3<u32>) -> u32 {
  return p.x + SIDE * (p.y + SIDE * p.z);
}

fn hash33(p: vec3<i32>) -> vec3<f32> {
  var v = bitcast<vec3<u32>>(p) * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3<u32>(16u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return vec3<f32>(v & vec3<u32>(0xffffu)) / 65535.0;
}

fn noise3(p: vec3<f32>) -> f32 {
  let i = vec3<i32>(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  var corners: array<f32, 8>;
  for (var c = 0; c < 8; c++) {
    corners[c] = hash33(i + vec3<i32>(c & 1, (c >> 1) & 1, c >> 2)).x;
  }
  let x0 = mix(vec2<f32>(corners[0], corners[2]), vec2<f32>(corners[1], corners[3]), u.x);
  let x1 = mix(vec2<f32>(corners[4], corners[6]), vec2<f32>(corners[5], corners[7]), u.x);
  let y = mix(vec2<f32>(x0.x, x1.x), vec2<f32>(x0.y, x1.y), u.y);
  return mix(y.x, y.y, u.z);
}

/// 1 in the middle of a cell, 0 between cells: the round lobes of a billowing cloud.
fn lobes(p: vec3<f32>) -> f32 {
  let i = vec3<i32>(floor(p));
  let f = fract(p);
  var nearest = 9.0;
  for (var c = 0; c < 27; c++) {
    let cell = vec3<i32>(c % 3, (c / 3) % 3, c / 9) - 1;
    let d = vec3<f32>(cell) + hash33(i + cell) - f;
    nearest = min(nearest, dot(d, d));
  }
  return 1.0 - min(1.0, sqrt(nearest));
}

@compute @workgroup_size(4, 4, 4)
fn cloud_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  let p = (vec3<f32>(id) + 0.5) / vec3<f32>(f32(SIDE), f32(SIDE), f32(DEPTH)) * 2.0 - 1.0;
  let at = p + f32(params.variant) * vec3<f32>(17.3, 9.1, 31.7);
  let warp = vec3<f32>(noise3(at * 2.3), noise3(at * 2.3 + 40.0), noise3(at * 2.3 + 80.0)) - 0.5;
  let q = at + warp * 0.45;
  let billow = lobes(q * 1.9) * 0.58 + lobes(q * 4.1 + 11.0) * 0.28 + lobes(q * 8.3 + 23.0) * 0.14;
  let frayed = (noise3(q * 15.0 + 120.0) - 0.5) * 0.22;
  // Falls off faster further out, so that no lobe floats on its own beside the cloud.
  let out = length(p);
  let shape = 0.66 - out - 0.55 * max(out - 0.6, 0.0) + (billow - 0.42) * 1.2 + frayed;
  // Never reaches the edge of the cell, where it would be cut off.
  let inside = 1.0 - smoothstep(0.78, 0.96, out);
  let opacity = smoothstep(0.0, 0.3, shape) * inside;
  let heat = smoothstep(0.30, 0.68, noise3(q * 3.1 + 60.0) * 0.65 + noise3(q * 7.7 + 90.0) * 0.35);
  cloud[voxel(id)] = vec2<f32>(opacity, heat);
}

/// Marches light both ways along one line of voxels.
fn sweep(start: vec3<u32>, step: vec3<u32>, count: u32, run: u32) {
  let size = SIDE * SIDE * DEPTH;
  let length = 2.0 / f32(count);
  for (var direction = 0u; direction < 2u; direction++) {
    var depth = 0.0;
    for (var k = 0u; k < count; k++) {
      // The light from the + side starts at the far end.
      let along = select(k, count - 1u - k, direction == 0u);
      let v = voxel(start + step * along);
      let half = cloud[v].x * length * 0.5;
      depth += half;
      // Light scattered many times gets deeper than light that came straight.
      light[(run + direction) * size + v] = max(exp(-depth * LIGHT_EXTINCTION), 0.42 * exp(-depth * LIGHT_EXTINCTION * 0.3));
      depth += half;
    }
  }
}

@compute @workgroup_size(8, 8)
fn light_x_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.y < DEPTH) {
    sweep(vec3<u32>(0u, id.x, id.y), vec3<u32>(1u, 0u, 0u), SIDE, 0u);
  }
}

@compute @workgroup_size(8, 8)
fn light_y_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.y < DEPTH) {
    sweep(vec3<u32>(id.x, 0u, id.y), vec3<u32>(0u, 1u, 0u), SIDE, 2u);
  }
}

@compute @workgroup_size(8, 8)
fn light_z_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  sweep(vec3<u32>(id.xy, 0u), vec3<u32>(0u, 0u, 1u), DEPTH, 4u);
}

@compute @workgroup_size(8, 8)
fn flatten_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = SIDE * SIDE * DEPTH;
  var through = 1.0;
  var plus = vec3<f32>(0.0);
  var minus = vec3<f32>(0.0);
  var heat = 0.0;
  for (var k = 0u; k < DEPTH; k++) {
    // The camera looks from +z; the texture's rows run down, the cloud's y runs up.
    let v = voxel(vec3<u32>(id.x, SIDE - 1u - id.y, DEPTH - 1u - k));
    let c = cloud[v];
    let share = through * (1.0 - exp(-c.x * VIEW_EXTINCTION * 2.0 / f32(DEPTH)));
    plus += share * vec3<f32>(light[v], light[2u * size + v], light[4u * size + v]);
    minus += share * vec3<f32>(light[size + v], light[3u * size + v], light[5u * size + v]);
    heat += share * c.y;
    through *= exp(-c.x * VIEW_EXTINCTION * 2.0 / f32(DEPTH));
  }
  let opacity = 1.0 - through;
  // Where there is next to nothing, thin air: bright, so that filtering puts no dark rim on the cloud.
  let filled = smoothstep(0.0, 0.06, opacity);
  let scale = 1.0 / max(opacity, 1e-4);
  let cell = vec2<u32>(params.variant % COLUMNS, params.variant / COLUMNS) * SIDE;
  textureStore(atlasA, cell + id.xy, vec4<f32>(mix(vec3<f32>(0.85), plus * scale, filled), opacity));
  textureStore(atlasB, cell + id.xy, vec4<f32>(mix(vec3<f32>(0.85), minus * scale, filled), mix(0.5, heat * scale, filled)));
}

// Each mip level is the average of the one above it.
@group(0) @binding(0) var mipSource: texture_2d<f32>;
@group(0) @binding(1) var mipTarget: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn mip_cs(@builtin(global_invocation_id) id: vec3<u32>) {
  let size = textureDimensions(mipTarget);
  if (any(id.xy >= size)) {
    return;
  }
  let at = vec2<i32>(id.xy) * 2;
  var sum = vec4<f32>(0.0);
  for (var c = 0; c < 4; c++) {
    sum += textureLoad(mipSource, at + vec2<i32>(c & 1, c >> 1), 0);
  }
  textureStore(mipTarget, id.xy, sum * 0.25);
}
