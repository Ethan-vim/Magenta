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
  whites: f32, // -100…100
  blacks: f32, // -100…100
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

// One of the photo's pixels through the Develop settings, without its alpha. The Canvas and Export share this,
// so they can't look different.
fn developed(photo: vec4f) -> vec3f {
  var colour = photo.rgb / max(photo.a, 0.00001); // undo premultiply; fully transparent pixels stay black

  // White balance, divided by the gains' own luminance so that greys keep their brightness.
  // shortcut: approximate gains, upgrade to a chromatic-adaptation transform with real Kelvin values when RAW lands.
  let temp = uniforms.temp / 100;
  let tint = uniforms.tint / 100;
  let gains = vec3f(1 + 0.25 * temp, 1, 1 - 0.25 * temp) * vec3f(1 + 0.1 * tint, 1 - 0.2 * tint, 1 + 0.1 * tint);
  colour *= gains / luminance(gains);

  colour *= exp2(uniforms.exposure / 100);

  // Whites and Blacks move the white and black points, like Levels, on luminance so the hue stays. The curve works on a
  // roughly perceptual value so each reaches only its own end of the tones, and is capped past white so it stays
  // monotonic. Skipped at 0 so an untouched photo isn't rounded through it.
  if (uniforms.whites != 0 || uniforms.blacks != 0) {
    let before = luminance(colour);
    let perceptual = pow(max(before, 0), 1 / 2.2);
    let towardsWhite = pow(min(perceptual, 1), 4);
    let towardsBlack = pow(max(1 - perceptual, 0), 4);
    let leveled = perceptual + 0.25 * (uniforms.whites / 100 * towardsWhite + uniforms.blacks / 100 * towardsBlack);
    let after = pow(max(leveled, 0), 2.2);
    // Pure black has no hue to keep, so +Blacks lifts it to grey.
    colour = select(colour * after / max(before, 0.00000001), vec3f(after), before <= 0);
  }

  // A power curve on luminance, scaling all three channels alike to keep the hue. max() avoids infinity at black.
  colour *= pow(max(luminance(colour), 0.00000001) / MID_GREY, exp2(uniforms.contrast / 100) - 1);

  colour = mix(vec3f(luminance(colour)), colour, 1 + uniforms.saturation / 100);

  return clamp(colour, vec3f(0), vec3f(1));
}

@fragment
fn develop(in: Varyings) -> @location(0) vec4f {
  let photo = textureSample(source, sourceSampler, in.uv);
  let square = vec2u((in.position.xy - uniforms.origin) / uniforms.checkerSize);
  let checker = select(uniforms.checkerLight, uniforms.checkerDark, (square.x + square.y) % 2 == 1);
  return vec4f(mix(checker.rgb, developed(photo), photo.a), 1);
}

// Export draws one output pixel per photo pixel, so it reads that exact pixel, without a sampler's rounding.
fn photoPixel(in: Varyings) -> vec4f {
  _ = sourceSampler; // keeps the sampler in the automatic bind group layout, like the other entry points
  return textureLoad(source, vec2u(in.position.xy), 0);
}

// Export's target stores values as they are, so its entry points convert to sRGB themselves.
fn encodeSrgb(colour: vec3f) -> vec3f {
  return select(1.055 * pow(colour, vec3f(1 / 2.4)) - 0.055, colour * 12.92, colour <= vec3f(0.0031308));
}

@fragment
fn exportOnWhite(in: Varyings) -> @location(0) vec4f {
  let photo = photoPixel(in);
  return vec4f(encodeSrgb(mix(vec3f(1), developed(photo), photo.a)), 1);
}

@fragment
fn exportTransparent(in: Varyings) -> @location(0) vec4f {
  let photo = photoPixel(in);
  // The browser divides the encoded values by alpha, so multiply after converting, or the colours come out too bright.
  return vec4f(encodeSrgb(developed(photo)) * photo.a, photo.a);
}
