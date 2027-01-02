// Bloodfront Canonical Tactical PBR + Shadow Map + Dynamic Lighting + FOW WGSL Shader Set
// Shared between `hosts/web` (WebGPU) and `hosts/native` (wgpu-native).
// Outputs linear HDR color into an `rgba16float` target (composited with bloom + FXAA + ACES in postfx.wgsl).

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  lightViewProjFar: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  // xyz: direction to the sun, w: shadow filter rotated per pixel (0|1)
  sunDir: vec4<f32>,
  // x: gridMode (0 = contours+grid, 1 = wireframe+contours, 2 = clean)
  // y: cellSize, z: minHeight, w: maxHeight
  terrainParams: vec4<f32>,
  // x: losOverlayAlpha, y: timeSec, z: fogStart, w: fogEnd
  fxParams: vec4<f32>,
  // x: originX, y: originZ, z: fieldWidthWorld, w: fieldDepthWorld
  fieldBounds: vec4<f32>,
  // x: shadowStrength (0..1), y: shadowBias, z: fogOfWarEnabled (0|1), w: point lights in `lights`
  pbrParams: vec4<f32>,
  // x: waterLevel (-1.8), y: 0 for no water, 1 to shade it onto the ground under it, 2 when `water_fs`
  // draws its surface
  // zw: projection terms P10 and P14, for `linear_depth`
  extraParams: vec4<f32>,
  // Grid over the ground that lists the lights reaching each cell: xy: its origin, z: cells per metre
  // w: height of the land beyond the map
  lightGrid: vec4<f32>,
  // x: wetness, y: snow cover, z: daylight (1 by day, which keeps the terrain lines as they are),
  // w: how much of the rain and snow shows from where the camera is
  weather: vec4<f32>,
  // xyz: middle of the box rain and snow fall in, w: metres a pixel covers at one metre from the camera, set in any weather
  precipitation: vec4<f32>,
  // xy: wind over the ground (x, z) in m/s, zw: metres it has carried rain and snow
  wind: vec4<f32>,
  // xyz: direction lightning comes from, w: how bright it is now
  flash: vec4<f32>,
  // Data-driven biome & atmosphere palette (16 x vec4<f32>, offsets 112..175)
  fogColor: vec4<f32>,
  // w: share of the sky that clouds cover, 0 for a sky without any
  sunRadiance: vec4<f32>,
  // w: how much of the sun a cloud takes away
  sunWarmth: vec4<f32>,
  // w: how thick mist is at its level, per metre of sight, 0 for none
  skyZenith: vec4<f32>,
  // w: 1 / the metres above its level over which mist thins to a third
  skyHorizon: vec4<f32>,
  // w: level of the mist
  groundBounce: vec4<f32>,
  // w of the six terrain colours: the water's deep colour (loam, grass, dark rock) and its shallow one
  terrainLoam: vec4<f32>,
  terrainGrass: vec4<f32>,
  terrainRockDark: vec4<f32>,
  terrainRockLight: vec4<f32>,
  terrainRidgeBase: vec4<f32>,
  terrainCrest: vec4<f32>,
  // rgb: dark boulder rock tone, w: upward-facing lichen blend strength
  boulderDark: vec4<f32>,
  // w here and in foliagePrimary: metres (x, z) the wind has carried the clouds
  boulderLight: vec4<f32>,
  foliagePrimary: vec4<f32>,
  // w: height of the mountains beyond the map, 0 for nothing there but sky
  foliageSecondary: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowSampler: sampler_comparison;
@group(0) @binding(2) var shadowMap: texture_depth_2d_array;
@group(0) @binding(3) var fowSampler: sampler;
@group(0) @binding(4) var fowMap: texture_2d<f32>;

// A point light or spotlight. `packLight` in `hosts/web/src/lights.ts` writes it.
struct Light {
  // xyz: world position, w: radius
  posRadius: vec4<f32>,
  // rgb: linear color, w: intensity
  color: vec4<f32>,
  // The light reaches a place by `clamp(dot(fromLight, xyz) - w, 0, 1)`: 1 for all without a cone
  cone: vec4<f32>,
}
@group(0) @binding(5) var<storage, read> lights: array<Light>;
// Per grid cell `offset | count << 24`, then the light indices those offsets point at
@group(0) @binding(6) var<storage, read> lightCells: array<u32>;
// How thick clouds are, in even shares from 0 to 1. `bakeCloudMap` in `hosts/web/src/clouds.ts` makes it.
@group(0) @binding(7) var cloudMap: texture_2d<f32>;
@group(0) @binding(8) var cloudSampler: sampler;
// The sky blurred for each roughness, and last the light on a matte surface, drawn by `environment.wgsl`. One
// texel with one level where there is none (`environment.ts`).
@group(0) @binding(11) var envMap: texture_cube<f32>;

@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var auxTexture: texture_2d<f32>;
@group(1) @binding(2) var normalTexture: texture_2d<f32>;
@group(1) @binding(3) var mrTexture: texture_2d<f32>;
@group(1) @binding(4) var emissiveTexture: texture_2d<f32>;

struct UnitMaterial {
  // 1 when `auxTexture` is the asset's own albedo map: its colours are final, with no part colours, and
  // the team's only where `teamColor` asks for them
  hasAlbedoMap: u32,
  // What takes the team's colour in the brightness of the texture: 0 nothing, 1 everything, 2 by its alpha
  teamColor: u32,
  // How much the red of `mrTexture` darkens corners, 0 when it means nothing (glTF's occlusion strength)
  occlusion: f32,
}
@group(1) @binding(5) var<uniform> unitMaterial: UnitMaterial;

// Opaque scene depth for the VFX pass, which has no depth attachment of its own.
@group(1) @binding(0) var sceneDepthTex: texture_depth_2d;

// `evaluatePoseBanks` in `hosts/web/src/renderer.ts` writes it.
struct SkinPalette {
  // 16 pose banks of 64 joints: (clip idle|walk|fire|die) * 4 + phase bucket (0|25|50|75% of the clip)
  joints: array<mat4x4<f32>, 1024>,
  // Per bank, xyz: where the turret bone is in that pose. w: 0 when the skeleton has none, 1 when it has,
  // 2 when it has one and the model has no fire clip
  turrets: array<vec4<f32>, 16>,
  // x, y: how far one walk and one run cycle take the body in the model's own units, z: how far the feet
  // are from the axis it turns about, w: 1 when it walks by distance, 0 when by the clock or not at all
  gait: vec4<f32>,
  // x: furthest a foot moves to reach its ground, in the model's own units; 0 turns fitting off
  ground: vec4<f32>,
  // `writeStridePoses`: STRIDE_POSES evenly spaced poses of the walk cycle, then as many of the run
  strideJoints: array<mat4x4<f32>, 2048>,
  strideTurrets: array<vec4<f32>, 32>,
}
@group(2) @binding(0) var<storage, read> skin: SkinPalette;

// One unit, 48 bytes. `UnitPacker` in `hosts/web/src/gpu_cull.ts` writes it; cull_compute.wgsl reads it too.
struct UnitPacked {
  // xyz: world position, w: hull yaw
  posYaw: vec4<f32>,
  // xyz: scale, w: turret yaw (a world azimuth)
  scaleTurret: vec4<f32>,
  // x: primary rgb + hp, y: accent rgb + recoil (unorm8x4 each)
  // z: meshKind (low 16 bits) | flags << 16 | vet << 24
  // w: suppression (unorm, low 8 bits) | lean x << 8 | lean z << 20 (snorm of 12 bits each)
  bits: vec4<u32>,
}

// Previous-tick unit pose aligned to the current tick's slot order for GPU-side 144Hz interpolation.
struct UnitPrevPose {
  // xyz: previous world position, w: previous hull yaw
  posYaw: vec4<f32>,
  // x: previous turret yaw, yz: previous lean, w: where the unit is in its stride now, 0..1 of a cycle,
  // plus its walk to run blend in whole eighths (`StrideOdometer` in `hosts/web/src/gait.ts`)
  turretLean: vec4<f32>,
}

@group(3) @binding(0) var<storage, read> units: array<UnitPacked>;
@group(3) @binding(1) var<storage, read> prevUnits: array<UnitPrevPose>;
// Height of the terrain at each corner of its cells, for the legs of skinned units
@group(3) @binding(2) var unitGround: texture_2d<f32>;

const PI: f32 = 3.14159265;
const TWO_PI: f32 = 6.28318531;

fn lerp_angle(prev: f32, curr: f32, alpha: f32) -> f32 {
  var delta = curr - prev;
  if (delta > PI || delta < -PI) {
    delta -= TWO_PI * round(delta / TWO_PI);
  }
  return prev + delta * alpha;
}

struct UnitState {
  pos: vec3<f32>,
  yaw: f32,
  scale: vec3<f32>,
  turretYaw: f32,
  primary: vec3<f32>,
  hpFrac: f32,
  accent: vec3<f32>,
  recoil: f32,
  flags: u32,
  vetLevel: f32,
  suppression: f32,
  // World x and z of the hull's up vector
  lean: vec2<f32>,
}

fn load_unit(index: u32) -> UnitState {
  let u = units[index];
  let primaryHp = unpack4x8unorm(u.bits.x);
  let accentRecoil = unpack4x8unorm(u.bits.y);
  var out: UnitState;
  out.pos = u.posYaw.xyz;
  out.yaw = u.posYaw.w;
  out.scale = u.scaleTurret.xyz;
  out.turretYaw = u.scaleTurret.w;
  // Shifted up and back down as signed numbers, which spreads the sign
  out.lean = vec2<f32>(vec2<i32>(vec2<u32>(u.bits.w << 12u, u.bits.w)) >> vec2<u32>(20u)) / 2047.0;
  // Sub-tick interpolation alpha lives in frame.fogColor.w (1.0 = exact latest tick).
  let alpha = frame.fogColor.w;
  if (alpha < 0.999) {
    let prev = prevUnits[index];
    out.pos = mix(prev.posYaw.xyz, out.pos, alpha);
    out.yaw = lerp_angle(prev.posYaw.w, out.yaw, alpha);
    out.turretYaw = lerp_angle(prev.turretLean.x, out.turretYaw, alpha);
    out.lean = mix(prev.turretLean.yz, out.lean, alpha);
  }
  out.primary = primaryHp.rgb;
  out.hpFrac = primaryHp.a;
  out.accent = accentRecoil.rgb;
  out.recoil = accentRecoil.a;
  out.flags = (u.bits.z >> 16u) & 0xffu;
  out.vetLevel = f32(u.bits.z >> 24u);
  out.suppression = unpack4x8unorm(u.bits.w).x;
  return out;
}

// ============================================================================
// Shared PBR, PCF Soft Shadows, Dynamic Point Lights & Fog-of-War Helpers
// ============================================================================

fn world_to_field_uv(worldPos: vec3<f32>) -> vec2<f32> {
  return vec2<f32>(
    clamp((worldPos.x - frame.fieldBounds.x) / max(frame.fieldBounds.z, 1.0), 0.0, 1.0),
    clamp((worldPos.z - frame.fieldBounds.y) / max(frame.fieldBounds.w, 1.0), 0.0, 1.0),
  );
}

fn apply_fog_of_war(color: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  if (frame.pbrParams.z < 0.5) {
    return color;
  }
  let vis = textureSampleLevel(fowMap, fowSampler, world_to_field_uv(worldPos), 0.0).r;
  let luma = dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
  let desat = vec3<f32>(luma * 0.90, luma * 0.96, luma * 1.08);
  // 0.0 = Unexplored (0.12 deep shroud), 0.5 = Explored (0.48 desaturated fog), 1.0 = Visible (1.0 clear)
  let exploredT = smoothstep(0.12, 0.42, vis);
  let visibleT = smoothstep(0.62, 0.92, vis);
  let shroudCol = mix(desat, vec3<f32>(0.015, 0.025, 0.045), 0.45) * 0.12;
  let foggedCol = mix(color, desat, 0.55) * 0.48;
  let midCol = mix(shroudCol, foggedCol, exploredT);
  return mix(midCol, color, visibleT);
}

// ============================================================================
// Clouds and air
// ============================================================================

// Height of the clouds, and metres of sky their picture covers (`CLOUD_TILE` in `clouds.ts`)
const CLOUD_HEIGHT: f32 = 420.0;
const CLOUD_TILE: f32 = 1600.0;

/// Where in the clouds' picture the place `xz` of their layer is.
fn cloud_uv(xz: vec2<f32>) -> vec2<f32> {
  return (xz - vec2<f32>(frame.boulderLight.w, frame.foliagePrimary.w)) / CLOUD_TILE;
}

/// What `cloud_sunlight` last found, for the ground to dim the sky's light by without reading twice.
var<private> cloudLit: f32 = 1.0;

/// 1 by day, 0 once the sun is down.
fn daylight_share() -> f32 {
  return clamp((frame.weather.z - 0.25) / 0.75, 0.0, 1.0);
}

/// Share of the sun that clouds leave for a place.
fn cloud_sunlight(pos: vec3<f32>) -> f32 {
  let cover = frame.sunRadiance.w;
  if (cover <= 0.0) {
    return 1.0;
  }
  // A low sun would throw the clouds' shadows from far outside the valley, stretched out of shape
  let sun = normalize(frame.sunDir.xyz);
  let over = pos.xz + sun.xz * ((CLOUD_HEIGHT - pos.y) / max(sun.y, 0.3));
  // The picture is laid finer than in the sky, so that one view of the ground holds several shadows and
  // their edges pass across it. A whole number of times, or they would jump where the drift wraps. The
  // blurred level keeps the edges soft.
  let thick = textureSampleLevel(cloudMap, cloudSampler, cloud_uv(over) * 4.0, 2.0).r;
  // By moonlight the same shadows would be black holes
  let shade = frame.sunWarmth.w * mix(0.45, 1.0, daylight_share());
  cloudLit = 1.0 - shade * smoothstep(1.0 - cover - 0.04, 1.0 - cover + 0.08, thick);
  return cloudLit;
}

/// 0 by day, dawn and dusk, 1 once the sun is gone and its glow has left the sky. The moon is as bright as
/// a low sun, so the light from above cannot tell.
fn night_share() -> f32 {
  let glow = dot(frame.skyHorizon.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  return (1.0 - smoothstep(0.25, 0.45, frame.weather.z)) * (1.0 - smoothstep(0.055, 0.095, glow));
}

/// Share of what is at `pos`, `dist` metres away, that mist hides. It is thickest at its level and thins
/// with height, so a valley fills with it while the hills stand clear.
fn mist_share(pos: vec3<f32>, dist: f32) -> f32 {
  let density = frame.skyZenith.w;
  if (density <= 0.0) {
    return 0.0;
  }
  let thinning = frame.skyHorizon.w;
  // Mist met on a straight way from one height to another. Below its level it gets no thicker.
  let eye = max(frame.cameraPos.y - frame.groundBounce.w, 0.0) * thinning;
  let end = max(pos.y - frame.groundBounce.w, 0.0) * thinning;
  let rise = end - eye;
  let mean = select(exp(-eye) * (1.0 - 0.5 * rise), (exp(-eye) - exp(-end)) / rise, abs(rise) > 0.01);
  return 1.0 - exp(-density * dist * mean);
}

/// The colour of lit air looking along `dir`: brighter toward the sun.
fn air_color(dir: vec3<f32>) -> vec3<f32> {
  let sunDot = max(dot(dir, normalize(frame.sunDir.xyz)), 0.0);
  return frame.fogColor.rgb + frame.sunWarmth.rgb * (0.5 * sunDot * sunDot * sunDot * sunDot);
}

/// `color` as it looks from `dist` metres away. `share` is how much of it the furthest fog hides.
fn through_air(color: vec3<f32>, pos: vec3<f32>, dist: f32, share: f32) -> vec3<f32> {
  let fogged = mix(color, frame.fogColor.rgb, smoothstep(frame.fxParams.z, frame.fxParams.w, dist) * share);
  let mist = mist_share(pos, dist);
  if (mist <= 0.0) {
    return fogged;
  }
  return mix(fogged, air_color((pos - frame.cameraPos.xyz) / max(dist, 1e-4)), mist);
}

/// The same as a share of `fogColor`, for what gets its colour later.
fn air_share(pos: vec3<f32>, dist: f32, share: f32) -> f32 {
  return 1.0 - (1.0 - smoothstep(frame.fxParams.z, frame.fxParams.w, dist) * share) * (1.0 - mist_share(pos, dist));
}

// Nine points spread over the unit disk, no two of them close together
const POISSON_DISK = array<vec2<f32>, 9>(
  vec2<f32>(0.0, 0.0),
  vec2<f32>(-0.326, -0.606),
  vec2<f32>(-0.840, -0.174),
  vec2<f32>(-0.596, 0.457),
  vec2<f32>(0.103, 0.667),
  vec2<f32>(0.262, -0.895),
  vec2<f32>(0.507, -0.264),
  vec2<f32>(0.796, 0.397),
  vec2<f32>(-0.213, 0.967),
);
// Filter radius in shadow-map texels
const SHADOW_FILTER_TEXELS: f32 = 1.9;

// Jimenez interleaved gradient noise: 0..1 per pixel, evenly spread within any small block of pixels
fn interleaved_gradient_noise(pixel: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(pixel, vec2<f32>(0.06711056, 0.00583715))));
}

// How one cascade sees a surface: where the point lies in the map and how deep, how that depth changes
// across the map over the surface, and how far off the surface to compare.
struct ShadowReceiver {
  uv: vec2<f32>,
  depth: f32,
  slope: vec2<f32>,
}

fn shadow_receiver(lightViewProj: mat4x4<f32>, worldPos: vec3<f32>, worldNormal: vec3<f32>) -> ShadowReceiver {
  // The rows of the matrix are the light's axes, over half the map's width and over its depth
  let m = transpose(lightViewProj);
  let perMetre = length(m[0].xyz);
  let perDepth = length(m[2].xyz);
  let texel = 2.0 / (perMetre * f32(textureDimensions(shadowMap).x));
  let toLight = -m[2].xyz / perDepth;
  let normal = vec3<f32>(dot(m[0].xyz, worldNormal) / perMetre, dot(m[1].xyz, worldNormal) / perMetre, dot(toLight, worldNormal));
  // Metres toward the light for every metre across it, over the surface
  let rise = clamp(-normal.xy / max(normal.z, 0.05), vec2<f32>(-3.0), vec2<f32>(3.0));
  // The slope takes care of the samples; what is left is how coarse the map itself is
  let lift = texel * (0.4 + 0.8 * length(rise));
  let clip = lightViewProj * vec4<f32>(worldPos + worldNormal * (0.02 + texel * 0.35), 1.0);
  var out: ShadowReceiver;
  out.uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  out.depth = clip.z - lift * perDepth;
  out.slope = vec2<f32>(-rise.x, rise.y) * (2.0 * perDepth / perMetre);
  return out;
}

fn sample_cascade_pcf(at: ShadowReceiver, layer: u32, rotation: vec2<f32>) -> f32 {
  // 2-layer depth array: layer 0 = near cascade (updated every frame), layer 1 = far cascade (30 Hz)
  let texel = 1.0 / vec2<f32>(textureDimensions(shadowMap));
  let halfTexel = texel * 0.5;
  let uvMin = halfTexel;
  let uvMax = vec2<f32>(1.0) - halfTexel;

  var vis = 0.0;
  for (var i: u32 = 0u; i < 9u; i = i + 1u) {
    let p = POISSON_DISK[i];
    let rotated = vec2<f32>(p.x * rotation.x - p.y * rotation.y, p.x * rotation.y + p.y * rotation.x);
    let offset = rotated * texel * SHADOW_FILTER_TEXELS;
    let depth = clamp(at.depth + dot(at.slope, offset), 0.0, 1.0);
    vis += textureSampleCompareLevel(shadowMap, shadowSampler, clamp(at.uv + offset, uvMin, uvMax), layer, depth);
  }
  return vis / 9.0;
}

fn sample_shadow_pcf(worldPos: vec3<f32>, worldNormal: vec3<f32>, pixel: vec2<f32>) -> f32 {
  let angle = interleaved_gradient_noise(pixel) * 2.0 * PI * frame.sunDir.w;
  let rotation = vec2<f32>(cos(angle), sin(angle));

  // Cascade 0 around what the camera looks at, cascade 1 over the whole field. Only the one that shows is
  // read, except where the near one fades into the far one close to its edge ([0.80..0.95] NDC).
  let near = shadow_receiver(frame.lightViewProj, worldPos, worldNormal);
  let nearMaxNdc = max(abs(near.uv.x - 0.5), abs(near.uv.y - 0.5)) * 2.0;
  let inNearDepth = select(0.0, 1.0, near.depth >= 0.0 && near.depth <= 1.0);
  let nearWeight = (1.0 - smoothstep(0.80, 0.95, nearMaxNdc)) * inNearDepth;
  var visNear = 1.0;
  if (nearWeight > 0.0) { visNear = sample_cascade_pcf(near, 0u, rotation); }
  var visFarFaded = 1.0;
  if (nearWeight < 1.0) {
    let far = shadow_receiver(frame.lightViewProjFar, worldPos, worldNormal);
    let farEdgeDist = min(min(far.uv.x, 1.0 - far.uv.x), min(far.uv.y, 1.0 - far.uv.y));
    let farBorderFade = smoothstep(0.0, 0.055, farEdgeDist) * select(0.0, 1.0, far.depth >= 0.0 && far.depth <= 1.0);
    if (farBorderFade > 0.0) { visFarFaded = mix(1.0, sample_cascade_pcf(far, 1u, rotation), farBorderFade); }
  }

  let shadowFactor = mix(visFarFaded, visNear, nearWeight);
  return mix(1.0, shadowFactor, frame.pbrParams.x) * cloud_sunlight(worldPos);
}

// Below a roughness of 0.29 this cuts off the peak of a highlight, and with it up to all of its light. Water and
// the engine's own models are tuned to that. `unit_fs` lowers it for glTF materials, whose gloss has to be true.
var<private> ggxFloor: f32 = 1e-4;

fn ggx_distribution(ndh: f32, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, ggxFloor);
}

fn smith_geometry(ndv: f32, ndl: f32, roughness: f32) -> f32 {
  let k = ((roughness + 1.0) * (roughness + 1.0)) * 0.125;
  let gv = ndv / (ndv * (1.0 - k) + k);
  let gl = ndl / (ndl * (1.0 - k) + k);
  return gv * gl;
}

fn fresnel_schlick(cosTheta: f32, f0: vec3<f32>) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

