// The last step that builds every float photo, which pipeline.js runs once, as the photo opens: its colours to linear
// Rec.709, those that fall outside it back inside, the photo upright, and its colours multiplied by their alpha.
// The vertex shader is develop.wgsl's.

struct Finish {
  toRec709: mat3x3f, // a row of the matrix in each column
  orientation: f32, // 1 to 8, as in EXIF
  compress: f32, // 1 if the matrix can take a colour outside Rec.709, else 0
}

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var<uniform> finish: Finish;

@fragment
fn finishPhoto(@builtin(position) position: vec4f) -> @location(0) vec4f {
  _ = sourceSampler; // keeps the sampler in the automatic bind group layout, like develop.wgsl's entry points
  let size = vec2u(textureDimensions(source));
  let orientation = u32(finish.orientation);
  var at = vec2u(position.xy);
  if (orientation >= 5) { at = at.yx; }
  if (orientation == 2 || orientation == 3 || orientation == 7 || orientation == 8) { at.x = size.x - 1 - at.x; }
  if (orientation == 3 || orientation == 4 || orientation == 6 || orientation == 7) { at.y = size.y - 1 - at.y; }
  let pixel = textureLoad(source, at, 0);
  var colour = pixel.rgb * finish.toRec709;
  if (finish.compress != 0) { colour = compressGamut(colour); }
  // At a level a file has, as in a PNG, so that Export, the Histogram and the RGB readout agree on it.
  let alpha = round(pixel.a * 255) / 255;
  return vec4f(max(colour, vec3f(0)) * alpha, alpha);
}

// Gamut compression, after the ACES Reference Gamut Compression: a channel's distance is how far it is below the
// brightest one, as a fraction of it, so 1 is on Rec.709's edge and more is outside. Distances up to THRESHOLD, which is
// ACES' own, stay as they are, and those from there to LIMIT roll off to the edge, which LIMIT lands on.
// ACES tuned its limits (1.147, 1.264, 1.312) for AP1, wide enough that ProPhoto RGB hardly reaches past it. In Rec.709
// its green primary has a red distance of 1.59, and its cyans, the farthest, 1.89. So these are the largest distances of
// any ProPhoto colour, rounded up: 1.886, 1.145 and 1.155.
const LIMIT = vec3f(1.89, 1.15, 1.16);
const THRESHOLD = vec3f(0.815, 0.803, 0.88);
const POWER = 1.2; // how sharply it rolls off, ACES' own

fn compressGamut(colour: vec3f) -> vec3f {
  let brightest = max(colour.r, max(colour.g, colour.b));
  if (brightest <= 0) { return colour; }
  let distance = (brightest - colour) / brightest;
  let room = LIMIT - THRESHOLD;
  let scale = room / pow(pow((1 - THRESHOLD) / room, vec3f(-POWER)) - 1, vec3f(1 / POWER));
  let over = max(distance - THRESHOLD, vec3f(0));
  let compressed = min(distance, THRESHOLD) + over / pow(1 + pow(over / scale, vec3f(POWER)), vec3f(1 / POWER));
  return brightest * (1 - compressed);
}
