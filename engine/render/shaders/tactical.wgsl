// Bloodfront Canonical Tactical PBR + Shadow Map + Dynamic Lighting + FOW WGSL Shader Set
// Shared between `hosts/web` (WebGPU) and `hosts/native` (wgpu-native).
// Outputs linear HDR color into an `rgba16float` target (composited with bloom + FXAA + ACES in postfx.wgsl).

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  lightViewProjFar: mat4x4<f32>,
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
  // x: shadowStrength (0..1), y: shadowBias, z: fogOfWarEnabled (0|1), w: pointLightCount (0..16)
  pbrParams: vec4<f32>,
  // x: waterLevel (-1.8), y: waterEnabled (0|1), z: unused, w: unused
  extraParams: vec4<f32>,
  // Dynamic point lights from active explosions, muzzle flashes & orbital beams:
  // xyz: worldPos, w: radius
  pointLights: array<vec4<f32>, 16>,
  // rgb: linear color, w: intensity
  pointColors: array<vec4<f32>, 16>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowSampler: sampler_comparison;
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var fowSampler: sampler;
@group(0) @binding(4) var fowMap: texture_2d<f32>;

@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var auxTexture: texture_2d<f32>;
@group(1) @binding(2) var normalTexture: texture_2d<f32>;
@group(1) @binding(3) var mrTexture: texture_2d<f32>;
@group(1) @binding(4) var emissiveTexture: texture_2d<f32>;

// 16 pose banks of 64 joints: (clip idle|walk|fire|die) * 4 + phase bucket (0|25|50|75% of the clip)
@group(2) @binding(0) var<storage, read> jointMatrices: array<mat4x4<f32>>;

const PI: f32 = 3.14159265;
const FOG_COLOR: vec3<f32> = vec3<f32>(0.022, 0.042, 0.068);
const SUN_RADIANCE: vec3<f32> = vec3<f32>(2.45, 2.22, 1.88);
const SKY_ZENITH: vec3<f32> = vec3<f32>(0.024, 0.052, 0.105);
const SKY_HORIZON: vec3<f32> = vec3<f32>(0.095, 0.155, 0.215);
const GROUND_BOUNCE: vec3<f32> = vec3<f32>(0.035, 0.042, 0.052);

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
  // Always sample unconditionally in uniform control flow
  let fowUv = world_to_field_uv(worldPos);
  let vis = textureSample(fowMap, fowSampler, fowUv).r;
  if (frame.pbrParams.z < 0.5) {
    return color;
  }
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

fn sample_cascade_pcf(localUv: vec2<f32>, refDepth: f32, tileOffsetX: f32) -> f32 {
  // Side-by-side 2-cascade atlas, twice as wide as tall: each tile is UV width 0.5, height 1.0
  let atlasUv = vec2<f32>(tileOffsetX + localUv.x * 0.5, localUv.y);
  let texel = 1.0 / vec2<f32>(textureDimensions(shadowMap));
  let halfTexel = texel * 0.5;
  let uvMin = vec2<f32>(tileOffsetX + halfTexel.x, halfTexel.y);
  let uvMax = vec2<f32>(tileOffsetX + 0.5 - halfTexel.x, 1.0 - halfTexel.y);
  let clampedDepth = clamp(refDepth, 0.0, 1.0);

  var vis = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let sampleUv = clamp(atlasUv + vec2<f32>(f32(dx), f32(dy)) * texel * 1.25, uvMin, uvMax);
      vis += textureSampleCompare(shadowMap, shadowSampler, sampleUv, clampedDepth);
    }
  }
  return vis / 9.0;
}

