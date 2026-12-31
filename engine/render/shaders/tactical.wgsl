// Bloodfront Canonical Tactical PBR + Shadow Map WGSL Shader Set
// Shared between `hosts/web` (WebGPU) and `hosts/native` (wgpu-native).
// Outputs linear HDR color into an `rgba16float` target (composited with bloom + ACES in postfx.wgsl).

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  // x: gridMode (0 = contours+grid, 1 = wireframe+contours, 2 = clean)
  // y: cellSize, z: minHeight, w: maxHeight
  terrainParams: vec4<f32>,
  // x: losOverlayAlpha, y: timeSec, z: fogStart, w: fogEnd
  fxParams: vec4<f32>,
  // x: originX, y: originZ, z: fieldWidthWorld, w: fieldDepthWorld
  fieldBounds: vec4<f32>,
  // x: shadowStrength (0..1), y: shadowBias, z: useUnitTexture (0|1), w: unused
  pbrParams: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowSampler: sampler_comparison;
@group(0) @binding(2) var shadowMap: texture_depth_2d;

@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var auxTexture: texture_2d<f32>;

const PI: f32 = 3.14159265;
const FOG_COLOR: vec3<f32> = vec3<f32>(0.022, 0.042, 0.068);
const SUN_RADIANCE: vec3<f32> = vec3<f32>(2.45, 2.22, 1.88);
const SKY_ZENITH: vec3<f32> = vec3<f32>(0.024, 0.052, 0.105);
const SKY_HORIZON: vec3<f32> = vec3<f32>(0.095, 0.155, 0.215);
const GROUND_BOUNCE: vec3<f32> = vec3<f32>(0.035, 0.042, 0.052);

// ============================================================================
// Shared PBR & PCF Soft Shadow Helpers
// ============================================================================

fn sample_shadow_pcf(worldPos: vec3<f32>, worldNormal: vec3<f32>) -> f32 {
  let sun = normalize(frame.sunDir.xyz);
  let ndl = max(dot(worldNormal, sun), 0.0);
  // Normal-offset bias eliminates shadow acne on sloped ridges & armor plates
  let offsetPos = worldPos + worldNormal * (0.18 + (1.0 - ndl) * 0.45);
  let lightClip = frame.lightViewProj * vec4<f32>(offsetPos, 1.0);
  let ndc = lightClip.xyz / max(lightClip.w, 1e-4);
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let refDepth = ndc.z - frame.pbrParams.y;

  let inBounds =
    uv.x >= 0.002 && uv.x <= 0.998 &&
    uv.y >= 0.002 && uv.y <= 0.998 &&
    refDepth >= 0.0 && refDepth <= 1.0;

  let texel = 1.0 / 2048.0;
  var vis = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let sampleUv = clamp(uv + vec2<f32>(f32(dx), f32(dy)) * texel * 1.4, vec2<f32>(0.0), vec2<f32>(1.0));
      vis += textureSampleCompare(shadowMap, shadowSampler, sampleUv, clamp(refDepth, 0.0, 1.0));
    }
  }
  vis = vis / 9.0;
  let shadowFactor = select(1.0, vis, inBounds);
  return mix(1.0, shadowFactor, frame.pbrParams.x);
}

fn ggx_distribution(ndh: f32, roughness: f32) -> f32 {
  let a = roughness * roughness;
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-4);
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
  let direct = (kd * albedo / PI + spec) * SUN_RADIANCE * ndl * shadowVis;

  // Hemisphere IBL diffuse + glossy sky reflection
  let hemi = n.y * 0.5 + 0.5;
  let envDiff = mix(GROUND_BOUNCE, SKY_HORIZON * 1.15, hemi);
  let reflDir = reflect(-viewDir, n);
  let reflSky = mix(GROUND_BOUNCE, mix(SKY_HORIZON, SKY_ZENITH * 2.2, clamp(reflDir.y, 0.0, 1.0)), smoothstep(-0.15, 0.35, reflDir.y));
  let envF = fresnel_schlick(ndv, f0);
  let ibl = (albedo * (1.0 - metallic) * envDiff * 0.9 + envF * reflSky * (1.0 - r * 0.72) * 0.85) * ao;

  return direct + ibl;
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

