// Renders the Document. Colours are linear light: the sRGB textures decode on read and encode on write.

struct Uniforms {
  whiteBalance: mat3x3f, // Temp's and Tint's effect (see white-balance.js): a row of the matrix in each column
  checkerLight: vec4f,
  checkerDark: vec4f,
  visible: vec4f, // the part of the photo on the Canvas: its top left (xy) and size (zw), in px from the Crop's corner
  origin: vec2f, // the Document's top-left corner on the Canvas, in device px; for readPixel, the Crop's pixel to read
  checkerSize: f32, // device px
  // The Clipping overlay: 1 to mark it, else 0. Export leaves both at 0, and its entry points never mark anyway.
  markShadows: f32,
  markHighlights: f32,
  sharp: f32, // 1 to show photo pixels as they are, as squares when enlarged, else 0 to blend them
  // The Develop settings, in the order of ADJUSTMENTS in adjustments.js.
  temp: f32, // not used here, like tint: they're in whiteBalance
  tint: f32,
  exposure: f32, // hundredths of a stop
  contrast: f32, // -100…100
  highlights: f32, // -100…100
  shadows: f32, // -100…100
  whites: f32, // -100…100
  blacks: f32, // -100…100
  vibrance: f32, // -100…100
  saturation: f32, // -100…100
  texture: f32, // -100…100, smoother to more detailed
  clarity: f32, // -100…100
  dehaze: f32, // -100…100, adds to removes haze
  sharpeningAmount: f32, // 0…150
  sharpeningRadius: f32, // tenths of a photo px, 5…30
  noiseReductionLuminance: f32, // 0…100
  noiseReductionColor: f32, // 0…100
  vignetteAmount: f32, // -100…100, darker to lighter edges
  vignetteMidpoint: f32, // 0…100, lower reaches further into the middle
  vignetteRoundness: f32, // -100…100, rounded rectangle to circle
  vignetteFeather: f32, // 0…100, hard to soft edge
  grainAmount: f32, // 0…100
  grainSize: f32, // 0…100, fine to coarse
  grainRoughness: f32, // 0…100, even to clumpy
  // After the Develop settings, the photo's own size in px, for the detail pre-pass.
  photoWidth: f32,
  photoHeight: f32,
  toneCurveOn: f32, // 1 while any of the Tone Curve's curves isn't a straight line, else 0
  colorMixerOn: f32, // 1 while any of the Color Mixer's Adjustments isn't 0, else 0
  // The Crop: its top-left corner, in half px from the photo's middle, and its size in px.
  cropX: f32,
  cropY: f32,
  cropWidth: f32,
  cropHeight: f32,
  // How the Crop turns, flips and straightens the photo, in 65536ths (see toPhoto() in crop.js).
  acrossX: f32,
  acrossY: f32,
  downX: f32,
  downY: f32,
}

@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var<uniform> uniforms: Uniforms;
// Made by the guided filter below, when the photo opens: for Highlights and Shadows, at a smaller scale for
// Clarity, and at a small scale for Texture.
@group(0) @binding(3) var surroundings: texture_2d<f32>;
@group(0) @binding(7) var claritySurroundings: texture_2d<f32>;
@group(0) @binding(8) var fineSurroundings: texture_2d<f32>;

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

// Where a pass draws one pixel per `source` pixel, it loads that exact pixel: on some GPUs, such as NVIDIA's, a sampler
// blends in up to 1/256 of the next one on a wide photo, which lifts a black pixel beside a white one to level 13.