fn fresnel_schlick_roughness(cosTheta: f32, f0: vec3<f32>, roughness: f32) -> vec3<f32> {
  return f0 + (max(vec3<f32>(1.0 - roughness), f0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Roughness that also covers how much the surface bends inside one pixel. Without it a small or distant glossy
// surface sparkles, as its highlight falls between the pixels. `normalSpread` is the squared change of the
// normal over a pixel, `mapLength` the length of the sampled normal map: its mip levels average normals that
// point apart, which makes them shorter. Hardly visible on matte surfaces, whose highlight is wider than that.
// Both follow the usual methods (Kaplanyan and Tokuyoshi, Toksvig), but those assume highlights without GGX's
// long tail and blur too much: 0.1 and 0.25 come closest to supersampled pictures of gold at 20 to 150 m.
fn antialiased_roughness(roughness: f32, normalSpread: f32, mapLength: f32) -> f32 {
  // 8 bits per channel alone can shorten a normal by 0.007
  let mapSpread = max(1.0 - mapLength - 0.007, 0.0) / max(mapLength, 0.1);
  let a = roughness * roughness;
  return sqrt(sqrt(min(a * a + min(0.1 * normalSpread + 0.25 * mapSpread, 0.18), 1.0)));
}

fn has_env_map() -> bool {
  return textureNumLevels(envMap) > 1u;
}

// Level of `envMap` for roughness 1; the one after it holds the light on a matte surface
const ENV_ROUGHEST: f32 = 4.0;

// How much of the light from around a surface it mirrors, by the angle it is seen at and its roughness: Karis'
// fit to the split-sum table, which is within a few hundredths of it and needs no texture. Light that a rough
// surface would bounce twice is given back, so that rough metal does not lose brightness.
fn env_brdf(f0: vec3<f32>, roughness: f32, ndv: f32) -> vec3<f32> {
  let r = roughness * vec4<f32>(-1.0, -0.0275, -0.572, 0.022) + vec4<f32>(1.0, 0.0425, 1.04, -0.04);
  let a004 = min(r.x * r.x, exp2(-9.28 * ndv)) * r.x + r.y;
  let ab = vec2<f32>(-1.04, 1.04) * a004 + r.zw;
  return (f0 * ab.x + vec3<f32>(ab.y)) * (vec3<f32>(1.0) + f0 * (1.0 / clamp(ab.x + ab.y, 0.05, 1.0) - 1.0));
}

// Light arriving from around `dir`, averaged over a lobe that widens with `roughness`, and at roughness 1 the
// light on a matte surface. Read from `envMap` where there is one; else two colours of sky stand in for it, and
// `sunVis` shadows the sun's own glow.
fn eval_sky_ibl(dir: vec3<f32>, roughness: f32, sunVis: f32) -> vec3<f32> {
  if (has_env_map()) {
    let level = select(roughness * ENV_ROUGHEST, ENV_ROUGHEST + 1.0, roughness >= 1.0);
    // Lightning is gone before the cube could be drawn again
    return textureSampleLevel(envMap, cloudSampler, dir, level).rgb + vec3<f32>(0.5, 0.58, 0.8) * (0.3 * frame.flash.w);
  }
  let sun = normalize(frame.sunDir.xyz);
  let blur = mix(0.05, 0.75, roughness);

  let zenithT = smoothstep(0.0, mix(0.7, 2.2, roughness), dir.y);
  var sky = mix(frame.skyHorizon.rgb * 1.3, frame.skyZenith.rgb * 2.2, zenithT);

  // Warm haze hugs the horizon and is strongest below the sun
  let flatLen = max(length(dir.xz) * length(sun.xz), 1e-4);
  let towardSun = 0.5 + 0.5 * dot(dir.xz, sun.xz) / flatLen;
  let haze = exp(-abs(dir.y) * mix(7.0, 1.6, roughness)) * mix(1.0, 0.45, roughness);
  sky += frame.sunWarmth.rgb * haze * (0.12 + 0.38 * towardSun * towardSun);

  // The same sun energy spread over a wider lobe is dimmer
  let sunDot = max(dot(dir, sun), 0.0);
  sky += frame.sunWarmth.rgb * (pow(sunDot, mix(24.0, 2.0, roughness)) * mix(0.9, 0.12, roughness) * sunVis);
  sky += frame.sunRadiance.rgb * (pow(sunDot, mix(420.0, 12.0, roughness)) * mix(1.6, 0.0, sqrt(roughness)) * sunVis);

  return mix(frame.groundBounce.rgb, sky, smoothstep(-blur, blur, dir.y));
}

const LIGHT_GRID: i32 = 64;

/// `offset | count << 24` of the lights that reach the cell of the ground below or above a place.
fn light_cell(worldPos: vec3<f32>) -> u32 {
  if (frame.pbrParams.w < 0.5) {
    return 0u;
  }
  let cell = clamp(
    vec2<i32>(floor((worldPos.xz - frame.lightGrid.xy) * frame.lightGrid.z)),
    vec2<i32>(0),
    vec2<i32>(LIGHT_GRID - 1),
  );
  return lightCells[cell.y * LIGHT_GRID + cell.x];
}

/// How much of a light's cone a place is in, from the direction from the place to the light.
fn cone_share(light: Light, toLight: vec3<f32>) -> f32 {
  return smoothstep(0.0, 1.0, clamp(dot(-toLight, light.cone.xyz) - light.cone.w, 0.0, 1.0));
}

// ============================================================================
// Lamp shadows (`hosts/web/src/light_shadows.ts`): a few point lights and
// spotlights each have a layer of `lampShadowMap` with what stands in their light
// ============================================================================

// Where a layer looks from, as `writeTile` packs it
struct LampTile {
  // xyz: the eye, w: share of the shadows that shows
  origin: vec4<f32>,
  // xyz: the view's right, w: tangent of half its angle
  right: vec4<f32>,
  // xyz: its up, w: texels across a layer
  up: vec4<f32>,
  // xyz: where it looks, w: nearest caster
  forward: vec4<f32>,
  // The depth of what is z ahead is x + y / z
  depth: vec4<f32>,
}

struct LampShadows {
  // A byte per light of `lights`: 0 for no shadows, else its layer + 1
  slots: array<vec4<u32>, 64>,
  tiles: array<LampTile, 8>,
}

@group(0) @binding(9) var<uniform> lampShadows: LampShadows;
@group(0) @binding(10) var lampShadowMap: texture_depth_2d_array;

/// How much of a light of `lights` a surface gets, 0 in the full shadow of something. `n` is the
/// surface's normal without the detail of its normal map.
fn lamp_shadow(light: u32, worldPos: vec3<f32>, n: vec3<f32>) -> f32 {
  let packed = lampShadows.slots[light >> 4u][(light >> 2u) & 3u];
  let slot = (packed >> ((light & 3u) * 8u)) & 0xffu;
  if (slot == 0u) {
    return 1.0;
  }
  let tile = lampShadows.tiles[slot - 1u];
  let rel = worldPos - tile.origin.xyz;
  let ahead = dot(rel, tile.forward.xyz);
  if (ahead <= tile.forward.w) {
    return 1.0;
  }
  let tanHalf = tile.right.w;
  let at = vec2<f32>(dot(rel, tile.right.xyz), dot(rel, tile.up.xyz)) / (ahead * tanHalf);
  let edge = max(abs(at.x), abs(at.y));
  if (edge >= 1.0) {
    return 1.0;
  }
  // Metres a texel covers here. The surface is lifted off itself by about one, and a little toward the light.
  let texel = 2.0 * tanHalf * ahead / tile.up.w;
  let lifted = rel + n * (0.02 + texel * 1.2) - normalize(rel) * (0.02 + texel * 0.5);
  let liftedAhead = dot(lifted, tile.forward.xyz);
  let height = dot(n, lifted);
  var vis = 0.0;
  for (var i: u32 = 0u; i < 5u; i = i + 1u) {
    // The middle and the four corners a texel out
    var offset = vec2<f32>(0.0);
    if (i > 0u) {
      offset = vec2<f32>(select(-1.0, 1.0, (i & 1u) == 1u), select(-1.0, 1.0, i > 2u));
    }
    let ndc = vec2<f32>(dot(lifted, tile.right.xyz), dot(lifted, tile.up.xyz)) / (liftedAhead * tanHalf)
      + offset * (2.0 / tile.up.w);
    // Where the ray through this tap meets the surface's plane, so that slopes do not shade themselves
    let ray = tile.forward.xyz + (tile.right.xyz * ndc.x + tile.up.xyz * ndc.y) * tanHalf;
    let facing = dot(n, ray);
    var z = liftedAhead;
    if (abs(facing) > 0.05 * length(ray)) {
      z = clamp(height / facing, liftedAhead - 6.0 * texel, liftedAhead + 6.0 * texel);
    }
    let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    vis += textureSampleCompareLevel(lampShadowMap, shadowSampler, uv, slot - 1u, tile.depth.x + tile.depth.y / z);
  }
  let shows = tile.origin.w * (1.0 - smoothstep(0.85, 1.0, edge));
  return mix(1.0, vis * 0.2, shows);
}

fn eval_point_lights(
  worldPos: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  n: vec3<f32>,
  viewDir: vec3<f32>,
  surfaceNormal: vec3<f32>,
) -> vec3<f32> {
  let cell = light_cell(worldPos);
  let count = cell >> 24u;
  if (count == 0u) {
    return vec3<f32>(0.0);
  }
  let first = cell & 0xffffffu;
  let r = clamp(roughness, 0.08, 0.96);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  var accum = vec3<f32>(0.0);

  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let index = lightCells[first + i];
    let light = lights[index];
    let toL = light.posRadius.xyz - worldPos;
    let distSq = dot(toL, toL);
    let radius = light.posRadius.w;
    if (distSq >= radius * radius) {
      continue;
    }
    let dist = sqrt(max(distSq, 1e-5));
    let lDir = toL / dist;
    let ndl = max(dot(n, lDir), 0.0);
    if (ndl <= 0.0001) {
      continue;
    }
    let falloff = clamp(1.0 - dist / radius, 0.0, 1.0);
    var atten = (falloff * falloff) / (1.0 + distSq * 0.045) * cone_share(light, lDir);
    if (atten <= 0.0) {
      continue;
    }
    atten *= lamp_shadow(index, worldPos, surfaceNormal);
    let hVec = normalize(lDir + viewDir);
    let ndh = max(dot(n, hVec), 0.0);
    let D = ggx_distribution(ndh, r);
    let F = fresnel_schlick(max(dot(hVec, viewDir), 0.0), f0);
    let spec = D * F * 0.25;
    let kd = (vec3<f32>(1.0) - F) * (1.0 - metallic);
    accum += (kd * albedo / PI + spec) * light.color.rgb * (light.color.w * atten * ndl);
  }
  return accum;
}

/// Wet and snowed-over surfaces. `up` is the y of the normal, `noise` 0..1 breaks the snow into patches,
/// and `wet` is the share of the weather's water the surface takes. Returns albedo and roughness.
fn weathered(albedo: vec3<f32>, roughness: f32, up: f32, noise: f32, wet: f32, snow: f32) -> vec4<f32> {
  var out = vec4<f32>(albedo, roughness);
  let water = frame.weather.x * wet;
  if (water > 0.0) {
    // Water runs off what is steep and gathers where the noise is low
    let pooled = water * smoothstep(0.35, 0.9, up);
    out = vec4<f32>(out.rgb * (1.0 - 0.45 * water), mix(out.w, 0.3 + 0.18 * noise, pooled * 0.85));
  }
  let cover = frame.weather.y * snow;
  if (cover > 0.0) {
    let settled = clamp(cover * 1.9 - (1.0 - up) * 2.6 - noise * 0.75, 0.0, 1.0) * smoothstep(0.35, 0.75, up);
    let white = vec3<f32>(0.62, 0.67, 0.76) * (0.9 + 0.2 * noise);
    out = vec4<f32>(mix(out.rgb, white, settled), mix(out.w, 0.72, settled));
  }
  return out;
}

fn eval_pbr_lighting(
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  n: vec3<f32>,
  viewDir: vec3<f32>,
  shadowVis: f32,
  ao: f32,
) -> vec3<f32> {
  let sun = normalize(frame.sunDir.xyz);
  let halfVec = normalize(sun + viewDir);
  let ndl = max(dot(n, sun), 0.0);
  let ndv = max(dot(n, viewDir), 0.001);
  let ndh = max(dot(n, halfVec), 0.0);
  let hdv = max(dot(halfVec, viewDir), 0.0);

  let r = clamp(roughness, 0.06, 0.98);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  let F = fresnel_schlick(hdv, f0);
  let D = ggx_distribution(ndh, r);
  let G = smith_geometry(ndv, ndl, r);

  let spec = (D * G * F) / max(4.0 * ndv * ndl, 1e-4);
  let kd = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  let direct = (kd * albedo / PI + spec) * frame.sunRadiance.rgb * ndl * shadowVis;

  // Sky light: diffuse from around the normal, specular from around the mirror direction
  let envF = fresnel_schlick_roughness(ndv, f0, r);
  let envDiff = eval_sky_ibl(n, 1.0, 0.0);
  let envSpec = eval_sky_ibl(reflect(-viewDir, n), r, shadowVis);
  let envKd = (vec3<f32>(1.0) - envF) * (1.0 - metallic);
  var mirrored = envF;
  if (has_env_map()) {
    // A rough matte surface keeps the sheen it had: the table takes most of it away at grazing angles, which
    // darkens open ground seen from low down
    mirrored = mix(env_brdf(f0, r, ndv), envF, smoothstep(0.35, 0.8, r) * (1.0 - metallic));
  }
  let ibl = (envKd * albedo * envDiff * 0.95 + mirrored * envSpec) * ao;

  var lit = direct + ibl;
  if (frame.flash.w > 0.0) {
    lit += albedo * vec3<f32>(0.75, 0.82, 1.0) * (frame.flash.w * max(dot(n, frame.flash.xyz), 0.0));
  }
  return lit;
}

// Procedural hash/value noise for tactile terrain micro-detail normals (no extra texture fetch!)
fn hash21(p: vec2<f32>) -> f32 {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn value_noise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn terrain_detail_fbm(xz: vec2<f32>) -> f32 {
  var v = value_noise(xz * 0.55) * 0.55;
  v += value_noise(xz * 1.75 + vec2<f32>(13.7, 7.1)) * 0.30;
  v += value_noise(xz * 4.5 + vec2<f32>(4.2, 29.3)) * 0.15;
  return v;
}

// Turns turret and barrel vertices (partId >= 1.5) to the aim, about the upright axis through `pivot`, and
// kicks barrels (partId >= 2.5) back along it. The part id of a barrel is 3 plus how far it can go in the
// local space of the mesh; 3 itself stands for 0.45.
fn aim_part_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  partId: f32,
  relYaw: f32,
  recoil: f32,
  pivot: vec3<f32>,
) -> mat2x3<f32> {
  if (partId < 1.5) {
    return mat2x3<f32>(localPos, localNormal);
  }
  let travel = select(partId - 3.0, 0.45, partId == 3.0);
  let kick = select(0.0, recoil * travel, partId >= 2.5);
  let ct = cos(relYaw);
  let st = sin(relYaw);
  let p = localPos - vec3<f32>(pivot.x, 0.0, pivot.z + kick);
  let n = localNormal;
  return mat2x3<f32>(
    vec3<f32>(p.x * ct + p.z * st + pivot.x, p.y, -p.x * st + p.z * ct + pivot.z),
    vec3<f32>(n.x * ct + n.z * st, n.y, -n.x * st + n.z * ct),
  );
}

// Shared local unit turret yaw + barrel recoil + procedural infantry stride bob/sway. `across` is how much
// more the mesh is stretched in x than in z afterwards: turning without regard to it would squash a turret
// that points sideways on a long hull
fn animate_unit_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  partId: f32,
  hullYaw: f32,
  turretYaw: f32,
  recoil: f32,
  instPos: vec3<f32>,
  flags: u32,
  turretPivot: vec3<f32>,
  across: f32,
) -> mat2x3<f32> {
  let relYaw = turretYaw - hullYaw;
  let ct = cos(relYaw);
  let st = sin(relYaw);
  let even = vec3<f32>(across, 1.0, 1.0);
  let aimed = aim_part_local(localPos * even, localNormal / even, partId, relYaw, recoil, turretPivot * even);
  var p = aimed[0];
  var n = aimed[1];
  // Procedural infantry stride bob/sway (FLAG_ON_FOOT) vs vehicle suspension recoil kickback & idle micro-bob
  if ((flags & 8u) != 0u) {
    let localY = max(p.y, 0.0);
    let phase = frame.fxParams.y * 9.0 + instPos.x * 1.7 + instPos.z * 1.3;
    p.y += sin(phase) * 0.06 * localY;
    p.x += cos(phase * 0.5) * 0.035 * localY * across;
  } else if (partId < 0.5 || partId >= 1.15) {
    // Sprung vehicle mass (chassis, glacis, turret, barrel — keeping tracks partId=1.0 planted on terrain)
    let idlePhase = frame.fxParams.y * 5.2 + instPos.x * 0.9 + instPos.z * 1.1;
    p.y += sin(idlePhase) * 0.008;
    if (recoil > 0.01) {
      // Crisp hull recoil kickback pitch along the turret's firing axis around suspension pivot y=0.18
      let pitch = clamp(recoil, 0.0, 1.2) * 0.11;
      let cp = cos(pitch);
      let sp = sin(pitch);
      let pivotY = 0.18;
      let dy = p.y - pivotY;
      let along = p.x * st + p.z * ct;
      let alongNew = along * cp - dy * sp;
      let pDelta = alongNew - along;
      p = vec3<f32>(p.x + pDelta * st, pivotY + along * sp + dy * cp, p.z + pDelta * ct);

      let nAlong = n.x * st + n.z * ct;
      let nAlongNew = nAlong * cp - n.y * sp;
      let nDelta = nAlongNew - nAlong;
      n = normalize(vec3<f32>(n.x + nDelta * st, nAlong * sp + n.y * cp, n.z + nDelta * ct));
    }
  }
  return mat2x3<f32>(p / even, n * even);
}

// First joint matrix of the pose bank a unit is in. `selectUnitAnimation` in `hosts/web/src/clips.ts`
// makes the same choice for the skeleton gizmos. A model with a turret bone (`turretMode` > 0) keeps
// walking while it fires, as its turret and barrels then move by themselves.
fn anim_bank(flags: u32, hpFrac: f32, recoil: f32, turretMode: f32) -> u32 {
  var clipSlot = 0u; // idle
  if (hpFrac <= 0.01) {
    clipSlot = 3u; // die
  } else if (((flags & 16u) != 0u || recoil > 0.15) && turretMode < 1.5 && (turretMode < 0.5 || (flags & 32u) == 0u)) {
    clipSlot = 2u; // fire
  } else if ((flags & 32u) != 0u) {
    clipSlot = 1u; // walk
  }
  let phase = (flags >> 6u) & 3u;
  return clipSlot * 4u + phase;
}

const STRIDE_POSES: u32 = 16u;
// Banks from here on are stride poses, numbered after the 16 that play by the clock
const STRIDE_BANK: u32 = 16u;

fn joint_matrix(bank: u32, joint: u32) -> mat4x4<f32> {
  if (bank < STRIDE_BANK) {
    return skin.joints[bank * 64u + joint];
  }
  return skin.strideJoints[(bank - STRIDE_BANK) * 64u + joint];
}

fn bank_skin_matrix(bank: u32, j: vec4<u32>, w: vec4<f32>) -> mat4x4<f32> {
  return joint_matrix(bank, j.x) * w.x + joint_matrix(bank, j.y) * w.y +
    joint_matrix(bank, j.z) * w.z + joint_matrix(bank, j.w) * w.w;
}

// 4-bone linear-blend GPU skeletal skinning in local mesh space
fn skin_vertex_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  skinMat: mat4x4<f32>,
) -> mat2x3<f32> {
  let skinnedPos = (skinMat * vec4<f32>(localPos, 1.0)).xyz;
  let skinMat3 = mat3x3<f32>(skinMat[0].xyz, skinMat[1].xyz, skinMat[2].xyz);
  let rawNorm = skinMat3 * localNormal;
  let nLen = length(rawNorm);
  let skinnedNormal = select(localNormal, rawNorm / nLen, nLen > 1e-5);
  return mat2x3<f32>(skinnedPos, skinnedNormal);
}

// Where a walking unit is between its stride poses: by how far it has come, so its feet do not slide.
// The packed word says where it is at the latest tick, so what it has yet to cover of that tick's way is
// taken off. Returns xy: the two poses of the walk, z: the share of the second, w: the share of the run.
fn stride_pose(index: u32, unit: UnitState) -> vec4<f32> {
  let prev = prevUnits[index];
  let word = prev.turretLean.w;
  let run = floor(word) / 8.0;
  let scale = max(unit.scale.x, max(unit.scale.y, unit.scale.z));
  let stride = max(mix(skin.gait.x, skin.gait.y, run) * scale, 1e-3);
  let now = units[index].posYaw;
  let turn = lerp_angle(prev.posYaw.w, now.w, 1.0) - prev.posYaw.w;
  let left = (length(now.xz - prev.posYaw.xz) + abs(turn) * skin.gait.z * scale) * (1.0 - frame.fogColor.w);
  let at = fract(word - floor(word) - left / stride) * f32(STRIDE_POSES);
  let first = u32(at) % STRIDE_POSES;
  return vec4<f32>(f32(first), f32((first + 1u) % STRIDE_POSES), fract(at), run);
}

// A vertex of a model with a skeleton: posed by its clip, then aimed. Its far LODs are rigid, which their
// vertices say with weights of zero, and move like any other rigid unit.
fn animate_skinned_unit_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  partId: f32,
  joints: vec4<f32>,
  weights: vec4<f32>,
  unit: UnitState,
  unitIndex: u32,
) -> mat2x3<f32> {
  let turretMode = skin.turrets[0].w;
  if (weights.x + weights.y + weights.z + weights.w < 1e-5) {
    return animate_unit_local(
      localPos, localNormal, partId, unit.yaw, unit.turretYaw, unit.recoil, unit.pos, unit.flags, skin.turrets[0].xyz,
      1.0,
    );
  }
  // Joints past the palette stay inside their own bank instead of reading the next pose
  let j = min(vec4<u32>(round(max(joints, vec4<f32>(0.0)))), vec4<u32>(63u));
  let w = weights / (weights.x + weights.y + weights.z + weights.w);
  let bank = anim_bank(unit.flags, unit.hpFrac, unit.recoil, turretMode);
  var skinMat: mat4x4<f32>;
  var pivot = skin.turrets[bank].xyz;
  if (bank / 4u == 1u && skin.gait.w > 0.5) {
    let stride = stride_pose(unitIndex, unit);
    let first = u32(stride.x);
    let second = u32(stride.y);
    skinMat = bank_skin_matrix(STRIDE_BANK + first, j, w) * (1.0 - stride.z) +
      bank_skin_matrix(STRIDE_BANK + second, j, w) * stride.z;
    pivot = skin.strideTurrets[first].xyz;
    if (stride.w > 0.0) {
      let run = bank_skin_matrix(STRIDE_BANK + STRIDE_POSES + first, j, w) * (1.0 - stride.z) +
        bank_skin_matrix(STRIDE_BANK + STRIDE_POSES + second, j, w) * stride.z;
      skinMat = skinMat * (1.0 - stride.w) + run * stride.w;
      pivot = mix(pivot, skin.strideTurrets[STRIDE_POSES + first].xyz, stride.w);
    }
  } else {
    skinMat = bank_skin_matrix(bank, j, w);
  }
  let posed = skin_vertex_local(localPos, localNormal, skinMat);
  if (turretMode < 0.5) {
    return posed;
  }
  // The fire clip has a recoil of its own
  let recoil = select(unit.recoil, 0.0, bank / 4u == 2u);
  return aim_part_local(posed[0], posed[1], partId, unit.turretYaw - unit.yaw, recoil, pivot);
}

// Legs are only fitted near the camera, where a foot off the ground shows
const GROUND_FIT_FADE: f32 = 70.0;
const GROUND_FIT_END: f32 = 95.0;