// ============================================================================
// 0. Shadow Map Depth-Only Vertex Entrypoints
// ============================================================================

@vertex
fn shadow_terrain_vs(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.lightViewProj * vec4<f32>(pos, 1.0);
}

@vertex
fn shadow_obstacle_vs(
  @location(0) localPos: vec3<f32>,
  @location(2) instCenter: vec3<f32>,
  @location(3) instSize: vec3<f32>,
) -> @builtin(position) vec4<f32> {
  let worldPos = instCenter + localPos * instSize;
  return frame.lightViewProj * vec4<f32>(worldPos, 1.0);
}

@vertex
fn shadow_unit_vs(
  @location(0) localPos: vec3<f32>,
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let pos = instPosYaw.xyz;
  let yaw = instPosYaw.w;
  let scale = instScaleHp.xyz;
  let scaled = localPos * scale;
  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(scaled.x * c + scaled.z * s, scaled.y, -scaled.x * s + scaled.z * c);
  return frame.lightViewProj * vec4<f32>(pos + rotPos, 1.0);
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
  out.clipPos = vec4<f32>(p, 0.9999, 1.0);
  out.ndc = p;
  return out;
}

@fragment
fn skybox_fs(input: SkyOut) -> @location(0) vec4<f32> {
  let farH = frame.invViewProj * vec4<f32>(input.ndc, 1.0, 1.0);
  let farW = farH.xyz / max(farH.w, 1e-4);
  let dir = normalize(farW - frame.cameraPos.xyz);
  let sun = normalize(frame.sunDir.xyz);

  let up = clamp(dir.y, -0.25, 1.0);
  var sky = mix(FOG_COLOR, SKY_HORIZON, smoothstep(-0.18, 0.06, up));
  sky = mix(sky, SKY_ZENITH, smoothstep(0.04, 0.62, up));

  // Warm atmospheric sun glow & crisp HDR sun disc
  let sunDot = max(dot(dir, sun), 0.0);
  sky += vec3<f32>(0.55, 0.36, 0.22) * pow(sunDot, 10.0) * 0.45;
  sky += vec3<f32>(2.8, 2.2, 1.5) * pow(sunDot, 320.0);

  return vec4<f32>(sky, 1.0);
}

// ============================================================================
// 2. Chunked Terrain Pipeline (PBR + Shadows + Detail Normals + Scorch + LOS)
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

fn eval_elevation_albedo(hNorm: f32, slope: f32, scorch: f32, detail: f32) -> vec3<f32> {
  // Linear PBR terrain colors
  let cValley = vec3<f32>(0.042, 0.062, 0.085);
  let cLow    = vec3<f32>(0.085, 0.115, 0.115);
  let cMid    = vec3<f32>(0.145, 0.175, 0.115);
  let cRidge  = vec3<f32>(0.275, 0.250, 0.165);
  let cCrest  = vec3<f32>(0.425, 0.385, 0.270);
  let cCliff  = vec3<f32>(0.070, 0.080, 0.095);
  let cCrater = vec3<f32>(0.022, 0.018, 0.016);

  var col = mix(cValley, cLow, smoothstep(0.0, 0.24, hNorm));
  col = mix(col, cMid, smoothstep(0.22, 0.52, hNorm));
  col = mix(col, cRidge, smoothstep(0.48, 0.78, hNorm));
  col = mix(col, cCrest, smoothstep(0.75, 1.0, hNorm));

  let cliffMask = smoothstep(0.18, 0.44, slope);
  col = mix(col, cCliff, cliffMask * 0.80);

  // Subtle rock/earth micro-variation
  col *= 0.86 + detail * 0.28;

  // Excavated scorched regolith inside blast craters
  col = mix(col, cCrater, clamp(scorch, 0.0, 1.0) * 0.88);
  return col;
}