// Without this, the hidden colour of transparent pixels would bleed into edges when the photo is scaled.
@fragment
fn premultiply(in: Varyings) -> @location(0) vec4f {
  _ = sourceSampler; // keeps the sampler in the automatic bind group layout, like the other entry points
  let colour = textureLoad(source, vec2u(in.position.xy), 0);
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

// The surroundings: an edge-aware blur of the photo's log2 luminance, such as Highlights and Shadows use. It is a guided
// filter (He, Sun and Tang), made when the photo opens, from a reduced mip level, in four passes that each blur one way;
// pipeline.js makes one per scale it needs. It stores the filter's coefficients rather than the blur, so the blur is
// finished at the size it is drawn, along the full-size pixels' edges (He and Sun's fast guided filter). Weighted by
// alpha, so transparent pixels don't count.

const DARKEST = 1.0 / 4096; // log2 is -12 here; luminance below this counts as this
struct Blur {
  scale: f32, // the blur's radius, as a fraction of the short side
  edgeVariance: f32, // the variance, in stops², above which the blur keeps an edge instead of smoothing it
}
@group(0) @binding(6) var<uniform> blur: Blur;
// pipeline.js sets this for the dark channel's surroundings, which blur the darkest channel instead of the luminance.
override DARK_CHANNEL = false;

fn logLuminance(colour: vec3f) -> f32 {
  return log2(max(luminance(colour), DARKEST));
}

fn logDarkest(colour: vec3f) -> f32 {
  return log2(max(min(colour.r, min(colour.g, colour.b)), DARKEST));
}

// The mean of the `source` pixels within the blur's radius of `position`, one way (`step`). Pixels past the edge count
// as transparent. `fromPhoto` reads `source` as premultiplied photo pixels, for the first pass.
fn boxMean(position: vec4f, step: vec2i, fromPhoto: bool) -> vec4f {
  let size = vec2i(textureDimensions(source));
  let radius = max(1, i32(round(f32(min(size.x, size.y)) * blur.scale)));
  var sum = vec4f(0);
  for (var i = -radius; i <= radius; i++) {
    let at = vec2i(position.xy) + step * i;
    if (any(at < vec2i(0)) || any(at >= size)) { continue; }
    let pixel = textureLoad(source, at, 0);
    if (fromPhoto) {
      // From a premultiplied photo pixel to its alpha, and its log luminance (or darkest channel) and that squared,
      // weighted by alpha.
      let colour = pixel.rgb / max(pixel.a, 0.00001);
      let guide = select(logLuminance(colour), logDarkest(colour), DARK_CHANNEL);
      sum += pixel.a * vec4f(1, guide, guide * guide, 0);
    } else {
      sum += pixel;
    }
  }
  return sum / f32(2 * radius + 1);
}

@fragment
fn surroundingsAcross(in: Varyings) -> @location(0) vec4f {
  _ = sourceSampler; // keeps the sampler in the automatic bind group layout, like the other entry points
  return boxMean(in.position, vec2i(1, 0), true);
}

// Fits luminance ≈ a × guide + b around each pixel: a is near 1 across an edge, and 0 where it's flat.
@fragment
fn surroundingsDown(in: Varyings) -> @location(0) vec4f {
  _ = sourceSampler;
  let sums = boxMean(in.position, vec2i(0, 1), false);
  if (sums.x == 0) { return vec4f(0); } // nothing opaque nearby
  let mean = sums.y / sums.x;
  let variance = max(sums.z / sums.x - mean * mean, 0);
  let a = variance / (variance + blur.edgeVariance);
  return sums.x * vec4f(a, mean * (1 - a), 1, 0); // weighted by alpha for the next two passes
}

@fragment
fn coefficientsAcross(in: Varyings) -> @location(0) vec4f {
  _ = sourceSampler;
  return boxMean(in.position, vec2i(1, 0), false);
}

@fragment
fn coefficientsDown(in: Varyings) -> @location(0) vec4f {
  _ = sourceSampler;
  return boxMean(in.position, vec2i(0, 1), false);
}

// The log2 luminance of the pixel at `uv`'s surroundings in `blur`, once `colour` (the original pixel `original` as it
// is now) has been through the steps so far.
fn surroundingLogLuminance(blur: texture_2d<f32>, uv: vec2f, original: vec3f, colour: vec3f) -> f32 {
  let sums = textureSampleLevel(blur, sourceSampler, uv, 0);
  let coefficients = sums.xy / max(sums.z, 0.00001);
  let blurred = coefficients.x * logLuminance(original) + coefficients.y;
  // White balance and Exposure scale the luminance, which moves its log, and so the blur, by as much. This takes this
  // pixel's own amount, which is the surroundings' too unless White balance meets colours that differ nearby.
  // shortcut: White balance moves the blur a little wrongly across colour edges, blur its effect too if that shows.
  return blurred + log2(max(luminance(colour), 1e-8) / max(luminance(original), 1e-8));
}

// Dehaze's estimate of the haze, made when the photo opens: He, Sun and Tang's dark channel, as surroundings of the
// darkest channel at a coarse scale, and the haze colour, linear, from the haziest areas (only its brightness is used).
@group(0) @binding(9) var darkChannel: texture_2d<f32>;
@group(0) @binding(10) var<uniform> hazeColour: vec4f;
// How much of the haze +100 Dehaze removes at most, and how much more −100 adds.
const DEHAZE_REMOVE = 0.8;
const DEHAZE_ADD = 0.6;

// The dark channel at `uv`, whose original pixel is `original`: how dark the darkest channel is around it, along edges.
fn darkChannelAt(uv: vec2f, original: vec3f) -> f32 {
  let sums = textureSampleLevel(darkChannel, sourceSampler, uv, 0);
  let coefficients = sums.xy / max(sums.z, 0.00001);
  return exp2(coefficients.x * logDarkest(original) + coefficients.y);
}

// The detail pre-pass: Noise reduction, then Sharpening, before every other Adjustment, on the original pixels. Each
// writes a copy of the photo, cleaned then sharpened, that developed() then reads in their place; pipeline.js skips each
// while its sliders are 0. Distances are in photo pixels: on a shrunk Canvas the copies are the size shown, read from
// the mip level shown, so the smoothing and sharpening mostly vanish there, as they do in a shrunk Export. Neighbours
// count by their alpha, so transparent ones don't darken or lighten a pixel, and each pixel keeps its own alpha.

const NOISE_RADIUS = 2; // Luminance compares a 5 × 5 square of neighbours
const NOISE_FALLOFF = 1.5; // the Gaussian falloff of their weight with distance, in photo px
// At Luminance 100, how much a neighbour's perceptual brightness (0…1) may differ before it stops counting.
const NOISE_DIFFERENCE = 0.1;
const COLOUR_SPACING = 4.0; // at Color 100, the photo px between its 3 × 3 samples of the colour around
// Color's NOISE_DIFFERENCE, tighter because its samples are averages of areas that may straddle an edge.
const COLOUR_DIFFERENCE = 0.05;
// shortcut: load() makes each mip level with one bilinear sample per pixel, which skips rows or columns of a level with
// an odd size, so Color blurs a little unevenly on photos whose sides aren't multiples of 4; average them if it shows.

// pipeline.js sets this for a pass that draws its copy at the size of `source`, rather than shrunk from it.
override SAME_SIZE = false;

// The `source` pixel `offset` whole pixels from the one being drawn, or the nearest one inside its edges.
fn sourcePixel(in: Varyings, offset: vec2i) -> vec4f {
  let size = vec2i(textureDimensions(source));
  if (SAME_SIZE) { return textureLoad(source, clamp(vec2i(in.position.xy) + offset, vec2i(0), size - 1), 0); }
  return textureSample(source, sourceSampler, in.uv + vec2f(offset) / vec2f(size));
}

// A colour at luminance 1, the same for a pixel and its premultiplied value. Black counts as grey.
fn colourOf(colour: vec3f) -> vec3f {
  let brightness = luminance(colour);
  return select(vec3f(1), colour / brightness, brightness > 0);
}

// A premultiplied pixel's perceptual brightness, 0…1, as Grain takes it.
fn perceptual(pixel: vec4f) -> f32 {
  return pow(luminance(pixel.rgb) / max(pixel.a, 0.00001), 1 / 2.2);
}

// How much a neighbour counts by how far its perceptual brightness is from this pixel's, in units of `difference`.
fn alike(neighbour: vec4f, own: f32, difference: f32) -> f32 {
  let apart = (perceptual(neighbour) - own) / difference;
  return exp(-apart * apart / 2);
}

@fragment
fn reduceNoise(in: Varyings) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(source));
  let shownLevel = max(log2(abs(dpdx(in.uv.x)) * size.x), 0); // 0 at full size
  let photo = sourcePixel(in, vec2i(0));
  var brightness = luminance(photo.rgb) / max(photo.a, 0.00001);
  let own = perceptual(photo);

  // Luminance: the weighted mean brightness of the neighbours whose perceptual brightness is close to this pixel's,
  // so an edge between two brightnesses stays sharp (a bilateral filter).
  if (uniforms.noiseReductionLuminance > 0) {
    let difference = NOISE_DIFFERENCE * uniforms.noiseReductionLuminance / 100;
    var sums = vec2f(0); // of weight × alpha × brightness, and of weight × alpha
    for (var y = -NOISE_RADIUS; y <= NOISE_RADIUS; y++) {
      for (var x = -NOISE_RADIUS; x <= NOISE_RADIUS; x++) {
        let offset = vec2f(f32(x), f32(y));
        let neighbour = sourcePixel(in, vec2i(x, y));
        let weight = exp(-dot(offset, offset) / (2 * NOISE_FALLOFF * NOISE_FALLOFF)) * alike(neighbour, own, difference);
        sums += weight * vec2f(luminance(neighbour.rgb), neighbour.a);
      }
    }
    brightness = sums.x / max(sums.y, 0.00001);
  }

  // Color: the mean colour of the area around, at this pixel's own brightness. Each of the 3 × 3 samples is from the
  // mip level whose pixels are as wide as the gaps between them, so together they cover the area evenly. Each counts by
  // its alpha, and less the more its brightness differs, as in Luminance, so a bright colour doesn't bleed across an
  // edge into a darker one.
  var colour = colourOf(photo.rgb);
  if (uniforms.noiseReductionColor > 0) {
    let spacing = COLOUR_SPACING * uniforms.noiseReductionColor / 100;
    let level = max(log2(max(spacing, 1)), shownLevel);
    var sum = vec3f(0);
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let sample = textureSampleLevel(source, sourceSampler, in.uv + vec2f(f32(x), f32(y)) * spacing / size, level);
        sum += alike(sample, own, COLOUR_DIFFERENCE) * sample.a * colourOf(sample.rgb);
      }
    }
    colour = colourOf(sum);
  }
  return vec4f(colour * brightness * photo.a, photo.a);
}

