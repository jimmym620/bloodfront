// Bloodfront HDR Post-Processing Shaders:
// 1. Bright-pass bloom extraction
// 2. Separable Gaussian blur (horizontal & vertical)
// 3. ACES filmic tonemapping + bloom composite + subtle tactical vignette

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

@fragment
fn composite_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let hdr = textureSample(srcTex, linearSampler, input.uv).rgb;
  let bloom = textureSample(bloomTex, linearSampler, input.uv).rgb;

  var col = (hdr + bloom * post.p0.w) * post.p1.x;
  col = aces_filmic(col);

  // Subtle tactical edge vignette
  let d = distance(input.uv, vec2<f32>(0.5, 0.5));
  let vig = 1.0 - smoothstep(0.48, 0.92, d) * post.p1.y;
  col *= vig;

  // Linear -> sRGB gamma encoding (swapchain uses non-sRGB bgra8unorm)
  col = pow(max(col, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(col, 1.0);
}
