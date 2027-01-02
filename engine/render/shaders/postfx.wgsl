// Bloodfront HDR Post-Processing Shaders:
// 1. Bloom: bright parts halved in size again and again, and added back up
// 2. Half-resolution ground-truth ambient occlusion from the depth buffer + depth-aware blur
// 3. MSAA resolve of colour and depth
// 4. Composite: FXAA, AO, contact shadows, light in the mist, sharpening of a scaled-up scene, bloom, tone curve, vignette
// Contact shadows and the light in the mist come from `sun_pass.wgsl`.

struct PostParams {
  // xy: size of a pixel of the scene, z: 1 to run FXAA, 0 after MSAA, w: bloom strength
  p0: vec4<f32>,
  // x: exposure, y: vignette strength, z: AO strength, w: render scale (scene pixels per screen pixel along one axis)
  p1: vec4<f32>,
  // x: 1 when `toneTable` makes the colours, 0 for plain ACES
  p2: vec4<f32>,
}

@group(0) @binding(0) var<uniform> post: PostParams;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;
@group(0) @binding(4) var aoTex: texture_2d<f32>;
// How far hot air bends the view, in shares of the screen: `heat_fs` in tactical.wgsl. Black without any.
@group(0) @binding(5) var heatTex: texture_2d<f32>;
// rgb: light the mist adds, a: share of the scene's light that contact shadows leave. From `sun_pass.wgsl`.
@group(0) @binding(6) var sunTex: texture_2d<f32>;
// What `hosts/web/src/tone.ts` makes of each colour
@group(0) @binding(7) var toneTable: texture_3d<f32>;

struct FullscreenOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
}

@vertex
fn fullscreen_vs(@builtin(vertex_index) vid: u32) -> FullscreenOut {
  // Single full-screen triangle covering clip space [-1, 3] x [-1, 3]
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let p = pts[vid];
  var out: FullscreenOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

const BLOOM_THRESHOLD: f32 = 0.92;
const BLOOM_KNEE: f32 = 0.35;
// Each size adds this share of what the smaller ones add up to
const BLOOM_SPREAD: f32 = 0.85;

fn bright_part(c: vec3<f32>) -> vec3<f32> {
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let soft = clamp(luma - BLOOM_THRESHOLD + BLOOM_KNEE, 0.0, 2.0 * BLOOM_KNEE);
  return c * (max(luma - BLOOM_THRESHOLD, soft * soft / (4.0 * BLOOM_KNEE)) / max(luma, 1e-4));
}

// Thirteen looks at the source in five overlapping squares (after Jimenez, "Next Generation Post Processing in
// Call of Duty: Advanced Warfare"). `first` takes the bright part, and lets a square with a very bright spot count
// for less, or sparks would flicker as they cross pixels.
fn bloom_down(uv: vec2<f32>, first: bool) -> vec3<f32> {
  let t = 1.0 / vec2<f32>(textureDimensions(srcTex));
  var c: array<vec3<f32>, 13>;
  var at = array<vec2<f32>, 13>(
    vec2<f32>(-2.0, -2.0), vec2<f32>(0.0, -2.0), vec2<f32>(2.0, -2.0),
    vec2<f32>(-2.0, 0.0), vec2<f32>(0.0, 0.0), vec2<f32>(2.0, 0.0),
    vec2<f32>(-2.0, 2.0), vec2<f32>(0.0, 2.0), vec2<f32>(2.0, 2.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, 1.0),
  );
  for (var i = 0; i < 13; i = i + 1) {
    let s = textureSampleLevel(srcTex, linearSampler, uv + at[i] * t, 0.0).rgb;
    c[i] = select(s, bright_part(s), first);
  }
  var squares = array<vec3<f32>, 5>(
    (c[9] + c[10] + c[11] + c[12]) * 0.25,
    (c[0] + c[1] + c[3] + c[4]) * 0.25,
    (c[1] + c[2] + c[4] + c[5]) * 0.25,
    (c[3] + c[4] + c[6] + c[7]) * 0.25,
    (c[4] + c[5] + c[7] + c[8]) * 0.25,
  );
  var sum = vec3<f32>(0.0);
  var weight = 0.0;
  for (var i = 0; i < 5; i = i + 1) {
    let w = select(0.125, 0.5, i == 0) * select(1.0, 1.0 / (1.0 + max(squares[i].r, max(squares[i].g, squares[i].b))), first);
    sum += squares[i] * w;
    weight += w;
  }
  return sum / weight;
}

@fragment
fn bloom_first_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  return vec4<f32>(bloom_down(input.uv, true), 1.0);
}