const SHARPEN_SAMPLES = 4; // Sharpening's blur takes a 9 × 9 grid of samples, half a Radius apart, out to 2 Radii

// Sharpening: an unsharp mask on perceptual brightness only, so it adds no colour fringes. Radius is the standard
// deviation of the Gaussian blur, in photo px; Amount is how much of the difference from it is added back.
@fragment
fn sharpen(in: Varyings) -> @location(0) vec4f {
  let photoSize = vec2f(uniforms.photoWidth, uniforms.photoHeight);
  let radius = uniforms.sharpeningRadius / 10;
  let pixel = sourcePixel(in, vec2i(0));
  let own = perceptual(pixel);
  var sums = vec2f(0); // of weight × alpha × perceptual brightness, and of weight × alpha
  for (var y = -SHARPEN_SAMPLES; y <= SHARPEN_SAMPLES; y++) {
    for (var x = -SHARPEN_SAMPLES; x <= SHARPEN_SAMPLES; x++) {
      let offset = vec2f(f32(x), f32(y)) * radius / 2;
      let neighbour = textureSample(source, sourceSampler, in.uv + offset / photoSize);
      let weight = exp(-dot(offset, offset) / (2 * radius * radius)) * neighbour.a;
      sums += weight * vec2f(perceptual(neighbour), 1);
    }
  }
  let blurred = sums.x / max(sums.y, 0.00001);
  let sharpened = max(own + uniforms.sharpeningAmount / 100 * (own - blurred), 0);
  return vec4f(colourOf(pixel.rgb) * pow(sharpened, 2.2) * pixel.a, pixel.a);
}

