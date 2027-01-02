// The sky as a picture that surfaces reflect: a small cube, drawn from the sky's own colours and clouds (or from a
// picture the game gives), then blurred for each roughness. `hosts/web/src/environment.ts` runs it, one face of
// one size a frame. It is compiled as one module with `tactical.wgsl`, whose uniforms and clouds it uses;
// `eval_sky_ibl` there reads the result.

struct EnvParams {
  // x: face of the cube 0..5, y: roughness being blurred for, below 0 for the light on a matte surface,
  // z: samples per texel, w: level of the source read when copying it down
  face: vec4<f32>,
  // x: turn of the game's picture in radians, y: how bright it is
  picture: vec4<f32>,
}
@group(1) @binding(0) var<uniform> envParams: EnvParams;
@group(1) @binding(1) var envSource: texture_cube<f32>;
@group(1) @binding(2) var envPicture: texture_2d<f32>;

// How much of the clouds' light is in the cube
const CLOUD_SHARE: f32 = 0.6;
// Texels along a face of the source (`ENVIRONMENT_SIZE` in `environment.ts`)
const ENV_SIZE: f32 = 128.0;

struct EnvVsOut {
  @builtin(position) pos: vec4<f32>,
  // -1 to 1 across the face, y down
  @location(0) st: vec2<f32>,
}

@vertex
fn env_vs(@builtin(vertex_index) vid: u32) -> EnvVsOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u)) * 2.0 - vec2<f32>(1.0);
  var out: EnvVsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.st = vec2<f32>(p.x, -p.y);
  return out;
}

/// The direction through a place on a face, in the order WebGPU keeps the faces in.
fn env_direction(st: vec2<f32>) -> vec3<f32> {
  let s = st.x;
  let t = st.y;
  var dirs = array<vec3<f32>, 6>(
    vec3<f32>(1.0, -t, -s), vec3<f32>(-1.0, -t, s), vec3<f32>(s, 1.0, t),
    vec3<f32>(s, -1.0, -t), vec3<f32>(s, -t, 1.0), vec3<f32>(-s, -t, -1.0),
  );
  return normalize(dirs[u32(envParams.face.x)]);
}

// The sky as it lights things: what `skybox_fs` draws, with the sky's colours raised as the light from them
// always was, no sun disc (direct light covers the sun) and the ground's bounce below the horizon.
@fragment
fn env_sky_fs(input: EnvVsOut) -> @location(0) vec4<f32> {
  let dir = env_direction(input.st);
  let sun = normalize(frame.sunDir.xyz);

  var sky = mix(frame.skyHorizon.rgb * 1.3, frame.skyZenith.rgb * 2.2, smoothstep(0.0, 1.4, dir.y));

  // Warm haze along the horizon, strongest below the sun, and the glow around the sun
  let flatLen = max(length(dir.xz) * length(sun.xz), 1e-4);
  let towardSun = 0.5 + 0.5 * dot(dir.xz, sun.xz) / flatLen;
  sky += frame.sunWarmth.rgb * (exp(-abs(dir.y) * 3.5) * (0.12 + 0.38 * towardSun * towardSun));
  sky += frame.sunWarmth.rgb * (pow(max(dot(dir, sun), 0.0), 24.0) * 0.9);

  // Clouds are many times as bright as the clear sky, and in full they would light the water up by half
  sky = mix(sky, clouds_over(sky, dir), CLOUD_SHARE);
  return vec4<f32>(mix(frame.groundBounce.rgb, sky, smoothstep(-0.06, 0.04, dir.y)), 1.0);
}

// The game's picture, equirectangular: its middle faces -z and +x is to the right of that.
@fragment
fn env_picture_fs(input: EnvVsOut) -> @location(0) vec4<f32> {
  let dir = env_direction(input.st);
  let u = 0.5 + (atan2(dir.x, -dir.z) + envParams.picture.x) / TWO_PI;
  // Above and below the middle of the outer rows there is nothing to blend with but the other pole
  let half = 0.5 / f32(textureDimensions(envPicture).y);
  let v = clamp(acos(clamp(dir.y, -1.0, 1.0)) / PI, half, 1.0 - half);
  let color = textureSampleLevel(envPicture, cloudSampler, vec2<f32>(fract(u), v), 0.0).rgb;
  return vec4<f32>(color * envParams.picture.y, 1.0);
}

/// A level of the source at half the size of the one before.
@fragment
fn env_halve_fs(input: EnvVsOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(envSource, cloudSampler, env_direction(input.st), 0.0);
}

fn radical_inverse(i: u32) -> f32 {
  return f32(reverseBits(i)) * 2.3283064365386963e-10;
}

// Averages the source over the lobe of a surface of the given roughness seen head on (GGX), or over the half
// of the sky a matte surface faces. Each sample reads a level of the source as coarse as the room it covers,
// so that few are enough.
@fragment
fn env_filter_fs(input: EnvVsOut) -> @location(0) vec4<f32> {
  let n = env_direction(input.st);
  let roughness = envParams.face.y;
  let matte = roughness < 0.0;
  let a = roughness * roughness;
  let a2 = a * a;
  let up = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(n.z) < 0.999);
  let tangent = normalize(cross(up, n));
  let bitangent = cross(n, tangent);
  let texel = 4.0 * PI / (6.0 * ENV_SIZE * ENV_SIZE);
  let count = u32(envParams.face.z);

  var sum = vec3<f32>(0.0);
  var weight = 0.0;
  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let xi = vec2<f32>((f32(i) + 0.5) / f32(count), radical_inverse(i));
    let phi = TWO_PI * xi.x;
    var cosTheta = sqrt(1.0 - xi.y);
    if (!matte) {
      cosTheta = sqrt((1.0 - xi.y) / (1.0 + (a2 - 1.0) * xi.y));
    }
    let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
    let h = tangent * (cos(phi) * sinTheta) + bitangent * (sin(phi) * sinTheta) + n * cosTheta;
    var l = h;
    var pdf = cosTheta / PI;
    var share = 1.0;
    if (!matte) {
      l = 2.0 * dot(n, h) * h - n;
      let denom = cosTheta * cosTheta * (a2 - 1.0) + 1.0;
      pdf = a2 / (4.0 * PI * denom * denom);
      share = max(dot(n, l), 0.0);
    }
    if (share <= 0.0) {
      continue;
    }
    let lod = clamp(0.5 * log2(1.0 / (f32(count) * pdf * texel + 1e-6)) + 1.0, 0.0, 5.0);
    sum += textureSampleLevel(envSource, cloudSampler, l, lod).rgb * share;
    weight += share;
  }
  return vec4<f32>(sum / max(weight, 1e-4), 1.0);
}