// Height of the drawn terrain at a world x and z, on the same two triangles a cell that it is split into
fn ground_height(xz: vec2<f32>) -> f32 {
  let last = vec2<i32>(textureDimensions(unitGround)) - 1;
  let at = clamp((xz - frame.fieldBounds.xy) / frame.terrainParams.y, vec2<f32>(0.0), vec2<f32>(last));
  let cell = min(vec2<i32>(at), last - 1);
  let f = at - vec2<f32>(cell);
  let h10 = textureLoad(unitGround, cell + vec2<i32>(1, 0), 0).x;
  let h01 = textureLoad(unitGround, cell + vec2<i32>(0, 1), 0).x;
  if (f.x + f.y <= 1.0) {
    let h00 = textureLoad(unitGround, cell, 0).x;
    return h00 + (h10 - h00) * f.x + (h01 - h00) * f.y;
  }
  let h11 = textureLoad(unitGround, cell + vec2<i32>(1, 1), 0).x;
  return h11 + (h01 - h11) * (1.0 - f.x) + (h10 - h11) * (1.0 - f.y);
}

// How far to move a leg vertex up or down so that its foot stands on the ground under it. `height` is how
// high the pose has it over the unit's base, so a lifted foot stays lifted, and the base is wherever the
// hull's lean has put it, which is therefore not counted twice. A unit well off the ground under its
// middle, such as a flyer or one on a deck, is left alone.
fn ground_offset(unit: UnitState, worldPos: vec3<f32>, height: f32, follow: f32) -> f32 {
  let reach = skin.ground.x * max(unit.scale.x, max(unit.scale.y, unit.scale.z));
  if (follow <= 0.0 || reach <= 0.0 || textureDimensions(unitGround).x < 2u) {
    return 0.0;
  }
  let near = 1.0 - smoothstep(GROUND_FIT_FADE, GROUND_FIT_END, distance(unit.pos, frame.cameraPos.xyz));
  if (near <= 0.0) {
    return 0.0;
  }
  let standing = 1.0 - smoothstep(reach, 2.0 * reach, abs(unit.pos.y - ground_height(unit.pos.xz)));
  let delta = ground_height(worldPos.xz) - (worldPos.y - height);
  return clamp(delta, -reach, reach) * follow * near * standing;
}

// ============================================================================
// Contact Shadows: a soft dark patch on the ground under every unit that stands on it
// ============================================================================

// The patch reaches this much past the unit's own width and length: a share of them, and metres.
const CONTACT_REACH = vec2<f32>(0.4, 0.35);
const CONTACT_DARKNESS: f32 = 0.55;
// The patch is a fan of four triangles about the unit's middle (`CONTACT_INDICES` in renderer.ts), and
// is flat between those five points of the ground, so the terrain rises through it here and there. It
// is therefore drawn as if this much nearer the camera: metres, and a share of the patch's longer half.
// A ridge thinner than that does not hide it.
const CONTACT_PULL = vec2<f32>(0.4, 0.25);

struct ContactOut {
  @builtin(position) clipPos: vec4<f32>,
  // Metres from the unit's middle, along its width and length
  @location(0) at: vec2<f32>,
  @location(1) @interpolate(flat) half: vec2<f32>,
  @location(2) @interpolate(flat) strength: f32,
}

@vertex
fn contact_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) index: u32) -> ContactOut {
  var corners = array<vec2<f32>, 5>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  );
  var out: ContactOut;
  out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  if (textureDimensions(unitGround).x < 2u) {
    return out;
  }
  let unit = load_unit(index);
  // Nothing under what flies, or is in a tunnel
  let above = abs(unit.pos.y - ground_height(unit.pos.xz));
  out.strength = CONTACT_DARKNESS * (1.0 - smoothstep(0.6, 2.0, above));
  if (out.strength <= 0.0) {
    return out;
  }
  out.half = unit.scale.xz * 0.5;
  let patch_half = out.half * (1.0 + CONTACT_REACH.x) + CONTACT_REACH.y;
  out.at = corners[vid] * patch_half;
  var world = unit.pos + rotate_yaw(vec3<f32>(out.at.x, 0.0, out.at.y), unit.yaw);
  world.y = ground_height(world.xz) + 0.05;
  // Towards the eye by the same share for all five points, which leaves every pixel where it was
  let pull = CONTACT_PULL.x + CONTACT_PULL.y * max(patch_half.x, patch_half.y);
  let share = min(pull / max(distance(unit.pos, frame.cameraPos.xyz), 1.0), 0.3);
  world = mix(world, frame.cameraPos.xyz, share);
  out.clipPos = frame.viewProj * vec4<f32>(world, 1.0);
  return out;
}

@fragment
fn contact_fs(input: ContactOut) -> @location(0) vec4<f32> {
  // Full under the middle of the unit, and gone where the patch ends
  let core = input.half * 0.8;
  let out = max(abs(input.at) - core, vec2<f32>(0.0)) / (input.half * (0.2 + CONTACT_REACH.x) + CONTACT_REACH.y);
  let fade = 1.0 - min(length(out), 1.0);
  return vec4<f32>(0.0, 0.0, 0.0, input.strength * fade * fade);
}

// ============================================================================
// 0. Shadow Map Depth-Only Vertex Entrypoints (bind group 0 is uniform-only!)
// ============================================================================

// Obstacle instances give the centre of their box; the mesh stands on y = 0.
fn obstacle_world_pos(localPos: vec3<f32>, center: vec3<f32>, size: vec3<f32>, yaw: f32) -> vec3<f32> {
  return center + rotate_yaw((localPos - vec3<f32>(0.0, 0.5, 0.0)) * size, yaw);
}

// Tips `v` over by the shortest turn that takes straight up to the up vector whose x and z are `lean`.
fn tip_over(v: vec3<f32>, lean: vec2<f32>) -> vec3<f32> {
  let up = sqrt(max(1.0 - dot(lean, lean), 0.0));
  let axis = vec3<f32>(lean.y, 0.0, -lean.x);
  let side = cross(axis, v);
  return v + side + cross(axis, side) / (1.0 + up);
}

// Turns `v` by the unit quaternion `q`.
fn turn_by(v: vec3<f32>, q: vec4<f32>) -> vec3<f32> {
  let side = 2.0 * cross(q.xyz, v);
  return v + side * q.w + cross(q.xyz, side);
}

fn rotate_yaw(v: vec3<f32>, yaw: f32) -> vec3<f32> {
  let c = cos(yaw);
  let s = sin(yaw);
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

@vertex
fn shadow_terrain_vs(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.lightViewProj * vec4<f32>(pos, 1.0);
}

@vertex
fn shadow_obstacle_vs(
  @location(0) localPos: vec3<f32>,
  @location(4) instCenter: vec3<f32>,
  @location(5) instSize: vec3<f32>,
  @location(6) instYaw: f32,
) -> @builtin(position) vec4<f32> {
  return frame.lightViewProj * vec4<f32>(obstacle_world_pos(localPos, instCenter, instSize, instYaw), 1.0);
}

@vertex
fn shadow_prop_vs(
  @location(0) localPos: vec3<f32>,
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleTint: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let worldPos = instPosYaw.xyz + rotate_yaw(localPos * instScaleTint.xyz, instPosYaw.w);
  return frame.lightViewProj * vec4<f32>(worldPos, 1.0);
}

@vertex
fn shadow_static_prop_vs(
  @location(0) localPos: vec3<f32>,
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
  @location(8) instTurn: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let worldPos = instPosYaw.xyz + turn_by(rotate_yaw(localPos * instScaleHp.xyz, instPosYaw.w), instTurn);
  return frame.lightViewProj * vec4<f32>(worldPos, 1.0);
}

@vertex
fn shadow_unit_vs(
  @location(0) localPos: vec3<f32>,
  @location(3) partId: f32,
  @location(4) unitIndex: u32,
) -> @builtin(position) vec4<f32> {
  let unit = load_unit(unitIndex);
  let pos = unit.pos;
  let yaw = unit.yaw;
  let scale = unit.scale;
  let anim = animate_unit_local(
    localPos,
    vec3<f32>(0.0, 1.0, 0.0),
    partId,
    yaw,
    unit.turretYaw,
    unit.recoil,
    pos,
    unit.flags,
    vec3<f32>(0.0),
    scale.x / max(scale.z, 0.01),
  );
  let scaled = anim[0] * scale;
  return frame.lightViewProj * vec4<f32>(pos + tip_over(rotate_yaw(scaled, yaw), unit.lean), 1.0);
}

@vertex
fn shadow_skinned_unit_vs(
  @location(0) localPos: vec3<f32>,
  @location(3) partId: f32,
  @location(4) unitIndex: u32,
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
  @location(11) follow: f32,
) -> @builtin(position) vec4<f32> {
  let unit = load_unit(unitIndex);
  let pos = unit.pos;
  let yaw = unit.yaw;
  let scale = unit.scale;
  let skinned = animate_skinned_unit_local(localPos, vec3<f32>(0.0, 1.0, 0.0), partId, joints, weights, unit, unitIndex);
  let uScale = max(scale.x, max(scale.y, scale.z));
  let scaled = skinned[0] * uScale;
  var worldPos = pos + tip_over(rotate_yaw(scaled, yaw), unit.lean);
  worldPos.y += ground_offset(unit, worldPos, scaled.y, follow);
  return frame.lightViewProj * vec4<f32>(worldPos, 1.0);
}

// ============================================================================
// 1. Procedural Atmospheric Skybox Pipeline
// ============================================================================

struct SkyOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
}

@vertex
fn skybox_vs(@builtin(vertex_index) vid: u32) -> SkyOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pts[vid];
  var out: SkyOut;
  // As far as can be: it is drawn after the ground, and only where nothing else is
  out.clipPos = vec4<f32>(p, 1.0, 1.0);
  out.ndc = p;
  return out;
}

// How far from the middle of the map the ranges beyond it stand, nearest first, and how tall they are
const RANGES = array<f32, 3>(640.0, 1400.0, 2800.0);
const RANGE_TALL = array<f32, 3>(0.17, 0.44, 1.0);

/// Height of a range at `at`, a direction from the middle of the map, from 0 to 1; `seed` tells ranges apart.
fn range_height(at: vec2<f32>, seed: f32) -> f32 {
  return value_noise(at * 2.3 + seed) * 0.6 + value_noise(at * 6.1 + seed) * 0.27 + value_noise(at * 17.0 + seed) * 0.13;
}

/// Noise for the land beyond the map, 0 to 1: the clouds' picture laid over `period` metres of ground,
/// read at the level where `px` metres are one pixel. One read, and it does not glitter far away.
fn land_noise(at: vec2<f32>, period: f32, px: f32) -> f32 {
  let level = max(log2(px * 256.0 / period), 0.0);
  return textureSampleLevel(cloudMap, cloudSampler, at / period, level).r;
}

/// Lays the land beyond the map over the sky: rolling ground, foothills, then two ranges of mountains.
fn land_beyond(sky: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let flat = max(length(dir.xz), 1e-4);
  let toward = dir.xz / flat;
  let here_xz = frame.cameraPos.xz;
  let eye = frame.cameraPos.y - frame.lightGrid.w;
  let sun = normalize(frame.sunDir.xyz);
  let ambient = frame.skyHorizon.rgb * 0.62 + frame.skyZenith.rgb * 0.85 + frame.groundBounce.rgb;
  let night = night_share();
  var ranges = RANGES;
  var talls = RANGE_TALL;
  var color = sky;
  for (var k = 2; k >= 0; k--) {
    let range = ranges[k];
    let along = dot(here_xz, toward);
    let inside = along * along - dot(here_xz, here_xz) + range * range;
    // A camera this far out has the range behind it or under it
    if (inside <= 0.0) { continue; }
    let reach = sqrt(inside) - along;
    if (reach <= 0.0) { continue; }
    let at = (here_xz + toward * reach) / range;
    let tall = frame.foliageSecondary.w * talls[k];
    let seed = 4.7 + f32(k) * 13.3;
    let px = reach * frame.precipitation.w;
    // Crags break the rolling outline into peaks and notches, and trees stand along it
    let crag = 1.0 - abs(land_noise(at * range + seed * 97.0, range * 1.1, px) * 2.0 - 1.0);
    let teeth = land_noise(at * range - seed * 53.0, max(range * 0.16, 100.0), px) - 0.5;
    let height = (0.12 + 0.88 * range_height(at, seed)) * tall + (crag - 0.5) * tall * 0.08 + teeth * min(tall * 0.05, 8.0);
    let here = eye + dir.y / flat * reach;
    // The outline is a pixel or two wide
    let cover = smoothstep(0.0, reach * 0.0024, height - here);
    if (cover > 0.0) {
      // Slopes that fall toward the sun along the range are lit, the others lie in shade.
      let side = vec2<f32>(-at.y, at.x);
      let down = here / max(tall, 1.0);
      // Going outward in the noise is going uphill, so that nothing runs slantwise
      let spur = at * (range + max(here, 0.0) * 2.2) + seed * 31.0;
      let bumps = land_noise(spur, 560.0, px);
      let fine = land_noise(spur, 170.0, px);
      let grain = land_noise(spur, 44.0, px);
      let beside = range_height(at + side * 0.02, seed);
      let fall = clamp((range_height(at, seed) - beside) * 8.0 + (bumps - land_noise(spur + side * 24.0, 560.0, px)) * 3.0
        + (fine - land_noise(spur + side * 7.0, 170.0, px)) * 1.2, -1.0, 1.0);
      let lit = clamp(0.42 + 0.58 * fall * sign(dot(side, sun.xz) + 1e-4), 0.0, 1.0);
      // Woods in the folds, rock in broken patches and more of it toward the top
      let wood = smoothstep(0.42, 0.6, land_noise(spur.yx, 830.0, px) * 0.75 + fine * 0.25) * (1.0 - smoothstep(0.45, 0.85, down));
      let rock = smoothstep(0.62, 0.8, down * 0.45 + bumps * 0.45 + fine * 0.25) * (1.0 - wood * 0.6);
      let grown = mix(frame.terrainGrass.rgb * (0.75 + 0.5 * fine), frame.foliagePrimary.rgb * (0.35 + 0.45 * grain), wood * 0.9);
      let stone = mix(frame.terrainRockDark.rgb, frame.terrainRockLight.rgb, fine) * (0.8 + 0.4 * grain);
      let ground = mix(grown, stone, rock);
      let place = vec3<f32>(0.0, max(here, 0.0) + frame.lightGrid.w, 0.0);
      let shaded = ground * (ambient + frame.sunRadiance.rgb * (lit * (0.2 + 0.4 * max(sun.y, 0.0))));
      // Far air is blue by day whatever the fog is
      let haze = mix(frame.fogColor.rgb, frame.skyHorizon.rgb, 0.5);
      let hidden = 1.0 - (1.0 - smoothstep(-300.0, 4200.0, range)) * (1.0 - mist_share(place, reach));
      // At night they sink into the sky
      color = mix(color, mix(shaded * (1.0 - 0.65 * night), mix(haze, frame.skyHorizon.rgb * 0.75, night), mix(hidden, 1.0, 0.6 * night)), cover);
    }
  }
  let down = eye / max(-dir.y, 1e-5);
  let place = frame.cameraPos.xyz + dir * down;
  let out_there = length(place.xz);
  if (dir.y < 0.0 && out_there < RANGES[0]) {
    let broad = value_noise(place.xz * 0.011);
    let patches = broad * 0.6 + value_noise(place.xz * 0.05) * 0.4;
    // The ground rolls: what falls toward the sun is brighter
    let toward_sun = normalize(sun.xz + vec2<f32>(1e-4, 0.0));
    let roll = broad - value_noise((place.xz + toward_sun * 22.0) * 0.011);
    // Seen at a slant a pixel covers more of it
    let px = down * frame.precipitation.w / max(-dir.y * 4.0, 0.35);
    let fine = land_noise(place.xz, 190.0, px);
    let grain = land_noise(place.xz, 46.0, px);
    let wood = smoothstep(0.58, 0.68, land_noise(place.xz.yx, 700.0, px) * 0.75 + fine * 0.25);
    let grass = mix(frame.terrainLoam.rgb, frame.terrainGrass.rgb, patches) * (0.85 + 0.3 * grain);
    let grown = mix(grass, frame.foliagePrimary.rgb * (0.2 + 0.6 * grain), wood * 0.85);
    let rock = smoothstep(0.72, 0.84, land_noise(place.xz + 311.0, 420.0, px) * 0.7 + fine * 0.3);
    let ground = mix(grown, mix(frame.terrainRockDark.rgb, frame.terrainRockLight.rgb, fine) * (0.7 + 0.6 * grain), rock * (1.0 - wood));
    let sunny = clamp(max(sun.y, 0.0) * 0.34 + roll * 0.9, 0.02, 0.6) * cloud_sunlight(place);
    let lit = ground * (ambient + frame.sunRadiance.rgb * sunny);
    let dusky = night * smoothstep(240.0, 520.0, out_there);
    let seen = mix(through_air(lit, place, down, 0.55), frame.skyHorizon.rgb * 0.55, dusky * 0.8);
    color = mix(color, seen, 1.0 - smoothstep(RANGES[0] * 0.86, RANGES[0], out_there));
  }
  return color;
}

/// Lays clouds over the sky. They are flat: what gives them body is that the side away from the sun is darker.
fn clouds_over(sky: vec3<f32>, dir: vec3<f32>) -> vec3<f32> {
  let cover = frame.sunRadiance.w;
  // Toward the horizon they crowd together; they are gone before they get smaller than a pixel
  let seen = smoothstep(0.015, 0.16, dir.y);
  if (cover <= 0.0 || seen <= 0.0) {
    return sky;
  }
  let sun = normalize(frame.sunDir.xyz);
  let way = (CLOUD_HEIGHT - frame.cameraPos.y) / (dir.y + 0.05);
  let uv = cloud_uv(frame.cameraPos.xz + dir.xz * way);
  let level = clamp(log2(way / 900.0), 0.0, 4.0);
  let edge = 1.0 - cover;
  let ragged = textureSampleLevel(cloudMap, cloudSampler, uv * 5.0 + 0.37, level + 1.0).r * 0.13
    + textureSampleLevel(cloudMap, cloudSampler, uv * 13.0 + 0.11, level + 2.0).r * 0.07 - 0.1;
  let thick = textureSampleLevel(cloudMap, cloudSampler, uv, level).r + ragged;
  let body = smoothstep(edge - 0.02, edge + 0.2, thick);
  let behind = textureSampleLevel(cloudMap, cloudSampler, uv + sun.xz * (70.0 / CLOUD_TILE), level + 1.0).r + ragged;
  let lit = clamp(0.62 + (thick - behind) * 2.6 - 0.5 * smoothstep(edge + 0.05, edge + 0.45, thick), 0.0, 1.0);
  let sunDot = max(dot(dir, sun), 0.0);
  // Thin edges in front of the sun glow
  let rim = pow(sunDot, 12.0) * (1.0 - body) * 1.4;
  // Without a sun there is little to light them: at night they are darker than the sky
  let night = 1.0 - smoothstep(0.15, 0.9, dot(frame.sunRadiance.rgb, vec3<f32>(0.33)));
  let sunlit = (frame.skyHorizon.rgb * 0.85 + frame.skyZenith.rgb * 0.6) * (1.0 - 0.45 * night) + frame.sunRadiance.rgb * (0.03 + 0.2 * lit + 0.25 * rim)
    + frame.sunWarmth.rgb * 0.12;
  // In a night sky they are dark shapes against it, with a little moon on the edges near the moon
  let dark = night_share();
  let shape = (frame.skyHorizon.rgb * 0.55 + frame.skyZenith.rgb * 0.45) * 0.75 + frame.sunRadiance.rgb * 0.02 * rim;
  return mix(sky, mix(sunlit, shape, dark), body * seen * mix(0.94, 0.8, dark));
}

@fragment
fn skybox_fs(input: SkyOut) -> @location(0) vec4<f32> {
  let farH = frame.invViewProj * vec4<f32>(input.ndc, 1.0, 1.0);
  let farW = farH.xyz / max(farH.w, 1e-4);
  let dir = normalize(farW - frame.cameraPos.xyz);
  let sun = normalize(frame.sunDir.xyz);

  let up = clamp(dir.y, -0.25, 1.0);
  var sky = mix(frame.fogColor.rgb, frame.skyHorizon.rgb, smoothstep(-0.18, 0.06, up));
  sky = mix(sky, frame.skyZenith.rgb, smoothstep(0.04, 0.62, up));

  // Warm atmospheric sun glow & crisp HDR sun disc
  let sunDot = max(dot(dir, sun), 0.0);
  sky += frame.sunWarmth.rgb * pow(sunDot, 10.0) * 0.45;
  sky += frame.sunRadiance.rgb * 1.15 * pow(sunDot, 320.0);

  sky = clouds_over(sky, dir);
  if (frame.foliageSecondary.w > 0.0) {
    sky = land_beyond(sky, dir);
  }
  return vec4<f32>(sky, 1.0);
}

// ============================================================================
// 2. Chunked Terrain Pipeline (4-Layer Splat + Painted Layers + Water Basins + Shadows + Point Lights + FOW + LOS)
// ============================================================================

struct TerrainVsIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) gridUv: vec2<f32>,
  @location(3) scorch: f32,
}

struct TerrainVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) gridUv: vec2<f32>,
  @location(3) scorch: f32,
}

@vertex
fn terrain_vs(input: TerrainVsIn) -> TerrainVsOut {
  var out: TerrainVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(input.pos, 1.0);
  out.worldPos = input.pos;
  out.worldNormal = input.normal;
  out.gridUv = input.gridUv;
  out.scorch = input.scorch;
  return out;
}