// The Tone Curve, baked by pipeline.js (see curvesTable() in tone-curve.js): for inputs evenly from 0 to 1, the Red,
// Green and Blue Curves' outputs in red, green and blue, and the Point Curve's in alpha.
@group(0) @binding(11) var toneCurve: texture_1d<f32>;

// The Tone Curve's 4 curves at the sRGB-encoded `level`, 0…1, between the two nearest entries of its table.
fn toneCurveAt(level: f32) -> vec4f {
  let place = level * f32(textureDimensions(toneCurve) - 1);
  let below = u32(place);
  let above = min(below + 1, textureDimensions(toneCurve) - 1);
  return mix(textureLoad(toneCurve, below, 0), textureLoad(toneCurve, above, 0), fract(place));
}

// The Color Mixer, baked by pipeline.js (see colorMixerTable() in color-mixer.js): for the hue of each degree, how far to
// turn it in radians, what to multiply its chroma by, and how many stops brighter to make it.
@group(0) @binding(12) var colorMixer: texture_1d<f32>;
// The OKLab chroma up to which Luminance fades in, so that the noise in greys doesn't turn blotchy.
const COLOURFUL = 0.1;

// `colour`, linear, through the Color Mixer. It works in OKLCH, so that turning a hue or changing its chroma keeps its
// lightness. https://bottosson.github.io/posts/oklab/
fn mixed(colour: vec3f) -> vec3f {
  let cones = pow(max(colour * TO_CONES, vec3f(0)), vec3f(1.0 / 3));
  var lab = cones * CONES_TO_LAB;
  let chroma = length(lab.yz);
  if (chroma < 0.00001) { return colour; } // a grey has no hue
  let hue = degrees(atan2(lab.z, lab.y));
  let place = select(hue, hue + 360, hue < 0);
  let below = u32(place);
  let change = mix(textureLoad(colorMixer, below % 360, 0), textureLoad(colorMixer, (below + 1) % 360, 0), fract(place));
  let turned = vec2f(lab.y * cos(change.x) - lab.z * sin(change.x), lab.y * sin(change.x) + lab.z * cos(change.x));
  lab = vec3f(lab.x, turned * change.y);
  let turnedCones = lab * LAB_TO_CONES;
  let result = (turnedCones * turnedCones * turnedCones) * FROM_CONES;
  return max(result, vec3f(0)) * exp2(change.z * smoothstep(0, COLOURFUL, chroma));
}

// OKLab's matrices from linear Rec.709 to its cone responses, whose cube roots make the Lab, and back. Each column holds a
// row, so they go after the vector.
const TO_CONES = mat3x3f(
  0.4122214708, 0.5363325363, 0.0514459929,
  0.2119034982, 0.6806995451, 0.1073969566,
  0.0883024619, 0.2817188376, 0.6299787005,
);
const CONES_TO_LAB = mat3x3f(
  0.2104542553, 0.7936177850, -0.0040720468,
  1.9779984951, -2.4285922050, 0.4505937099,
  0.0259040371, 0.7827717662, -0.8086757660,
);
const LAB_TO_CONES = mat3x3f(
  1, 0.3963377774, 0.2158037573,
  1, -0.1055613458, -0.0638541728,
  1, -0.0894841775, -1.2914855480,
);
const FROM_CONES = mat3x3f(
  4.0767416621, -3.3077115913, 0.2309699292,
  -1.2684380046, 2.6097574011, -0.3413193965,
  -0.0041960863, -0.7034186147, 1.7076147010,
);

// One pixel of the Crop.
struct Pixel {
  photo: vec4f, // the photo there, premultiplied
  place: vec2f, // where that is in the photo itself, in px
  at: vec2f, // where the pixel is in the Crop, in px
}

fn photoSize() -> vec2f {
  return vec2f(uniforms.photoWidth, uniforms.photoHeight);
}

// The Crop's pixel `at`, counted from its corner, as an Export has it. In whole numbers, down to 1024ths of a photo pixel, as
// GPUs may round differently for Export, which draws, than for the Histogram and the RGB readout, which compute.
fn pixelAt(at: vec2i) -> Pixel {
  let size = vec2i(photoSize());
  // From the photo's middle to the pixel's centre in half px, then in the photo itself in 131072ths of a px.
  let turned = 2 * at + 1 + vec2i(vec2f(uniforms.cropX, uniforms.cropY));
  let across = vec2i(vec2f(uniforms.acrossX, uniforms.acrossY));
  let down = vec2i(vec2f(uniforms.downX, uniforms.downY));
  let offset = vec2i(turned.x * across.x + turned.y * across.y, turned.x * down.x + turned.y * down.y);
  let place = (offset >> vec2u(7)) + (size - 1) * 512; // in 1024ths of a px, from the centre of the photo's first pixel
  let corner = place >> vec2u(10);
  let t = vec2f(place & vec2i(1023)) / 1024;
  let centre = vec2f(corner) + t + 0.5;
  let loaded = vec2i(textureDimensions(source));
  if (all(t == vec2f(0)) || any(loaded != size)) {
    let nearest = vec2i(centre * vec2f(loaded) / vec2f(size));
    return Pixel(textureLoad(source, clamp(nearest, vec2i(0), loaded - 1), 0), centre, vec2f(at) + 0.5);
  }
  // Between four pixels, as in a straightened photo, it blends them, in linear light and by their alpha.
  // shortcut: this softens the finest detail a little, use a sharper filter such as Catmull-Rom if users notice.
  let blended = mix(
    mix(photoPixel(corner), photoPixel(corner + vec2i(1, 0)), t.x),
    mix(photoPixel(corner + vec2i(0, 1)), photoPixel(corner + 1), t.x),
    t.y,
  );
  let alpha = round(blended.a * 255) / 255; // at a level a file has, so that everything rounds it the same way
  return Pixel(vec4f(blended.rgb * alpha / max(blended.a, 0.00001), alpha), centre, vec2f(at) + 0.5);
}

