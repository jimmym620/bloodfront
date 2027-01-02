// What the sun does between the shadow maps and the camera, worked out from the finished depth buffer at half
// resolution: shadows too small for the shadow maps, and shafts of light in the mist. `hosts/web/src/sun_pass.ts`
// runs it. It is compiled as one module with `tactical.wgsl`, whose uniforms and shadow maps it uses.

struct SunPass {
  // x: steps through the mist, 0 for no shafts, y: how far they are followed in metres, z: how bright they are,
  // w: share of the light on a sunny place that is the sun's own, 0 for no contact shadows
  params: vec4<f32>,
}
@group(1) @binding(2) var<uniform> sunPass: SunPass;

const CONTACT_STEPS: i32 = 10;
const MIST_LAYERS: f32 = 4.0;

struct SunVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn sun_vs(@builtin(vertex_index) vid: u32) -> SunVsOut {
  let p = vec2<f32>(f32((vid << 1u) & 2u), f32(vid & 2u)) * 2.0 - vec2<f32>(1.0);
  var out: SunVsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn scene_depth_at(pixel: vec2<i32>) -> f32 {
  let last = vec2<i32>(textureDimensions(sceneDepthTex)) - vec2<i32>(1);
  return textureLoad(sceneDepthTex, clamp(pixel, vec2<i32>(0), last), 0);
}

/// Share of the sun that reaches a place in the air, by one look at the shadow map that covers it.
fn sun_reaches(pos: vec3<f32>) -> f32 {
  var layer = 0u;
  var clip = (frame.lightViewProj * vec4<f32>(pos, 1.0)).xyz;
  if (max(abs(clip.x), abs(clip.y)) > 0.95 || clip.z < 0.0 || clip.z > 1.0) {
    layer = 1u;
    clip = (frame.lightViewProjFar * vec4<f32>(pos, 1.0)).xyz;
    if (max(abs(clip.x), abs(clip.y)) > 1.0 || clip.z < 0.0 || clip.z > 1.0) {
      return cloud_sunlight(pos);
    }
  }
  let uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  return textureSampleCompareLevel(shadowMap, shadowSampler, uv, layer, clip.z - 0.0015) * cloud_sunlight(pos);
}

/// How much of the way from `pos` toward the sun something on screen stands in, 0 to 1.
fn contact_shadow(pos: vec3<f32>, pixel: vec2<i32>, dist: f32, noise: f32) -> f32 {
  let sun = normalize(frame.sunDir.xyz);
  let size = vec2<f32>(textureDimensions(sceneDepthTex));
  // The surface the pixel shows, from its neighbours' places
  let right = scene_position(vec2<f32>(pixel + vec2<i32>(1, 0)) + 0.5, scene_depth_at(pixel + vec2<i32>(1, 0))) - pos;
  let down = scene_position(vec2<f32>(pixel + vec2<i32>(0, 1)) + 0.5, scene_depth_at(pixel + vec2<i32>(0, 1))) - pos;
  var n = normalize(cross(down, right));
  n = select(n, -n, dot(n, frame.cameraPos.xyz - pos) < 0.0);
  let facing = smoothstep(0.02, 0.2, dot(n, sun));
  if (facing <= 0.0) {
    return 0.0;
  }
  // As long on screen wherever it is, within what a shadow map misses
  let reach = clamp(dist * 0.014, 0.35, 1.6);
  let start = frame.viewProj * vec4<f32>(pos + n * (0.02 + dist * 0.0006), 1.0);
  let way = frame.viewProj * vec4<f32>(sun * reach, 0.0);
  let bias = 0.015 + dist * 0.0007;
  for (var i = 0; i < CONTACT_STEPS; i = i + 1) {
    let t = (f32(i) + 0.3 + 0.7 * noise) / f32(CONTACT_STEPS);
    let at = start + way * t;
    let uv = vec2<f32>(at.x / at.w * 0.5 + 0.5, 0.5 - at.y / at.w * 0.5);
    if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) {
      break;
    }
    let behind = at.w - linear_depth(scene_depth_at(vec2<i32>(uv * size)));
    // Far behind it the ray passes unseen, as behind a soldier in the foreground
    if (behind > bias && behind < 0.25 + reach * 0.6) {
      return facing * (1.0 - t * t * t);
    }
  }
  return 0.0;
}

