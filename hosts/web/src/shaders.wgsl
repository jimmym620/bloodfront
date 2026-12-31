struct FrameUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>,
  sunDir: vec4<f32>,
  // x: gridMode (0 = contours+grid, 1 = wireframe+contours, 2 = clean)
  // y: cellSize, z: minHeight, w: maxHeight
  terrainParams: vec4<f32>,
  // x: unitYOffset, y: timeSec, z: fogStart, w: fogEnd
  unitParams: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

const FOG_COLOR: vec3<f32> = vec3<f32>(0.055, 0.084, 0.118);
const SUN_COLOR: vec3<f32> = vec3<f32>(1.0, 0.945, 0.845);
const SKY_COLOR: vec3<f32> = vec3<f32>(0.24, 0.37, 0.50);
const GROUND_BOUNCE: vec3<f32> = vec3<f32>(0.08, 0.10, 0.12);

// ============================================================================
// Terrain Pipeline
// ============================================================================

struct TerrainVsIn {
  @location(0) pos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) gridUv: vec2<f32>,
}

struct TerrainVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) gridUv: vec2<f32>,
}

@vertex
fn terrain_vs(input: TerrainVsIn) -> TerrainVsOut {
  var out: TerrainVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(input.pos, 1.0);
  out.worldPos = input.pos;
  out.worldNormal = input.normal;
  out.gridUv = input.gridUv;
  return out;
}