// The photo pixel `at`, or the nearest one inside its edges.
fn photoPixel(at: vec2i) -> vec4f {
  return textureLoad(source, clamp(at, vec2i(0), vec2i(textureDimensions(source)) - 1), 0);
}

// What the Color Mixer received in the last developed(), for Color drag.
var<private> mixerInput: vec3f;

// One pixel of the Crop through the Develop settings, without its alpha. The Canvas and Export share this,
// so they can't look different.
fn developed(pixel: Pixel) -> vec3f {
  let photo = pixel.photo;
  let uv = pixel.place / photoSize();
  let original = photo.rgb / max(photo.a, 0.00001); // undo premultiply; fully transparent pixels stay black
  var colour = original;

  // White balance. On a raw it can take a colour out of Rec.709, where a later step's pow() would fail.
  colour = max(colour * uniforms.whiteBalance, vec3f(0));

  colour *= exp2(uniforms.exposure / 100);

  // Dehaze, by He, Sun and Tang's haze model: a pixel is the scene mixed towards the haze colour, the more so the less
  // of the scene comes through (its transmission). + estimates the transmission from the dark channel and undoes the
  // mix, deepening contrast and colour where it is hazy; − mixes everything further towards the haze colour, as thicker
  // haze would. The model is linear, so after White balance and Exposure it holds with the haze colour scaled alike.
  // The haze is taken as a grey as bright as the measured colour: a coloured one, like a sunset's orange light, would
  // tint greys towards its opposite colour. Skipped at 0 so an untouched photo isn't rounded through it.
  // shortcut: the haze is measured once, when the photo opens; measure it again if strong White balance changes make
  // Dehaze look wrong.
  if (uniforms.dehaze != 0) {
    let amount = uniforms.dehaze / 100;
    let hazeBrightness = max(luminance(hazeColour.rgb), DARKEST);
    let haze = max(vec3f(hazeBrightness) * uniforms.whiteBalance, vec3f(0)) * exp2(uniforms.exposure / 100);
    let haziness = min(darkChannelAt(uv, original) / hazeBrightness, 1);
    let spread = select(1 + DEHAZE_ADD * amount, 1 / (1 - DEHAZE_REMOVE * amount * haziness), amount > 0);
    colour = max(haze + (colour - haze) * spread, vec3f(0));
  }

  // Highlights and Shadows brighten or darken each pixel by up to 1.5 stops, by how light its surroundings are, so the
  // texture inside an area keeps its contrast. Shadows reaches from mid grey to 3 stops below it, Highlights from mid
  // grey to 4 stops above, past white, where Exposure may have pushed it. Skipped at 0 so an untouched photo isn't
  // rounded through it.
  if (uniforms.highlights != 0 || uniforms.shadows != 0) {
    let surrounding = surroundingLogLuminance(surroundings, uv, original, colour) - log2(MID_GREY);
    let stops = 1.5 * (uniforms.highlights / 100 * smoothstep(0, 4, surrounding)
      + uniforms.shadows / 100 * (1 - smoothstep(-3, 0, surrounding)));
    colour *= exp2(stops);
  }

  // Whites and Blacks move the white and black points per channel, like Levels. Not on luminance: that multiplies dark
  // blues and shadow noise hugely. The curves work on a roughly perceptual value so each reaches only its own end of the
  // tones, and are capped past white so they stay monotonic. Skipped at 0 so an untouched photo isn't rounded through it.
  if (uniforms.whites != 0 || uniforms.blacks != 0) {
    let perceptual = pow(max(colour, vec3f(0)), vec3f(1 / 2.2));
    let towardsWhite = pow(min(perceptual, vec3f(1)), vec3f(4));
    let towardsBlack = pow(max(1 - perceptual, vec3f(0)), vec3f(4));
    let leveled = perceptual + 0.25 * (uniforms.whites / 100 * towardsWhite + uniforms.blacks / 100 * towardsBlack);
    colour = pow(max(leveled, vec3f(0)), vec3f(2.2));
  }

  // A power curve on luminance, scaling all three channels alike to keep the hue. max() avoids infinity at black.
  colour *= pow(max(luminance(colour), 0.00000001) / MID_GREY, exp2(uniforms.contrast / 100) - 1);

  // Clarity scales each pixel's difference in stops from its mid-scale surroundings: +100 doubles it, -100 removes it.
  // The steps so far move a pixel and its surroundings alike, so that is the original pixel's difference. The
  // surroundings keep only edges of about a stop or more, so a strong edge gets a thin band beside it, not a wide halo.
  // Only in the midtones, so lights and darks don't clip, and on all three channels alike to keep the hue. Skipped at
  // 0 so an untouched photo isn't rounded through it.
  if (uniforms.clarity != 0) {
    let sums = textureSampleLevel(claritySurroundings, sourceSampler, uv, 0);
    let coefficients = sums.xy / max(sums.z, 0.00001);
    let guide = logLuminance(original);
    let detail = guide - coefficients.x * guide - coefficients.y;
    let tone = clamp(pow(luminance(colour), 1 / 2.2), 0, 1);
    colour *= exp2(uniforms.clarity / 100 * detail * 4 * tone * (1 - tone));
  }

  // Texture scales how far each pixel's brightness stands from its fine surroundings, in stops: +100 doubles fine detail
  // like skin and fabric, -100 smooths it away, and broad shapes and strong edges, which the surroundings follow, stay.
  // Tuned by eye against Lightroom. All three channels alike, to keep the hue. Skipped at 0 so an untouched photo isn't
  // rounded through it.
  if (uniforms.texture != 0) {
    let detail = logLuminance(colour) - surroundingLogLuminance(fineSurroundings, uv, original, colour);
    colour *= exp2(uniforms.texture / 100 * detail);
  }

  // The Tone Curve, on the sRGB-encoded levels the Histogram counts. First the Point Curve, keeping hue the way the DNG
  // SDK's RefBaselineRGBTone does: the brightest and darkest channels go through the curve, and the middle one keeps its
  // place between them, so a grey simply goes through it. Then the Red, Green and Blue Curves, each on its own channel,
  // which shift colour on purpose. Skipped while all 4 are straight lines so an untouched photo isn't rounded through it.
  // shortcut: colours past white count as white here, so they lose their extra brightness; extend the curve past 1 if
  // highlight recovery after a curve looks wrong.
  if (uniforms.toneCurveOn != 0) {
    let encoded = encodeSrgb(clamp(colour, vec3f(0), vec3f(1)));
    let high = max(encoded.r, max(encoded.g, encoded.b));
    let low = min(encoded.r, min(encoded.g, encoded.b));
    let place = (encoded - low) / max(high - low, 1e-6);
    let curvedLow = toneCurveAt(low).a;
    let pointCurved = curvedLow + (toneCurveAt(high).a - curvedLow) * place;
    colour = decodeSrgb(vec3f(toneCurveAt(pointCurved.r).r, toneCurveAt(pointCurved.g).g, toneCurveAt(pointCurved.b).b));
  }

  // The Color Mixer comes before Vibrance and Saturation, so that at Saturation -100 it still sets how bright each colour
  // becomes. Skipped while it changes nothing, so an untouched photo isn't rounded through it.
  mixerInput = colour;
  if (uniforms.colorMixerOn != 0) { colour = mixed(colour); }

  // Vibrance scales saturation by how muted the pixel is: + strengthens weak colours most, − mutes strong ones most.
  // Greys have no saturation to scale, so they stay grey.
  // shortcut: no skin-tone protection, add a hue weight around orange if users notice orange skin.
  let peak = max(colour.r, max(colour.g, colour.b));
  let pixelSaturation = select(0.0, (peak - min(colour.r, min(colour.g, colour.b))) / peak, peak > 0);
  let vibrance = uniforms.vibrance / 100;
  colour = mix(vec3f(luminance(colour)), colour, 1 + vibrance * select(1 - pixelSaturation, pixelSaturation, vibrance < 0));

  colour = mix(vec3f(luminance(colour)), colour, 1 + uniforms.saturation / 100);

  colour = clamp(colour, vec3f(0), vec3f(1));

  // The Vignette sits on top of the finished photo: it multiplies towards black, or blends towards white. Skipped at 0
  // so an untouched photo isn't rounded through it.
  if (uniforms.vignetteAmount != 0) {
    let amount = uniforms.vignetteAmount / 100;
    let edge = vignette(floor(pixel.at) + 0.5);
    colour = select(colour * (1 + amount * edge), mix(colour, vec3f(1), amount * edge), amount > 0);
  }

  // Grain lightens or darkens all three channels alike, on a roughly perceptual value so it shows as much in the
  // shadows as in the lights. Skipped at 0 so an untouched photo isn't rounded through it.
  if (uniforms.grainAmount != 0) {
    let perceptual = pow(colour, vec3f(1 / 2.2)) + 0.3 * uniforms.grainAmount / 100 * grain(floor(pixel.place) + 0.5);
    colour = pow(clamp(perceptual, vec3f(0), vec3f(1)), vec3f(2.2));
  }

  return colour;
}

