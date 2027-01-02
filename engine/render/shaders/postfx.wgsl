// Bloodfront HDR Post-Processing Shaders:
// 1. Bright-pass bloom extraction
// 2. Separable Gaussian blur (horizontal & vertical)
// 3. Half-resolution horizon-based ambient occlusion from the depth buffer + depth-aware blur
// 4. MSAA resolve of colour and depth
// 5. FXAA anti-aliasing + AO + sharpening of a scaled-up scene + ACES filmic tonemapping + bloom composite + radial vignette

struct PostParams {
  // x: texelW, y: texelH, z: bloomThreshold, w: bloomIntensity; the composite instead has
  // z: 1 to run FXAA, 0 after MSAA
  p0: vec4<f32>,
  // x: exposure, y: vignetteStrength, zw: blur direction; the composite instead has
  // z: aoStrength, w: render scale (scene pixels per screen pixel along one axis)
  p1: vec4<f32>,
}

@group(0) @binding(0) var<uniform> post: PostParams;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;
@group(0) @binding(4) var aoTex: texture_2d<f32>;
// How far hot air bends the view, in shares of the screen: `heat_fs` in tactical.wgsl. Black without any.
@group(0) @binding(5) var heatTex: texture_2d<f32>;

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

@fragment
fn bloom_extract_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let c = textureSample(srcTex, linearSampler, input.uv).rgb;
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let threshold = post.p0.z;
  let knee = 0.35;
  let soft = clamp(luma - threshold + knee, 0.0, 2.0 * knee);
  let contrib = max(luma - threshold, (soft * soft) / max(4.0 * knee, 1e-4));
  let factor = contrib / max(luma, 1e-4);
  return vec4<f32>(c * factor, 1.0);
}

@fragment
fn bloom_blur_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let stepUv = vec2<f32>(post.p0.x * post.p1.z, post.p0.y * post.p1.w);
  // 9-tap Gaussian kernel
  var sum = textureSample(srcTex, linearSampler, input.uv).rgb * 0.227027;
  sum += textureSample(srcTex, linearSampler, input.uv + stepUv * 1.384615).rgb * 0.316216;
  sum += textureSample(srcTex, linearSampler, input.uv - stepUv * 1.384615).rgb * 0.316216;
  sum += textureSample(srcTex, linearSampler, input.uv + stepUv * 3.230769).rgb * 0.070270;
  sum += textureSample(srcTex, linearSampler, input.uv - stepUv * 3.230769).rgb * 0.070270;
  return vec4<f32>(sum, 1.0);
}

// ============================================================================
// Ambient occlusion. Reads the depth buffer only, so it runs after every depth write.
// ============================================================================

struct SsaoUniforms {
  // Projection terms: x: P00, y: P11, z: P10 (depth scale), w: P14 (depth offset)
  proj: vec4<f32>,
  // x: sample radius in metres, y: power, z: metres at which the effect starts to fade, w: and is gone
  params: vec4<f32>,
}

@group(0) @binding(0) var<uniform> ssao: SsaoUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var rawAoTex: texture_2d<f32>;

const PI: f32 = 3.14159265;
const AO_DIRECTIONS: u32 = 4u;
const AO_STEPS: u32 = 2u;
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
  // A sample must rise this far above the surface to count, which hides facets of smooth ground
  let bias = 0.12;
  var occlusion = 0.0;
  for (var i: u32 = 0u; i < AO_DIRECTIONS; i = i + 1u) {
    let angle = (f32(i) + noise) * (2.0 * PI / f32(AO_DIRECTIONS));
    let dir = vec2<f32>(cos(angle), sin(angle));
    var horizon = 0.0;
    for (var s: u32 = 0u; s < AO_STEPS; s = s + 1u) {
      let reach = (f32(s) + 0.35 + 0.65 * fract(noise * 7.0 + f32(i) * 0.37)) / f32(AO_STEPS);
      let v = ao_view_pos(pixel + vec2<i32>(round(dir * reach * radiusPx))) - p;
      let dist = max(length(v), 1e-4);
      // Anything beyond the radius is a separate object in front, not a crevice
      let falloff = clamp(1.0 - (dist * dist) / (radius * radius), 0.0, 1.0);
      horizon = max(horizon, clamp((dot(v, n) / dist - bias) / (1.0 - bias), 0.0, 1.0) * falloff);
    }
    occlusion += horizon;
  }
  let open = pow(clamp(1.0 - occlusion / f32(AO_DIRECTIONS), 0.0, 1.0), ssao.params.y);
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