@fragment
fn bloom_down_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  return vec4<f32>(bloom_down(input.uv, false), 1.0);
}

@fragment
fn bloom_up_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let t = 1.0 / vec2<f32>(textureDimensions(srcTex));
  var sum = vec3<f32>(0.0);
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
      sum += textureSampleLevel(srcTex, linearSampler, input.uv + vec2<f32>(f32(x), f32(y)) * t, 0.0).rgb * w;
    }
  }
  return vec4<f32>(sum * BLOOM_SPREAD, 0.0);
}

// ============================================================================
// Ambient occlusion. Reads the depth buffer only, so it runs after every depth write.
// ============================================================================

struct SsaoUniforms {
  // Projection terms: x: P00, y: P11, z: P10 (depth scale), w: P14 (depth offset)
  proj: vec4<f32>,
  // x: sample radius in metres, y: power, z: metres at which the effect starts to fade, w: and is gone
  params: vec4<f32>,
  // x: cuts through the view around a pixel, y: looks along each half of one
  detail: vec4<f32>,
}

@group(0) @binding(0) var<uniform> ssao: SsaoUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var rawAoTex: texture_2d<f32>;

const PI: f32 = 3.14159265;
const AO_FLOOR: f32 = 0.35;
// Farthest a sample may reach, in full-resolution pixels; keeps close-ups cheap on the texture cache
const AO_MAX_RADIUS_PX: f32 = 72.0;

fn ao_linear_depth(pixel: vec2<i32>) -> f32 {
  let size = vec2<i32>(textureDimensions(depthTex));
  let d = textureLoad(depthTex, clamp(pixel, vec2<i32>(0), size - vec2<i32>(1)), 0);
  return ssao.proj.w / min(d + ssao.proj.z, -1e-7);
}

// View space: x right, y up, z = distance in front of the camera
fn ao_view_pos(pixel: vec2<i32>) -> vec3<f32> {
  let z = ao_linear_depth(pixel);
  let uv = (vec2<f32>(pixel) + vec2<f32>(0.5)) / vec2<f32>(textureDimensions(depthTex));
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return vec3<f32>(ndc / ssao.proj.xy * z, z);
}

// The shorter of two differences stays on the surface when the other one crosses a silhouette
fn ao_shorter(a: vec3<f32>, b: vec3<f32>) -> vec3<f32> {
  return select(b, a, abs(a.z) < abs(b.z));
}