fn sample_shadow_pcf(worldPos: vec3<f32>, worldNormal: vec3<f32>) -> f32 {
  let sun = normalize(frame.sunDir.xyz);
  let ndl = max(dot(worldNormal, sun), 0.0);

  // Cascade 0 (Near, 38m radius, left tile [0.0..0.5]): tight normal-offset bias for crisp unit/turret shadows
  let offsetNear = worldPos + worldNormal * (0.08 + (1.0 - ndl) * 0.22);
  let lightClipNear = frame.lightViewProj * vec4<f32>(offsetNear, 1.0);
  let ndcNear = lightClipNear.xyz / max(lightClipNear.w, 1e-4);
  let localUvNear = vec2<f32>(ndcNear.x * 0.5 + 0.5, 0.5 - ndcNear.y * 0.5);
  let refDepthNear = ndcNear.z - frame.pbrParams.y * 0.75;

  // Cascade 1 (Far, 145m radius, right tile [0.5..1.0]): wider normal-offset bias for distant ridges
  let offsetFar = worldPos + worldNormal * (0.22 + (1.0 - ndl) * 0.52);
  let lightClipFar = frame.lightViewProjFar * vec4<f32>(offsetFar, 1.0);
  let ndcFar = lightClipFar.xyz / max(lightClipFar.w, 1e-4);
  let localUvFar = vec2<f32>(ndcFar.x * 0.5 + 0.5, 0.5 - ndcFar.y * 0.5);
  let refDepthFar = ndcFar.z - frame.pbrParams.y * 1.25;

  // Sample both cascades unconditionally in uniform control flow for WebGPU validation safety
  let visNear = sample_cascade_pcf(localUvNear, refDepthNear, 0.0);
  let visFar = sample_cascade_pcf(localUvFar, refDepthFar, 0.5);

  let farEdgeDist = min(min(localUvFar.x, 1.0 - localUvFar.x), min(localUvFar.y, 1.0 - localUvFar.y));
  let farBorderFade = smoothstep(0.0, 0.055, farEdgeDist) * select(0.0, 1.0, refDepthFar >= 0.0 && refDepthFar <= 1.0);
  let visFarFaded = mix(1.0, visFar, farBorderFade);

  // Smooth cascade transition near Cascade 0 edge ([0.80..0.95] NDC)
  let nearMaxNdc = max(abs(ndcNear.x), abs(ndcNear.y));
  let inNearDepth = select(0.0, 1.0, refDepthNear >= 0.0 && refDepthNear <= 1.0);
  let nearWeight = (1.0 - smoothstep(0.80, 0.95, nearMaxNdc)) * inNearDepth;

  let shadowFactor = mix(visFarFaded, visNear, nearWeight);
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

fn eval_point_lights(
  worldPos: vec3<f32>,
  albedo: vec3<f32>,
  metallic: f32,
  roughness: f32,
  n: vec3<f32>,
  viewDir: vec3<f32>,
) -> vec3<f32> {
  let count = min(u32(round(frame.pbrParams.w)), 16u);
  if (count == 0u) {
    return vec3<f32>(0.0);
  }
  let r = clamp(roughness, 0.08, 0.96);
  let f0 = mix(vec3<f32>(0.04), albedo, metallic);
  let ndv = max(dot(n, viewDir), 0.001);
  var accum = vec3<f32>(0.0);

  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let lp = frame.pointLights[i];
    let lc = frame.pointColors[i];
    let toL = lp.xyz - worldPos;
    let distSq = dot(toL, toL);
    let radius = max(lp.w, 0.1);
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
    let atten = (falloff * falloff) / (1.0 + distSq * 0.045);
    let hVec = normalize(lDir + viewDir);
    let ndh = max(dot(n, hVec), 0.0);
    let D = ggx_distribution(ndh, r);
    let F = fresnel_schlick(max(dot(hVec, viewDir), 0.0), f0);
    let spec = D * F * 0.25;
    let kd = (vec3<f32>(1.0) - F) * (1.0 - metallic);
    accum += (kd * albedo / PI + spec) * lc.rgb * (lc.w * atten * ndl);
  }
  return accum;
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

// Shared local unit turret yaw + barrel recoil + procedural infantry stride bob/sway
fn animate_unit_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  partId: f32,
  hullYaw: f32,
  turretYaw: f32,
  recoil: f32,
  instPos: vec3<f32>,
  flags: f32,
) -> mat2x3<f32> {
  var p = localPos;
  var n = localNormal;
  // Barrel vertices (partId >= 2.5): recoil kick-back along local -Z before turret rotation
  if (partId >= 2.5) {
    p.z -= recoil * 0.45;
  }
  // Turret & barrel vertices (partId >= 1.5): rotate locally by (turret_yaw - hull_yaw) around Y
  let relYaw = turretYaw - hullYaw;
  let ct = cos(relYaw);
  let st = sin(relYaw);
  if (partId >= 1.5) {
    p = vec3<f32>(p.x * ct + p.z * st, p.y, -p.x * st + p.z * ct);
    n = vec3<f32>(n.x * ct + n.z * st, n.y, -n.x * st + n.z * ct);
  }
  // Procedural infantry stride bob/sway (FLAG_ON_FOOT) vs vehicle suspension recoil kickback & idle micro-bob
  let flagsU = u32(round(flags));
  if ((flagsU & 8u) != 0u) {
    let localY = max(p.y, 0.0);
    let phase = frame.fxParams.y * 9.0 + instPos.x * 1.7 + instPos.z * 1.3;
    p.y += sin(phase) * 0.06 * localY;
    p.x += cos(phase * 0.5) * 0.035 * localY;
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
  return mat2x3<f32>(p, n);
}

// First joint matrix of the pose bank a unit is in. `selectUnitAnimation` in `hosts/web/src/clips.ts`
// makes the same choice for the skeleton gizmos.
fn anim_bank_offset(flags: f32, hpFrac: f32, recoil: f32) -> u32 {
  let flagsU = u32(round(flags));
  var clipSlot = 0u; // idle
  if (hpFrac <= 0.01) {
    clipSlot = 3u; // die
  } else if ((flagsU & 16u) != 0u || recoil > 0.15) {
    clipSlot = 2u; // fire
  } else if ((flagsU & 32u) != 0u) {
    clipSlot = 1u; // walk
  }
  let phase = (flagsU >> 6u) & 3u;
  return (clipSlot * 4u + phase) * 64u;
}

// 4-bone linear-blend GPU skeletal skinning in local mesh space
fn skin_vertex_local(
  localPos: vec3<f32>,
  localNormal: vec3<f32>,
  joints: vec4<f32>,
  weights: vec4<f32>,
  bankOffset: u32,
) -> mat2x3<f32> {
  let maxIdx = max(arrayLength(&jointMatrices), 1u) - 1u;
  // Joints past the palette stay inside their own bank instead of reading the next pose
  let j = min(vec4<u32>(round(max(joints, vec4<f32>(0.0)))), vec4<u32>(63u));
  let j0 = min(bankOffset + j.x, maxIdx);
  let j1 = min(bankOffset + j.y, maxIdx);
  let j2 = min(bankOffset + j.z, maxIdx);
  let j3 = min(bankOffset + j.w, maxIdx);

  let wSum = weights.x + weights.y + weights.z + weights.w;
  var w = weights;
  if (wSum > 1e-5) {
    w = weights / wSum;
  } else {
    w = vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }

  let skinMat =
    jointMatrices[j0] * w.x +
    jointMatrices[j1] * w.y +
    jointMatrices[j2] * w.z +
    jointMatrices[j3] * w.w;

  let skinnedPos = (skinMat * vec4<f32>(localPos, 1.0)).xyz;
  let skinMat3 = mat3x3<f32>(skinMat[0].xyz, skinMat[1].xyz, skinMat[2].xyz);
  let rawNorm = skinMat3 * localNormal;
  let nLen = length(rawNorm);
  let skinnedNormal = select(localNormal, rawNorm / nLen, nLen > 1e-5);
  return mat2x3<f32>(skinnedPos, skinnedNormal);
}

// ============================================================================
// 0. Shadow Map Depth-Only Vertex Entrypoints (uniform-only bind group 0!)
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
  @location(3) partId: f32,
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
  @location(7) instAccentFlags: vec4<f32>,
  @location(8) instAnimState: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let pos = instPosYaw.xyz;
  let yaw = instPosYaw.w;
  let scale = instScaleHp.xyz;
  let anim = animate_unit_local(
    localPos,
    vec3<f32>(0.0, 1.0, 0.0),
    partId,
    yaw,
    instAnimState.x,
    instAnimState.y,
    pos,
    instAccentFlags.w,
  );
  let scaled = anim[0] * scale;
  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(scaled.x * c + scaled.z * s, scaled.y, -scaled.x * s + scaled.z * c);
  return frame.lightViewProj * vec4<f32>(pos + rotPos, 1.0);
}