fn line_factor(coord: f32, widthPx: f32) -> f32 {
  let fw = max(fwidth(coord), 1e-4);
  let dist = abs(fract(coord - 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(0.0, widthPx, dist);
}

// ---- Painted ground (hosts/web/src/ground_paint.ts). Only `terrain_painted_fs` binds any of it. ----

struct PaintLayer {
  // rgb: tint, w: tiles per metre
  tint: vec4<f32>,
  // x: roughness without detail, y: how much of the natural bumps stay, z: patches per metre, w: their contrast
  look: vec4<f32>,
}

struct PaintUniforms {
  // xy: world corner of the paint grid, zw: 1 / its size in metres
  field: vec4<f32>,
  // x: 1 = three layers a pixel with normal, roughness and a second tiling; 0 = two layers, colour only
  settings: vec4<f32>,
  layers: array<PaintLayer, 8>,
}

@group(2) @binding(0) var paintSampler: sampler;
// Weights of layers 0-3 and 4-7 in two slices; what they leave of 1 is natural ground
@group(2) @binding(1) var paintWeights: texture_2d_array<f32>;
@group(2) @binding(2) var paintAlbedo: texture_2d_array<f32>;
// r, g: normal, b: roughness
@group(2) @binding(3) var paintSurface: texture_2d_array<f32>;
@group(2) @binding(4) var<uniform> paintInfo: PaintUniforms;

struct GroundPaint {
  // Premultiplied by `coverage`, the share of the pixel that is paint
  color: vec3<f32>,
  coverage: f32,
  // What to add to the ground's normal
  normal: vec3<f32>,
  roughness: f32,
  // Share of the natural ground's small bumps that stays
  bumps: f32,
}

fn no_ground_paint() -> GroundPaint {
  return GroundPaint(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0, 1.0);
}

// How high one ground stands here, for blending borders; `seed` gives each layer its own.
fn layer_height(xz: vec2<f32>, seed: vec2<f32>, detailed: bool) -> f32 {
  var height = 0.6 + 0.8 * value_noise(xz * 2.1 + seed);
  if (detailed) { height += 0.4 * value_noise(xz * 7.3 + seed) - 0.2; }
  return height;
}

fn pow8(x: f32) -> f32 {
  let squared = x * x;
  let fourth = squared * squared;
  return fourth * fourth;
}

// A layer's picture as one plane of the world shows it
struct PaintPlane {
  color: vec3<f32>,
  // Along the plane's two coordinates
  lean: vec2<f32>,
  roughness: f32,
}

// `at` is the place in that plane, in metres, its second coordinate running down the picture
fn paint_plane(i: i32, at: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>, detailed: bool) -> PaintPlane {
  let info = paintInfo.layers[i];
  let tile = info.tint.w;
  var texel = textureSampleGrad(paintAlbedo, paintSampler, at * tile, i, dx * tile, dy * tile).rgb;
  var look = vec3<f32>(0.5, 0.5, info.look.x);
  if (detailed) {
    // A second copy, turned and a little larger, takes over in patches so that the tiling does not show
    let turn = mat2x2<f32>(0.5403, 0.8415, -0.8415, 0.5403) * 0.81;
    let patches = smoothstep(0.4, 0.6, value_noise(at * tile * 0.9 + vec2<f32>(f32(i) * 3.1, 0.7)));
    let other = textureSampleGrad(paintAlbedo, paintSampler, turn * (at * tile) + vec2<f32>(0.37, 0.11), i, turn * (dx * tile), turn * (dy * tile)).rgb;
    texel = mix(texel, other, patches);
    // The turned copy's normals would need turning back, so the first one's fade out under it
    let surface = textureSampleGrad(paintSurface, paintSampler, at * tile, i, dx * tile, dy * tile).rgb;
    look = vec3<f32>(mix(surface.rg, vec2<f32>(0.5), patches), surface.b);
  }
  // Patches in world space, which never repeat; they go where they would be too small to draw
  let spot = at * info.look.z + vec2<f32>(f32(i) * 13.7, f32(i) * 5.3);
  var patch_noise = value_noise(spot);
  if (detailed) { patch_noise = patch_noise * 0.65 + value_noise(spot * 2.7) * 0.35; }
  // Metres a pixel covers
  let footprint = max(length(dx), length(dy));
  let shown = 1.0 - smoothstep(0.25, 0.9, footprint * info.look.z * 2.7);
  let color = texel * (1.0 + (patch_noise - 0.5) * 1.6 * info.look.w * shown);
  // Green is up in the picture, against the second coordinate
  return PaintPlane(color, vec2<f32>(look.x * 2.0 - 1.0, 1.0 - look.y * 2.0), look.z);
}

struct PaintWall {
  color: vec3<f32>,
  // What to add to the ground's normal
  slant: vec3<f32>,
  roughness: f32,
}

// A layer's picture seen from the side: from the planes facing x (`toX` of it) and z. It stands upright,
// so its second coordinate runs down the world.
fn paint_wall(i: i32, pos: vec3<f32>, dx: vec3<f32>, dy: vec3<f32>, toX: f32, detailed: bool) -> PaintWall {
  var out = PaintWall(vec3<f32>(0.0), vec3<f32>(0.0), 0.0);
  if (toX > 0.0) {
    let face = paint_plane(i, vec2<f32>(pos.z, -pos.y), vec2<f32>(dx.z, -dx.y), vec2<f32>(dy.z, -dy.y), detailed);
    out.color += face.color * toX;
    out.slant += vec3<f32>(0.0, -face.lean.y, face.lean.x) * toX;
    out.roughness += face.roughness * toX;
  }
  if (toX < 1.0) {
    let face = paint_plane(i, vec2<f32>(pos.x, -pos.y), vec2<f32>(dx.x, -dx.y), vec2<f32>(dy.x, -dy.y), detailed);
    out.color += face.color * (1.0 - toX);
    out.slant += vec3<f32>(face.lean.x, -face.lean.y, 0.0) * (1.0 - toX);
    out.roughness += face.roughness * (1.0 - toX);
  }
  return out;
}

// The pictures lie on the ground from above, which stretches them down a slope. Between these heights of
// the normal's y (37 to 53 degrees) they give way to pictures seen from the side.
const PAINT_SIDE_FROM: f32 = 0.8;
const PAINT_SIDE_FULL: f32 = 0.6;

// `dx` and `dy` are the screen derivatives of `pos`, taken where every pixel of a quad runs the same code.
// `facing` is the ground's normal.
fn sample_ground_paint(pos: vec3<f32>, dx: vec3<f32>, dy: vec3<f32>, facing: vec3<f32>) -> GroundPaint {
  var out = no_ground_paint();
  let xz = pos.xz;
  let detailed = paintInfo.settings.x > 0.5;
  // Borders wander by up to 0.25 m, so that they do not follow the texel grid
  let wander = vec2<f32>(value_noise(xz * 1.3), value_noise(xz * 1.3 + vec2<f32>(17.3, 5.9))) - vec2<f32>(0.5);
  let uv = (xz + wander * 0.45 - paintInfo.field.xy) * paintInfo.field.zw;
  let low = textureSampleLevel(paintWeights, texSampler, uv, 0, 0.0);
  let high = textureSampleLevel(paintWeights, texSampler, uv, 1, 0.0);
  let total = dot(low + high, vec4<f32>(1.0));
  if (total < 0.004) {
    return out;
  }

  // The strongest layers, best first
  var weight = vec3<f32>(0.0);
  var layer = vec3<i32>(0);
  for (var i = 0; i < 8; i++) {
    var w = low[i & 3];
    if (i >= 4) { w = high[i & 3]; }
    if (w > weight.x) {
      weight = vec3<f32>(w, weight.x, weight.y);
      layer = vec3<i32>(i, layer.x, layer.y);
    } else if (w > weight.y) {
      weight = vec3<f32>(weight.x, w, weight.y);
      layer = vec3<i32>(layer.x, i, layer.y);
    } else if (w > weight.z) {
      weight.z = w;
      layer.z = i;
    }
  }
  if (!detailed) { weight.z = 0.0; }

  // Noise stands in for height: where two grounds meet one pokes through the other instead of fading
  // into it. A high power keeps the band where they mix narrow. Most pixels hold one ground alone and
  // need no height at all.
  var natural = max(1.0 - total, 0.0);
  var share = vec3<f32>(1.0, 0.0, 0.0);
  if (natural > 0.002 || weight.y > 0.002) {
    if (natural > 0.002) { natural = pow8(natural * layer_height(xz, vec2<f32>(91.7, 13.1), detailed)); }
    share = vec3<f32>(0.0);
    for (var k = 0; k < 3; k++) {
      if (weight[k] > 0.002) { share[k] = pow8(weight[k] * layer_height(xz, f32(layer[k]) * vec2<f32>(19.7, 7.3), detailed)); }
    }
    let sum = natural + share.x + share.y + share.z;
    share = share / sum;
    natural = natural / sum;
  } else {
    natural = 0.0;
  }

  // How much of the picture comes from the side, and of that how much from the planes facing x and z
  let side = 1.0 - smoothstep(PAINT_SIDE_FULL, PAINT_SIDE_FROM, facing.y);
  var toX = 0.0;
  if (side > 0.0) {
    // A high power keeps the band where the two planes mix narrow, as their pictures show through each other
    let lean2 = facing.xz * facing.xz;
    let lean4 = lean2 * lean2;
    let lean8 = lean4 * lean4;
    toX = lean8.x / (lean8.x + lean8.y);
    // A plane that hardly shows is not sampled
    if (toX < 0.01) { toX = 0.0; }
    if (toX > 0.99) { toX = 1.0; }
  }

  var normal = vec3<f32>(0.0);
  var roughness = 0.0;
  var bumps = natural;
  var color = vec3<f32>(0.0);
  for (var k = 0; k < 3; k++) {
    let b = share[k];
    if (b < 0.004) { continue; }
    let i = layer[k];
    let info = paintInfo.layers[i];
    let top = paint_plane(i, xz, dx.xz, dy.xz, detailed);
    var texel = top.color;
    var slant = vec3<f32>(top.lean.x, 0.0, top.lean.y);
    var rough = top.roughness;
    if (side > 0.0) {
      let wall = paint_wall(i, pos, dx, dy, toX, detailed);
      texel = mix(texel, wall.color, side);
      slant = mix(slant, wall.slant, side);
      rough = mix(rough, wall.roughness, side);
    }
    color += texel * info.tint.rgb * b;
    normal += slant * b;
    roughness += rough * b;
    bumps += info.look.y * b;
  }

  // Broad light and dark patches, as the natural ground has, which hide tiling from far away
  let macro_shade = 1.0 + (value_noise(xz * 0.071) + value_noise(xz * 0.23 + vec2<f32>(7.9, 3.3)) - 1.0) * 0.16;
  out.color = color * macro_shade;
  out.coverage = 1.0 - natural;
  out.normal = normal;
  out.roughness = roughness / max(out.coverage, 1e-4);
  out.bumps = bumps;
  return out;
}

// Rich 4-layer splat driven by biome theme uniforms: (1) valley ground, (2) slope strata, (3) ridge stone, (4) crater scorch
fn eval_terrain_splat(worldPos: vec3<f32>, hNorm: f32, slope: f32, scorch: f32, detail: f32, paint: GroundPaint) -> vec4<f32> {
  // Layer 1: Valley ground & fertile loam / desert floor / snow plains
  let cLoam = frame.terrainLoam.rgb;
  let cGrass = frame.terrainGrass.rgb;
  let valleyCol = mix(cLoam, cGrass, smoothstep(0.25, 0.78, detail));

  // Layer 2: Slope rock strata with geological elevation banding
  let strataBand = 0.5 + 0.5 * sin(worldPos.y * 3.4 + detail * 2.8);
  let cRockDark = frame.terrainRockDark.rgb;
  let cRockLight = frame.terrainRockLight.rgb;
  let strataCol = mix(cRockDark, cRockLight, strataBand * 0.65 + detail * 0.35);

  // Layer 3: Elevated ridge stone & sunlit crests
  let cRidgeBase = frame.terrainRidgeBase.rgb;
  let cAlpineCrest = frame.terrainCrest.rgb;
  let ridgeCol = mix(cRidgeBase, cAlpineCrest, smoothstep(0.68, 1.0, hNorm) * (0.6 + 0.4 * detail));

  // Layer 4: Excavated charred crater rim & scorched regolith
  let cCraterCore = vec3<f32>(0.018, 0.015, 0.014);
  let cCraterRim = vec3<f32>(0.075, 0.048, 0.032);
  let craterCol = mix(cCraterRim, cCraterCore, smoothstep(0.25, 0.85, scorch));

  let ridgeMask = smoothstep(0.38, 0.74, hNorm);
  let rockMask = smoothstep(0.16, 0.42, slope);
  let scorchMask = clamp(scorch, 0.0, 1.0);

  var col = mix(valleyCol, ridgeCol, ridgeMask);
  col = mix(col, strataCol, rockMask * 0.86);
  col *= 0.86 + detail * 0.28;
  // Paint covers the natural ground; craters and scorch lie on top of both
  col = col * (1.0 - paint.coverage) + paint.color;
  col = mix(col, craterCol, scorchMask * 0.90);

  let roughness = clamp(
    mix(0.86, 0.64, ridgeMask) + rockMask * 0.08 + scorchMask * 0.14 + (0.5 - detail) * 0.12,
    0.42,
    0.96,
  );
  return vec4<f32>(col, roughness);
}

// Which way the water's surface faces at `xz`: two drifting noise fields crossing at different speeds;
// regular sine waves would reflect as stripes
fn water_ripple(xz: vec2<f32>, t: f32, dist: f32) -> vec3<f32> {
  let swell = xz * 0.55 + vec2<f32>(t * 0.42, t * 0.17);
  let chop = xz * 1.9 - vec2<f32>(t * 0.38, -t * 0.61);
  let h0 = value_noise(swell) + value_noise(chop) * 0.32;
  let hx = value_noise(swell + vec2<f32>(0.2, 0.0)) + value_noise(chop + vec2<f32>(0.2, 0.0)) * 0.32 - h0;
  let hz = value_noise(swell + vec2<f32>(0.0, 0.2)) + value_noise(chop + vec2<f32>(0.0, 0.2)) * 0.32 - h0;
  let rippleAmp = 0.34 * (1.0 - 0.75 * smoothstep(40.0, 180.0, dist));
  return normalize(vec3<f32>(-hx * rippleAmp, 1.0, -hz * rippleAmp));
}

// The water's own colour where the bed lies `depth` metres down
fn water_scatter(depth: f32) -> vec3<f32> {
  let shallow = vec3<f32>(frame.terrainRockLight.w, frame.terrainRidgeBase.w, frame.terrainCrest.w);
  let deep = vec3<f32>(frame.terrainLoam.w, frame.terrainGrass.w, frame.terrainRockDark.w);
  return mix(shallow, deep, smoothstep(0.2, 2.6, depth));
}

// Foam laps at the shoreline: bands that roll in toward it, broken up by drifting noise
// `rise` is how much the depth changes from one pixel to the next: on a steep bank the bands are only a
// few pixels wide and would be a hard, jagged white line, so they fade out.
fn water_foam(xz: vec2<f32>, t: f32, depth: f32, rise: f32) -> f32 {
  let shore = 1.0 - smoothstep(0.02, 0.38, depth);
  let lace = value_noise(xz * 2.3 + vec2<f32>(t * 0.35, -t * 0.28)) * 0.6
    + value_noise(xz * 6.1 - vec2<f32>(t * 0.5, t * 0.3)) * 0.4;
  let roll = 0.5 + 0.5 * sin(depth * 30.0 + t * 1.9 + lace * 3.0);
  return smoothstep(0.46, 0.76, shore * (0.55 + 0.3 * roll) + (lace - 0.5) * 0.7) * smoothstep(0.0, 0.1, depth)
    * (1.0 - smoothstep(0.012, 0.065, rise)) * 0.8;
}

@fragment
fn terrain_fs(input: TerrainVsOut) -> @location(0) vec4<f32> {
  return shade_terrain(input, no_ground_paint());
}

// A pipeline of its own, so that a map without paint costs nothing for it
@fragment
fn terrain_painted_fs(input: TerrainVsOut) -> @location(0) vec4<f32> {
  let dx = dpdx(input.worldPos);
  let dy = dpdy(input.worldPos);
  return shade_terrain(input, sample_ground_paint(input.worldPos, dx, dy, normalize(input.worldNormal)));
}

fn shade_terrain(input: TerrainVsOut, paint: GroundPaint) -> vec4<f32> {
  let baseN = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  // Procedural micro-detail normal perturbation fading smoothly with distance
  let detailFade = 1.0 - smoothstep(65.0, 220.0, dist);
  let eps = 0.22;
  let d0 = terrain_detail_fbm(input.worldPos.xz);
  let slope = 1.0 - clamp(baseN.y, 0.0, 1.0);
  let bumpAmp = (0.44 + slope * 0.98 + input.scorch * 0.88) * detailFade * paint.bumps;
  var bump = vec3<f32>(0.0);
  // Far away and under most paint there is nothing of it to see
  if (bumpAmp > 0.004) {
    bump.x = (d0 - terrain_detail_fbm(input.worldPos.xz + vec2<f32>(eps, 0.0))) * bumpAmp;
    bump.z = (d0 - terrain_detail_fbm(input.worldPos.xz + vec2<f32>(0.0, eps))) * bumpAmp;
  }
  var n = normalize(baseN + bump + paint.normal * detailFade);

  let minH = frame.terrainParams.z;
  let maxH = max(frame.terrainParams.w, minH + 0.01);
  let hSpan = maxH - minH;
  let hNorm = clamp((input.worldPos.y - minH) / hSpan, 0.0, 1.0);

  let splat = eval_terrain_splat(input.worldPos, hNorm, slope, input.scorch, d0, paint);
  let dry = mix(splat.w, paint.roughness, paint.coverage * (1.0 - clamp(input.scorch, 0.0, 1.0)));
  // The bed of a river neither gets wetter nor snows over
  let dryLand = select(1.0, 1.0 - smoothstep(-0.1, 0.0, frame.extraParams.x - input.worldPos.y), frame.extraParams.y > 0.5);
  let ground = weathered(splat.rgb, dry, baseN.y, d0, dryLand, dryLand);
  var albedo = ground.rgb;
  var metallic = 0.04;
  var roughness = ground.w;
  // Puddles lie on the flat, where the fine noise is low
  var puddle = 0.0;
  if (frame.weather.x > 0.0) {
    puddle = dryLand * frame.weather.x * smoothstep(0.93, 0.995, baseN.y) * smoothstep(0.53, 0.38, d0);
    // Seen from low down the ground hides most of them
    puddle *= mix(0.25, 1.0, smoothstep(0.12, 0.7, viewDir.y));
    n = normalize(mix(n, baseN, puddle));
    albedo *= 1.0 - 0.3 * puddle;
    roughness = mix(roughness, 0.14, puddle);
  }
  let craterAo = (1.0 - input.scorch * 0.42) * mix(1.0, 0.84, smoothstep(0.22, 0.72, slope) * (1.0 - hNorm));

  // Optional animated water surface in deep low basins (y < waterLevel, default -1.8)
  let waterLevel = frame.extraParams.x;
  let waterEnabled = frame.extraParams.y == 1.0;
  let waterDepth = waterLevel - input.worldPos.y;
  let depthStep = fwidth(input.worldPos.y);
  var ao = craterAo;
  var submerge = 0.0;
  if (waterEnabled && waterDepth > 0.0) {
    let t = frame.fxParams.y;
    let rippleN = water_ripple(input.worldPos.xz, t, dist);
    submerge = smoothstep(0.0, 0.3, waterDepth);

    // Beer-Lambert: red is absorbed first, so the bed fades to teal and then to deep navy
    let transmit = exp(-waterDepth * vec3<f32>(2.6, 0.95, 0.75));
    albedo = mix(albedo, mix(water_scatter(waterDepth), albedo, transmit), submerge);
    n = normalize(mix(n, rippleN, submerge));
    roughness = mix(roughness, 0.09, submerge);
    metallic = mix(metallic, 0.0, submerge);
    ao = mix(ao, 1.0, submerge);

    let foam = water_foam(input.worldPos.xz, t, waterDepth, depthStep);
    albedo = mix(albedo, vec3<f32>(0.78, 0.84, 0.86), foam);
    roughness = mix(roughness, 0.85, foam);
    submerge *= 1.0 - foam;
  }

  let shadowVis = sample_shadow_pcf(input.worldPos, baseN, input.clipPos.xy);
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, ao);
  // Under a cloud the sky gives less light too, or the sun's share alone hardly shows on the ground
  color *= 1.0 - 0.3 * (1.0 - cloudLit) * daylight_share();
  color += eval_point_lights(input.worldPos, albedo, metallic, roughness, n, viewDir, baseN);
  // Extra mirror sheen on open water beyond what its low F0 gives at tactical camera angles
  let waterF = fresnel_schlick(max(dot(n, viewDir), 0.0), vec3<f32>(0.06)).r;
  let mirrorShare = max(waterF * submerge, min(waterF, 0.3) * puddle);
  let mirrorDir = reflect(-viewDir, n);
  var mirrored = eval_sky_ibl(mirrorDir, 0.06, shadowVis);
  // Water reflects what is on screen at every level, a puddle only at the highest, and softer: puddles
  // cover so much of the screen that tracing them costs several times what the water does
  let soft = submerge <= 0.0;
  if (mirrorShare > 0.005 && reflections.params.z > select(0.5, 2.5, soft)) {
    var mirrorAt = input.worldPos;
    if (!soft) {
      mirrorAt.y = waterLevel;
    }
    mirrored = reflected_light(mirrorAt, mirrorDir, shadowVis, input.clipPos.xy, select(0.0, 1.5, soft));
  }
  color += mirrored * mirrorShare;

  // `gridMode` is the same for every pixel, so derivatives are allowed inside
  let gridMode = frame.terrainParams.x;
  if (gridMode < 1.5) {
    let minorInterval = select(2.0, 1.0, hSpan < 8.0);
    let majorInterval = minorInterval * 5.0;
    // Level ground at the height of a line would be one line all over. The normal will not do to tell: it is
    // smooth, so a level cell beside a slope leans a little too.
    let face = cross(dpdx(input.worldPos), dpdy(input.worldPos));
    let sloping = smoothstep(0.002, 0.02, length(face.xz) / max(length(face), 1e-12));
    let minorContour = line_factor(input.worldPos.y / minorInterval, 1.15) * sloping;
    let majorContour = line_factor(input.worldPos.y / majorInterval, 1.55) * sloping;
    let tacticalGrid = max(line_factor(input.worldPos.x / 10.0, 1.15), line_factor(input.worldPos.z / 10.0, 1.15));
    let lineFade = 1.0 - smoothstep(140.0, 340.0, dist);
    // The lines glow on their own, which would drown a dark scene in blue
    let contourTint = vec3<f32>(0.24, 0.56, 0.72) * frame.weather.z;
    let gridTint = vec3<f32>(0.16, 0.36, 0.52) * frame.weather.z;
    color = mix(color, color * 0.72 + contourTint * 0.16, minorContour * 0.24 * lineFade);
    color = mix(color, color * 0.58 + contourTint * 0.34, majorContour * 0.42 * lineFade);
    color = mix(color, color * 0.74 + gridTint * 0.26, tacticalGrid * 0.28 * lineFade);
    if (gridMode > 0.5) {
      let wire = max(line_factor(input.gridUv.x, 1.25), line_factor(input.gridUv.y, 1.25));
      color = mix(color * 0.58, vec3<f32>(0.20, 0.65, 0.90) * frame.weather.z, wire * 0.72 * lineFade);
    }
  }

  let losAlpha = frame.fxParams.x;
  if (losAlpha > 0.01) {
    let losVal = textureSampleLevel(auxTexture, texSampler, world_to_field_uv(input.worldPos), 0.0).r;
    var losColor = vec3<f32>(0.02, 0.04, 0.08);
    var blend = 0.48;
    if (losVal > 0.75) {
      losColor = vec3<f32>(0.08, 0.62, 0.32);
      blend = 0.34;
    } else if (losVal > 0.25) {
      losColor = vec3<f32>(0.88, 0.48, 0.06);
      blend = 0.48;
    }
    color = mix(color, losColor, blend * losAlpha);
  }

  color = apply_fog_of_war(color, input.worldPos);

  color = through_air(color, input.worldPos, dist, 0.92);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// Screen-space reflections. `hosts/web/src/reflections.ts` fills these: last frame's picture with its
// depth, which the ray of a mirroring surface is marched through. Only the terrain and water pipelines use
// them, and `reflection_copy_fs` makes the picture.
// ============================================================================

struct Reflections {
  // xy: P10 and P14 of this frame's projection, z: 0 off or nothing to reflect yet, 1 and 2 water,
  // 3 water and puddles, w: farthest metres
  params: vec4<f32>,
  // x: steps of the march, y: halvings after a hit, z: scene pixels along a side for one of the picture
  march: vec4<f32>,
  // The camera that drew `reflectionColor`
  viewProj: mat4x4<f32>,
}
@group(3) @binding(3) var<uniform> reflections: Reflections;
@group(3) @binding(4) var reflectionSampler: sampler;
// `march.z` times smaller than the scene. rgb: its colour, a: metres from the camera plane, `REFLECTION_SKY` for the sky
@group(3) @binding(5) var reflectionColor: texture_2d<f32>;

const REFLECTION_SKY: f32 = 65000.0;
// A ray this many metres above the water has passed over all that could show in it, aircraft included
const REFLECTION_HEIGHT: f32 = 30.0;

@group(0) @binding(9) var reflectionSceneColor: texture_2d<f32>;
@group(0) @binding(10) var reflectionSceneDepth: texture_depth_2d;
// The start of `Reflections`
struct ReflectionSource {
  params: vec4<f32>,
  march: vec4<f32>,
}
@group(0) @binding(11) var<uniform> reflectionSource: ReflectionSource;

@vertex
fn reflection_copy_vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(f32((vid << 1u) & 2u) * 2.0 - 1.0, f32(vid & 2u) * 2.0 - 1.0, 0.0, 1.0);
}

// One pixel of each block of the scene, colour and depth of the same one
@fragment
fn reflection_copy_fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let by = u32(reflectionSource.march.z);
  let at = min(vec2<u32>(pos.xy) * by + by / 2u, textureDimensions(reflectionSceneDepth) - 1u);
  let depth = textureLoad(reflectionSceneDepth, at, 0);
  var metres = REFLECTION_SKY;
  if (depth < 1.0) {
    metres = reflectionSource.params.y / min(depth + reflectionSource.params.x, -1e-7);
  }
  // A glint many times brighter than its surroundings would sparkle from frame to frame
  return vec4<f32>(min(textureLoad(reflectionSceneColor, at, 0).rgb, vec3<f32>(12.0)), metres);
}