// The Grain at the photo pixel whose centre is `pixel`, about -1…1. It belongs to the photo, so it doesn't move or flicker,
// and turns with it, and the Canvas shows the same grain as Export wherever it shows a photo pixel at 100% or more.
// shortcut: below 100% the Canvas picks one photo pixel's grain per screen pixel, so fine grain looks coarser than in a
// shrunk Export; average it over the screen pixel if users notice.
fn grain(pixel: vec2f) -> f32 {
  let size = photoSize();
  // The grain's cells are a fraction of the short side, so it looks the same at any photo size.
  let cell = min(size.x, size.y) * mix(0.001, 0.01, uniforms.grainSize / 100);
  let place = pixel / cell;
  let roughness = uniforms.grainRoughness / 100;
  // Rough grain mixes in cells twice as big, and varies in strength from place to place, so it clumps.
  let even = valueNoise(place);
  let uneven = (0.6 * even + 0.8 * valueNoise(place / 2 + 101)) * (0.4 + 1.2 * abs(valueNoise(place / 6 + 211)));
  return mix(even, uneven, roughness);
}

// Smoothly blended random values, -1…1, one per whole-numbered corner of `place`.
fn valueNoise(place: vec2f) -> f32 {
  let corner = floor(place);
  let t = smoothstep(vec2f(0), vec2f(1), place - corner);
  let at = vec2u(vec2i(corner)); // negative corners wrap, which is fine for a hash
  return mix(
    mix(randomAt(at), randomAt(at + vec2u(1, 0)), t.x),
    mix(randomAt(at + vec2u(0, 1)), randomAt(at + vec2u(1, 1)), t.x),
    t.y,
  );
}