@vertex
fn shadow_skinned_unit_vs(
  @location(0) localPos: vec3<f32>,
  @location(3) partId: f32,
  @location(4) instPosYaw: vec4<f32>,
  @location(5) instScaleHp: vec4<f32>,
  @location(7) instAccentFlags: vec4<f32>,
  @location(8) instAnimState: vec4<f32>,
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let pos = instPosYaw.xyz;
  let yaw = instPosYaw.w;
  let scale = instScaleHp.xyz;
  let bank = anim_bank_offset(instAccentFlags.w, instScaleHp.w, instAnimState.y);
  let skinned = skin_vertex_local(localPos, vec3<f32>(0.0, 1.0, 0.0), joints, weights, bank);
  let anim = animate_unit_local(
    skinned[0],
    skinned[1],
    partId,
    yaw,
    instAnimState.x,
    instAnimState.y,
    pos,
    instAccentFlags.w,
  );
  let uScale = max(scale.x, max(scale.y, scale.z));
  let scaled = anim[0] * uScale;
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
// 2. Chunked Terrain Pipeline (4-Layer Splat + Water Basins + Shadows + Point Lights + FOW + LOS)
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

// Rich 4-layer splat: (1) valley grass/loam, (2) slope rock strata, (3) alpine ridge stone, (4) charred crater rim
fn eval_terrain_splat(worldPos: vec3<f32>, hNorm: f32, slope: f32, scorch: f32, detail: f32) -> vec4<f32> {
  // Layer 1: Valley grass & dark fertile loam
  let cLoam  = vec3<f32>(0.055, 0.072, 0.062);
  let cGrass = vec3<f32>(0.095, 0.145, 0.088);
  let valleyCol = mix(cLoam, cGrass, smoothstep(0.25, 0.78, detail));

  // Layer 2: Slope rock strata with geological elevation banding
  let strataBand = 0.5 + 0.5 * sin(worldPos.y * 3.4 + detail * 2.8);
  let cRockDark = vec3<f32>(0.065, 0.074, 0.088);
  let cRockLight = vec3<f32>(0.145, 0.152, 0.165);
  let strataCol = mix(cRockDark, cRockLight, strataBand * 0.65 + detail * 0.35);

  // Layer 3: Alpine ridge stone & sunlit ochre-slate crests
  let cRidgeBase = vec3<f32>(0.245, 0.232, 0.185);
  let cAlpineCrest = vec3<f32>(0.420, 0.395, 0.335);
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
  col = mix(col, craterCol, scorchMask * 0.90);

  let roughness = clamp(
    mix(0.86, 0.64, ridgeMask) + rockMask * 0.08 + scorchMask * 0.14 + (0.5 - detail) * 0.12,
    0.42,
    0.96,
  );
  return vec4<f32>(col, roughness);
}

@fragment
fn terrain_fs(input: TerrainVsOut) -> @location(0) vec4<f32> {
  let baseN = normalize(input.worldNormal);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  // Procedural micro-detail normal perturbation fading smoothly with distance
  let detailFade = 1.0 - smoothstep(65.0, 220.0, dist);
  let eps = 0.22;
  let d0 = terrain_detail_fbm(input.worldPos.xz);
  let dx = terrain_detail_fbm(input.worldPos.xz + vec2<f32>(eps, 0.0)) - d0;
  let dz = terrain_detail_fbm(input.worldPos.xz + vec2<f32>(0.0, eps)) - d0;
  let slope = 1.0 - clamp(baseN.y, 0.0, 1.0);
  let bumpAmp = (0.44 + slope * 0.98 + input.scorch * 0.88) * detailFade;
  var n = normalize(baseN + vec3<f32>(-dx * bumpAmp, 0.0, -dz * bumpAmp));

  let minH = frame.terrainParams.z;
  let maxH = max(frame.terrainParams.w, minH + 0.01);
  let hSpan = maxH - minH;
  let hNorm = clamp((input.worldPos.y - minH) / hSpan, 0.0, 1.0);

  let splat = eval_terrain_splat(input.worldPos, hNorm, slope, input.scorch, d0);
  var albedo = splat.rgb;
  var metallic = 0.04;
  var roughness = splat.w;
  let craterAo = (1.0 - input.scorch * 0.42) * mix(1.0, 0.84, smoothstep(0.22, 0.72, slope) * (1.0 - hNorm));

  // Optional animated water surface in deep low basins (y < waterLevel, default -1.8)
  let waterLevel = frame.extraParams.x;
  let waterEnabled = frame.extraParams.y > 0.5;
  let waterDepth = waterLevel - input.worldPos.y;
  if (waterEnabled && waterDepth > 0.0) {
    let t = frame.fxParams.y;
    let w1 = sin(input.worldPos.x * 1.35 + t * 1.8) * cos(input.worldPos.z * 1.15 - t * 1.4);
    let w2 = sin((input.worldPos.x - input.worldPos.z) * 2.2 - t * 2.3);
    let rippleN = normalize(vec3<f32>((w1 + w2) * 0.045, 1.0, (w1 - w2) * 0.045));
    let submerge = smoothstep(0.0, 0.55, waterDepth);
    let shallowCol = vec3<f32>(0.045, 0.145, 0.175);
    let deepCol = vec3<f32>(0.014, 0.048, 0.088);
    let waterCol = mix(shallowCol, deepCol, smoothstep(0.0, 2.2, waterDepth));
    albedo = mix(albedo, waterCol, submerge * 0.92);
    n = normalize(mix(n, rippleN, submerge));
    roughness = mix(roughness, 0.10, submerge);
    metallic = mix(metallic, 0.18, submerge);
  }

  let shadowVis = sample_shadow_pcf(input.worldPos, baseN);
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, craterAo);
  color += eval_point_lights(input.worldPos, albedo, metallic, roughness, n, viewDir);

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

  let fieldUv = world_to_field_uv(input.worldPos);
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

  color = apply_fog_of_war(color, input.worldPos);

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.92);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 3. Generic Instanced PBR Unit Pipeline (20-Float Stride + Turret/Recoil Anim + Point Lights + FOW)
// ============================================================================

