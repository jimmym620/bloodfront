// Bloodfront Canonical Tactical WGSL Shader Set
// Shared between `hosts/web` (WebGPU) and `hosts/native` (wgpu-native, Phase 3).
// Zero hardcoded faction names or game content: all faction colors, mesh kinds, and
// overlay states flow from the engine's `RenderFrame` buffers.

struct FrameUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  // x: gridMode (0 = contours+grid, 1 = wireframe+contours, 2 = clean)
  // y: cellSize, z: minHeight, w: maxHeight
  terrainParams: vec4<f32>,
  // x: losOverlayAlpha (0 = off, >0 = active), y: timeSec, z: fogStart, w: fogEnd
  fxParams: vec4<f32>,
  // x: originX, y: originZ, z: fieldWidthWorld, w: fieldDepthWorld
  fieldBounds: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var losSampler: sampler;
@group(1) @binding(1) var losTexture: texture_2d<f32>;

const FOG_COLOR: vec3<f32> = vec3<f32>(0.048, 0.075, 0.108);
const SUN_COLOR: vec3<f32> = vec3<f32>(1.0, 0.945, 0.855);
const SKY_COLOR: vec3<f32> = vec3<f32>(0.25, 0.39, 0.54);
const GROUND_BOUNCE: vec3<f32> = vec3<f32>(0.08, 0.10, 0.12);

// ============================================================================
// 1. Chunked Terrain Pipeline (Elevation, Strata, Crater Scorch, Contours, LOS)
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

fn eval_elevation_albedo(hNorm: f32, slope: f32, scorch: f32) -> vec3<f32> {
  let cValley = vec3<f32>(0.115, 0.155, 0.195);
  let cLow    = vec3<f32>(0.195, 0.240, 0.245);
  let cMid    = vec3<f32>(0.305, 0.340, 0.268);
  let cRidge  = vec3<f32>(0.485, 0.460, 0.362);
  let cCrest  = vec3<f32>(0.655, 0.618, 0.505);
  let cCliff  = vec3<f32>(0.165, 0.185, 0.215);
  let cCrater = vec3<f32>(0.085, 0.075, 0.070);

  var col = mix(cValley, cLow, smoothstep(0.0, 0.24, hNorm));
  col = mix(col, cMid, smoothstep(0.22, 0.52, hNorm));
  col = mix(col, cRidge, smoothstep(0.48, 0.78, hNorm));
  col = mix(col, cCrest, smoothstep(0.75, 1.0, hNorm));

  let cliffMask = smoothstep(0.18, 0.44, slope);
  col = mix(col, cCliff, cliffMask * 0.78);

  // Scorched/excavated dark regolith inside fresh blast craters
  col = mix(col, cCrater, clamp(scorch, 0.0, 1.0) * 0.85);
  return col;
}

@fragment
fn terrain_fs(input: TerrainVsOut) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let sun = normalize(frame.sunDir.xyz);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let minH = frame.terrainParams.z;
  let maxH = max(frame.terrainParams.w, minH + 0.01);
  let hSpan = maxH - minH;
  let hNorm = clamp((input.worldPos.y - minH) / hSpan, 0.0, 1.0);
  let slope = 1.0 - clamp(n.y, 0.0, 1.0);

  let albedo = eval_elevation_albedo(hNorm, slope, input.scorch);

  let ndl = max(dot(n, sun), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let ambient = mix(GROUND_BOUNCE, SKY_COLOR, hemi) * 0.62;
  let halfVec = normalize(sun + viewDir);
  let spec = pow(max(dot(n, halfVec), 0.0), 28.0) * 0.09 * (0.4 + 0.6 * hNorm) * (1.0 - input.scorch * 0.7);

  var color = albedo * (ambient + SUN_COLOR * (ndl * 0.98)) + SUN_COLOR * spec;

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
  let losVal = textureSample(losTexture, losSampler, fieldUv).r;

  let gridMode = frame.terrainParams.x;
  let lineFade = 1.0 - smoothstep(140.0, 340.0, dist);
  if (gridMode < 1.5) {
    let contourTint = vec3<f32>(0.52, 0.78, 0.88);
    let gridTint = vec3<f32>(0.36, 0.58, 0.70);
    color = mix(color, color * 0.65 + contourTint * 0.22, minorContour * 0.26 * lineFade);
    color = mix(color, color * 0.50 + contourTint * 0.45, majorContour * 0.46 * lineFade);
    color = mix(color, color * 0.70 + gridTint * 0.34, tacticalGrid * 0.30 * lineFade);
    if (gridMode > 0.5) {
      color = mix(color * 0.58, vec3<f32>(0.32, 0.78, 0.94), wire * 0.72 * lineFade);
    }
  }

  // Toggleable LOS / Defilade overlay:
  // Hidden (0.0) = muted dark slate, HullDown (~0.5) = amber defilade band, Exposed (~1.0) = emerald sight
  let losAlpha = frame.fxParams.x;
  if (losAlpha > 0.01) {
    var losColor = vec3<f32>(0.08, 0.11, 0.18);
    var blend = 0.42;
    if (losVal > 0.75) {
      losColor = vec3<f32>(0.18, 0.82, 0.54);
      blend = 0.34;
    } else if (losVal > 0.25) {
      losColor = vec3<f32>(0.96, 0.68, 0.18);
      blend = 0.44;
    }
    color = mix(color, losColor, blend * losAlpha);
  }

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.92);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 2. Generic Instanced 3D Unit Pipeline (Procedural Kitbash & glTF/GLB Meshes)
// ============================================================================