// A random value, -1…1, the same every time for the same `at`.
fn randomAt(at: vec2u) -> f32 {
  return f32(pcgHash(at.x + pcgHash(at.y))) / 2147483647.5 - 1;
}

// Jarzynski and Olano's PCG hash.
fn pcgHash(value: u32) -> u32 {
  let state = value * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

// How much of the Vignette reaches the Crop's pixel whose centre is `pixel`, from 0 to 1. It is centred on the Crop.
fn vignette(pixel: vec2f) -> f32 {
  let roundness = uniforms.vignetteRoundness / 100;
  let size = vec2f(uniforms.cropWidth, uniforms.cropHeight);
  // From the centre, 1 at the middle of each side; towards +Roundness, squared up so the shape becomes a circle.
  let place = abs((pixel * 2 - size) / size) * mix(vec2f(1), size / min(size.x, size.y), max(roundness, 0));
  // A superellipse: 2 is an ellipse, and a higher power squares it off into a rounded rectangle towards -Roundness.
  let power = mix(2.0, 10.0, max(-roundness, 0));
  let distance = pow(pow(place.x, power) + pow(place.y, power), 1 / power);
  // At the Midpoint the Vignette is at half strength; Feather widens the edge around it from a hard line.
  let midpoint = mix(0.2, 1.5, uniforms.vignetteMidpoint / 100);
  let width = max(midpoint * uniforms.vignetteFeather / 100, 0.001);
  return smoothstep(midpoint - width, midpoint + width, distance);
}

const OUTSIDE_CROP = 0.15; // how much light is left outside the Crop, where Crop mode shows it

@fragment
fn develop(in: Varyings) -> @location(0) vec4f {
  let cropSize = vec2f(uniforms.cropWidth, uniforms.cropHeight);
  let at = uniforms.visible.xy + in.uv * uniforms.visible.zw;
  let devicePixel = dpdx(at.x); // in photo px
  // As in pixelAt(), but anywhere between the pixels too.
  let turned = at + vec2f(uniforms.cropX, uniforms.cropY) / 2;
  let across = vec2f(uniforms.acrossX, uniforms.acrossY);
  let down = vec2f(uniforms.downX, uniforms.downY);
  let place = vec2f(dot(turned, across), dot(turned, down)) / 65536 + photoSize() / 2;
  var pixel = Pixel(textureSample(source, sourceSampler, place / photoSize()), place, at);
  // All of the square that shows a pixel is one colour, as an Export has it.
  if (uniforms.sharp != 0) { pixel = pixelAt(vec2i(clamp(at, vec2f(0), cropSize - 1))); }
  let square = vec2u((in.position.xy - uniforms.origin) / uniforms.checkerSize);
  let checker = select(uniforms.checkerLight, uniforms.checkerDark, (square.x + square.y) % 2 == 1);
  let colour = developed(pixel);
  if (any(pixel.at < vec2f(0)) || any(pixel.at >= cropSize)) {
    // Beside a straightened photo there is nothing. Its edge is smooth, over one device px.
    let inside = min(place, photoSize() - place);
    let shown = clamp(min(inside.x, inside.y) / abs(devicePixel) + 0.5, 0, 1);
    return vec4f(mix(checker.rgb, colour, pixel.photo.a) * OUTSIDE_CROP, 1) * shown;
  }
  return vec4f(mix(checker.rgb, clippingMark(pixel.at, colour), pixel.photo.a), 1);
}

// The Clipping overlay: `colour`, or red or blue where the Crop's pixel at `at` clips, as the Histogram counts it: at an
// end, in any channel. Shrunk to fit, a Canvas pixel averages several photo pixels, which would hide clipped ones
// among them, so this checks one photo pixel at full resolution instead.
// shortcut: checks one photo pixel per Canvas pixel, so clipped ones scattered among many show only in part, check them
// all if users notice. A pixel clipped at both ends (in different channels) shows as highlights.
// shortcut: with the detail pre-pass on, a shrunk Canvas reads its copy at the size shown, so this checks its
// pixels rather than full-resolution ones; clean a full-size copy for the overlay if users notice the difference.
fn clippingMark(at: vec2f, colour: vec3f) -> vec3f {
  if (uniforms.markHighlights == 0 && uniforms.markShadows == 0) { return colour; }
  let pixel = pixelAt(vec2i(at));
  if (pixel.photo.a == 0) { return colour; } // transparent: nothing to clip
  let levels = round(encodeSrgb(developed(pixel)) * 255);
  if (uniforms.markHighlights != 0 && any(levels >= vec3f(255))) { return vec3f(1, 0, 0); }
  if (uniforms.markShadows != 0 && any(levels <= vec3f(0))) { return vec3f(0, 0, 1); }
  return colour;
}

// The pixel that Export writes here: it draws one per pixel of the Crop.
fn exportedPixel(in: Varyings) -> Pixel {
  _ = sourceSampler; // keeps the sampler in the automatic bind group layout, like the other entry points
  return pixelAt(vec2i(in.position.xy));
}

// Export's target stores values as they are, so its entry points convert to sRGB themselves.
fn encodeSrgb(colour: vec3f) -> vec3f {
  return select(1.055 * pow(colour, vec3f(1 / 2.4)) - 0.055, colour * 12.92, colour <= vec3f(0.0031308));
}

fn decodeSrgb(colour: vec3f) -> vec3f {
  return select(pow((colour + 0.055) / 1.055, vec3f(2.4)), colour / 12.92, colour <= vec3f(0.04045));
}

// `value` at the nearest of the 256 levels a file has. Export rounds here, like the Histogram and the RGB readout, as GPUs may
// round a value about halfway between two levels to either one when they store it.
fn toLevel(value: vec3f) -> vec3f {
  return round(value * 255) / 255;
}

@fragment
fn exportOnWhite(in: Varyings) -> @location(0) vec4f {
  let pixel = exportedPixel(in);
  return vec4f(toLevel(encodeSrgb(mix(vec3f(1), developed(pixel), pixel.photo.a))), 1);
}

@fragment
fn exportTransparent(in: Varyings) -> @location(0) vec4f {
  let pixel = exportedPixel(in);
  // The browser divides the encoded values by alpha, so multiply after converting, or the colours come out too bright.
  return vec4f(toLevel(encodeSrgb(developed(pixel)) * pixel.photo.a), pixel.photo.a);
}

// The Histogram: how many of the Crop's pixels, through the Develop settings and encoded as sRGB like an Export, sit
// at each of 256 levels, in red, green, blue and luminance. Each pixel counts by its alpha, in 255ths. Each workgroup
// counts a square of HISTOGRAM_TILE pixels into its own counters, then adds them to `histogram`: per channel and bin,
// a 64-bit count as two words, low then high, since a big photo can pass 2³² 255ths.

override HISTOGRAM_TILE: u32; // set by pipeline.js
const WORKGROUP_SIDE = 16u;
const CHANNELS_BINS = 1024u; // 4 channels of 256 bins

@group(0) @binding(4) var<storage, read_write> histogram: array<atomic<u32>>;
var<workgroup> tileCounts: array<atomic<u32>, CHANNELS_BINS>; // at most 64 × 64 × 255, so no overflow here

@compute @workgroup_size(WORKGROUP_SIDE, WORKGROUP_SIDE)
fn countHistogram(
  @builtin(workgroup_id) tile: vec3u,
  @builtin(local_invocation_id) local: vec3u,
  @builtin(local_invocation_index) index: u32,
) {
  let size = vec2u(vec2f(uniforms.cropWidth, uniforms.cropHeight));
  for (var dy = 0u; dy < HISTOGRAM_TILE; dy += WORKGROUP_SIDE) {
    for (var dx = 0u; dx < HISTOGRAM_TILE; dx += WORKGROUP_SIDE) {
      let at = tile.xy * HISTOGRAM_TILE + local.xy + vec2u(dx, dy);
      if (any(at >= size)) { continue; }
      let pixel = pixelAt(vec2i(at));
      let weight = u32(round(pixel.photo.a * 255));
      if (weight == 0) { continue; }
      let colour = developed(pixel);
      // Luminance as an exported file's pixels have it: Rec.709 weights on the encoded values.
      let encoded = encodeSrgb(colour);
      let levels = vec4f(encoded, luminance(encoded));
      let bins = vec4u(round(clamp(levels, vec4f(0), vec4f(1)) * 255)) + vec4u(0, 256, 512, 768);
      for (var channel = 0; channel < 4; channel++) { atomicAdd(&tileCounts[bins[channel]], weight); }
    }
  }
  workgroupBarrier();
  for (var i = index; i < CHANNELS_BINS; i += WORKGROUP_SIDE * WORKGROUP_SIDE) {
    let count = atomicLoad(&tileCounts[i]);
    if (count == 0) { continue; }
    let low = atomicAdd(&histogram[2 * i], count);
    if (low > 0xffffffffu - count) { atomicAdd(&histogram[2 * i + 1], 1u); } // the low word wrapped: carry
  }
}

// The RGB readout: the Crop's pixel at `uniforms.origin`, through the Develop settings and encoded as sRGB like an
// Export, and its alpha. Then what the Color Mixer received there, linear and not clamped.
@group(0) @binding(5) var<storage, read_write> readout: array<vec4f, 2>;

@compute @workgroup_size(1)
fn readPixel() {
  let pixel = pixelAt(vec2i(uniforms.origin));
  readout[0] = vec4f(encodeSrgb(developed(pixel)), pixel.photo.a);
  readout[1] = vec4f(mixerInput, 1);
}