// How many metres a point `depth` metres from last frame's camera lies behind what that frame showed at
// `uv`, negative before it. Far behind nothing for the sky.
fn reflection_behind(uv: vec2<f32>, depth: f32) -> f32 {
  let size = vec2<i32>(textureDimensions(reflectionColor));
  let scene = textureLoad(reflectionColor, clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0), size - 1), 0).a;
  if (scene >= REFLECTION_SKY) {
    return -1e9;
  }
  return depth - scene;
}

// What the ray from `pos` toward `dir` meets on screen, and in `a` how far to trust that. `spread` blurs
// it over that many pixels of the history picture.
fn trace_reflection(pos: vec3<f32>, dir: vec3<f32>, pixel: vec2<f32>, spread: f32) -> vec4<f32> {
  let none = vec4<f32>(0.0);
  // What is behind the camera is on no picture, so rays that come back toward it fade out
  let facing = 1.0 - smoothstep(0.35, 0.75, dot(dir, normalize(frame.cameraPos.xyz - pos)));
  if (facing <= 0.0) {
    return none;
  }
  let near = 0.5;
  let start = reflections.viewProj * vec4<f32>(pos, 1.0);
  let far = min(reflections.params.w, REFLECTION_HEIGHT / max(dir.y, 1e-3));
  var end = reflections.viewProj * vec4<f32>(pos + dir * far, 1.0);
  if (start.w < near) {
    return none;
  }
  var reachWorld = 1.0;
  if (end.w < near) {
    reachWorld = (start.w - near) / (start.w - end.w);
    end = mix(start, end, reachWorld);
  }
  // Steps are even on screen, over which position and one over the depth change linearly
  let a = start.xy / start.w;
  let delta = end.xy / end.w - a;
  if (max(abs(a.x), abs(a.y)) > 1.0) {
    return none;
  }
  let edges = (select(vec2<f32>(-1.0), vec2<f32>(1.0), delta > vec2<f32>(0.0)) - a) / select(delta, vec2<f32>(1e-6), abs(delta) < vec2<f32>(1e-6));
  let reach = clamp(min(edges.x, edges.y), 0.0, 1.0);
  let ka = 1.0 / start.w;
  let kb = 1.0 / end.w;

  // A step about every four pixels of the picture is enough, and a blurred reflection takes half as many:
  // its edges are soft anyway
  let span = length(delta * reach * 0.5 * vec2<f32>(textureDimensions(reflectionColor)));
  let steps = i32(clamp(span * 0.25, 6.0, reflections.march.x)) / select(1, 2, spread > 0.0);
  let jitter = interleaved_gradient_noise(pixel);
  var before = 0.0;
  var wasBehind = false;
  for (var i = 0; i < steps; i++) {
    let s = reach * pow((f32(i) + 0.7 + 0.3 * jitter) / f32(steps), 1.5);
    let depth = 1.0 / mix(ka, kb, s);
    let uv = (a + delta * s) * vec2<f32>(0.5, -0.5) + 0.5;
    let behind = reflection_behind(uv, depth);
    // Only what stands higher than the mirror shows in it. The mirror's own pixels would pass for a hit
    // otherwise: one of the history's covers metres of water far away.
    let rayHeight = pos.y + dir.y * far * reachWorld * s * kb / mix(ka, kb, s);
    let sceneHeight = frame.cameraPos.y + (rayHeight - frame.cameraPos.y) * (depth - behind) / depth;
    let isBehind = behind > 0.05 + depth * 0.001 && sceneHeight > pos.y + 0.15;
    // Every step from before something to behind it is narrowed down, so that the jitter does not decide
    // what is hit
    if (isBehind && !wasBehind) {
      var lo = before;
      var hi = s;
      for (var k = 0; k < i32(reflections.march.y); k++) {
        let mid = 0.5 * (lo + hi);
        let midUv = (a + delta * mid) * vec2<f32>(0.5, -0.5) + 0.5;
        if (reflection_behind(midUv, 1.0 / mix(ka, kb, mid)) > 0.0) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      let hitDepth = 1.0 / mix(ka, kb, hi);
      let hitUv = (a + delta * hi) * vec2<f32>(0.5, -0.5) + 0.5;
      // Still far behind once narrowed down: the ray passes behind something nearer instead of into it
      if (reflection_behind(hitUv, hitDepth) < max(1.0, hitDepth * 0.015)) {
        let blur = vec2<f32>(spread) / vec2<f32>(textureDimensions(reflectionColor));
        var color = textureSampleLevel(reflectionColor, reflectionSampler, hitUv, 0.0).rgb;
        if (spread > 0.0) {
          color = 0.2 * (color
            + textureSampleLevel(reflectionColor, reflectionSampler, hitUv + blur, 0.0).rgb
            + textureSampleLevel(reflectionColor, reflectionSampler, hitUv - blur, 0.0).rgb
            + textureSampleLevel(reflectionColor, reflectionSampler, hitUv + blur * vec2<f32>(-0.5, 2.0), 0.0).rgb
            + textureSampleLevel(reflectionColor, reflectionSampler, hitUv - blur * vec2<f32>(-0.5, 2.0), 0.0).rgb);
        }
        let inside = smoothstep(vec2<f32>(0.0), vec2<f32>(0.07), min(hitUv, 1.0 - hitUv));
        let along = reachWorld * hi * kb / mix(ka, kb, hi);
        let trust = facing * inside.x * inside.y * (1.0 - smoothstep(0.7, 1.0, along));
        return vec4<f32>(color, trust);
      }
    }
    before = s;
    wasBehind = isBehind;
  }
  return none;
}

// The sky a surface mirrors along `dir`, with what stands between on screen laid over it
fn reflected_light(pos: vec3<f32>, dir: vec3<f32>, sunVis: f32, pixel: vec2<f32>, spread: f32) -> vec3<f32> {
  // The ripples bend the ray only part of the way from a still mirror's: at the full angle, which suits the
  // smooth sky, banks and hulls would break into specks
  let eye = normalize(frame.cameraPos.xyz - pos);
  let bent = mix(vec3<f32>(-eye.x, eye.y, -eye.z), dir, 0.3);
  // A ripple may turn the ray down into the surface it left
  let hit = trace_reflection(pos, normalize(vec3<f32>(bent.x, max(bent.y, 0.03), bent.z)), pixel, spread);
  return mix(eval_sky_ibl(dir, 0.06, sunVis), hit.rgb, hit.a);
}

// The surface of the simulation's water, drawn over the ground and all that stands in it: the ground's
// own mesh laid flat at the water's level. Ground above the water hides it by depth.
struct WaterVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) bed: f32,
}

@vertex
fn water_vs(input: TerrainVsIn) -> WaterVsOut {
  var out: WaterVsOut;
  out.worldPos = vec3<f32>(input.pos.x, frame.extraParams.x, input.pos.z);
  out.clipPos = frame.viewProj * vec4<f32>(out.worldPos, 1.0);
  out.bed = input.pos.y;
  return out;
}

@fragment
fn water_fs(input: WaterVsOut) -> @location(0) vec4<f32> {
  let depth = max(input.worldPos.y - input.bed, 0.0);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);
  let t = frame.fxParams.y;
  let foam = water_foam(input.worldPos.xz, t, depth, fwidth(input.bed));
  let n = water_ripple(input.worldPos.xz, t, dist);
  let albedo = mix(water_scatter(depth), vec3<f32>(0.78, 0.84, 0.86), foam);
  let roughness = mix(0.09, 0.85, foam);

  let shadowVis = sample_shadow_pcf(input.worldPos, vec3<f32>(0.0, 1.0, 0.0), input.clipPos.xy);
  var color = eval_pbr_lighting(albedo, 0.0, roughness, n, viewDir, shadowVis, 1.0);
  color += eval_point_lights(input.worldPos, albedo, 0.0, roughness, n, viewDir, vec3<f32>(0.0, 1.0, 0.0));
  let waterF = fresnel_schlick(max(dot(n, viewDir), 0.0), vec3<f32>(0.06)).r;
  let mirrorShare = waterF * (1.0 - foam);
  if (mirrorShare > 0.005) {
    color += reflected_light(input.worldPos, reflect(-viewDir, n), shadowVis, input.clipPos.xy, 0.0) * mirrorShare;
  }
  color = apply_fog_of_war(color, input.worldPos);
  color = through_air(color, input.worldPos, dist, 0.92);

  // What is under it shows through where it is shallow
  let murk = 1.0 - exp(-depth * 1.15);
  // The water thins out over a few pixels at least, however steep the bank
  let shallows = smoothstep(0.0, max(0.18, 3.0 * fwidth(input.bed)), depth);
  return vec4<f32>(color, shallows * max(mix(0.25, 1.0, murk), foam));
}

// ============================================================================
// 3. Generic Instanced PBR Unit Pipeline (GPU-Culled, 48-Byte Units + Turret/Recoil Anim + Point Lights + FOW)
// ============================================================================

struct UnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per instance: the unit to draw, from the bucket `cull_compute.wgsl` sorted it into
  @location(4) unitIndex: u32,
}

struct UnitVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) primaryColor: vec3<f32>,
  @location(3) accentColor: vec3<f32>,
  @location(4) uv: vec2<f32>,
  @location(5) partId: f32,
  @location(6) localHeight: f32,
  @location(7) hpAndFlags: vec2<f32>,
  @location(8) vetAndSupp: vec2<f32>,
}

@vertex
fn unit_vs(input: UnitVsIn) -> UnitVsOut {
  let unit = load_unit(input.unitIndex);
  let pos = unit.pos;
  let yaw = unit.yaw;
  let scale = unit.scale;

  let anim = animate_unit_local(
    input.localPos,
    input.localNormal,
    input.partId,
    yaw,
    unit.turretYaw,
    unit.recoil,
    pos,
    unit.flags,
    vec3<f32>(0.0),
    scale.x / max(scale.z, 0.01),
  );
  let animPos = anim[0];
  let animNormal = anim[1];

  let scaled = animPos * scale;

  let invScale = vec3<f32>(1.0 / max(scale.x, 0.01), 1.0 / max(scale.y, 0.01), 1.0 / max(scale.z, 0.01));
  let scaledNormal = normalize(animNormal * invScale);
  let worldNormal = normalize(tip_over(rotate_yaw(scaledNormal, yaw), unit.lean));

  let worldPos = pos + tip_over(rotate_yaw(scaled, yaw), unit.lean);

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.primaryColor = unit.primary;
  out.accentColor = unit.accent;
  out.uv = input.uv;
  out.partId = input.partId;
  out.localHeight = clamp(input.localPos.y, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(unit.hpFrac, f32(unit.flags));
  out.vetAndSupp = vec2<f32>(unit.vetLevel, unit.suppression);
  return out;
}

struct SkinnedUnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per instance: the unit to draw, from the bucket `cull_compute.wgsl` sorted it into
  @location(4) unitIndex: u32,
  // Per-vertex skeletal skinning attributes:
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
  // How much the vertex follows the ground under it
  @location(11) follow: f32,
}

@vertex
fn skinned_unit_vs(input: SkinnedUnitVsIn) -> UnitVsOut {
  let unit = load_unit(input.unitIndex);
  let pos = unit.pos;
  let yaw = unit.yaw;
  let scale = unit.scale;

  let skinned = animate_skinned_unit_local(
    input.localPos, input.localNormal, input.partId, input.joints, input.weights, unit, input.unitIndex,
  );
  let animPos = skinned[0];
  let animNormal = skinned[1];

  let uScale = max(scale.x, max(scale.y, scale.z));
  let scaled = animPos * uScale;

  let scaledNormal = normalize(animNormal);
  let worldNormal = normalize(tip_over(rotate_yaw(scaledNormal, yaw), unit.lean));

  var worldPos = pos + tip_over(rotate_yaw(scaled, yaw), unit.lean);
  worldPos.y += ground_offset(unit, worldPos, scaled.y, input.follow);

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.primaryColor = unit.primary;
  out.accentColor = unit.accent;
  out.uv = input.uv;
  out.partId = input.partId;
  out.localHeight = clamp(skinned[0].y, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(unit.hpFrac, f32(unit.flags));
  out.vetAndSupp = vec2<f32>(unit.vetLevel, unit.suppression);
  return out;
}

// ============================================================================
// Fallen soldiers with a skeleton (`ragdoll_gpu.ts`): each has 64 joint matrices
// of its own, which take the bind pose straight to the world
// ============================================================================

@group(2) @binding(1) var<storage, read> ragdollJoints: array<mat4x4<f32>>;

struct RagdollVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
  // x: slot, y: health, z, w: the bind height of its base and one over its longest side
  @location(4) slotHp: vec4<f32>,
  @location(5) primary: vec4<f32>,
  @location(6) accent: vec4<f32>,
}

fn ragdoll_matrix(slot: f32, joints: vec4<f32>, weights: vec4<f32>) -> mat4x4<f32> {
  let j = min(vec4<u32>(round(max(joints, vec4<f32>(0.0)))), vec4<u32>(63u)) + vec4<u32>(u32(slot) * 64u);
  let w = weights / max(weights.x + weights.y + weights.z + weights.w, 1e-5);
  return ragdollJoints[j.x] * w.x + ragdollJoints[j.y] * w.y + ragdollJoints[j.z] * w.z + ragdollJoints[j.w] * w.w;
}

@vertex
fn ragdoll_vs(input: RagdollVsIn) -> UnitVsOut {
  let m = ragdoll_matrix(input.slotHp.x, input.joints, input.weights);
  let worldPos = (m * vec4<f32>(input.localPos, 1.0)).xyz;

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = normalize(mat3x3<f32>(m[0].xyz, m[1].xyz, m[2].xyz) * input.localNormal);
  out.primaryColor = input.primary.rgb;
  out.accentColor = input.accent.rgb;
  out.uv = input.uv;
  out.partId = input.partId;
  out.localHeight = clamp((input.localPos.y - input.slotHp.z) * input.slotHp.w, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(input.slotHp.y, 0.0);
  out.vetAndSupp = vec2<f32>(0.0);
  return out;
}

@vertex
fn shadow_ragdoll_vs(
  @location(0) localPos: vec3<f32>,
  @location(4) slotHp: vec4<f32>,
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  return frame.lightViewProj * (ragdoll_matrix(slotHp.x, joints, weights) * vec4<f32>(localPos, 1.0));
}

struct StaticPropVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per-instance 80-byte static prop / 3D structure transform & palette:
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
  @location(6) instPrimaryFlags: vec4<f32>,
  @location(7) instAccentEmissive: vec4<f32>,
  // Unit quaternion, turning the prop about its origin after its yaw
  @location(8) instTurn: vec4<f32>,
}

// Flag of a static prop that is ground to walk on, such as a bridge. The same as in decks.ts
const STATIC_PROP_GROUND: u32 = 64u;

@vertex
fn static_prop_vs(input: StaticPropVsIn) -> UnitVsOut {
  let scale = input.instScaleHp.xyz;
  let yaw = input.instPosYaw.w;
  let worldPos = input.instPosYaw.xyz + turn_by(rotate_yaw(input.localPos * scale, yaw), input.instTurn);
  let invScale = vec3<f32>(1.0 / max(scale.x, 0.01), 1.0 / max(scale.y, 0.01), 1.0 / max(scale.z, 0.01));
  let worldNormal = turn_by(rotate_yaw(normalize(input.localNormal * invScale), yaw), input.instTurn);

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.primaryColor = input.instPrimaryFlags.rgb;
  out.accentColor = input.instAccentEmissive.rgb;
  out.uv = input.uv;
  out.partId = input.partId;
  out.hpAndFlags = vec2<f32>(input.instScaleHp.w, input.instPrimaryFlags.w);
  // Ground does not darken towards its own y = 0. A suppression below zero tells `unit_fs` what this is:
  // -1 for ground, -0.5 for any other prop
  let isGround = (u32(round(input.instPrimaryFlags.w)) & STATIC_PROP_GROUND) != 0u;
  out.localHeight = select(clamp(input.localPos.y, 0.0, 1.0), 1.0, isGround);
  out.vetAndSupp = vec2<f32>(input.instAccentEmissive.w, select(-0.5, -1.0, isGround));
  return out;
}

@fragment
fn unit_fs(input: UnitVsOut) -> @location(0) vec4<f32> {
  let baseN = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let hpFrac = input.hpAndFlags.x;
  let flags = u32(round(input.hpAndFlags.y));
  let isSelected = (flags & 1u) != 0u;
  let isHovered = (flags & 2u) != 0u;
  let isHullDown = (flags & 4u) != 0u;
  let isFiring = (flags & 16u) != 0u;
  let vetLevel = input.vetAndSupp.x;
  let suppression = clamp(input.vetAndSupp.y, 0.0, 1.0);

  // Sample all 4 glTF PBR maps & screen-space derivatives unconditionally in uniform control flow
  let albedoSample = textureSample(auxTexture, texSampler, input.uv);
  let texSample = albedoSample.rgb;
  let normalTexel = textureSample(normalTexture, texSampler, input.uv).rgb;
  // A two-channel map (BC5, EAC RG11) reads blue as 0, which no glTF normal map holds: Z is rebuilt
  let flatXy = normalTexel.xy * 2.0 - vec2<f32>(1.0);
  let rebuiltZ = sqrt(max(1.0 - dot(flatXy, flatXy), 0.0)) * 0.5 + 0.5;
  let normalSample = select(normalTexel, vec3<f32>(normalTexel.xy, rebuiltZ), normalTexel.z == 0.0);
  let mrSample = textureSample(mrTexture, texSampler, input.uv);
  let emissiveSample = textureSample(emissiveTexture, texSampler, input.uv).rgb;

  let dp1 = dpdx(input.worldPos);
  let dp2 = dpdy(input.worldPos);
  let duv1 = dpdx(input.uv);
  let duv2 = dpdy(input.uv);
  let dn1 = dpdx(baseN);
  let dn2 = dpdy(baseN);
  let dp2perp = cross(dp2, baseN);
  let dp1perp = cross(baseN, dp1);
  // Framebuffer y points down, so on a surface facing the camera this determinant is negative and would
  // turn both axes around. T follows u. B follows -v, as glTF normal maps have +Y up and v down.
  let facing = sign(dot(dp1, dp2perp));
  let T = (dp2perp * duv1.x + dp1perp * duv2.x) * facing;
  let B = (dp2perp * duv1.y + dp1perp * duv2.y) * -facing;
  let maxLenSq = max(dot(T, T), dot(B, B));
  var n = baseN;
  let nDev = length(normalSample - vec3<f32>(0.5, 0.5, 1.0));
  // Zero where the uv is constant. Close up it is tiny but valid, so any real threshold would drop the map there.
  if (nDev > 0.015 && maxLenSq > 1e-24) {
    let invMax = inverseSqrt(maxLenSq);
    let mapN = normalSample * 2.0 - vec3<f32>(1.0);
    n = normalize(T * (invMax * mapN.x) + B * (invMax * mapN.y) + baseN * max(mapN.z, 0.05));
  }

  // Convert faction palette from sRGB-like authored values to linear PBR space
  let primLin = pow(max(input.primaryColor, vec3<f32>(0.0)), vec3<f32>(2.2));
  let accLin = pow(max(input.accentColor, vec3<f32>(0.0)), vec3<f32>(2.2));
  // Veteran units (vet_level >= 1) get a warm gold-tinted emissive chevron shift
  let vetBoost = smoothstep(0.5, 3.0, vetLevel);
  let vetAccent = mix(accLin, vec3<f32>(1.15, 0.88, 0.32), vetBoost * 0.55);

  // Materials without an albedo map: white takes the team's colour, and a flat glTF colour (skin, cloth, metal)
  // keeps its own with a subtle team tint.
  let authoredWeight = smoothstep(0.015, 0.06, length(texSample - vec3<f32>(1.0)));
  let authoredAlbedo = mix(texSample, texSample * (vec3<f32>(0.82) + primLin * 0.36), 0.35);
  var albedo = mix(primLin * texSample, authoredAlbedo, authoredWeight);
  var metallic = 0.42;
  var roughness = 0.44;
  var emissive = vec3<f32>(0.0);

  if (unitMaterial.hasAlbedoMap != 0u || unitMaterial.teamColor != 0u) {
    let teamShare = select(f32(unitMaterial.teamColor), albedoSample.a, unitMaterial.teamColor == 2u);
    albedo = mix(texSample, primLin * dot(texSample, vec3<f32>(0.2126, 0.7152, 0.0722)), teamShare);
  } else if (input.partId > 0.5 && input.partId < 1.15) {
    // Part 1.0: tracks, wheels, dark undercarriage
    albedo = primLin * 0.32 * texSample;
    metallic = 0.25;
    roughness = 0.78;
  } else if (input.partId >= 1.15 && input.partId < 1.5) {
    // Part 1.25: static hull glacis / ground chevron
    albedo = vetAccent * texSample;
    metallic = 0.65;
    roughness = 0.28;
    emissive = vetAccent * (0.65 + vetBoost * 0.95);
  } else if (input.partId >= 1.5 && input.partId < 2.5) {
    // Part 2.0: turret / cupola / emitter yoke
    albedo = mix(primLin, accLin, 0.28) * texSample;
    metallic = 0.52;
    roughness = 0.36;
    emissive = vetAccent * (vetBoost * 0.22);
  } else if (input.partId >= 2.5) {
    // Part 3.0: cannon barrel / muzzle / weapon / emitter core
    albedo = vetAccent * texSample;
    metallic = 0.68;
    roughness = 0.26;
    emissive = vetAccent * (select(0.70, 2.9, isFiring) + vetBoost * 0.45);
  }

  // glTF materials carry direct 0..1 roughness (G) & metallic (B) with A=1;
  // the procedural fallback uses A=0 so procedural per-part metallic/roughness defaults stay intact.
  if (unitMaterial.hasAlbedoMap != 0u || mrSample.a > 0.5) {
    ggxFloor = 1e-9;
    let mapLength = length(normalSample * 2.0 - vec3<f32>(1.0));
    roughness = antialiased_roughness(clamp(mrSample.g, 0.06, 0.98), dot(dn1, dn1) + dot(dn2, dn2), mapLength);
    metallic = clamp(mrSample.b, 0.0, 1.0);
  }
  // Additive HDR glow from glTF emissive map
  emissive += emissiveSample * 2.2;

  // Combat wear / battle-damage darkening
  albedo = mix(vec3<f32>(0.06, 0.05, 0.045), albedo, 0.45 + 0.55 * hpFrac);

  let likeGround = input.vetAndSupp.y < -0.75;
  if (frame.weather.y > 0.0 || likeGround) {
    let snowed = weathered(albedo, roughness, baseN.y, value_noise(input.worldPos.xz * 2.5), select(0.0, 0.8, likeGround), select(0.6, 1.0, likeGround));
    albedo = snowed.rgb;
    roughness = snowed.w;
  }

  let heightAo = mix(0.36, 1.0, smoothstep(0.0, 0.42, input.localHeight));
  let underAo = mix(0.72, 1.0, smoothstep(-0.45, 0.25, baseN.y));
  let groundContact = mix(0.76, 1.0, smoothstep(0.0, 0.16, input.localHeight));
  let shadowVis = sample_shadow_pcf(input.worldPos, baseN, input.clipPos.xy) * groundContact;
  let baseAo = heightAo * underAo * mix(1.0, mrSample.r, unitMaterial.occlusion);
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, baseAo);
  color += eval_point_lights(input.worldPos, albedo, metallic, roughness, n, viewDir, baseN);

  // Selection / hover / hull-down / suppression tactical Fresnel rim
  // Rounding can put the dot product above 1, and a power of a negative number is not a number
  let rimPow = pow(clamp(1.0 - dot(n, viewDir), 0.0, 1.0), 2.5);
  var rimColor = mix(vec3<f32>(0.35, 0.55, 0.85), vetAccent, 0.45);
  // It sets units apart from the scenery, so props have none. It is the sky's light and goes with the day
  let isProp = input.vetAndSupp.y < 0.0;
  var rimStrength = select(0.22 + vetBoost * 0.16, 0.0, isProp) * mix(0.12, 1.0, frame.weather.z) * frame.cameraPos.w;
  if (isSelected) {
    rimColor = vec3<f32>(0.35, 1.65, 0.85);
    rimStrength = 0.95;
  } else if (isHovered) {
    rimColor = vec3<f32>(0.95, 1.05, 1.25);
    rimStrength = 0.65;
  } else if (isHullDown) {
    rimColor = vec3<f32>(1.25, 0.75, 0.18);
    rimStrength = 0.45;
  } else if (suppression > 0.35) {
    rimColor = vec3<f32>(1.15, 0.38, 0.18);
    rimStrength = 0.42 * suppression;
  }

  color += rimColor * (rimPow * rimStrength) + emissive;
  color = apply_fog_of_war(color, input.worldPos);

  color = through_air(color, input.worldPos, dist, 0.58);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 4a. Rigid Obstacle & Structure Pipeline (Armored Concrete Casemates + Point Lights + FOW)
