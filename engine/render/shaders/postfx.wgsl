// Bloodfront HDR Post-Processing Shaders:
// 1. Bright-pass bloom extraction
// 2. Separable Gaussian blur (horizontal & vertical)
// 3. FXAA anti-aliasing + ACES filmic tonemapping + bloom composite + radial AO vignette

struct PostParams {
  // x: texelW, y: texelH, z: bloomThreshold, w: bloomIntensity
  p0: vec4<f32>,
  // x: exposure, y: vignetteStrength, z: blurDirX, w: blurDirY
  p1: vec4<f32>,
}

@group(0) @binding(0) var<uniform> post: PostParams;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;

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

fn aces_filmic(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn sample_tonemapped_luma(uv: vec2<f32>, exposure: f32) -> f32 {
  let c = aces_filmic(textureSample(srcTex, linearSampler, uv).rgb * exposure);
  return dot(c, vec3<f32>(0.299, 0.587, 0.114));
}

@fragment
fn composite_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let texel = post.p0.xy;
  let exposure = post.p1.x;

  // FXAA 3.11 edge-directed anti-aliasing + cardinal neighbors for sharper edge detection & local contrast
  let hdrM = textureSample(srcTex, linearSampler, input.uv).rgb;
  let hdrN = textureSample(srcTex, linearSampler, input.uv + vec2<f32>(0.0, -texel.y)).rgb;
  let hdrS = textureSample(srcTex, linearSampler, input.uv + vec2<f32>(0.0, texel.y)).rgb;
  let hdrW = textureSample(srcTex, linearSampler, input.uv + vec2<f32>(-texel.x, 0.0)).rgb;
  let hdrE = textureSample(srcTex, linearSampler, input.uv + vec2<f32>(texel.x, 0.0)).rgb;

  let lumaM = dot(aces_filmic(hdrM * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaN = dot(aces_filmic(hdrN * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaS = dot(aces_filmic(hdrS * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaW = dot(aces_filmic(hdrW * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaE = dot(aces_filmic(hdrE * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let lumaNW = sample_tonemapped_luma(input.uv + vec2<f32>(-texel.x, -texel.y), exposure);
  let lumaNE = sample_tonemapped_luma(input.uv + vec2<f32>(texel.x, -texel.y), exposure);
  let lumaSW = sample_tonemapped_luma(input.uv + vec2<f32>(-texel.x, texel.y), exposure);
  let lumaSE = sample_tonemapped_luma(input.uv + vec2<f32>(texel.x, texel.y), exposure);

  let lumaMinCard = min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE)));
  let lumaMaxCard = max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE)));
  let lumaMin = min(lumaMinCard, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaMaxCard, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  let lumaRange = lumaMax - lumaMin;

  var dir = vec2<f32>(
    -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
    (lumaNW + lumaSW) - (lumaNE + lumaSE),
  );
  let dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
  let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2<f32>(-8.0), vec2<f32>(8.0)) * texel;

  let rgbA = 0.5 * (
    textureSample(srcTex, linearSampler, input.uv + dir * (1.0 / 3.0 - 0.5)).rgb +
    textureSample(srcTex, linearSampler, input.uv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  let rgbB = rgbA * 0.5 + 0.25 * (
    textureSample(srcTex, linearSampler, input.uv + dir * -0.5).rgb +
    textureSample(srcTex, linearSampler, input.uv + dir * 0.5).rgb
  );
  let lumaB = dot(aces_filmic(rgbB * exposure), vec3<f32>(0.299, 0.587, 0.114));
  let aaHdr = select(rgbB, rgbA, lumaB < lumaMin || lumaB > lumaMax);
  let hdr = select(hdrM, aaHdr, lumaRange > max(0.025, lumaMax * 0.0625));

  let bloom = textureSample(bloomTex, linearSampler, input.uv).rgb;
  let bloomAdd = bloom * post.p0.w;

  var col = aces_filmic((hdr + bloomAdd) * exposure);

  // Subtle edge-aware local contrast enhancement (crisp terrain & armor detail without ringing on AA edges)
  let cardAvg = (
    aces_filmic((hdrN + bloomAdd) * exposure) +
    aces_filmic((hdrS + bloomAdd) * exposure) +
    aces_filmic((hdrW + bloomAdd) * exposure) +
    aces_filmic((hdrE + bloomAdd) * exposure)
  ) * 0.25;
  let contrastWeight = 0.18 * (1.0 - smoothstep(0.10, 0.35, lumaRange));
  col = clamp(col + (col - cardAvg) * contrastWeight, vec3<f32>(0.0), vec3<f32>(1.0));

  // Subtle radial ambient-occlusion vignette (darkens screen corners gently without crushing center)
  let centered = (input.uv - vec2<f32>(0.5, 0.5)) * vec2<f32>(1.15, 1.0);
  let radial = dot(centered, centered);
  let vig = 1.0 - smoothstep(0.18, 0.78, radial) * post.p1.y;
  col *= vig;

  // Linear -> sRGB gamma encoding (swapchain uses non-sRGB bgra8unorm)
  col = pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(col, 1.0);
}