fn line_factor(coord: f32, widthPx: f32) -> f32 {
  let fw = max(fwidth(coord), 1e-4);
  let dist = abs(fract(coord - 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(0.0, widthPx, dist);
}

fn eval_elevation_albedo(hNorm: f32, slope: f32) -> vec3<f32> {
  // Defilade / tactical war-room palette:
  // deep slate valley -> weathered olive-khaki slopes -> sunlit sandstone crests
  let cValley = vec3<f32>(0.115, 0.155, 0.195);
  let cLow    = vec3<f32>(0.195, 0.235, 0.240);
  let cMid    = vec3<f32>(0.300, 0.335, 0.265);
  let cRidge  = vec3<f32>(0.475, 0.455, 0.360);
  let cCrest  = vec3<f32>(0.650, 0.615, 0.505);
  let cCliff  = vec3<f32>(0.175, 0.195, 0.225);

  var col = mix(cValley, cLow, smoothstep(0.0, 0.24, hNorm));
  col = mix(col, cMid, smoothstep(0.22, 0.52, hNorm));
  col = mix(col, cRidge, smoothstep(0.48, 0.78, hNorm));
  col = mix(col, cCrest, smoothstep(0.75, 1.0, hNorm));

  // Exposed dark rock strata on steep escarpments
  let cliffMask = smoothstep(0.18, 0.44, slope);
  col = mix(col, cCliff, cliffMask * 0.78);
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

  let albedo = eval_elevation_albedo(hNorm, slope);

  // Subtle tactical elevation step micro-banding for ridge relief
  let ndl = max(dot(n, sun), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let ambient = mix(GROUND_BOUNCE, SKY_COLOR, hemi) * 0.62;

  // Crisp subtle specular on sunlit rock/crests
  let halfVec = normalize(sun + viewDir);
  let spec = pow(max(dot(n, halfVec), 0.0), 28.0) * 0.09 * (0.4 + 0.6 * hNorm);

  var color = albedo * (ambient + SUN_COLOR * (ndl * 0.98)) + SUN_COLOR * spec;

  // Compute screen-space derivatives unconditionally in uniform control flow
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

  // Tactical contour + 10m grid / wireframe overlay
  let gridMode = frame.terrainParams.x;
  let lineFade = 1.0 - smoothstep(140.0, 320.0, dist);
  if (gridMode < 1.5) {
    let contourTint = vec3<f32>(0.52, 0.78, 0.88);
    let gridTint = vec3<f32>(0.36, 0.58, 0.70);

    color = mix(color, color * 0.65 + contourTint * 0.22, minorContour * 0.26 * lineFade);
    color = mix(color, color * 0.50 + contourTint * 0.45, majorContour * 0.46 * lineFade);
    color = mix(color, color * 0.70 + gridTint * 0.34, tacticalGrid * 0.32 * lineFade);

    if (gridMode > 0.5) {
      color = mix(color * 0.58, vec3<f32>(0.32, 0.78, 0.94), wire * 0.72 * lineFade);
    }
  }

  // Distance fog blending seamlessly into twilight slate backdrop
  let fogT = smoothstep(frame.unitParams.z, frame.unitParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.92);

  return vec4<f32>(color, 1.0);
}

// ============================================================================
// Instanced Unit Pipeline (Single pipeline reading 8-float WASM instance stride)
// ============================================================================

struct UnitVsIn {
  @location(0) localPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) partId: f32,
  // Per-instance 8-float stride from WASM: [x, y, z, yaw, sx, sy, sz, meta]
  @location(3) instPos: vec3<f32>,
  @location(4) instYaw: f32,
  @location(5) instScale: vec3<f32>,
  @location(6) instMeta: f32,
}

struct UnitVsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNormal: vec3<f32>,
  @location(2) unitMeta: f32,
  @location(3) partId: f32,
  @location(4) localHeight: f32,
}

@vertex
fn unit_vs(input: UnitVsIn) -> UnitVsOut {
  let metaInt = i32(round(input.instMeta));
  let isSquad = (metaInt == 1) || (metaInt == 3);

  var p = input.localPos;
  var n = input.localNormal;

  // Morph single composite mesh cleanly between Tank (meta 0, 2) and Infantry Squad (meta 1, 3):
  // partId 0 = lower hull / center trooper
  // partId 1 = turret / left-rear flanker trooper
  // partId 2 = forward gun barrel + nose heading chevron / squad forward chevron
  // partId 3 = right-rear flanker trooper (collapsed into hull for tanks)
  if (isSquad) {
    if (input.partId < 0.5) {
      // Center squad leader (upright silhouette shifted slightly forward)
      p = vec3<f32>(p.x * 0.34, p.y * 1.45, p.z * 0.30 + 0.16);
    } else if (input.partId < 1.5) {
      // Left-rear trooper
      p = vec3<f32>(p.x * 0.44 - 0.34, (p.y - 0.48) * 1.75, p.z * 0.40 - 0.22);
    } else if (input.partId < 2.5) {
      // Crisp forward directional heading chevron on ground/front
      p = vec3<f32>(p.x * 2.1, p.y * 0.22 + 0.04, p.z * 0.45 + 0.26);
    } else {
      // Right-rear trooper
      p = vec3<f32>(p.x * 0.44 + 0.34, (p.y - 0.48) * 1.75, p.z * 0.40 - 0.22);
    }
  } else {
    // Tank silhouette: collapse part 3 cleanly inside hull so only hull + turret + barrel show
    if (input.partId > 2.5) {
      p = vec3<f32>(0.0, 0.2, 0.0);
    }
  }

  let localHeight = clamp(p.y, 0.0, 1.0);

  // Apply per-instance scale and base Y alignment
  let scaled = vec3<f32>(
    p.x * input.instScale.x,
    (p.y + frame.unitParams.x) * input.instScale.y,
    p.z * input.instScale.z,
  );

  // Rotate around +Y by instYaw (local +Z points along (sin(yaw), 0, cos(yaw)))
  let c = cos(input.instYaw);
  let s = sin(input.instYaw);
  let rotPos = vec3<f32>(
    scaled.x * c + scaled.z * s,
    scaled.y,
    -scaled.x * s + scaled.z * c,
  );

  let invScale = vec3<f32>(
    1.0 / max(input.instScale.x, 0.01),
    1.0 / max(input.instScale.y, 0.01),
    1.0 / max(input.instScale.z, 0.01),
  );
  let scaledNormal = normalize(n * invScale);
  let worldNormal = normalize(vec3<f32>(
    scaledNormal.x * c + scaledNormal.z * s,
    scaledNormal.y,
    -scaledNormal.x * s + scaledNormal.z * c,
  ));

  let worldPos = input.instPos + rotPos;

  var out: UnitVsOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNormal = worldNormal;
  out.unitMeta = input.instMeta;
  out.partId = input.partId;
  out.localHeight = localHeight;
  return out;
}

@fragment
fn unit_fs(input: UnitVsOut) -> @location(0) vec4<f32> {
  let n = normalize(input.worldNormal);
  let sun = normalize(frame.sunDir.xyz);
  let viewVec = frame.cameraPos.xyz - input.worldPos;
  let dist = length(viewVec);
  let viewDir = viewVec / max(dist, 1e-4);

  let metaInt = i32(round(input.unitMeta));
  let isRed = metaInt >= 2;
  let isSquad = (metaInt == 1) || (metaInt == 3);

  // Faction base palette
  var baseHull = select(
    vec3<f32>(0.16, 0.48, 0.68), // Blue tactical cyan-steel
    vec3<f32>(0.68, 0.19, 0.16), // Red ember-crimson
    isRed,
  );
  var upperTrim = select(
    vec3<f32>(0.26, 0.66, 0.86),
    vec3<f32>(0.88, 0.31, 0.23),
    isRed,
  );
  var headingGlow = select(
    vec3<f32>(0.58, 0.93, 1.00), // Bright cyan heading beacon
    vec3<f32>(1.00, 0.68, 0.42), // Bright ember-amber heading beacon
    isRed,
  );

  // Slightly brighter desaturated armor contrast for infantry squads vs heavier darker tanks
  if (isSquad) {
    baseHull = mix(baseHull, vec3<f32>(0.78, 0.84, 0.90), 0.18);
  }

  var albedo = baseHull;
  var emissive = vec3<f32>(0.0);

  if (input.partId > 0.5 && input.partId < 1.5) {
    albedo = upperTrim;
  } else if (input.partId > 1.5 && input.partId < 2.5) {
    // Directional heading barrel / chevron indicator
    albedo = headingGlow;
    emissive = headingGlow * 0.48;
  } else if (input.partId > 2.5) {
    albedo = mix(baseHull, upperTrim, 0.55);
  }

  // Lighting: directional sun + hemisphere sky/ground + subtle specular + rim highlight
  let ndl = max(dot(n, sun), 0.0);
  let hemi = n.y * 0.5 + 0.5;
  let ambient = mix(GROUND_BOUNCE, SKY_COLOR, hemi) * 0.72;

  let halfVec = normalize(sun + viewDir);
  let spec = pow(max(dot(n, halfVec), 0.0), 36.0) * 0.24;

  // Rim highlight so unit silhouettes read cleanly against both dark valleys and bright crests
  let rim = pow(1.0 - max(dot(n, viewDir), 0.0), 2.8) * 0.34;
  let rimColor = mix(vec3<f32>(0.75, 0.88, 1.0), headingGlow, 0.45);

  // Grounding contact AO near base of unit
  let baseAo = mix(0.62, 1.0, smoothstep(0.0, 0.35, input.localHeight));

  var color = albedo * (ambient + SUN_COLOR * (ndl * 0.95)) * baseAo;
  color += SUN_COLOR * spec + rimColor * rim + emissive;

  // Subtle distance fog (slightly less aggressive than terrain so units stay crisp)
  let fogT = smoothstep(frame.unitParams.z, frame.unitParams.w, dist);
  color = mix(color, FOG_COLOR, fogT * 0.65);

  return vec4<f32>(color, 1.0);
}