// ============================================================================

struct ObstacleVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(3) partId: f32,
  @location(4) instCenter: vec3<f32>,
  @location(5) instSize: vec3<f32>,
  @location(6) instYaw: f32,
}

struct ObstacleVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localPos: vec3<f32>,
  // Offset from the box centre in metres, so that panels keep their size on boxes of any shape
  @location(3) metricPos: vec3<f32>,
  @location(4) @interpolate(flat) partId: f32,
  // 0..1, different for every obstacle
  @location(5) @interpolate(flat) variant: f32,
}

@vertex
fn obstacle_vs(input: ObstacleVsIn) -> ObstacleVsOut {
  let worldPos = obstacle_world_pos(input.localPos, input.instCenter, input.instSize, input.instYaw);
  var out: ObstacleVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = rotate_yaw(normalize(input.localNormal / max(input.instSize, vec3<f32>(0.01))), input.instYaw);
  out.localPos = input.localPos;
  out.metricPos = worldPos - input.instCenter;
  out.partId = input.partId;
  out.variant = hash21(input.instCenter.xz);
  return out;
}

// Distance in metres to the nearest line of a grid with cells of `cell` metres
fn panel_seam_distance(p: vec2<f32>, cell: vec2<f32>) -> f32 {
  let toLine = (vec2<f32>(0.5) - abs(fract(p / cell) - vec2<f32>(0.5))) * cell;
  return min(toLine.x, toLine.y);
}

@fragment
fn obstacle_fs(input: ObstacleVsOut) -> @location(0) vec4<f32> {
  let baseN = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  // Face-aligned coordinates in metres, from the axis the face points along
  let absN = abs(baseN);
  var faceUv = input.metricPos.xy;
  if (absN.y > 0.6) {
    faceUv = input.metricPos.xz;
  } else if (absN.x > absN.z) {
    faceUv = input.metricPos.zy;
  }
  let pixelSize = max(length(fwidth(input.worldPos)), 1e-4);

  let grit = terrain_detail_fbm(faceUv * 2.0 + vec2<f32>(input.variant * 50.0));
  let isWall = input.partId > 0.25 && input.partId < 0.75;
  let isRecess = input.partId > 0.75 && input.partId < 1.5;
  let isRoof = input.partId > 1.5 && input.partId < 2.5;
  let isBeacon = input.partId > 2.5;

  // Foundation: rough poured concrete
  var albedo = vec3<f32>(0.118, 0.116, 0.108);
  var metallic = 0.02;
  var roughness = 0.88;
  var ao = mix(0.5, 1.0, smoothstep(0.0, 0.12, input.localPos.y));
  var emissive = vec3<f32>(0.0);
  var panelCell = vec2<f32>(0.0);
  if (isWall) {
    albedo = mix(vec3<f32>(0.168, 0.172, 0.168), vec3<f32>(0.200, 0.190, 0.165), input.variant);
    metallic = 0.08;
    roughness = 0.74;
    panelCell = vec2<f32>(1.6, 1.1);
    ao = mix(0.62, 1.0, smoothstep(0.13, 0.32, input.localPos.y));
  } else if (isRecess) {
    albedo = vec3<f32>(0.020, 0.023, 0.028);
    metallic = 0.45;
    roughness = 0.5;
    ao = 0.35;
  } else if (isRoof) {
    albedo = mix(vec3<f32>(0.128, 0.146, 0.156), vec3<f32>(0.150, 0.150, 0.138), input.variant);
    metallic = 0.5;
    roughness = 0.5;
    panelCell = vec2<f32>(1.9, 1.9);
    ao = 1.0;
  } else if (isBeacon) {
    let amber = vec3<f32>(2.6, 1.15, 0.22);
    let cyan = vec3<f32>(0.25, 1.55, 2.1);
    let pulse = 0.72 + 0.28 * sin(frame.fxParams.y * 2.1 + input.variant * 40.0);
    albedo = vec3<f32>(0.05);
    emissive = select(amber, cyan, input.variant > 0.5) * pulse;
    ao = 1.0;
  }

  var n = baseN;
  if (panelCell.x > 0.0) {
    // Dark grooves between panels with a worn bright lip, fading out once thinner than a pixel
    let seam = panel_seam_distance(faceUv + vec2<f32>(input.variant * 3.0, 0.0), panelCell);
    let seamFade = 1.0 - smoothstep(0.05, 0.22, pixelSize);
    let groove = (1.0 - smoothstep(0.02, 0.03 + pixelSize, seam)) * seamFade;
    let lip = (1.0 - smoothstep(0.0, 0.035, abs(seam - 0.065))) * seamFade;
    let panelTone = hash21(floor((faceUv + vec2<f32>(input.variant * 3.0, 0.0)) / panelCell) + vec2<f32>(input.variant * 17.0));
    albedo *= 0.88 + panelTone * 0.24;
    albedo = mix(albedo, albedo * 0.3, groove) + albedo * lip * 0.35;
    roughness = clamp(roughness + (panelTone - 0.5) * 0.14 - lip * 0.12, 0.2, 0.95);
    ao *= 1.0 - groove * 0.5;
  }
  albedo *= 0.80 + grit * 0.40;
  // Rain streaks and dust: walls darken downward in stripes, upward faces collect pale grime
  let streak = value_noise(vec2<f32>(faceUv.x * 2.6, faceUv.y * 0.22) + vec2<f32>(input.variant * 31.0));
  albedo *= 1.0 - (1.0 - absN.y) * smoothstep(0.5, 0.95, streak) * 0.35;
  // Chamfers face neither straight up nor straight out; their paint is worn to bare, brighter material
  let bevel = smoothstep(0.25, 0.5, baseN.y) * (1.0 - smoothstep(0.85, 0.97, baseN.y));
  albedo += albedo * bevel * 0.7;

  let weather = weathered(albedo, roughness, baseN.y, grit, 0.8, 1.0);
  albedo = weather.rgb;
  roughness = weather.w;

  let groundContact = mix(0.72, 1.0, smoothstep(0.0, 0.1, input.localPos.y));
  let shadowVis = sample_shadow_pcf(input.worldPos, n, input.clipPos.xy) * groundContact;
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, ao);
  color += eval_point_lights(input.worldPos, albedo, metallic, roughness, n, viewDir, baseN);
  color += emissive;
  color = apply_fog_of_war(color, input.worldPos);

  color = through_air(color, input.worldPos, dist, 0.85);
  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 4b. Instanced Environment Props (Boulders & Wind-Swaying Foliage)
// ============================================================================

struct PropVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(4) instPosYaw: vec4<f32>,
  // xyz: scale, w: 0..1 blend between the two tones of the material
  @location(5) instScaleTint: vec4<f32>,
}

struct PropVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localHeight: f32,
  @location(3) @interpolate(flat) tint: f32,
}

fn place_prop(input: PropVsIn, sway: vec3<f32>) -> PropVsOut {
  let scale = input.instScaleTint.xyz;
  let worldPos = input.instPosYaw.xyz + rotate_yaw(input.localPos * scale, input.instPosYaw.w) + sway;
  var out: PropVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = rotate_yaw(normalize(input.localNormal / max(scale, vec3<f32>(0.01))), input.instPosYaw.w);
  out.localHeight = input.localPos.y;
  out.tint = input.instScaleTint.w;
  return out;
}

fn shade_prop(input: PropVsOut, albedo: vec3<f32>, roughness: f32, ao: f32) -> vec4<f32> {
  let n = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);
  var surface = vec4<f32>(albedo, roughness);
  if (frame.weather.x + frame.weather.y > 0.0) {
    surface = weathered(albedo, roughness, n.y, value_noise(input.worldPos.xz * 2.5), 0.8, 1.0);
  }
  let shadowVis = sample_shadow_pcf(input.worldPos, n, input.clipPos.xy);
  var color = eval_pbr_lighting(surface.rgb, 0.0, surface.w, n, viewDir, shadowVis, ao);
  color += eval_point_lights(input.worldPos, surface.rgb, 0.0, surface.w, n, viewDir, n);
  color = apply_fog_of_war(color, input.worldPos);
  return vec4<f32>(through_air(color, input.worldPos, dist, 0.92), 1.0);
}

@vertex
fn boulder_vs(input: PropVsIn) -> PropVsOut {
  return place_prop(input, vec3<f32>(0.0));
}

@fragment
fn boulder_fs(input: PropVsOut) -> @location(0) vec4<f32> {
  let grit = terrain_detail_fbm(input.worldPos.xz * 1.7 + vec2<f32>(input.worldPos.y * 1.3));
  let strata = 0.5 + 0.5 * sin(input.worldPos.y * 9.0 + grit * 5.0);
  var albedo = mix(frame.boulderDark.rgb, frame.boulderLight.rgb, input.tint);
  albedo *= 0.68 + grit * 0.5 + strata * 0.14;
  // Lichen settles on upward-facing boulders in biomes where boulderDark.w > 0
  let lichen = smoothstep(0.55, 0.9, input.worldNormal.y) * smoothstep(0.45, 0.7, grit);
  albedo = mix(albedo, vec3<f32>(0.105, 0.130, 0.072), lichen * frame.boulderDark.w);
  return shade_prop(input, albedo, 0.88, mix(0.45, 1.0, smoothstep(0.1, 0.55, input.localHeight)));
}

@vertex
fn foliage_vs(input: PropVsIn) -> PropVsOut {
  // Wind rolls across the field as a wave; roots stay put and tips travel furthest
  let base = input.instPosYaw.xyz;
  let wave = sin(frame.fxParams.y * 2.2 + base.x * 0.35 + base.z * 0.25) * input.localPos.y;
  let reach = 0.16 * input.instScaleTint.y;
  return place_prop(input, vec3<f32>(wave * reach, 0.0, wave * reach * 0.6));
}

@fragment
fn foliage_fs(input: PropVsOut) -> @location(0) vec4<f32> {
  let green = frame.foliagePrimary.rgb;
  let straw = frame.foliageSecondary.rgb;
  var albedo = mix(green, straw, input.tint * 0.8);
  albedo *= 0.55 + 0.75 * input.localHeight;
  return shade_prop(input, albedo, 0.82, mix(0.4, 1.0, input.localHeight));
}

// ============================================================================
// 4c. Rain and Snow: one instanced draw of streaks and flakes in a box around where the camera looks
// ============================================================================

struct PrecipitationOut {
  @builtin(position) clipPos: vec4<f32>,
  // Across and along the drop, -1..1
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
  @location(2) @interpolate(flat) snow: u32,
}

// Instances from here on are snow
const SNOW_INSTANCES: u32 = 65536u;
const PRECIPITATION_BOX = vec3<f32>(110.0, 56.0, 110.0);

fn hash3(seed: u32) -> vec3<f32> {
  var v = vec3<u32>(seed) * vec3<u32>(1664525u, 2246822519u, 3266489917u) + vec3<u32>(1013904223u, 374761393u, 668265263u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3<u32>(16u);
  v.x += v.y * v.z;
  return vec3<f32>(v >> vec3<u32>(8u)) / 16777216.0;
}

@vertex
fn precipitation_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) instance: u32) -> PrecipitationOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  );
  let corner = corners[vid];
  let snow = instance >= SNOW_INSTANCES;
  let seed = hash3(instance);
  let more = hash3(instance + 7919u);
  let time = frame.fxParams.y;
  let fall = select(24.0 + 8.0 * more.x, 1.7 + 1.1 * more.x, snow);

  var place = seed * PRECIPITATION_BOX + vec3<f32>(frame.wind.z, -fall * time, frame.wind.w);
  if (snow) {
    place += vec3<f32>(sin(time * (0.7 + more.y) + seed.x * TWO_PI), 0.0, cos(time * (0.6 + more.z) + seed.z * TWO_PI)) * 0.7;
  }
  // The box follows the camera and what leaves one side comes back at the other
  let middle = frame.precipitation.xyz;
  place = middle + (fract((place - middle) / PRECIPITATION_BOX + 0.5) - 0.5) * PRECIPITATION_BOX;

  let toEye = frame.cameraPos.xyz - place;
  let dist = length(toEye);
  let pixel = frame.precipitation.w * dist;
  let inside = (place - middle) / (PRECIPITATION_BOX * 0.5);
  var alpha = frame.weather.w
    * (1.0 - smoothstep(0.75, 1.0, max(abs(inside.x), abs(inside.z))))
    * (1.0 - smoothstep(0.75, 1.0, abs(inside.y)))
    * smoothstep(3.0, 9.0, dist);

  // Rain is drawn as the streak it makes along its fall, snow as a soft dot
  var along = normalize(vec3<f32>(frame.wind.x, -fall, frame.wind.y));
  var half = vec2<f32>(0.012, 0.4 + 0.3 * more.y);
  if (snow) {
    let up = vec3<f32>(frame.viewProj[0].y, frame.viewProj[1].y, frame.viewProj[2].y);
    along = normalize(up);
    half = vec2<f32>(0.045 + 0.05 * more.y);
  }
  let across = normalize(cross(along, toEye));
  // Never thinner than a pixel, and fainter by as much as it was widened
  let width = max(half.x, pixel * 0.75);
  alpha *= sqrt(half.x / width);
  if (snow) {
    half.y = width;
  }
  let world = place + across * (corner.x * width) + along * (corner.y * half.y);

  var light = frame.skyHorizon.rgb * 1.3 + frame.skyZenith.rgb + frame.groundBounce.rgb + frame.sunRadiance.rgb * 0.07;
  light += vec3<f32>(0.75, 0.82, 1.0) * (frame.flash.w * 0.4);
  let fog = air_share(world, dist, 0.8);
  var out: PrecipitationOut;
  out.clipPos = frame.viewProj * vec4<f32>(world, 1.0);
  if (alpha <= 0.001) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
  }
  out.uv = corner;
  let color = light * select(vec3<f32>(0.85, 0.95, 1.1), vec3<f32>(1.5, 1.6, 1.75), snow);
  out.color = vec4<f32>(mix(color, frame.fogColor.rgb, fog), alpha * select(0.28, 0.85, snow));
  out.snow = u32(snow);
  return out;
}

@fragment
fn precipitation_fs(input: PrecipitationOut) -> @location(0) vec4<f32> {
  // A flake is a round dot; a streak is soft across and toward both ends
  var shape = max(1.0 - input.uv.x * input.uv.x, 0.0) * max(1.0 - input.uv.y * input.uv.y, 0.0);
  if (input.snow == 1u) {
    shape = max(1.0 - dot(input.uv, input.uv), 0.0);
  }
  return vec4<f32>(input.color.rgb, input.color.a * shape);
}

// ============================================================================
// 5. Persistent Ground Scorch Decal Pipeline (Alpha-Blended Crater & Blast Marks)
// ============================================================================

// Height of the terrain at each corner of its cells
@group(1) @binding(0) var decalHeights: texture_2d<f32>;

// Cells along one side of a mark at most; a mark that spans more takes larger steps. Keep in sync
// with renderer.ts.
const DECAL_MAX_SIDE: i32 = 32;

struct DecalVsIn {
  @location(1) v0: vec4<f32>,
  @location(2) v1: vec4<f32>,
  @location(3) v2: vec4<f32>,
}

struct DecalVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) worldPos: vec3<f32>,
  @location(2) colorAlpha: vec4<f32>,
  @location(3) heatAndSeed: vec2<f32>,
}

// A mark is made of the terrain's own triangles under it, so it lies on the ground on any slope.
// Every mark draws as many cells as the largest needs; those beyond its own collapse to nothing.
@vertex
fn decal_vs(input: DecalVsIn, @builtin(vertex_index) vertexIndex: u32) -> DecalVsOut {
  let center = input.v0.xyz;
  let emberHeat = input.v0.w;
  let rotSeed = input.v1.x;
  let col = vec3<f32>(input.v1.z, input.v1.w, input.v2.x);
  let alpha = input.v2.y;
  let radius = input.v2.z;

  let cells = vec2<i32>(textureDimensions(decalHeights)) - 1;
  let cellSize = frame.terrainParams.y;
  let middle = (center.xz - frame.fieldBounds.xy) / cellSize;
  // The fragment shader draws up to 1.1 times the radius
  let reach = 1.1 * radius / cellSize;
  let first = clamp(vec2<i32>(floor(middle - reach)), vec2<i32>(0), cells);
  let last = clamp(vec2<i32>(ceil(middle + reach)), vec2<i32>(0), cells);
  let span = last - first;
  let stride = max(1, (max(span.x, span.y) + DECAL_MAX_SIDE - 1) / DECAL_MAX_SIDE);
  let side = (span + stride - 1) / stride;

  var out: DecalVsOut;
  let quad = i32(vertexIndex / 6u);
  if (quad >= side.x * side.y) {
    out.clipPos = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    return out;
  }
  // The same two triangles the terrain splits a cell into
  var corners = array<vec2<i32>, 6>(vec2<i32>(0, 0), vec2<i32>(0, 1), vec2<i32>(1, 0), vec2<i32>(1, 0), vec2<i32>(0, 1), vec2<i32>(1, 1));
  let at = min(first + (vec2<i32>(quad % side.x, quad / side.x) + corners[vertexIndex % 6u]) * stride, last);
  let ground = frame.fieldBounds.xy + vec2<f32>(at) * cellSize;
  let worldPos = vec3<f32>(ground.x, textureLoad(decalHeights, at, 0).x, ground.y);

  let c = cos(rotSeed);
  let s = sin(rotSeed);
  let offset = (ground - center.xz) / max(radius, 1e-3);
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = vec2<f32>(offset.x * c + offset.y * s, offset.y * c - offset.x * s);
  out.worldPos = worldPos;
  out.colorAlpha = vec4<f32>(col, alpha);
  out.heatAndSeed = vec2<f32>(emberHeat, rotSeed);
  return out;
}

@fragment
fn decal_fs(input: DecalVsOut) -> @location(0) vec4<f32> {
  let r = length(input.uv);
  if (r > 1.1) {
    discard;
  }
  let n = value_noise(input.uv * 4.5 + vec2<f32>(input.heatAndSeed.y * 3.1, input.heatAndSeed.y * 1.7));
  let perturbedR = r + (n - 0.5) * 0.24;
  let disc = 1.0 - smoothstep(0.32, 0.96, perturbedR);
  let ring = exp(-pow((perturbedR - 0.62) * 5.2, 2.0));

  var col = input.colorAlpha.rgb * (0.45 + 0.55 * n);
  // Fresh craters glow in thin cracks that go out one after another
  let heat = input.heatAndSeed.x;
  if (heat > 0.0) {
    let fine = value_noise(input.uv * 13.0 + vec2<f32>(input.heatAndSeed.y * 5.3, input.heatAndSeed.y * 2.9));
    let crack = smoothstep(1.02 - 0.24 * heat, 1.06, 1.0 - abs(fine * 2.0 - 1.0) * 0.5);
    col += vec3<f32>(3.2, 0.72, 0.10) * (crack * disc * heat * smoothstep(0.35, 0.7, n));
  }
  col = apply_fog_of_war(col, input.worldPos);

  let a = input.colorAlpha.a * clamp(disc * 0.88 + ring * 0.35, 0.0, 1.0);
  if (a < 0.01) {
    discard;
  }
  return vec4<f32>(col, a);
}

// ============================================================================
// 6. HDR Volumetric VFX Pipeline (Bloom-Ready Tracers, Sky Beams, Explosions, Sparks)
// ============================================================================

struct VfxVsIn {
  @location(0) corner: vec2<f32>,
  @location(1) v0: vec4<f32>,
  @location(2) v1: vec4<f32>,
  @location(3) v2: vec4<f32>,
}

struct VfxVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) colorAlpha: vec4<f32>,
  @location(2) kind: f32,
  // Metres in front of opaque geometry over which the primitive fades in
  @location(3) @interpolate(flat) softFade: f32,
  // Shock rings: xyz: center, w: radius
  @location(4) @interpolate(flat) ring: vec4<f32>,
}