@fragment
fn terrain_fs(input: TerrainVsOut) -> @location(0) vec4<f32> {
  let baseN = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  // Procedural micro-detail normal perturbation fading smoothly with distance
  let detailFade = 1.0 - smoothstep(65.0, 210.0, dist);
  let eps = 0.22;
  let d0 = terrain_detail_fbm(input.worldPos.xz);
  let dx = terrain_detail_fbm(input.worldPos.xz + vec2<f32>(eps, 0.0)) - d0;
  let dz = terrain_detail_fbm(input.worldPos.xz + vec2<f32>(0.0, eps)) - d0;
  let slope = 1.0 - clamp(baseN.y, 0.0, 1.0);
  let bumpAmp = (0.42 + slope * 0.95 + input.scorch * 0.85) * detailFade;
  let n = normalize(baseN + vec3<f32>(-dx * bumpAmp, 0.0, -dz * bumpAmp));

  let minH = frame.terrainParams.z;
  let maxH = max(frame.terrainParams.w, minH + 0.01);
  let hSpan = maxH - minH;
  let hNorm = clamp((input.worldPos.y - minH) / hSpan, 0.0, 1.0);

  let albedo = eval_elevation_albedo(hNorm, slope, input.scorch, d0);
  let roughness = clamp(0.84 - hNorm * 0.14 + input.scorch * 0.14 + (0.5 - d0) * 0.12, 0.45, 0.96);
  let craterAo = 1.0 - input.scorch * 0.42;
  let shadowVis = sample_shadow_pcf(input.worldPos, baseN);

  var color = eval_pbr_lighting(albedo, 0.04, roughness, n, viewDir, shadowVis, craterAo);

  // Screen-space derivatives unconditionally in uniform control flow
  let minorInterval = select(2.0, 1.0, hSpan < 8.0);
  let majorInterval = minorInterval * 5.0;
  let minorContour = line_factor(input.worldPos.y / minorInterval, 1.15);
  let majorContour = line_factor(input.worldPos.y / majorInterval, 1.55);
  let gridX = line_factor(input.worldPos.x / 10.0, 1.15);
  let gridZ = line_factor(input.worldPos.z / 10.0, 1.15);
  let tacticalGrid = max(gridX, gridZ);
  let wireX = line_factor(input.gridUv.x, 1.25);
  let wireZ = line_factor(input.gridUv.y, 1.25);
  let wire = max(wireX, wireZ);

  let fieldUv = vec2<f32>(
    clamp((input.worldPos.x - frame.fieldBounds.x) / max(frame.fieldBounds.z, 1.0), 0.0, 1.0),
    clamp((input.worldPos.z - frame.fieldBounds.y) / max(frame.fieldBounds.w, 1.0), 0.0, 1.0),
  );
  let losVal = textureSample(auxTexture, texSampler, fieldUv).r;

  let gridMode = frame.terrainParams.x;
  let lineFade = 1.0 - smoothstep(140.0, 340.0, dist);
  if (gridMode < 1.5) {
    let contourTint = vec3<f32>(0.24, 0.56, 0.72);
    let gridTint = vec3<f32>(0.16, 0.36, 0.52);
    color = mix(color, color * 0.72 + contourTint * 0.16, minorContour * 0.24 * lineFade);
    color = mix(color, color * 0.58 + contourTint * 0.34, majorContour * 0.42 * lineFade);
    color = mix(color, color * 0.74 + gridTint * 0.26, tacticalGrid * 0.28 * lineFade);
    if (gridMode > 0.5) {
      color = mix(color * 0.58, vec3<f32>(0.20, 0.65, 0.90), wire * 0.72 * lineFade);
    }
  }

  let losAlpha = frame.fxParams.x;
  if (losAlpha > 0.01) {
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

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.92);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 3. Generic Instanced PBR Unit Pipeline (Procedural Kitbash & Textured glTF/GLB)
// ============================================================================

struct UnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per-instance 16-float stride from `bfrender`:
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
  @location(6) instPrimaryMesh: vec4<f32>,
  @location(7) instAccentFlags: vec4<f32>,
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
}