@fragment
fn ssao_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let fullSize = vec2<f32>(textureDimensions(depthTex));
  let pixel = vec2<i32>(input.uv * fullSize);
  let p = ao_view_pos(pixel);
  let fade = 1.0 - smoothstep(ssao.params.z, ssao.params.w, p.z);
  let radius = ssao.params.x;
  let radiusPx = min(radius * ssao.proj.y * fullSize.y * 0.5 / p.z, AO_MAX_RADIUS_PX);
  if (fade <= 0.0 || radiusPx < 2.0) {
    return vec4<f32>(1.0);
  }

  let dx = ao_shorter(ao_view_pos(pixel + vec2<i32>(1, 0)) - p, p - ao_view_pos(pixel - vec2<i32>(1, 0)));
  let dy = ao_shorter(ao_view_pos(pixel + vec2<i32>(0, 1)) - p, p - ao_view_pos(pixel - vec2<i32>(0, 1)));
  var n = normalize(cross(dx, dy));
  n = select(n, -n, dot(n, p) > 0.0);

  // Interleaved gradient of five rotations, laid out so that the five taps of `ssao_blur_fs` always cover
  // each of them once: the blur then averages the pattern away completely on any flat surface
  let noise = fract(dot(floor(input.pos.xy), vec2<f32>(0.2, 0.6)) + 0.01);
  // Ground-truth ambient occlusion (Jimenez et al. 2016): each cut through the view finds how far up something
  // rises on both sides, and the light of an even sky between the two, by how it falls on the surface
  let view = normalize(-p);
  let slices = ssao.detail.x;
  let steps = ssao.detail.y;
  var seen = 0.0;
  for (var slice = 0.0; slice < slices; slice += 1.0) {
    let phi = (slice + noise) * PI / slices;
    let across = vec3<f32>(cos(phi), sin(phi), 0.0);
    let onPlane = across - view * dot(across, view);
    let axis = normalize(cross(onPlane, view));
    let inCut = n - axis * dot(n, axis);
    let share = max(length(inCut), 1e-4);
    let tilt = sign(dot(onPlane, inCut)) * acos(clamp(dot(inCut, view) / share, -1.0, 1.0));
    for (var side = 0; side < 2; side = side + 1) {
      let way = f32(side * 2 - 1);
      // The surface itself is the lowest the horizon can be
      let low = cos(tilt + way * PI * 0.5);
      var horizon = low;
      for (var i = 0.0; i < steps; i += 1.0) {
        let reach = (i + 0.25 + 0.75 * fract(noise * 3.0 + slice * 0.37)) / steps;
        // Pixels count down the screen, the view up
        let v = ao_view_pos(pixel + vec2<i32>(round(vec2<f32>(across.x, -across.y) * (way * reach * reach * radiusPx + way)))) - p;
        let dist = max(length(v), 1e-4);
        // Anything beyond the radius is a separate object in front, not a crevice
        let falloff = clamp(1.25 * (1.0 - (dist * dist) / (radius * radius)), 0.0, 1.0);
        horizon = max(horizon, mix(low, dot(v, view) / dist, falloff));
      }
      let h = way * acos(clamp(horizon, -1.0, 1.0));
      seen += share * 0.25 * (cos(tilt) + 2.0 * h * sin(tilt) - cos(2.0 * h - tilt));
    }
  }
  let open = pow(clamp(seen / slices, 0.0, 1.0), ssao.params.y);
  return vec4<f32>(vec3<f32>(mix(1.0, max(open, AO_FLOOR), fade)), 1.0);
}

@fragment
fn ssao_blur_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let aoSize = vec2<i32>(textureDimensions(rawAoTex));
  let toFull = vec2<f32>(textureDimensions(depthTex)) / vec2<f32>(aoSize);
  let center = vec2<i32>(input.pos.xy);
  let z = ao_linear_depth(vec2<i32>(input.uv * vec2<f32>(textureDimensions(depthTex))));
  // Centre plus a tilted cross, whose five taps land on five different rows and columns
  var taps = array<vec2<i32>, 5>(
    vec2<i32>(0, 0), vec2<i32>(1, 2), vec2<i32>(-2, 1), vec2<i32>(-1, -2), vec2<i32>(2, -1),
  );
  var sum = 0.0;
  var weight = 0.0;
  for (var i: u32 = 0u; i < 5u; i = i + 1u) {
    let at = clamp(center + taps[i], vec2<i32>(0), aoSize - vec2<i32>(1));
    let tapZ = ao_linear_depth(vec2<i32>((vec2<f32>(at) + vec2<f32>(0.5)) * toFull));
    // Ground seen at a shallow angle changes depth quickly, more so far away
    let w = exp(-abs(tapZ - z) / (0.25 + z * 0.01));
    sum += textureLoad(rawAoTex, at, 0).r * w;
    weight += w;
  }
  return vec4<f32>(vec3<f32>(sum / weight), 1.0);
}

// ============================================================================
// Composite
// ============================================================================

