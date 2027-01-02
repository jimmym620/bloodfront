// Text in the world: names over units, damage numbers and labels on the map, all in one draw call over
// the finished picture at the canvas's own resolution, so that tone mapping, bloom, FXAA and render
// scale leave its colours and edges alone. Glyphs come from a distance field atlas, which stays sharp
// at every size. `hosts/web/src/world_text.ts` owns the buffers.

struct TextFrame {
  viewProj: mat4x4<f32>,
  // Canvas in pixels
  viewport: vec2<f32>,
  // Device pixels to a CSS pixel
  pixelRatio: f32,
  // Seconds, on the clock popups start by
  time: f32,
  // Projection terms: vertical focal length (P11), then P10 and P14 for `linear_depth`
  focal: f32,
  p10: f32,
  p14: f32,
  // How far units are between the previous tick (0) and the latest (1)
  interpAlpha: f32,
}

// One label or popup, 80 bytes
struct Label {
  // World position, unless it is on a unit
  anchor: vec3<f32>,
  // Index into `units`, or NO_UNIT
  unit: u32,
  // unorm8x4
  color: u32,
  outline: u32,
  // Height of the font in metres, or in CSS pixels
  size: f32,
  flags: u32,
  maxDistance: f32,
  // Popups: when they appeared, how long they stay and how far they rise
  start: f32,
  seconds: f32,
  rise: f32,
  // Popups: size at the start, a third, two thirds and the end of their life
  scale: vec4<f32>,
  // From the anchor, or from the unit's place
  offset: vec3<f32>,
}

const FLAG_METRES: u32 = 1u;
const FLAG_FADE: u32 = 2u;
const FLAG_HIDE: u32 = 4u;
const FLAG_POPUP: u32 = 8u;
const FLAG_HIDDEN: u32 = 16u;
// A unit label without an offset of its own stands just over the unit
const FLAG_OVER_UNIT: u32 = 32u;
const NO_UNIT: u32 = 0xffffffffu;
// Bit of an `order` entry that draws the glyph's face rather than its outline
const FILL: u32 = 0x80000000u;

struct Glyph {
  // x, y of the lower left corner from the anchor, then width and height, in ems with y up
  rect: vec4<f32>,
  // x, y, width and height in atlas pixels
  uv: vec4<f32>,
  label: u32,
}

// `UnitPacked` and `UnitPrevPose` of `tactical.wgsl`
struct UnitPacked {
  posYaw: vec4<f32>,
  scaleTurret: vec4<f32>,
  bits: vec4<u32>,
}
struct UnitPrevPose {
  posYaw: vec4<f32>,
  turretLean: vec4<f32>,
}

// Atlas pixels in an em, and how far in atlas pixels the distance field reaches each way
const EM_PIXELS: f32 = 48.0;
const SPREAD: f32 = 8.0;
// Outline width in ems
const OUTLINE_EMS: f32 = 0.09;
// A surface this much nearer than the anchor hides it, in metres
const OCCLUSION_SLACK: f32 = 0.6;
const FADED: f32 = 0.3;

@group(0) @binding(0) var<uniform> text: TextFrame;
@group(0) @binding(1) var<storage, read> labels: array<Label>;
@group(0) @binding(2) var<storage, read> glyphs: array<Glyph>;
// The glyphs to draw, far labels first
@group(0) @binding(3) var<storage, read> order: array<u32>;
@group(0) @binding(4) var atlas: texture_2d<f32>;
@group(0) @binding(5) var atlasSampler: sampler;
@group(0) @binding(6) var sceneDepth: texture_depth_2d;
@group(0) @binding(7) var<storage, read> units: array<UnitPacked>;
@group(0) @binding(8) var<storage, read> prevUnits: array<UnitPrevPose>;

struct TextOut {
  @builtin(position) clipPos: vec4<f32>,
  // In atlas pixels
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
  // x: screen pixels to an atlas pixel, y: outline width in atlas pixels, 0 on a face
  @location(2) @interpolate(flat) shape: vec2<f32>,
}

// Off screen, so the triangle is dropped
const NOWHERE = vec4<f32>(2.0, 2.0, 2.0, 1.0);

fn label_anchor(l: Label) -> vec3<f32> {
  if (l.unit == NO_UNIT) {
    return l.anchor + l.offset;
  }
  // Where `load_unit` of the unit shader puts the unit this frame
  let unit = units[l.unit];
  var pos = unit.posYaw.xyz;
  if (text.interpAlpha < 0.999) {
    pos = mix(prevUnits[l.unit].posYaw.xyz, pos, text.interpAlpha);
  }
  if ((l.flags & FLAG_OVER_UNIT) != 0u) {
    return pos + vec3<f32>(0.0, unit.scaleTurret.y + 0.25, 0.0) + l.offset;
  }
  return pos + l.offset;
}

fn linear_depth(depth: f32) -> f32 {
  return text.p14 / min(depth + text.p10, -1e-7);
}