@vertex
fn unit_vs(input: UnitVsIn) -> UnitVsOut {
  let pos = input.instPosYaw.xyz;
  let yaw = input.instPosYaw.w;
  let scale = input.instScaleHp.xyz;
  let hpFrac = input.instScaleHp.w;
  let flags = input.instAccentFlags.w;

  let scaled = input.localPos * scale;
  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(scaled.x * c + scaled.z * s, scaled.y, -scaled.x * s + scaled.z * c);

  let invScale = vec3<f32>(1.0 / max(scale.x, 0.01), 1.0 / max(scale.y, 0.01), 1.0 / max(scale.z, 0.01));
  let scaledNormal = normalize(input.localNormal * invScale);
  let worldNormal = normalize(vec3<f32>(
    scaledNormal.x * c + scaledNormal.z * s,
    scaledNormal.y,
    -scaledNormal.x * s + scaledNormal.z * c,
  ));

  let worldPos = pos + rotPos;

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.primaryColor = input.instPrimaryMesh.rgb;
  out.accentColor = input.instAccentFlags.rgb;
  out.uv = input.uv;
  out.partId = input.partId;
  out.localHeight = clamp(input.localPos.y, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(hpFrac, flags);
  return out;
}

@fragment
fn unit_fs(input: UnitVsOut) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let hpFrac = input.hpAndFlags.x;
  let flags = u32(round(input.hpAndFlags.y));
  let isSelected = (flags & 1u) != 0u;
  let isHovered = (flags & 2u) != 0u;
  let isHullDown = (flags & 4u) != 0u;
  let isFiring = (flags & 16u) != 0u;

  let texSample = textureSample(auxTexture, texSampler, input.uv).rgb;

  // Convert faction palette from sRGB-like authored values to linear PBR space
  let primLin = pow(max(input.primaryColor, vec3<f32>(0.0)), vec3<f32>(2.2));
  let accLin = pow(max(input.accentColor, vec3<f32>(0.0)), vec3<f32>(2.2));

  var albedo = primLin * texSample;
  var metallic = 0.42;
  var roughness = 0.44;
  var emissive = vec3<f32>(0.0);

  if (input.partId > 0.5 && input.partId < 1.5) {
    albedo = mix(primLin, accLin, 0.28) * texSample;
    metallic = 0.52;
    roughness = 0.36;
  } else if (input.partId > 1.5 && input.partId < 2.5) {
    albedo = accLin * texSample;
    metallic = 0.65;
    roughness = 0.28;
    // HDR emissive (> 1.0 triggers crisp bloom on barrels/chevrons & firing flash!)
    emissive = accLin * select(0.75, 2.8, isFiring);
  } else if (input.partId > 2.5) {
    albedo = primLin * 0.32 * texSample;
    metallic = 0.25;
    roughness = 0.78;
  }

  // Combat wear / battle-damage darkening
  albedo = mix(vec3<f32>(0.06, 0.05, 0.045), albedo, 0.45 + 0.55 * hpFrac);

  let shadowVis = sample_shadow_pcf(input.worldPos, n);
  let baseAo = mix(0.55, 1.0, smoothstep(0.0, 0.38, input.localHeight));
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, baseAo);

  // Selection / hover / hull-down tactical Fresnel rim
  let rimPow = pow(1.0 - max(dot(n, viewDir), 0.0), 2.5);
  var rimColor = mix(vec3<f32>(0.35, 0.55, 0.85), accLin, 0.45);
  var rimStrength = 0.22;
  if (isSelected) {
    rimColor = vec3<f32>(0.35, 1.65, 0.85);
    rimStrength = 0.95;
  } else if (isHovered) {
    rimColor = vec3<f32>(0.95, 1.05, 1.25);
    rimStrength = 0.65;
  } else if (isHullDown) {
    rimColor = vec3<f32>(1.25, 0.75, 0.18);
    rimStrength = 0.45;
  }

  color += rimColor * (rimPow * rimStrength) + emissive;

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.58);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 4. Rigid Obstacle Pipeline (PBR Concrete & Armored Bastions with Shadows)
// ============================================================================

struct ObstacleVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) instCenter: vec3<f32>,
  @location(3) instSize: vec3<f32>,
}

struct ObstacleVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) localUv: vec2<f32>,
}

@vertex
fn obstacle_vs(input: ObstacleVsIn) -> ObstacleVsOut {
  let worldPos = input.instCenter + input.localPos * input.instSize;
  var out: ObstacleVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = input.localNormal;
  out.localUv = input.localPos.xz + vec2<f32>(0.5, 0.5);
  return out;
}