fn aces_filmic(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

/// What the screen shows of `light`, linear.
fn tone(light: vec3<f32>) -> vec3<f32> {
  if (post.p2.x < 0.5) {
    return aces_filmic(light);
  }
  // `toneTableLight` in `tone.ts` the other way round
  let n = f32(textureDimensions(toneTable).x);
  let at = log2(max(light, vec3<f32>(0.0)) * 1024.0 + 1.0) / 16.0;
  let shown = textureSampleLevel(toneTable, linearSampler, (clamp(at, vec3<f32>(0.0), vec3<f32>(1.0)) * (n - 1.0) + 0.5) / n, 0.0).rgb;
  return pow(shown, vec3<f32>(2.2));
}

// Light that bounces about in a corner takes the corner's colour, so a coloured one is less dark (Jimenez et al. 2016)
fn coloured_occlusion(open: f32, color: vec3<f32>) -> vec3<f32> {
  let albedo = color * (0.45 / max(max(color.r, max(color.g, color.b)), 1e-4));
  let a = 2.0404 * albedo - 0.3324;
  let b = -4.7951 * albedo + 0.6417;
  let c = 2.7552 * albedo + 0.6903;
  return max(vec3<f32>(open), ((open * a + b) * open + c) * open);
}

// Contrast Adaptive Sharpening (after AMD FidelityFX) of a pixel and its four neighbours in 0..1. It
// sharpens less where contrast is already high. Staying within the neighbours' range keeps a scaled-up
// scene, whose neighbours are more than a screen pixel away, free of halos. `amount` is 0..1.
fn cas_sharpen(m: vec3<f32>, n: vec3<f32>, s: vec3<f32>, w: vec3<f32>, e: vec3<f32>, amount: f32) -> vec3<f32> {
  let lo = min(m, min(min(n, s), min(w, e)));
  let hi = max(m, max(max(n, s), max(w, e)));
  let headroom = sqrt(clamp(min(lo, vec3<f32>(1.0) - hi) / max(hi, vec3<f32>(1e-4)), vec3<f32>(0.0), vec3<f32>(1.0)));
  // One weight for all channels, so that edges keep their hue
  let weight = min(headroom.r, min(headroom.g, headroom.b)) * -0.125 * amount;
  return clamp(((n + s + w + e) * weight + m) / (weight * 4.0 + 1.0), lo, hi);
}

fn sample_tonemapped_luma(uv: vec2<f32>, exposure: f32) -> f32 {
  let c = aces_filmic(textureSample(srcTex, linearSampler, uv).rgb * exposure);
  return dot(c, vec3<f32>(0.299, 0.587, 0.114));
}

@group(0) @binding(1) var msaaDepthTex: texture_depth_multisampled_2d;
@group(0) @binding(2) var msaaColorTex: texture_multisampled_2d<f32>;

struct ResolveOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
}

// Averages the samples of a pixel. Brighter ones count for less: a plain average in HDR lets one very
// bright sample fill the pixel, and its outline stays jagged after tonemapping.
@fragment
fn msaa_resolve_fs(input: FullscreenOut) -> ResolveOut {
  let pixel = vec2<i32>(input.pos.xy);
  var sum = vec4<f32>(0.0);
  var weights = 0.0;
  for (var i = 0; i < i32(textureNumSamples(msaaColorTex)); i++) {
    let color = textureLoad(msaaColorTex, pixel, i);
    let weight = 1.0 / (1.0 + max(color.r, max(color.g, color.b)));
    sum += color * weight;
    weights += weight;
  }
  return ResolveOut(sum / weights, textureLoad(msaaDepthTex, pixel, 0));
}

/// FXAA 3.11: blurs along an outline where the brightness steps, given the four nearest neighbours.
fn fxaa(uv: vec2<f32>, texel: vec2<f32>, exposure: f32, hdrM: vec3<f32>, hdrN: vec3<f32>, hdrS: vec3<f32>, hdrW: vec3<f32>, hdrE: vec3<f32>) -> vec3<f32> {
  let weights = vec3<f32>(0.299, 0.587, 0.114);
  let lumaM = dot(aces_filmic(hdrM * exposure), weights);
  let lumaN = dot(aces_filmic(hdrN * exposure), weights);
  let lumaS = dot(aces_filmic(hdrS * exposure), weights);
  let lumaW = dot(aces_filmic(hdrW * exposure), weights);
  let lumaE = dot(aces_filmic(hdrE * exposure), weights);
  let lumaNW = sample_tonemapped_luma(uv + vec2<f32>(-texel.x, -texel.y), exposure);
  let lumaNE = sample_tonemapped_luma(uv + vec2<f32>(texel.x, -texel.y), exposure);
  let lumaSW = sample_tonemapped_luma(uv + vec2<f32>(-texel.x, texel.y), exposure);
  let lumaSE = sample_tonemapped_luma(uv + vec2<f32>(texel.x, texel.y), exposure);
  let lumaMin = min(min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE))), min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE))), max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  if (lumaMax - lumaMin <= max(0.025, lumaMax * 0.0625)) {
    return hdrM;
  }
  var dir = vec2<f32>(
    -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
    (lumaNW + lumaSW) - (lumaNE + lumaSE),
  );
  let dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
  let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2<f32>(-8.0), vec2<f32>(8.0)) * texel;

  let rgbA = 0.5 * (
    textureSampleLevel(srcTex, linearSampler, uv + dir * (1.0 / 3.0 - 0.5), 0.0).rgb +
    textureSampleLevel(srcTex, linearSampler, uv + dir * (2.0 / 3.0 - 0.5), 0.0).rgb
  );
  let rgbB = rgbA * 0.5 + 0.25 * (
    textureSampleLevel(srcTex, linearSampler, uv + dir * -0.5, 0.0).rgb +
    textureSampleLevel(srcTex, linearSampler, uv + dir * 0.5, 0.0).rgb
  );
  let lumaB = dot(aces_filmic(rgbB * exposure), weights);
  return select(rgbB, rgbA, lumaB < lumaMin || lumaB > lumaMax);
}