// Share of a few points around the anchor that nothing nearer covers, so a label does not flicker as its
// anchor crosses an edge
fn visibility(ndc: vec2<f32>, distance: f32) -> f32 {
  let size = vec2<i32>(textureDimensions(sceneDepth));
  let centre = (ndc * vec2<f32>(0.5, -0.5) + 0.5) * vec2<f32>(size);
  var taps = array<vec2<f32>, 5>(vec2<f32>(0.0), vec2<f32>(3.0, 0.0), vec2<f32>(-3.0, 0.0), vec2<f32>(0.0, 3.0), vec2<f32>(0.0, -3.0));
  var seen = 0.0;
  for (var i = 0; i < 5; i++) {
    let at = clamp(vec2<i32>(centre + taps[i]), vec2<i32>(0), size - 1);
    seen += select(0.0, 0.2, linear_depth(textureLoad(sceneDepth, at, 0)) > distance - OCCLUSION_SLACK);
  }
  return seen;
}

// Through four evenly spaced points
fn curve(points: vec4<f32>, t: f32) -> f32 {
  let at = clamp(t, 0.0, 1.0) * 3.0;
  if (at < 1.0) {
    return mix(points.x, points.y, at);
  }
  if (at < 2.0) {
    return mix(points.y, points.z, at - 1.0);
  }
  return mix(points.z, points.w, at - 2.0);
}

@vertex
fn text_vs(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> TextOut {
  let entry = order[instance];
  let glyph = glyphs[entry & ~FILL];
  let l = labels[glyph.label];
  var out: TextOut;
  out.clipPos = NOWHERE;
  if ((l.flags & FLAG_HIDDEN) != 0u) {
    return out;
  }
  var anchor = label_anchor(l);
  var grow = 1.0;
  var alpha = 1.0;
  if ((l.flags & FLAG_POPUP) != 0u) {
    let t = (text.time - l.start) / l.seconds;
    if (t < 0.0 || t >= 1.0) {
      return out;
    }
    // Fast at first, slowing to a stop
    anchor.y += l.rise * (1.0 - (1.0 - t) * (1.0 - t));
    grow = curve(l.scale, t);
    alpha = 1.0 - smoothstep(0.7, 1.0, t);
  }
  let clip = text.viewProj * vec4<f32>(anchor, 1.0);
  if (clip.w <= 0.1 || clip.w > l.maxDistance) {
    return out;
  }
  // Fades out over the last tenth of its range
  alpha *= 1.0 - smoothstep(0.9 * l.maxDistance, l.maxDistance, clip.w);
  let ndc = clip.xy / clip.w;
  if ((l.flags & (FLAG_FADE | FLAG_HIDE)) != 0u) {
    let seen = visibility(ndc, clip.w);
    alpha *= mix(select(FADED, 0.0, (l.flags & FLAG_HIDE) != 0u), 1.0, seen);
  }
  if (alpha <= 0.0) {
    return out;
  }

  var em = l.size * text.pixelRatio;
  if ((l.flags & FLAG_METRES) != 0u) {
    em = l.size * text.focal * 0.5 * text.viewport.y / clip.w;
  }
  em *= grow;
  let fill = (entry & FILL) != 0u;
  let shape = vec2<f32>(em / EM_PIXELS, select(min(OUTLINE_EMS * EM_PIXELS, SPREAD - 1.0), 0.0, fill));

  let corner = vec2<f32>(f32((vertex == 1u) || (vertex == 4u) || (vertex == 5u)), f32((vertex == 2u) || (vertex == 3u) || (vertex == 5u)));
  var pixel = (ndc * vec2<f32>(0.5, -0.5) + 0.5) * text.viewport;
  // Text that keeps its size sits on whole pixels, where its edges are sharpest
  if ((l.flags & (FLAG_METRES | FLAG_POPUP)) == 0u) {
    pixel = round(pixel);
  }
  // The atlas pads a glyph as far as its distance field reaches. Only the outline and a screen pixel of
  // edge are drawn, as the rest would be filled for nothing.
  let trim = max(SPREAD - shape.y - 1.0 / shape.x, 0.0);
  let reach = (glyph.rect.xy + trim / EM_PIXELS + corner * (glyph.rect.zw - 2.0 * trim / EM_PIXELS)) * em;
  pixel += vec2<f32>(reach.x, -reach.y);
  out.clipPos = vec4<f32>(pixel / text.viewport * vec2<f32>(2.0, -2.0) + vec2<f32>(-1.0, 1.0), 0.0, 1.0);
  // The atlas's rows run downwards
  out.uv = glyph.uv.xy + trim + vec2<f32>(corner.x, 1.0 - corner.y) * (glyph.uv.zw - 2.0 * trim);
  let tint = unpack4x8unorm(select(l.outline, l.color, fill));
  out.color = vec4<f32>(tint.rgb, tint.a * alpha);
  out.shape = shape;
  return out;
}

@fragment
fn text_fs(input: TextOut) -> @location(0) vec4<f32> {
  let field = textureSample(atlas, atlasSampler, input.uv / vec2<f32>(textureDimensions(atlas))).r;
  // Distance inside the glyph's edge, in atlas pixels
  let inside = (field - 0.5) * 2.0 * SPREAD;
  let coverage = clamp((inside + input.shape.y) * input.shape.x + 0.5, 0.0, 1.0) * input.color.a;
  if (coverage <= 0.0) {
    discard;
  }
  return vec4<f32>(input.color.rgb * coverage, coverage);
}