struct UnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per-instance 20-float stride (5 x vec4<f32> = 80 bytes):
  @location(4) instPosYaw: vec4<f32>,      // x, y, z, hull_yaw
  @location(5) instScaleHp: vec4<f32>,     // sx, sy, sz, hp_frac
  @location(6) instPrimaryMesh: vec4<f32>, // r, g, b, mesh_kind
  @location(7) instAccentFlags: vec4<f32>, // acc_r, acc_g, acc_b, flags
  @location(8) instAnimState: vec4<f32>,   // turret_yaw, recoil, vet_level, suppression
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
  let pos = input.instPosYaw.xyz;
  let yaw = input.instPosYaw.w;
  let scale = input.instScaleHp.xyz;
  let hpFrac = input.instScaleHp.w;
  let flags = input.instAccentFlags.w;

  let anim = animate_unit_local(
    input.localPos,
    input.localNormal,
    input.partId,
    yaw,
    input.instAnimState.x,
    input.instAnimState.y,
    pos,
    flags,
  );
  let animPos = anim[0];
  let animNormal = anim[1];

  let scaled = animPos * scale;
  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(scaled.x * c + scaled.z * s, scaled.y, -scaled.x * s + scaled.z * c);

  let invScale = vec3<f32>(1.0 / max(scale.x, 0.01), 1.0 / max(scale.y, 0.01), 1.0 / max(scale.z, 0.01));
  let scaledNormal = normalize(animNormal * invScale);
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
  out.vetAndSupp = vec2<f32>(input.instAnimState.z, input.instAnimState.w);
  return out;
}