/// Places one quad corner of a VFX primitive.
fn vfx_quad(
  corner: vec2<f32>,
  a: vec3<f32>,
  b: vec3<f32>,
  col: vec3<f32>,
  alpha: f32,
  radius: f32,
  kind: f32,
) -> VfxVsOut {
  var worldPos = a;
  // Flashes and rings as large as they can be seen: `vfx_fs` drops what is fainter than 0.01
  var seen = 1.0;
  if (kind > 0.5 && kind < 2.5) {
    let peak = alpha * select(1.0, alpha * alpha * alpha * alpha, kind > 1.5);
    seen = sqrt(clamp(log(max(peak, 0.01) * 100.0) / 3.2, 0.0, 1.0));
  } else if (kind > 2.5 && kind < 3.5) {
    // A ring climbs and falls with the ground by up to 0.7 of its radius, so its quad has to cover a ball
    // of 1.23 radii, which looks larger still from close by
    let near = 1.23 * radius / max(distance(frame.cameraPos.xyz, a), 0.01);
    seen = select(0.0, 1.23 / sqrt(max(1.0 - near * near, 0.1)), alpha * alpha * 0.42 >= 0.01);
  }

  // Kind 0: Tracer ribbon | Kind 5: Drop-pod plasma streak | Kind 6: Orbital sky beam column
  if (kind < 0.5 || (kind > 4.5 && kind < 6.5)) {
    let mid = (a + b) * 0.5;
    let axis = b - a;
    let len = max(length(axis), 0.01);
    let dir = axis / len;
    let toCam = normalize(frame.cameraPos.xyz - mid);
    var side = cross(dir, toCam);
    if (length(side) < 0.001) {
      side = vec3<f32>(1.0, 0.0, 0.0);
    } else {
      side = normalize(side);
    }
    let alongT = corner.y * 0.5 + 0.5;
    let along = mix(a, b, alongT);
    // Drop-pod re-entry streak widens slightly toward the leading pod end (`a`)
    let widthScale = select(1.0, mix(1.25, 0.55, alongT), kind > 4.5 && kind < 5.5);
    worldPos = along + side * (corner.x * radius * widthScale);
  } else if (kind > 3.5 && kind < 4.5) {
    worldPos = a + vec3<f32>(corner.x * radius, 0.0, corner.y * radius);
  } else {
    let toCam = normalize(frame.cameraPos.xyz - a);
    let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), toCam));
    let up = cross(toCam, right);
    worldPos = a + (right * corner.x + up * corner.y) * (radius * seen);
  }

  var out: VfxVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (kind > 2.5 && kind < 3.5) {
    // Rings are painted onto the scene: no depth test, except where particles in front are solid
    out.clipPos.z = out.clipPos.w * 1e-6;
  }
  out.uv = corner * seen;
  out.colorAlpha = vec4<f32>(col, alpha);
  out.kind = kind;
  // Camera-facing puffs feather by their size. Tracers, beams and rings lying on the ground stay crisp.
  out.softFade = select(0.02, clamp(radius * 0.6, 0.04, 2.5), kind > 0.5 && kind < 2.5);
  out.ring = vec4<f32>(a, radius);
  return out;
}

/// Where the opaque scene stands behind a pixel.
fn scene_position(pixel: vec2<f32>, depth: f32) -> vec3<f32> {
  let uv = pixel / vec2<f32>(textureDimensions(sceneDepthTex));
  let world = frame.invViewProj * vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
  return world.xyz / world.w;
}

/// Distance from the camera plane, in metres, of a depth-buffer value.
fn linear_depth(depth: f32) -> f32 {
  return frame.extraParams.w / min(depth + frame.extraParams.z, -1e-7);
}

@vertex
fn vfx_vs(input: VfxVsIn) -> VfxVsOut {
  let a = input.v0.xyz;
  let b = vec3<f32>(input.v0.w, input.v1.x, input.v1.y);
  let col = vec3<f32>(input.v1.z, input.v1.w, input.v2.x);
  return vfx_quad(input.corner, a, b, col, input.v2.y, input.v2.z, input.v2.w);
}

@fragment
fn vfx_fs(input: VfxVsOut) -> @location(0) vec4<f32> {
  // This pass has no depth attachment, so occlusion by the opaque scene is tested here
  let sceneDepth = textureLoad(sceneDepthTex, vec2<i32>(input.clipPos.xy), 0);
  let depthDiff = linear_depth(sceneDepth) - linear_depth(input.clipPos.z);
  let isShockRing = input.kind > 2.5 && input.kind < 3.5;
  if (depthDiff <= 0.0 && !isShockRing) {
    discard;
  }

  let r = length(input.uv);
  var a = input.colorAlpha.a;
  // Boost emissive into HDR range [1.5..5.5] so bloom catches lasers, sky beams, and explosions!
  var col = pow(max(input.colorAlpha.rgb, vec3<f32>(0.0)), vec3<f32>(1.6)) * 2.4;

  if (input.kind > 5.5 && input.kind < 6.5) {
    // VFX_SKY_BEAM (6): crisp HDR vertical energy beam column with hot white core & animated plasma pulse
    let ax = abs(input.uv.x);
    let core = exp(-ax * ax * 18.0);
    let sheath = 1.0 - smoothstep(0.12, 0.98, ax);
    let pulse = 0.85 + 0.15 * sin(input.uv.y * 22.0 - frame.fxParams.y * 26.0);
    let topFade = 1.0 - smoothstep(0.65, 1.0, input.uv.y);
    let impactFlare = exp(-pow((input.uv.y + 1.0) * 4.5, 2.0)) * (1.0 - smoothstep(0.0, 1.0, ax));
    col = col * (1.55 * pulse) + vec3<f32>(4.8, 4.5, 4.2) * (core * 0.95 + impactFlare * 0.65);
    a = a * clamp((sheath * 0.72 + core * 0.95 + impactFlare * 0.45) * topFade, 0.0, 1.0);
  } else if (input.kind > 4.5 && input.kind < 5.5) {
    // VFX_DROP_TRAIL (5): fiery re-entry plasma streak tapering from glowing pod head (`uv.y = -1`) upward
    let ax = abs(input.uv.x);
    let along = input.uv.y * 0.5 + 0.5;
    let flicker = 0.82 + 0.18 * sin(input.uv.y * 28.0 + frame.fxParams.y * 32.0);
    let core = exp(-ax * ax * 10.0);
    let trailFade = (1.0 - smoothstep(0.0, 1.0, along)) * 0.85 + 0.15;
    let edge = 1.0 - smoothstep(0.15, 1.0, ax);
    let fireCol = mix(vec3<f32>(4.2, 2.4, 0.75), col * 1.4, smoothstep(0.0, 0.65, along));
    col = mix(fireCol, vec3<f32>(5.0, 4.2, 2.8), core * (1.0 - along * 0.6)) * flicker;
    a = a * edge * trailFade;
  } else if (input.kind < 0.5) {
    // VFX_TRACER (0): a bright head, and a tail that narrows and fades behind it
    let along = input.uv.y * 0.5 + 0.5;
    let ax = abs(input.uv.x) / mix(0.3, 1.0, along);
    let edge = 1.0 - smoothstep(0.15, 1.0, ax);
    let cap = 1.0 - smoothstep(0.9, 1.0, along);
    let core = (1.0 - smoothstep(0.0, 0.45, ax)) * smoothstep(0.35, 0.9, along);
    col = mix(col, vec3<f32>(3.6, 3.4, 3.0), core * 0.65);
    a = a * edge * cap * along * along;
  } else if (input.kind > 3.5 && input.kind < 4.5) {
    let ring1 = 1.0 - smoothstep(0.0, 0.16, abs(r - 0.82));
    let ring2 = (1.0 - smoothstep(0.0, 0.12, abs(r - 0.52))) * 0.55;
    let fill = (1.0 - smoothstep(0.0, 0.95, r)) * 0.18;
    a = a * clamp(ring1 + ring2 + fill, 0.0, 1.0);
  } else if (input.kind > 2.5 && input.kind < 3.5) {
    // VFX_SHOCK_RING (3): painted onto whatever stands there, so it follows slopes. A thin front, fading behind.
    let offset = (scene_position(input.clipPos.xy, sceneDepth) - input.ring.xyz) / input.ring.w;
    let away = length(offset.xz);
    let front = smoothstep(0.72, 0.95, away) * (1.0 - smoothstep(0.95, 1.0, away));
    let level = 1.0 - smoothstep(0.3, 0.7, abs(offset.y));
    a = a * a * front * level * 0.42;
  } else {
    // A flash that is over before the fire and smoke of the particles take its place
    let glow = exp(-r * r * 3.2);
    let hot = exp(-r * r * 9.0);
    col = mix(col, vec3<f32>(3.8, 3.3, 2.2), hot * 0.75);
    let flash = select(1.0, a * a * a * a, input.kind > 1.5);
    a = a * flash * glow * (1.0 - smoothstep(0.85, 1.0, r));
  }

  if (!isShockRing) {
    a *= clamp(depthDiff / input.softFade, 0.0, 1.0);
  }
  if (a < 0.01) {
    discard;
  }
  return vec4<f32>(col * a, a);
}

// ============================================================================
// 6b. GPU Particles: Smoke, Fire, Sparks (near to far, premultiplied, each under what is already there)
// ============================================================================

// 64 bytes, as in particles_compute.wgsl, which moves these and puts them in order.
struct GpuParticle {
  pos: vec3<f32>,
  age: f32,
  vel: vec3<f32>,
  life: f32,
  startSize: f32,
  endSize: f32,
  gravity: f32,
  drag: f32,
  color: u32,
  kind: f32,
  // Bits 0-7 row in `particleStyles`, 24-31 scale
  link: u32,
  angle: f32,
}

// What the particles of one layer share, packed by particle_styles.ts.
struct ParticleStyle {
  air: vec4<f32>,
  touch: vec4<f32>,
  // facing (0 camera, 1 ground, 2 flight), seconds of flight it is drawn out over, brightness, picture (-1 none)
  look: vec4<f32>,
  // columns, rows, frames per second (0: once over its life), share added instead of covering
  frames: vec4<f32>,
  // x: lit, y: heat that fire loses over its life
  light: vec4<f32>,
  // 16 samples over its life: the way from the start size to the end size; colour and opacity
  sizes: array<vec4<f32>, 4>,
  colors: array<vec4<f32>, 16>,
  links: vec4<f32>,
  amount: vec4<f32>,
  heightOutward: vec4<f32>,
  riseForward: vec4<f32>,
  // y: for a ribbon, seconds each piece stays
  lifeDelay: vec4<f32>,
  // x: start size, y: end size
  body: vec4<f32>,
  tint: vec4<f32>,
}

const RIBBON_POINTS: u32 = 30u;
// Marks an entry of the draw order as piece `n` of ribbon `r`: r * 32 + n
const RIBBON_BIT: u32 = 0x80000000u;

// A strip behind a particle, as in particles_compute.wgsl.
struct Ribbon {
  // y: age of its leader when it was last there, z: scale, w: age of the ribbon now
  clock: vec4<f32>,
  // y: row in `particleStyles`, z: colour
  owner: vec4<u32>,
  points: array<vec4<f32>, RIBBON_POINTS>,
}

@group(1) @binding(1) var puffSampler: sampler;
// Smoke and fire shapes lit from six sides, baked by particles_bake.wgsl
@group(1) @binding(2) var puffLightA: texture_2d<f32>;
@group(1) @binding(3) var puffLightB: texture_2d<f32>;
@group(1) @binding(4) var<storage, read> particles: array<GpuParticle>;
@group(1) @binding(5) var<storage, read> particleStyles: array<ParticleStyle>;
@group(1) @binding(6) var particlePictures: texture_2d_array<f32>;
@group(1) @binding(7) var<storage, read> ribbons: array<Ribbon>;
// The particles' own render target, for `particle_layer_fs`
@group(2) @binding(0) var particleLayer: texture_2d<f32>;

/// Scene pixels to one of the particle layer, each way: `particleLayerScale` in particle_gpu.ts.
fn layer_scale() -> f32 {
  return round(f32(textureDimensions(sceneDepthTex).x) / f32(textureDimensions(particleLayer).x));
}

/// Scene depth, as the particle layer's pixel sees it.
fn layer_scene_depth(pixel: vec2<i32>) -> f32 {
  let last = vec2<i32>(textureDimensions(sceneDepthTex)) - 1;
  return linear_depth(textureLoad(sceneDepthTex, min(pixel * i32(layer_scale()), last), 0));
}

const PUFF_COLUMNS: f32 = 4.0;
const PUFF_ROWS: f32 = 2.0;
const PUFF_CELL: f32 = 128.0;
const PUFF_LAST_MIP: f32 = 4.0;
const PICTURE_SIZE: f32 = 512.0;
const PICTURE_LAST_MIP: f32 = 6.0;

struct ParticleVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  // xy: place in the puff atlas
  @location(1) cellUv: vec2<f32>,
  @location(2) @interpolate(flat) colorAlpha: vec4<f32>,
  // x: kind, y: share of its life, z: soft fade in metres, w: atlas mip level
  @location(3) @interpolate(flat) traits: vec4<f32>,
  // xyz: direction to the sun along the quad's own axes, w: sunlight reaching it
  @location(4) @interpolate(flat) sun: vec4<f32>,
  // Light of nearby explosions, and where most of it comes from
  @location(5) @interpolate(flat) blastColor: vec3<f32>,
  @location(6) @interpolate(flat) blastDir: vec3<f32>,
  // x: fog, y: brightness, z: a number of its own, w: picture; for fire, the heat it loses over its life
  @location(7) @interpolate(flat) extra: vec4<f32>,
  // Debris: place on the quad in the chunk's own axes. Sprites: xy place in the next frame, z: the way to it.
  // Ribbons: colour, with its light; `uv` is across it and seconds along it, `cellUv.x` how much it covers
  @location(8) place: vec3<f32>,
  // Debris: direction of sight, and up, in the chunk's own axes. Sprites: x: lit, y: share added
  @location(9) @interpolate(flat) sight: vec3<f32>,
  @location(10) @interpolate(flat) upward: vec3<f32>,
}

/// Share of the sun that reaches a cloud of `radius` around `pos`.
fn puff_sun_visibility(pos: vec3<f32>, radius: f32) -> f32 {
  let near = (frame.lightViewProj * vec4<f32>(pos, 1.0)).xyz;
  let useNear = max(abs(near.x), abs(near.y)) < 0.92 && near.z > 0.0 && near.z < 1.0;
  let far = (frame.lightViewProjFar * vec4<f32>(pos, 1.0)).xyz;
  let clouds = cloud_sunlight(pos);
  if (!useNear && (max(abs(far.x), abs(far.y)) > 0.98 || far.z < 0.0 || far.z > 1.0)) {
    return clouds;
  }
  let ndc = select(far, near, useNear);
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let farScale = length(vec3<f32>(frame.lightViewProjFar[0].x, frame.lightViewProjFar[1].x, frame.lightViewProjFar[2].x));
  let nearScale = length(vec3<f32>(frame.lightViewProj[0].x, frame.lightViewProj[1].x, frame.lightViewProj[2].x));
  let spread = radius * 0.25 * select(farScale, nearScale, useNear);
  let layer = select(1u, 0u, useNear);
  var lit = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let corner = vec2<f32>(f32(k & 1u), f32(k >> 1u)) * 2.0 - 1.0;
    lit += textureSampleCompareLevel(shadowMap, shadowSampler, uv + corner * spread, layer, ndc.z - frame.pbrParams.y);
  }
  return mix(1.0, lit * 0.25, frame.pbrParams.x) * clouds;
}

struct Blast {
  color: vec3<f32>,
  dir: vec3<f32>,
}

/// Light of nearby explosions and lamps at a place, and where most of it comes from.
fn blast_light(pos: vec3<f32>) -> Blast {
  var color = vec3<f32>(0.0);
  var source = vec3<f32>(0.0, 1e-4, 0.0);
  let cell = light_cell(pos);
  let first = cell & 0xffffffu;
  for (var i = 0u; i < (cell >> 24u); i++) {
    let light = lights[lightCells[first + i]];
    let to = light.posRadius.xyz - pos;
    let d = length(to);
    let falloff = clamp(1.0 - d / light.posRadius.w, 0.0, 1.0);
    let strength = light.color.w * falloff * falloff / (1.0 + d * d * 0.045) * cone_share(light, to / max(d, 1e-4));
    color += light.color.rgb * strength;
    source += to / max(d, 0.5) * strength;
  }
  return Blast(color * 0.32, normalize(source));
}

/// The three axes of a chunk turned by `angle` around an axis of its own.
fn tumble(seed: f32, angle: f32) -> mat3x3<f32> {
  let a = normalize(vec3<f32>(fract(seed * 13.7) - 0.5, fract(seed * 29.3) - 0.45, fract(seed * 51.1) - 0.5));
  let c = cos(angle);
  let s = sin(angle);
  let k = 1.0 - c;
  return mat3x3<f32>(
    vec3<f32>(c + a.x * a.x * k, a.x * a.y * k + a.z * s, a.x * a.z * k - a.y * s),
    vec3<f32>(a.x * a.y * k - a.z * s, c + a.y * a.y * k, a.y * a.z * k + a.x * s),
    vec3<f32>(a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, c + a.z * a.z * k),
  );
}

struct LifeSample {
  // Colour and opacity
  color: vec4<f32>,
  // The way from the start size to the end size
  size: f32,
}

/// A style's curves at a share of the life.
fn life_sample(row: u32, t: f32) -> LifeSample {
  let sample = t * 15.0;
  let first = u32(sample);
  let second = min(first + 1u, 15u);
  return LifeSample(
    mix(particleStyles[row].colors[first], particleStyles[row].colors[second], fract(sample)),
    mix(particleStyles[row].sizes[first / 4u][first % 4u], particleStyles[row].sizes[second / 4u][second % 4u], fract(sample)),
  );
}

/// Size of a pixel in metres at a distance from the camera, and the focal length it follows from.
fn pixel_size(dist: f32) -> vec2<f32> {
  let focal = length(vec3<f32>(frame.viewProj[0].y, frame.viewProj[1].y, frame.viewProj[2].y));
  return vec2<f32>(2.0 * dist / (focal * f32(textureDimensions(sceneDepthTex).y)), focal);
}

/// One piece of a ribbon. Neighbouring pieces share their corners, so there is no gap and no overlap.
fn ribbon_piece(entry: u32, corner: vec2<f32>) -> ParticleVsOut {
  let r = (entry & ~RIBBON_BIT) / 32u;
  let clock = ribbons[r].clock;
  let row = ribbons[r].owner.y;
  let life = particleStyles[row].lifeDelay.y;
  let step = life / f32(RIBBON_POINTS - 2u);
  let count = i32(RIBBON_POINTS);
  let head = i32(clock.y / step) + 1;
  let first = head - (head - i32(entry % 32u) + 2 * count) % count;
  let n = first + select(0, 1, corner.y > 0.0);
  let pos = ribbons[r].points[n % count].xyz;
  let back = ribbons[r].points[max(n - 1, max(0, head - count + 1)) % count].xyz;
  let ahead = ribbons[r].points[min(n + 1, head) % count].xyz;

  let born = min(f32(n) * step, clock.y);
  let t = clamp((clock.w - born) / max(life, 1e-3), 0.0, 1.0);
  let curve = life_sample(row, t);
  let toEye = frame.cameraPos.xyz - pos;
  let dist = max(length(toEye), 0.1);
  let along = ahead - back;
  let across = cross(along, toEye / dist);
  let side = select(vec3<f32>(1.0, 0.0, 0.0), across / max(length(across), 1e-6), length(across) > 1e-5);
  let pixel = pixel_size(dist).x;
  let wide = max(mix(particleStyles[row].body.x, particleStyles[row].body.y, curve.size), 0.0) * sqrt(clock.z);
  let width = max(wide, pixel * 0.7);

  var color = pow(unpack4x8unorm(ribbons[r].owner.z).rgb, vec3<f32>(2.2)) * curve.color.rgb * particleStyles[row].look.z;
  let fog = air_share(pos, dist, 0.9);
  let added = particleStyles[row].frames.w;
  if (particleStyles[row].light.x > 0.5) {
    let up = normalize(cross(side, along) + vec3<f32>(0.0, 1e-4, 0.0));
    let sun = (abs(dot(normalize(frame.sunDir.xyz), up)) * 0.5 + 0.5) * puff_sun_visibility(pos, width);
    color *= frame.sunRadiance.rgb * (0.6 * sun) + frame.skyHorizon.rgb * 1.3 + frame.skyZenith.rgb + blast_light(pos).color;
  }

  var out: ParticleVsOut;
  out.uv = vec2<f32>(corner.x, born);
  out.place = mix(color, frame.fogColor.rgb * (1.0 - added), fog);
  out.cellUv = vec2<f32>(curve.color.a * wide / width, t);
  out.traits = vec4<f32>(12.0, 0.0, clamp(wide, 0.05, 1.5), 0.0);
  out.extra = vec4<f32>(fog, 1.0, fract(f32(r) * 0.61803399), particleStyles[row].look.w);
  out.sight = vec3<f32>(0.0, added, 0.0);
  out.clipPos = frame.viewProj * vec4<f32>(pos + side * corner.x * width, 1.0);
  return out;
}

