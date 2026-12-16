// Renders the Document. Colours are linear light: the sRGB textures decode on read and encode on write.

struct Uniforms {
  checkerLight: vec4f,
  checkerDark: vec4f,
  origin: vec2f, // the Document's top-left corner on the Canvas, in device px
  checkerSize: f32, // device px
  // The Develop settings, in the order of ADJUSTMENTS in adjustments.js.
  temp: f32, // -100…100, cool to warm
  tint: f32, // -100…100, green to magenta
  exposure: f32, // hundredths of a stop
  contrast: f32, // -100…100
  saturation: f32, // -100…100
}

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

// One triangle that covers the whole viewport, with uv running 0…1 across it from the top left.
@vertex
fn fullViewport(@builtin(vertex_index) index: u32) -> Varyings {
  let uv = vec2f(f32(index & 1) * 2, f32(index >> 1) * 2);
  return Varyings(vec4f(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1), uv);
}

// Without this, the hidden colour of transparent pixels would bleed into edges when the photo is scaled.
@fragment
fn premultiply(in: Varyings) -> @location(0) vec4f {
  let colour = textureSample(source, sourceSampler, in.uv);
  return vec4f(colour.rgb * colour.a, colour.a);
}

@fragment
fn downsample(in: Varyings) -> @location(0) vec4f {
  return textureSample(source, sourceSampler, in.uv);
}

const MID_GREY = 0.18;

// Rec.709
fn luminance(colour: vec3f) -> f32 {
  return dot(colour, vec3f(0.2126, 0.7152, 0.0722));
}

@fragment
fn develop(in: Varyings) -> @location(0) vec4f {
  let photo = textureSample(source, sourceSampler, in.uv);
  var colour = photo.rgb / max(photo.a, 0.00001); // undo premultiply; fully transparent pixels stay black

  // White balance, divided by the gains' own luminance so that greys keep their brightness.
  // shortcut: approximate gains, upgrade to a chromatic-adaptation transform with real Kelvin values when RAW lands.
  let temp = uniforms.temp / 100;
  let tint = uniforms.tint / 100;
  let gains = vec3f(1 + 0.25 * temp, 1, 1 - 0.25 * temp) * vec3f(1 + 0.1 * tint, 1 - 0.2 * tint, 1 + 0.1 * tint);
  colour *= gains / luminance(gains);

  colour *= exp2(uniforms.exposure / 100);

  // A power curve on luminance, scaling all three channels alike to keep the hue. max() avoids infinity at black.
  colour *= pow(max(luminance(colour), 0.00000001) / MID_GREY, exp2(uniforms.contrast / 100) - 1);

  colour = mix(vec3f(luminance(colour)), colour, 1 + uniforms.saturation / 100);

  colour = clamp(colour, vec3f(0), vec3f(1));
  let square = vec2u((in.position.xy - uniforms.origin) / uniforms.checkerSize);
  let checker = select(uniforms.checkerLight, uniforms.checkerDark, (square.x + square.y) % 2 == 1);
  return vec4f(mix(checker.rgb, colour, photo.a), 1);
}