struct SkinnedUnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) partId: f32,
  // Per-instance 20-float stride (5 x vec4<f32> = 80 bytes):
  @location(4) instPosYaw: vec4<f32>,      // x, y, z, hull_yaw
  @location(5) instScaleHp: vec4<f32>,     // sx, sy, sz, hp_frac
  @location(6) instPrimaryMesh: vec4<f32>, // r, g, b, mesh_kind
  @location(7) instAccentFlags: vec4<f32>, // acc_r, acc_g, acc_b, flags
  @location(8) instAnimState: vec4<f32>,   // turret_yaw, recoil, vet_level, suppression
  // Per-vertex skeletal skinning attributes:
  @location(9) joints: vec4<f32>,
  @location(10) weights: vec4<f32>,
}

@vertex
fn skinned_unit_vs(input: SkinnedUnitVsIn) -> UnitVsOut {
  let pos = input.instPosYaw.xyz;
  let yaw = input.instPosYaw.w;
  let scale = input.instScaleHp.xyz;
  let hpFrac = input.instScaleHp.w;
  let flags = input.instAccentFlags.w;

  let bank = anim_bank_offset(flags, hpFrac, input.instAnimState.y);
  let skinned = skin_vertex_local(input.localPos, input.localNormal, input.joints, input.weights, bank);
  let anim = animate_unit_local(
    skinned[0],
    skinned[1],
    input.partId,
    yaw,
    input.instAnimState.x,
    input.instAnimState.y,
    pos,
    flags,
  );
  let animPos = anim[0];
  let animNormal = anim[1];

  let uScale = max(scale.x, max(scale.y, scale.z));
  let scaled = animPos * uScale;
  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(scaled.x * c + scaled.z * s, scaled.y, -scaled.x * s + scaled.z * c);

  let scaledNormal = normalize(animNormal);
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
  out.localHeight = clamp(skinned[0].y, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(hpFrac, flags);
  out.vetAndSupp = vec2<f32>(input.instAnimState.z, input.instAnimState.w);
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
  let texSample = textureSample(auxTexture, texSampler, input.uv).rgb;
  let normalSample = textureSample(normalTexture, texSampler, input.uv).rgb;
  let mrSample = textureSample(mrTexture, texSampler, input.uv);
  let emissiveSample = textureSample(emissiveTexture, texSampler, input.uv).rgb;

  let dp1 = dpdx(input.worldPos);
  let dp2 = dpdy(input.worldPos);
  let duv1 = dpdx(input.uv);
  let duv2 = dpdy(input.uv);
  let dp2perp = cross(dp2, baseN);
  let dp1perp = cross(baseN, dp1);
  let T = dp2perp * duv1.x + dp1perp * duv2.x;
  let B = dp2perp * duv1.y + dp1perp * duv2.y;
  let maxLenSq = max(dot(T, T), dot(B, B));
  var n = baseN;
  let nDev = length(normalSample - vec3<f32>(0.5, 0.5, 1.0));
  if (nDev > 0.015 && maxLenSq > 1e-8) {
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

  // Preserve authored glTF/Bloodlathe PBR colors (skin, cloth, metal) with a subtle faction
  // tint instead of crushing opposing hues to black, while keeping procedural white meshes 100% faction-colored.
  let authoredWeight = smoothstep(0.015, 0.06, length(texSample - vec3<f32>(1.0)));
  let authoredAlbedo = mix(texSample, texSample * (vec3<f32>(0.82) + primLin * 0.36), 0.35);
  var albedo = mix(primLin * texSample, authoredAlbedo, authoredWeight);
  var metallic = 0.42;
  var roughness = 0.44;
  var emissive = vec3<f32>(0.0);

  if (input.partId > 0.5 && input.partId < 1.15) {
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

  // Modulate metallic & roughness from glTF MR map (G=roughness, B=metallic; default fallback 140/255 & 40/255 = 1.0x)
  roughness = clamp(roughness * (mrSample.g / (140.0 / 255.0)), 0.08, 0.98);
  metallic = clamp(metallic * (mrSample.b / (40.0 / 255.0)), 0.0, 1.0);
  // Additive HDR glow from glTF emissive map
  emissive += emissiveSample * 2.2;

  // Combat wear / battle-damage darkening
  albedo = mix(vec3<f32>(0.06, 0.05, 0.045), albedo, 0.45 + 0.55 * hpFrac);

  let heightAo = mix(0.36, 1.0, smoothstep(0.0, 0.42, input.localHeight));
  let underAo = mix(0.72, 1.0, smoothstep(-0.45, 0.25, baseN.y));
  let groundContact = mix(0.76, 1.0, smoothstep(0.0, 0.16, input.localHeight));
  let shadowVis = sample_shadow_pcf(input.worldPos, baseN) * groundContact;
  let baseAo = heightAo * underAo;
  var color = eval_pbr_lighting(albedo, metallic, roughness, n, viewDir, shadowVis, baseAo);
  color += eval_point_lights(input.worldPos, albedo, metallic, roughness, n, viewDir);

  // Selection / hover / hull-down / suppression tactical Fresnel rim
  let rimPow = pow(1.0 - max(dot(n, viewDir), 0.0), 2.5);
  var rimColor = mix(vec3<f32>(0.35, 0.55, 0.85), vetAccent, 0.45);
  var rimStrength = 0.22 + vetBoost * 0.16;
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

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.58);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 4. Rigid Obstacle Pipeline (PBR Concrete & Armored Bastions + Point Lights + FOW)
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
  @location(3) localHeight: f32,
}

@vertex
fn obstacle_vs(input: ObstacleVsIn) -> ObstacleVsOut {
  let worldPos = input.instCenter + input.localPos * input.instSize;
  var out: ObstacleVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = input.localNormal;
  out.localUv = input.localPos.xz + vec2<f32>(0.5, 0.5);
  out.localHeight = clamp(input.localPos.y + 0.5, 0.0, 1.0);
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

  // Grounding contact shadow & height ambient occlusion near y = 0 base
  let heightAo = mix(0.40, 1.0, smoothstep(0.0, 0.36, input.localHeight));
  let groundContact = mix(0.72, 1.0, smoothstep(0.0, 0.14, input.localHeight));
  let shadowVis = sample_shadow_pcf(input.worldPos, n) * groundContact;
  var color = eval_pbr_lighting(albedo, 0.18, 0.72, n, viewDir, shadowVis, heightAo);
  color += eval_point_lights(input.worldPos, albedo, 0.18, 0.72, n, viewDir);
  color = apply_fog_of_war(color, input.worldPos);

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.85);
  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 5. Persistent Ground Scorch Decal Pipeline (Alpha-Blended Crater & Blast Marks)
// ============================================================================

struct DecalVsIn {
  @location(0) corner: vec2<f32>,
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

@vertex
fn decal_vs(input: DecalVsIn) -> DecalVsOut {
  let center = input.v0.xyz;
  let emberHeat = input.v0.w;
  let rotSeed = input.v1.x;
  let col = vec3<f32>(input.v1.z, input.v1.w, input.v2.x);
  let alpha = input.v2.y;
  let radius = input.v2.z;

  let c = cos(rotSeed);
  let s = sin(rotSeed);
  let rc = vec2<f32>(input.corner.x * c - input.corner.y * s, input.corner.x * s + input.corner.y * c);
  let worldPos = center + vec3<f32>(rc.x * radius, 0.0, rc.y * radius);

  var out: DecalVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = input.corner;
  out.worldPos = worldPos;
  out.colorAlpha = vec4<f32>(col, alpha);
  out.heatAndSeed = vec2<f32>(emberHeat, rotSeed);
  return out;
}

@fragment
fn decal_fs(input: DecalVsOut) -> @location(0) vec4<f32> {
  let r = length(input.uv);
  let n = value_noise(input.uv * 4.5 + vec2<f32>(input.heatAndSeed.y * 3.1, input.heatAndSeed.y * 1.7));
  let perturbedR = r + (n - 0.5) * 0.24;
  let disc = 1.0 - smoothstep(0.32, 0.96, perturbedR);
  let ring = exp(-pow((perturbedR - 0.62) * 5.2, 2.0));

  var col = input.colorAlpha.rgb * (0.45 + 0.55 * n);
  // Fresh blast craters glow with hot orange-red ember cracks along the rim
  let heat = input.heatAndSeed.x;
  let ember = vec3<f32>(2.4, 0.72, 0.14) * (ring * heat * (0.5 + 0.8 * n));
  col += ember;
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
}

/// Places one quad corner of a VFX primitive; shared by sim VFX and GPU-simulated particles.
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
  } else if (kind > 2.5 && kind < 4.5) {
    worldPos = a + vec3<f32>(corner.x * radius, 0.0, corner.y * radius);
  } else {
    let toCam = normalize(frame.cameraPos.xyz - a);
    let right = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), toCam));
    let up = cross(toCam, right);
    worldPos = a + (right * corner.x + up * corner.y) * radius;
  }

  var out: VfxVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = corner;
  out.colorAlpha = vec4<f32>(col, alpha);
  out.kind = kind;
  return out;
}