/// Sunlight that mist scatters toward the camera on the way to `pos`.
fn sun_shafts(pos: vec3<f32>, noise: f32) -> vec3<f32> {
  let density = frame.skyZenith.w;
  let eye = frame.cameraPos.xyz;
  let span = pos - eye;
  let dist = max(length(span), 1e-3);
  let dir = span / dist;
  // Only the part of the way through the mist's lower layers counts
  let top = frame.groundBounce.w + MIST_LAYERS / max(frame.skyHorizon.w, 1e-4);
  var t0 = 0.0;
  var t1 = min(dist, sunPass.params.y);
  let toTop = (top - eye.y) / select(dir.y, 1e-4, abs(dir.y) < 1e-4);
  if (eye.y > top) {
    if (dir.y >= 0.0) { return vec3<f32>(0.0); }
    t0 = toTop;
    t1 = min(dist, t0 + sunPass.params.y);
  } else if (dir.y > 0.0) {
    t1 = min(t1, toTop);
  }
  if (t1 <= t0) {
    return vec3<f32>(0.0);
  }
  let steps = sunPass.params.x;
  let stride = (t1 - t0) / steps;
  var lit = 0.0;
  for (var i = 0.0; i < steps; i = i + 1.0) {
    let at = eye + dir * (t0 + (i + noise) * stride);
    lit += exp(-max(at.y - frame.groundBounce.w, 0.0) * frame.skyHorizon.w) * sun_reaches(at);
  }
  // Water drops in the air send most of it on the way it was going (Henyey-Greenstein, g = 0.72)
  let toward = dot(dir, normalize(frame.sunDir.xyz));
  let lobe = (1.0 - 0.5184) / pow(1.5184 - 1.44 * toward, 1.5);
  return frame.sunRadiance.rgb * (lit * stride * density * sunPass.params.z * (0.25 + lobe) / (4.0 * PI));
}

/// rgb: light the mist adds, a: share of the scene's light that contact shadows leave.
@fragment
fn sun_fs(input: SunVsOut) -> @location(0) vec4<f32> {
  let size = vec2<f32>(textureDimensions(sceneDepthTex));
  let pixel = vec2<i32>(input.uv * size);
  let depth = scene_depth_at(pixel);
  let pos = scene_position(vec2<f32>(pixel) + 0.5, depth);
  let dist = distance(pos, frame.cameraPos.xyz);
  // The five values that the five taps of `sun_blur_fs` average out, as `ssao_fs` has them
  let noise = fract(dot(floor(input.pos.xy), vec2<f32>(0.2, 0.6)) + 0.01);

  var left = 1.0;
  if (sunPass.params.w > 0.0 && depth < 1.0) {
    let near = 1.0 - smoothstep(110.0, 190.0, dist);
    if (near > 0.0) {
      let hit = contact_shadow(pos, pixel, dist, noise);
      // A place the shadow maps darken already gets no second shadow
      if (hit > 0.0) { left = 1.0 - sunPass.params.w * near * hit * sun_reaches(pos); }
    }
  }
  var mist = vec3<f32>(0.0);
  if (sunPass.params.x > 0.0) { mist = sun_shafts(pos, noise); }
  return vec4<f32>(mist, left);
}

@fragment
fn sun_blur_fs(input: SunVsOut) -> @location(0) vec4<f32> {
  let rawSize = vec2<i32>(textureDimensions(auxTexture));
  let toFull = vec2<f32>(textureDimensions(sceneDepthTex)) / vec2<f32>(rawSize);
  let center = vec2<i32>(input.pos.xy);
  let z = linear_depth(scene_depth_at(vec2<i32>(input.uv * vec2<f32>(textureDimensions(sceneDepthTex)))));
  var taps = array<vec2<i32>, 5>(
    vec2<i32>(0, 0), vec2<i32>(1, 2), vec2<i32>(-2, 1), vec2<i32>(-1, -2), vec2<i32>(2, -1),
  );
  var sum = vec4<f32>(0.0);
  var weight = 0.0;
  for (var i: u32 = 0u; i < 5u; i = i + 1u) {
    let at = clamp(center + taps[i], vec2<i32>(0), rawSize - vec2<i32>(1));
    let tapZ = linear_depth(scene_depth_at(vec2<i32>((vec2<f32>(at) + 0.5) * toFull)));
    let w = exp(-abs(tapZ - z) / (0.25 + z * 0.01));
    sum += textureLoad(auxTexture, at, 0) * w;
    weight += w;
  }
  return sum / max(weight, 1e-4);
}