@fragment
fn composite_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let texel = post.p0.xy;
  let exposure = post.p1.x;
  // Where much hot air overlaps it bends the view no further than a hundredth of the screen
  let heat = textureSampleLevel(heatTex, linearSampler, input.uv, 0.0).xy;
  let uv = input.uv + heat / (1.0 + length(heat) * 100.0);

  // `texel` is one of the scene's, which may be larger than the screen's.
  // FXAA 3.11 edge-directed anti-aliasing + cardinal neighbors for sharper edge detection & local contrast
  let center = textureSample(srcTex, linearSampler, uv);
  let hdrM = center.rgb;
  let hdrN = textureSample(srcTex, linearSampler, uv + vec2<f32>(0.0, -texel.y)).rgb;
  let hdrS = textureSample(srcTex, linearSampler, uv + vec2<f32>(0.0, texel.y)).rgb;
  let hdrW = textureSample(srcTex, linearSampler, uv + vec2<f32>(-texel.x, 0.0)).rgb;
  let hdrE = textureSample(srcTex, linearSampler, uv + vec2<f32>(texel.x, 0.0)).rgb;

  let lumaM = dot(aces_filmic(hdrM * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaN = dot(aces_filmic(hdrN * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaS = dot(aces_filmic(hdrS * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaW = dot(aces_filmic(hdrW * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaE = dot(aces_filmic(hdrE * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaNW = sample_tonemapped_luma(uv + vec2<f32>(-texel.x, -texel.y), exposure);
  let lumaNE = sample_tonemapped_luma(uv + vec2<f32>(texel.x, -texel.y), exposure);
  let lumaSW = sample_tonemapped_luma(uv + vec2<f32>(-texel.x, texel.y), exposure);
  let lumaSE = sample_tonemapped_luma(uv + vec2<f32>(texel.x, texel.y), exposure);

  let lumaMinCard = min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE)));
  let lumaMaxCard = max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE)));
  let lumaMin = min(lumaMinCard, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaMaxCard, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  let lumaRange = lumaMax - lumaMin;

  // MSAA has smoothed the outlines already, and FXAA on top would blur thin parts away
  var smoothed = hdrM;
  if (post.p0.z > 0.5 && lumaRange > max(0.025, lumaMax * 0.0625)) {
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
    let lumaB = dot(aces_filmic(rgbB * exposure), vec3<f32>(0.299, 0.587, 0.114));
    smoothed = select(rgbB, rgbA, lumaB < lumaMin || lumaB > lumaMax);
  }
  // Lasers, smoke and overlay lines lower the scene's alpha by their own coverage, so what is drawn over
  // the opaque scene is not darkened by the crevices behind it
  let ao = mix(1.0, textureSample(aoTex, linearSampler, uv).r, post.p1.z * center.a);
  let hdr = ao * smoothed;

  let bloom = textureSample(bloomTex, linearSampler, uv).rgb;
  let bloomAdd = bloom * post.p0.w;

  var col = aces_filmic((hdr + bloomAdd) * exposure);

  // Subtle edge-aware local contrast enhancement (crisp terrain & armor detail without ringing on AA edges)
  let colN = aces_filmic((hdrN * ao + bloomAdd) * exposure);
  let colS = aces_filmic((hdrS * ao + bloomAdd) * exposure);
  let colW = aces_filmic((hdrW * ao + bloomAdd) * exposure);
  let colE = aces_filmic((hdrE * ao + bloomAdd) * exposure);
  let renderScale = post.p1.w;
  if (renderScale < 0.99) {
    // Half resolution gets the full amount. Like AMD's, this runs on the antialiased, tonemapped colour
    col = cas_sharpen(col, colN, colS, colW, colE, clamp((1.0 - renderScale) * 2.0, 0.0, 1.0));
  }
  let cardAvg = (colN + colS + colW + colE) * 0.25;
  let contrastWeight = 0.18 * (1.0 - smoothstep(0.10, 0.35, lumaRange));
  // Within the neighbours' range, or dark pixels beside brighter ones turn black
  let lo = min(col, min(min(colN, colS), min(colW, colE)));
  let hi = max(col, max(max(colN, colS), max(colW, colE)));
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