@fragment
fn composite_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let texel = post.p0.xy;
  let exposure = post.p1.x;
  // Where much hot air overlaps it bends the view no further than a hundredth of the screen
  let heat = textureSampleLevel(heatTex, linearSampler, input.uv, 0.0).xy;
  let uv = input.uv + heat / (1.0 + length(heat) * 100.0);

  // `texel` is one of the scene's, which may be larger than the screen's.
  let center = textureSample(srcTex, linearSampler, uv);
  let hdrM = center.rgb;
  let hdrN = textureSample(srcTex, linearSampler, uv + vec2<f32>(0.0, -texel.y)).rgb;
  let hdrS = textureSample(srcTex, linearSampler, uv + vec2<f32>(0.0, texel.y)).rgb;
  let hdrW = textureSample(srcTex, linearSampler, uv + vec2<f32>(-texel.x, 0.0)).rgb;
  let hdrE = textureSample(srcTex, linearSampler, uv + vec2<f32>(texel.x, 0.0)).rgb;

  // MSAA has smoothed the outlines already, and FXAA on top would blur thin parts away
  var smoothed = hdrM;
  if (post.p0.z > 0.5) {
    smoothed = fxaa(uv, texel, exposure, hdrM, hdrN, hdrS, hdrW, hdrE);
  }
  // Lasers, smoke and overlay lines lower the scene's alpha by their own coverage, so what is drawn over
  // the opaque scene is not darkened by the crevices behind it
  let open = textureSample(aoTex, linearSampler, uv).r;
  let sun = textureSample(sunTex, linearSampler, uv);
  let crevices = mix(vec3<f32>(1.0), coloured_occlusion(open, smoothed), post.p1.z);
  let ao = mix(vec3<f32>(1.0), crevices * sun.a, center.a);
  let hdr = ao * smoothed;

  // What is added to the scene: bloom, and light in the mist, which smoke in front of it hides
  let added = textureSample(bloomTex, linearSampler, uv).rgb * post.p0.w + sun.rgb * center.a;

  var col = tone((hdr + added) * exposure);

  // Subtle edge-aware local contrast enhancement (crisp terrain & armor detail without ringing on AA edges)
  let colN = tone((hdrN * ao + added) * exposure);
  let colS = tone((hdrS * ao + added) * exposure);
  let colW = tone((hdrW * ao + added) * exposure);
  let colE = tone((hdrE * ao + added) * exposure);
  let renderScale = post.p1.w;
  if (renderScale < 0.99) {
    // Half resolution gets the full amount. Like AMD's, this runs on the antialiased, tonemapped colour
    col = cas_sharpen(col, colN, colS, colW, colE, clamp((1.0 - renderScale) * 2.0, 0.0, 1.0));
  }
  let cardAvg = (colN + colS + colW + colE) * 0.25;
  // Within the neighbours' range, or dark pixels beside brighter ones turn black
  let lo = min(col, min(min(colN, colS), min(colW, colE)));
  let hi = max(col, max(max(colN, colS), max(colW, colE)));
  let contrastWeight = 0.18 * (1.0 - smoothstep(0.10, 0.35, dot(hi - lo, vec3<f32>(0.299, 0.587, 0.114))));
  col = clamp(col + (col - cardAvg) * contrastWeight, lo, hi);

  // Subtle radial ambient-occlusion vignette (darkens screen corners gently without crushing center)
  let centered = (input.uv - vec2<f32>(0.5, 0.5)) * vec2<f32>(1.15, 1.0);
  let radial = dot(centered, centered);
  let vig = 1.0 - smoothstep(0.18, 0.78, radial) * post.p1.y;
  col *= vig;

  // Linear -> sRGB gamma encoding (swapchain uses non-sRGB bgra8unorm)
  col = pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(col, 1.0);
}