@vertex
fn vfx_vs(input: VfxVsIn) -> VfxVsOut {
  let a = input.v0.xyz;
  let b = vec3<f32>(input.v0.w, input.v1.x, input.v1.y);
  let col = vec3<f32>(input.v1.z, input.v1.w, input.v2.x);
  return vfx_quad(input.corner, a, b, col, input.v2.y, input.v2.z, input.v2.w);
}

// One instance per ring slot of the buffer `particles_compute.wgsl` integrates.
struct GpuParticleVsIn {
  @location(0) corner: vec2<f32>,
  @location(1) posAge: vec4<f32>,
  @location(2) velLife: vec4<f32>,
  // x: startSize, y: endSize
  @location(3) sizes: vec2<f32>,
  @location(4) color: vec4<f32>,
  @location(5) kind: f32,
}

// Seconds of travel a tracer-ribbon particle's tail trails behind it.
const PARTICLE_RIBBON_SEC: f32 = 0.045;

@vertex
fn gpu_particle_vs(input: GpuParticleVsIn) -> VfxVsOut {
  let age = input.posAge.w;
  let life = input.velLife.w;
  if (life <= 0.0 || age >= life) {
    // Dead slot: park the whole quad outside the clip volume.
    var dead: VfxVsOut;
    dead.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return dead;
  }

  let t = age / life;
  let fade = (1.0 - t) * (1.0 - t);
  let alpha = fade * select(0.92, 0.36, input.kind > 1.5);
  let radius = mix(input.sizes.x, input.sizes.y, t);
  let pos = input.posAge.xyz;
  let tail = select(pos, pos - input.velLife.xyz * PARTICLE_RIBBON_SEC, input.kind < 0.5);
  return vfx_quad(input.corner, pos, tail, input.color.rgb, alpha, radius, input.kind);
}

@fragment
fn vfx_fs(input: VfxVsOut) -> @location(0) vec4<f32> {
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
    // VFX_TRACER (0): crisp ballistic tracer ribbon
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

@fragment
fn overlay_fs(input: OverlayVsOut) -> @location(0) vec4<f32> {
  // Slight HDR lift so selection rings & order lines stay vivid after ACES tonemapping
  let lin = pow(max(input.color.rgb, vec3<f32>(0.0)), vec3<f32>(1.8)) * 1.45;
  return vec4<f32>(lin * input.color.a, input.color.a);
}