@vertex
fn particle_vs(@builtin(vertex_index) vid: u32, @location(0) slot: u32) -> ParticleVsOut {
  let corner = vec2<f32>(f32(vid & 1u), f32(vid >> 1u)) * 2.0 - 1.0;
  if (slot >= RIBBON_BIT) {
    return ribbon_piece(slot, corner);
  }
  let p = particles[slot];
  let style = p.link & 0xffu;
  let t = clamp(p.age / max(p.life, 1e-3), 0.0, 1.0);
  // A number of its own for each particle, the same for as long as it lives
  let seed = fract(f32(slot) * 0.61803399 + p.life * 7.31);

  let look = particleStyles[style].look;
  let now = life_sample(style, t);
  let curve = now.color;
  let size = max(mix(p.startSize, p.endSize, now.size), 0.0);
  let color = unpack4x8unorm(p.color).rgb;

  let toEye = frame.cameraPos.xyz - p.pos;
  let dist = max(length(toEye), 0.1);
  let toCam = toEye / dist;
  let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), toCam));
  let up = cross(toCam, right);
  let lens = pixel_size(dist);
  let pixel = lens.x;
  let focal = lens.y;
  // Anything about to fill the view would only blind the player, and is the dearest to draw
  let close = 1.0 - smoothstep(0.55, 1.0, size * focal / dist);

  var out: ParticleVsOut;
  out.uv = corner;
  out.extra = vec4<f32>(air_share(p.pos, dist, 0.9), look.z, seed, select(look.w, particleStyles[style].light.y, p.kind > 8.5 && p.kind < 9.5));
  var world: vec3<f32>;

  if (p.kind > 7.5 && p.kind < 9.5) {
    // Smoke and fire
    let mirror = select(1.0, -1.0, fract(seed * 17.0) > 0.5);
    let axisX = right * cos(p.angle) + up * sin(p.angle);
    let axisY = up * cos(p.angle) - right * sin(p.angle);
    let alpha = curve.a * close;
    world = p.pos + (axisX * corner.x + axisY * corner.y) * select(0.0, size, alpha >= 0.01);

    let variant = floor(fract(seed * 5.77) * PUFF_COLUMNS * PUFF_ROWS);
    let cell = vec2<f32>(variant % PUFF_COLUMNS, floor(variant / PUFF_COLUMNS));
    let inset = vec2<f32>(corner.x * mirror, -corner.y) * 0.5 + 0.5;
    out.cellUv = (cell + inset) / vec2<f32>(PUFF_COLUMNS, PUFF_ROWS);
    let mip = clamp(log2(PUFF_CELL * 0.5 * pixel / max(size, 1e-3)), 0.0, PUFF_LAST_MIP);
    out.colorAlpha = vec4<f32>(pow(color, vec3<f32>(2.2)) * curve.rgb, alpha);
    out.traits = vec4<f32>(p.kind, t, clamp(size * 0.7, 0.2, 3.0), mip);

    let local = axisX * mirror;
    let sun = normalize(frame.sunDir.xyz);
    out.sun = vec4<f32>(dot(sun, local), dot(sun, axisY), dot(sun, toCam), puff_sun_visibility(p.pos, size));
    let blast = blast_light(p.pos);
    out.blastColor = blast.color;
    out.blastDir = vec3<f32>(dot(blast.dir, local), dot(blast.dir, axisY), dot(blast.dir, toCam));
  } else if (p.kind < 1.5) {
    // Sparks and streaks: as long as the way travelled in a moment, never thinner than a pixel
    let wide = size * select(0.42, 1.0, p.kind < 0.5);
    let width = max(wide, pixel * 0.7);
    let trail = p.vel * look.y;
    let along = trail - toCam * dot(trail, toCam);
    let alongLength = length(along);
    let dir = select(up, along / max(alongLength, 1e-4), alongLength > 1e-3);
    let side = cross(dir, toCam);
    world = p.pos + side * corner.x * width + dir * (corner.y * (width + alongLength * 0.5) - alongLength * 0.5);
    out.colorAlpha = vec4<f32>(color * curve.rgb, curve.a * min(1.0, wide / width));
    out.traits = vec4<f32>(p.kind, t, 0.05, 0.0);
  } else if (p.kind > 9.5 && p.kind < 10.5) {
    // Debris: a box of its own proportions, which the fragment shader finds on a quad that holds it.
    // Never smaller than a pixel, or far chunks would flicker.
    let half = max(size, pixel * 0.6);
    let axes = tumble(seed, p.angle);
    let offset = (right * corner.x + up * corner.y) * 1.75;
    world = p.pos + offset * half;
    let sun = normalize(frame.sunDir.xyz);
    let blast = blast_light(p.pos);
    out.place = offset * axes;
    out.sight = -toCam * axes;
    out.upward = vec3<f32>(0.0, 1.0, 0.0) * axes;
    out.sun = vec4<f32>(sun * axes, puff_sun_visibility(p.pos, size));
    out.blastColor = blast.color;
    out.blastDir = blast.dir * axes;
    out.colorAlpha = vec4<f32>(pow(color, vec3<f32>(2.2)) * curve.rgb, curve.a * min(1.0, size / half));
    // w: a pixel, in the chunk's own measure, over which its outline fades
    out.traits = vec4<f32>(p.kind, t, 0.04, pixel / half * 1.5);
  } else {
    // Glows and sprites: flat, and drawn out along the flight if asked to
    let trail = p.vel * look.y;
    var axisX = right * cos(p.angle) + up * sin(p.angle);
    var axisY = up * cos(p.angle) - right * sin(p.angle);
    var normal = toCam;
    if (look.x > 1.5) {
      let along = p.vel - toCam * dot(p.vel, toCam);
      axisY = select(up, normalize(along), length(along) > 1e-3);
      axisX = cross(axisY, toCam);
    } else if (look.x > 0.5) {
      axisX = vec3<f32>(cos(p.angle), 0.0, sin(p.angle));
      axisY = vec3<f32>(-sin(p.angle), 0.0, cos(p.angle));
      normal = vec3<f32>(0.0, 1.0, 0.0);
    }
    let alpha = curve.a * close;
    let shown = select(0.0, 1.0, alpha >= 0.01);
    world = p.pos + (axisX * corner.x + axisY * corner.y) * (size * shown) + trail * (corner.y * 0.5 - 0.5) * shown;
    out.colorAlpha = vec4<f32>(color * curve.rgb, alpha);
    out.traits = vec4<f32>(p.kind, t, clamp(size * 0.6, 0.05, 2.5), 0.0);

    if (p.kind > 10.5) {
      let frames = particleStyles[style].frames;
      let grid = frames.xy;
      let total = grid.x * grid.y;
      let at = select(t * (total - 1.0), (p.age * frames.z + seed * total) % total, frames.z > 0.0);
      let now = floor(at);
      let next = select(min(now + 1.0, total - 1.0), (now + 1.0) % total, frames.z > 0.0);
      let inset = vec2<f32>(corner.x, -corner.y) * 0.5 + 0.5;
      out.cellUv = (vec2<f32>(now % grid.x, floor(now / grid.x)) + inset) / grid;
      out.place = vec3<f32>((vec2<f32>(next % grid.x, floor(next / grid.x)) + inset) / grid, at - now);
      let texels = PICTURE_SIZE / max(grid.x, grid.y);
      out.traits.w = clamp(log2(texels * 0.5 * pixel / max(size, 1e-3)), 0.0, PICTURE_LAST_MIP);
      out.sight = vec3<f32>(particleStyles[style].light.x, frames.w, 0.0);
      if (particleStyles[style].light.x > 0.5) {
        // Lit as a whole: flat pictures have no shape of their own
        let sun = max(dot(normalize(frame.sunDir.xyz), normal) * 0.5 + 0.5, 0.0) * puff_sun_visibility(p.pos, size);
        out.blastColor = frame.sunRadiance.rgb * (0.6 * sun) + frame.skyHorizon.rgb * 1.3 + frame.skyZenith.rgb + blast_light(p.pos).color;
      }
    }
  }
  out.clipPos = frame.viewProj * vec4<f32>(world, 1.0);
  return out;
}

/// Colour of something glowing: 0 is out, 1 is white hot.
fn fire_color(heat: f32) -> vec3<f32> {
  let h = clamp(heat, 0.0, 1.0);
  return vec3<f32>(1.0, 0.05 + 0.62 * h * h, 0.01 + 0.34 * h * h * h * h) * (h * h * 9.0);
}

/// Close to `sin`, for a fraction of its cost.
fn wave(x: vec4<f32>) -> vec4<f32> {
  let w = fract(x * 0.15915494) * 2.0 - 1.0;
  return -4.0 * w * (1.0 - abs(w));
}

/// Light coming out of the puff for a light in direction `d` along its own axes.
fn six_way(d: vec3<f32>, plus: vec3<f32>, minus: vec3<f32>) -> f32 {
  return dot(select(minus, plus, d > vec3<f32>(0.0)), d * d);
}

// How many corners are broken off a chunk of debris
const DEBRIS_CUTS: i32 = 5;

/// A tumbling chunk: the nearest side the line of sight meets of a box with its corners broken off. Glows in
/// cracks where `brightness` says it is hot.
fn debris_color(input: ParticleVsOut, soft: f32) -> vec4<f32> {
  let seed = input.extra.z;
  let half = vec3<f32>(1.0, 0.45 + 0.5 * fract(seed * 7.3), 0.35 + 0.45 * fract(seed * 19.9));
  let dir = select(input.sight, vec3<f32>(1e-4), abs(input.sight) < vec3<f32>(1e-4));
  let middle = -input.place / dir;
  let reach = half / abs(dir);
  let enter = middle - reach;
  let nearest = max(enter.x, max(enter.y, enter.z));
  let leave = middle + reach;
  var first = nearest;
  var last = min(leave.x, min(leave.y, leave.z));
  var normal = -sign(dir) * step(vec3<f32>(nearest), enter);
  for (var i = 0; i < DEBRIS_CUTS; i++) {
    let roll = fract(vec3<f32>(seed * 31.7, seed * 57.1, seed * 83.3) + vec3<f32>(0.618, 0.755, 0.570) * f32(i)) - 0.5;
    // Away from the box's own sides, so that it takes corners and edges
    let cut = normalize(roll + sign(roll) * 0.35);
    let depth = dot(abs(cut), half) * 0.68 - dot(cut, input.place);
    let slope = dot(cut, dir);
    if (slope < -1e-4 && depth / slope > first) {
      first = depth / slope;
      normal = cut;
    } else if (slope > 1e-4) {
      last = min(last, depth / slope);
    } else if (depth < 0.0 && abs(slope) <= 1e-4) {
      discard;
    }
  }
  // How far the line of sight runs through the chunk, which is nothing at its outline
  let inside = last - first;
  if (inside <= 0.0) {
    discard;
  }
  let place = input.place + dir * first;
  var light = frame.sunRadiance.rgb * (max(dot(normal, input.sun.xyz), 0.0) * input.sun.w);
  let up = dot(normal, input.upward) * 0.5 + 0.5;
  light += mix(frame.groundBounce.rgb, frame.skyHorizon.rgb + frame.skyZenith.rgb, up);
  light += input.blastColor * (0.3 + max(dot(normal, input.blastDir), 0.0)) * 2.0;
  let grain = 0.65 + 0.7 * value_noise(place.xy * 3.1 + place.z * 2.3 + seed * 50.0);
  let vein = value_noise(place.xz * 2.6 + place.y * 1.9 + seed * 23.0);
  let crack = smoothstep(0.5, 1.0, 1.0 - abs(vein * 2.0 - 1.0));
  let cooling = input.extra.y * (1.0 - input.traits.y * 2.2) * crack;
  let color = mix(input.colorAlpha.rgb * light * grain, frame.fogColor.rgb, input.extra.x) + fire_color(cooling * 0.75);
  let cover = input.colorAlpha.a * soft * min(1.0, inside / input.traits.w);
  return vec4<f32>(color * cover, cover);
}

/// The game's own picture, blended between two frames of a flipbook.
fn sprite_color(input: ParticleVsOut, soft: f32) -> vec4<f32> {
  let layer = i32(round(input.extra.w));
  var texel = vec4<f32>(1.0, 1.0, 1.0, max(0.0, 1.0 - dot(input.uv, input.uv)));
  // A name nobody has registered yet is a plain soft dot
  if (layer >= 0 && layer < i32(textureNumLayers(particlePictures))) {
    let now = textureSampleLevel(particlePictures, puffSampler, input.cellUv, layer, input.traits.w);
    let next = textureSampleLevel(particlePictures, puffSampler, input.place.xy, layer, input.traits.w);
    texel = mix(now, next, input.place.z);
  }
  let cover = texel.a * input.colorAlpha.a * soft;
  if (cover < 0.004) {
    discard;
  }
  var color = pow(texel.rgb, vec3<f32>(2.2)) * pow(input.colorAlpha.rgb, vec3<f32>(2.2)) * input.extra.y;
  if (input.sight.x > 0.5) {
    color *= input.blastColor;
  }
  let added = input.sight.y;
  color = mix(color, frame.fogColor.rgb * (1.0 - added), input.extra.x);
  return vec4<f32>(color * cover, cover * (1.0 - added));
}

/// A strip, soft at its sides. Where it covers it frays like smoke; the pattern stays where it was laid.
fn ribbon_color(input: ParticleVsOut, soft: f32) -> vec4<f32> {
  let across = 1.0 - input.uv.x * input.uv.x;
  let added = input.sight.y;
  let t = input.cellUv.y;
  var texel = vec4<f32>(1.0);
  let layer = i32(round(input.extra.w));
  if (layer >= 0 && layer < i32(textureNumLayers(particlePictures))) {
    texel = textureSampleLevel(particlePictures, puffSampler, vec2<f32>(t, input.uv.x * 0.5 + 0.5), layer, 0.0);
    texel = vec4<f32>(pow(texel.rgb, vec3<f32>(2.2)), texel.a);
  } else if (added < 0.5) {
    let grain = value_noise(vec2<f32>(input.uv.y * 9.0 + input.extra.z * 90.0, input.uv.x * 1.3)) * 0.65
      + value_noise(vec2<f32>(input.uv.y * 23.0, input.uv.x * 2.9 + input.extra.z * 50.0)) * 0.35;
    texel.a = across * smoothstep(t * 0.75, t * 0.75 + 0.45, across * 0.55 + grain * 0.6);
  } else {
    // A hot core, as streaks have
    texel = vec4<f32>(vec3<f32>(2.2) + 3.0 * across * across * (1.0 - t), across * across);
  }
  let cover = texel.a * input.cellUv.x * soft;
  if (cover < 0.004) {
    discard;
  }
  return vec4<f32>(input.place * texel.rgb * cover, cover * (1.0 - added));
}

/// Premultiplied: smoke covers what is behind it, sparks and fire add their light.
@fragment
fn particle_fs(input: ParticleVsOut) -> @location(0) vec4<f32> {
  // The depth test has dropped what the scene hides. `sceneDepthTex` is the layer's own here.
  let inFront = linear_depth(textureLoad(sceneDepthTex, vec2<i32>(input.clipPos.xy), 0)) - linear_depth(input.clipPos.z);
  let r2 = dot(input.uv, input.uv);
  let kind = input.traits.x;
  if (r2 >= 1.0 && kind > 1.5 && kind < 9.5) {
    discard;
  }
  let soft = clamp(inFront / input.traits.z, 0.0, 1.0);
  let t = input.traits.y;

  let fog = input.extra.x;
  let brightness = input.extra.y;

  if (kind > 11.5) {
    return ribbon_color(input, soft);
  }
  if (kind > 10.5) {
    return sprite_color(input, soft);
  }
  if (kind > 9.5) {
    return debris_color(input, soft);
  }

  if (kind > 7.5) {
    // The cloud churns as it ages: its shape is bent a little more, and elsewhere, all the time
    let bend = input.uv * 3.4 + input.extra.z * 40.0;
    let waves = wave(vec4<f32>(bend.y + t * 3.1, bend.x - t * 2.7 + 1.571, bend.y * 2.3 - t * 4.7, bend.x * 2.1 + t * 5.3 + 1.571));
    let churn = waves.xy + 0.5 * waves.zw;
    let cellUv = input.cellUv + churn * (1.0 - r2) * (0.02 + 0.03 * t) / vec2<f32>(PUFF_COLUMNS, PUFF_ROWS);
    let a = textureSampleLevel(puffLightA, puffSampler, cellUv, input.traits.w);
    // Thin parts go first, so that an old puff breaks up instead of fading evenly
    let eaten = smoothstep(0.2, 1.0, t) * 0.75;
    let cover = smoothstep(eaten, eaten + 0.5, a.a) * input.colorAlpha.a * soft;
    if (cover < 0.004) {
      discard;
    }
    let b = textureSampleLevel(puffLightB, puffSampler, cellUv, input.traits.w);

    let sunlight = six_way(input.sun.xyz, a.rgb, b.rgb);
    // Thin smoke glows when the sun stands behind it
    let glow = 1.0 + 1.6 * pow(max(-input.sun.z, 0.0), 4.0) * (1.0 - a.a);
    var light = frame.sunRadiance.rgb * (0.62 * sunlight * glow * input.sun.w);
    light += (frame.skyHorizon.rgb * 1.3 + frame.skyZenith.rgb) * (0.35 + 0.65 * a.g) + frame.groundBounce.rgb * b.g;
    light += input.blastColor * (0.25 + 0.75 * six_way(input.blastDir, a.rgb, b.rgb));
    var color = mix(input.colorAlpha.rgb * light, frame.fogColor.rgb, fog);

    if (kind > 8.5) {
      // Fire burns out from the edges of its lobes inwards, and leaves the smoke
      let heat = 1.08 - t * input.extra.w - (1.0 - b.a) * 0.62 + a.b * 0.10;
      color += fire_color(heat) * brightness;
    }
    return vec4<f32>(color * cover, cover);
  }

  var glow = vec3<f32>(0.0);
  if (kind < 1.5) {
    let across = 1.0 - input.uv.x * input.uv.x;
    // Brightest at the head, thinning out towards the tail
    let along = smoothstep(-1.0, 0.7, input.uv.y) * (1.0 - smoothstep(0.8, 1.0, input.uv.y));
    let core = across * across * along;
    let base = pow(input.colorAlpha.rgb, vec3<f32>(1.6));
    glow = (base * 3.4 + mix(base, vec3<f32>(1.0), 0.6) * 2.6 * core * (1.0 - t)) * core;
  } else {
    glow = pow(input.colorAlpha.rgb, vec3<f32>(1.6)) * (3.2 * exp(-r2 * 4.0) * (1.0 - r2));
  }
  return vec4<f32>(glow * (input.colorAlpha.a * soft * brightness * (1.0 - fog)), 0.0);
}

struct HeatVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  // xy: most it bends the view by, in shares of the screen, z: time, w: soft fade in metres
  @location(1) @interpolate(flat) bend: vec4<f32>,
}

/// Hot air: a patch facing the camera.
@vertex
fn heat_vs(@builtin(vertex_index) vid: u32, @location(0) slot: u32) -> HeatVsOut {
  let corner = vec2<f32>(f32(vid & 1u), f32(vid >> 1u)) * 2.0 - 1.0;
  let p = particles[slot];
  let style = p.link & 0xffu;
  let now = life_sample(style, clamp(p.age / max(p.life, 1e-3), 0.0, 1.0));
  let size = max(mix(p.startSize, p.endSize, now.size), 0.0);
  let toEye = frame.cameraPos.xyz - p.pos;
  let dist = max(length(toEye), 0.1);
  let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), toEye));
  let up = cross(toEye / dist, right);
  let focal = pixel_size(dist).y;
  let shown = size * focal / dist;
  // A share of its size on screen, which keeps the swirls the same at any distance
  let strength = now.color.a * particleStyles[style].look.z * shown * 0.035 * (1.0 - smoothstep(0.55, 1.0, shown));
  let screen = vec2<f32>(textureDimensions(sceneDepthTex));

  var out: HeatVsOut;
  out.uv = corner;
  out.bend = vec4<f32>(strength * screen.y / screen.x, strength, p.age * 3.0 + fract(f32(slot) * 0.61803399) * 50.0, clamp(size * 0.5, 0.1, 2.0));
  out.clipPos = frame.viewProj * vec4<f32>(p.pos + (right * corner.x + up * corner.y) * select(0.0, size, strength > 1e-5), 1.0);
  return out;
}

@fragment
fn heat_fs(input: HeatVsOut) -> @location(0) vec4<f32> {
  let r2 = dot(input.uv, input.uv);
  if (r2 >= 1.0) {
    discard;
  }
  let inFront = linear_depth(textureLoad(sceneDepthTex, vec2<i32>(input.clipPos.xy), 0)) - linear_depth(input.clipPos.z);
  let time = input.bend.z;
  // Swirls that climb
  let p = input.uv * 5.0 + vec2<f32>(0.0, -time * 1.3);
  let waves = wave(vec4<f32>(p.y * 1.3 + p.x * 0.7, p.x * 1.6 - time * 0.6 + p.y * 0.4, p.y * 2.9 - p.x * 1.1, p.x * 2.6 + p.y * 2.1 + time));
  let edge = 1.0 - r2;
  return vec4<f32>((waves.xy * 0.65 + waves.zw * 0.35) * input.bend.xy * (edge * edge * clamp(inFront / input.bend.w, 0.0, 1.0)), 0.0, 0.0);
}

@vertex
fn particle_layer_vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(f32(vid & 1u) * 4.0 - 1.0, f32(vid >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

/// The scene's depth at the layer's resolution.
@fragment
fn layer_depth_fs(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
  let last = vec2<i32>(textureDimensions(sceneDepthTex)) - 1;
  return textureLoad(sceneDepthTex, min(vec2<i32>(pos.xy) * i32(layer_scale()), last), 0);
}

// Share of what lies behind that no longer shows through
const SOLID: f32 = 0.985;

/// Moves the layer's depth to the camera where the particles drawn so far are solid, so that the depth
/// test drops all those behind them.
@fragment
fn layer_solid_fs(@builtin(position) pos: vec4<f32>) {
  if (textureLoad(particleLayer, vec2<i32>(pos.xy), 0).a < SOLID) {
    discard;
  }
}

/// Lays the particles over the scene. Of the four nearest pixels of the layer, those that saw the
/// scene at another depth count for little, so smoke behind a unit does not bleed over its edge.
@fragment
fn particle_layer_fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let depth = linear_depth(textureLoad(sceneDepthTex, vec2<i32>(pos.xy), 0));
  let last = vec2<i32>(textureDimensions(particleLayer)) - 1;
  let at = pos.xy / layer_scale() - 0.5;
  let base = floor(at);
  let part = at - base;
  var sum = vec4<f32>(0.0);
  var total = 0.0;
  for (var k = 0; k < 4; k++) {
    let corner = vec2<i32>(k & 1, k >> 1u);
    let pixel = clamp(vec2<i32>(base) + corner, vec2<i32>(0), last);
    let share = mix(1.0 - part, part, vec2<f32>(corner));
    let apart = abs(layer_scene_depth(pixel) - depth) / max(abs(depth), 0.1);
    let weight = (share.x * share.y + 1e-3) / (0.02 + apart);
    sum += textureLoad(particleLayer, pixel, 0) * weight;
    total += weight;
  }
  return sum / total;
}

// ============================================================================
// 7. Tactical Overlay Line / Ring Pipeline
// ============================================================================

struct OverlayVsIn {
  @location(0) pos: vec3<f32>,
  @location(1) color: vec4<f32>,
}

struct OverlayVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec4<f32>,
}

@vertex
fn overlay_vs(input: OverlayVsIn) -> OverlayVsOut {
  var out: OverlayVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(input.pos, 1.0);
  out.color = input.color;
  return out;
}

// Order lines come as one instance per unit under orders. The vertex shader makes the line and the
// ring around its end: vertices 0 and 1 are the line, then two for each side of the ring.
const ORDER_RING_SIDES: u32 = 10u;
const ORDER_RING_RADIUS: f32 = 0.9;

@vertex
fn order_line_vs(
  @builtin(vertex_index) vid: u32,
  @location(0) start: vec3<f32>,
  @location(1) end: vec3<f32>,
  @location(2) color: vec4<f32>,
) -> OverlayVsOut {
  var out: OverlayVsOut;
  var pos = select(start, end, vid == 1u);
  out.color = color;
  if (vid >= 2u) {
    let corner = (vid - 2u) / 2u + (vid & 1u);
    let angle = f32(corner) * 6.28318530718 / f32(ORDER_RING_SIDES);
    pos = end + vec3<f32>(cos(angle), 0.0, sin(angle)) * ORDER_RING_RADIUS;
    out.color.a = color.a * 0.8;
  }
  out.clipPos = frame.viewProj * vec4<f32>(pos, 1.0);
  return out;
}

@fragment
fn overlay_fs(input: OverlayVsOut) -> @location(0) vec4<f32> {
  // Slight HDR lift so selection rings & order lines stay vivid after ACES tonemapping
  let lin = pow(max(input.color.rgb, vec3<f32>(0.0)), vec3<f32>(1.8)) * 1.45;
  return vec4<f32>(lin * input.color.a, input.color.a);
}