@fragment
fn obstacle_fs(input: ObstacleVsOut) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let isRoof = n.y > 0.6;
  var albedo = select(vec3<f32>(0.095, 0.112, 0.128), vec3<f32>(0.145, 0.165, 0.185), isRoof);
  let edgeDist = min(min(input.localUv.x, 1.0 - input.localUv.x), min(input.localUv.y, 1.0 - input.localUv.y));
  if (isRoof && edgeDist < 0.12) {
    albedo = vec3<f32>(0.24, 0.26, 0.28);
  }
  let grit = terrain_detail_fbm(input.worldPos.xz * 2.0 + vec2<f32>(input.worldPos.y));
  albedo *= 0.88 + grit * 0.24;

  let shadowVis = sample_shadow_pcf(input.worldPos, n);
  var color = eval_pbr_lighting(albedo, 0.18, 0.72, n, viewDir, shadowVis, 1.0);

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.85);
  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 5. HDR Volumetric VFX Pipeline (Bloom-Ready Tracers, Sky Beams, Explosions, Sparks)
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
}

@vertex
fn vfx_vs(input: VfxVsIn) -> VfxVsOut {
  let a = input.v0.xyz;
  let b = vec3<f32>(input.v0.w, input.v1.x, input.v1.y);
  let col = vec3<f32>(input.v1.z, input.v1.w, input.v2.x);
  let alpha = input.v2.y;
  let radius = input.v2.z;
  let kind = input.v2.w;

  var worldPos = a;

  if (kind < 0.5 || kind > 4.5) {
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
    let along = mix(a, b, input.corner.y * 0.5 + 0.5);
    worldPos = along + side * (input.corner.x * radius);
  } else if (kind > 2.5 && kind < 4.5) {
    worldPos = a + vec3<f32>(input.corner.x * radius, 0.0, input.corner.y * radius);
  } else {
    let toCam = normalize(frame.cameraPos.xyz - a);
    let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), toCam));
    let up = cross(toCam, right);
    worldPos = a + (right * input.corner.x + up * input.corner.y) * radius;
  }

  var out: VfxVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = input.corner;
  out.colorAlpha = vec4<f32>(col, alpha);
  out.kind = kind;
  return out;
}

@fragment
fn vfx_fs(input: VfxVsOut) -> @location(0) vec4<f32> {
  let r = length(input.uv);
  var a = input.colorAlpha.a;
  // Boost emissive into HDR range [1.5..4.0] so bloom catches lasers, sky beams, and explosions!
  var col = pow(max(input.colorAlpha.rgb, vec3<f32>(0.0)), vec3<f32>(1.6)) * 2.4;

  if (input.kind < 0.5 || input.kind > 4.5) {
    let edge = 1.0 - smoothstep(0.15, 1.0, abs(input.uv.x));
    let cap = 1.0 - smoothstep(0.75, 1.0, abs(input.uv.y));
    let core = 1.0 - smoothstep(0.0, 0.45, abs(input.uv.x));
    col = mix(col, vec3<f32>(3.6, 3.4, 3.0), core * 0.65);
    a = a * edge * cap;
  } else if (input.kind > 3.5 && input.kind < 4.5) {
    let ring1 = 1.0 - smoothstep(0.0, 0.16, abs(r - 0.82));
    let ring2 = (1.0 - smoothstep(0.0, 0.12, abs(r - 0.52))) * 0.55;
    let fill = (1.0 - smoothstep(0.0, 0.95, r)) * 0.18;
    a = a * clamp(ring1 + ring2 + fill, 0.0, 1.0);
  } else if (input.kind > 2.5 && input.kind < 3.5) {
    let ring = 1.0 - smoothstep(0.0, 0.22, abs(r - 0.78));
    a = a * ring;
  } else {
    let glow = exp(-r * r * 3.2);
    let hot = exp(-r * r * 9.0);
    col = mix(col, vec3<f32>(3.8, 3.3, 2.2), hot * 0.75);
    a = a * glow * (1.0 - smoothstep(0.85, 1.0, r));
  }

  if (a < 0.01) {
    discard;
  }
  return vec4<f32>(col * a, a);
}

// ============================================================================
// 6. Tactical Overlay Line / Ring Pipeline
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

@fragment
fn overlay_fs(input: OverlayVsOut) -> @location(0) vec4<f32> {
  // Slight HDR lift so selection rings & order lines stay vivid after ACES tonemapping
  let lin = pow(max(input.color.rgb, vec3<f32>(0.0)), vec3<f32>(1.8)) * 1.45;
  return vec4<f32>(lin * input.color.a, input.color.a);
}