struct UnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) partId: f32,
  // Per-instance 16-float stride from `bfrender`:
  // [x, y, z, yaw], [sx, sy, sz, hpFrac], [r, g, b, meshKind], [ar, ag, ab, flags]
  @location(3) instPosYaw: vec4<f32>,
  @location(4) instScaleHp: vec4<f32>,
  @location(5) instPrimaryMesh: vec4<f32>,
  @location(6) instAccentFlags: vec4<f32>,
}

struct UnitVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) primaryColor: vec3<f32>,
  @location(3) accentColor: vec3<f32>,
  @location(4) partId: f32,
  @location(5) localHeight: f32,
  @location(6) hpAndFlags: vec2<f32>,
}

@vertex
fn unit_vs(input: UnitVsIn) -> UnitVsOut {
  let pos = input.instPosYaw.xyz;
  let yaw = input.instPosYaw.w;
  let scale = input.instScaleHp.xyz;
  let hpFrac = input.instScaleHp.w;
  let flags = input.instAccentFlags.w;

  let scaled = vec3<f32>(
    input.localPos.x * scale.x,
    input.localPos.y * scale.y,
    input.localPos.z * scale.z,
  );

  let c = cos(yaw);
  let s = sin(yaw);
  let rotPos = vec3<f32>(
    scaled.x * c + scaled.z * s,
    scaled.y,
    -scaled.x * s + scaled.z * c,
  );

  let invScale = vec3<f32>(
    1.0 / max(scale.x, 0.01),
    1.0 / max(scale.y, 0.01),
    1.0 / max(scale.z, 0.01),
  );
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
  out.partId = input.partId;
  out.localHeight = clamp(input.localPos.y, 0.0, 1.0);
  out.hpAndFlags = vec2<f32>(hpFrac, flags);
  return out;
}

@fragment
fn unit_fs(input: UnitVsOut) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let sun = normalize(frame.sunDir.xyz);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let hpFrac = input.hpAndFlags.x;
  let flags = u32(round(input.hpAndFlags.y));
  let isSelected = (flags & 1u) != 0u;
  let isHovered = (flags & 2u) != 0u;
  let isHullDown = (flags & 4u) != 0u;
  let isFiring = (flags & 16u) != 0u;

  var albedo = input.primaryColor;
  var emissive = vec3<f32>(0.0);

  if (input.partId > 0.5 && input.partId < 1.5) {
    // Upper turret / trim slightly brighter
    albedo = mix(input.primaryColor, input.accentColor, 0.28);
  } else if (input.partId > 1.5 && input.partId < 2.5) {
    // Weapon barrel / directional heading chevron
    albedo = input.accentColor;
    emissive = input.accentColor * select(0.42, 1.15, isFiring);
  } else if (input.partId > 2.5) {
    // Secondary chassis / tread / dark mechanical trim
    albedo = input.primaryColor * 0.55;
  }

  // Subtle combat wear / damage darkening as HP drops
  let dmgTint = mix(vec3<f32>(0.24, 0.20, 0.18), albedo, 0.45 + 0.55 * hpFrac);
  albedo = dmgTint;

  let ndl = max(dot(n, sun), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let ambient = mix(GROUND_BOUNCE, SKY_COLOR, hemi) * 0.72;
  let halfVec = normalize(sun + viewDir);
  let spec = pow(max(dot(n, halfVec), 0.0), 36.0) * 0.24;

  let rimPow = pow(1.0 - max(dot(n, viewDir), 0.0), 2.5);
  var rimColor = mix(vec3<f32>(0.75, 0.88, 1.0), input.accentColor, 0.45);
  var rimStrength = 0.34;
  if (isSelected) {
    rimColor = vec3<f32>(0.45, 1.0, 0.75);
    rimStrength = 0.85;
  } else if (isHovered) {
    rimColor = vec3<f32>(0.92, 0.96, 1.0);
    rimStrength = 0.65;
  } else if (isHullDown) {
    rimColor = vec3<f32>(1.0, 0.80, 0.35);
    rimStrength = 0.45;
  }

  let baseAo = mix(0.62, 1.0, smoothstep(0.0, 0.35, input.localHeight));
  var color = albedo * (ambient + SUN_COLOR * (ndl * 0.95)) * baseAo;
  color += SUN_COLOR * spec + rimColor * (rimPow * rimStrength) + emissive;

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.62);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 3. Rigid Obstacle Pipeline (Bunkers, Walls, Fortifications)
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
  let sun = normalize(frame.sunDir.xyz);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);

  // Reinforced concrete / armored bastion surface with roof trim
  let isRoof = n.y > 0.6;
  var albedo = select(vec3<f32>(0.27, 0.30, 0.33), vec3<f32>(0.34, 0.37, 0.40), isRoof);
  let edgeDist = min(min(input.localUv.x, 1.0 - input.localUv.x), min(input.localUv.y, 1.0 - input.localUv.y));
  if (isRoof && edgeDist < 0.12) {
    albedo = vec3<f32>(0.45, 0.48, 0.50);
  }
  let ndl = max(dot(n, sun), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let ambient = mix(GROUND_BOUNCE, SKY_COLOR, hemi) * 0.65;
  var color = albedo * (ambient + SUN_COLOR * (ndl * 0.92));

  let fogT = smoothstep(frame.fxParams.z, frame.fxParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.85);
  return vec4<f32>(color, 1.0);
}

// ============================================================================
// 4. Generic VFX Pipeline (Tracers, Sky Beams, Muzzle, Explosions, Rings, Shields)
// ============================================================================

struct VfxVsIn {
  // Quad corner in [-1, 1] x [-1, 1]
  @location(0) corner: vec2<f32>,
  // Per-instance 12 floats: [ax, ay, az, bx], [by, bz, r, g], [b, alpha, radius, kind]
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
    // Beam / Tracer / DropTrail / SkyBeam: camera-aligned ribbon from `a` to `b`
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
    // ShockRing (3) or ShieldRipple (4): ground-parallel expanding ring quad
    worldPos = a + vec3<f32>(input.corner.x * radius, 0.0, input.corner.y * radius);
  } else {
    // MuzzleFlash (1) or ExplosionSphere (2): spherical billboard facing camera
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
  var col = input.colorAlpha.rgb;

  if (input.kind < 0.5 || input.kind > 4.5) {
    // Glowing beam / tracer with hot core
    let edge = 1.0 - smoothstep(0.15, 1.0, abs(input.uv.x));
    let cap = 1.0 - smoothstep(0.75, 1.0, abs(input.uv.y));
    let core = 1.0 - smoothstep(0.0, 0.45, abs(input.uv.x));
    col = mix(col, vec3<f32>(1.0, 0.98, 0.92), core * 0.65);
    a = a * edge * cap;
  } else if (input.kind > 3.5 && input.kind < 4.5) {
    // Shield ripple: crisp double-ring shimmer
    let ring1 = 1.0 - smoothstep(0.0, 0.16, abs(r - 0.82));
    let ring2 = (1.0 - smoothstep(0.0, 0.12, abs(r - 0.52))) * 0.55;
    let fill = (1.0 - smoothstep(0.0, 0.95, r)) * 0.18;
    a = a * clamp(ring1 + ring2 + fill, 0.0, 1.0);
  } else if (input.kind > 2.5 && input.kind < 3.5) {
    // Shockwave ring on ground
    let ring = 1.0 - smoothstep(0.0, 0.22, abs(r - 0.78));
    a = a * ring;
  } else {
    // Muzzle flash or fiery explosion sphere
    let glow = exp(-r * r * 3.2);
    let hot = exp(-r * r * 9.0);
    col = mix(col, vec3<f32>(1.0, 0.96, 0.82), hot * 0.75);
    a = a * glow * (1.0 - smoothstep(0.85, 1.0, r));
  }

  if (a < 0.01) {
    discard;
  }
  return vec4<f32>(col * a, a);
}

// ============================================================================
// 5. Tactical Overlay Line / Ring Pipeline (Selection, Orders, Drag-Facing)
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
  return vec4<f32>(input.color.rgb * input.color.a, input.color.a);
}
