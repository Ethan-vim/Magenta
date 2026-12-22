// Develops a Raw photo's sensor values, which pipeline.js runs once, as the photo opens, before finish.wgsl: black and white
// levels, a DNG's lens-shading maps, the As Shot white balance, clipped areas made white, and the two colours that each
// pixel of a Bayer sensor didn't record. There's an entry point for each layout in raw.js, and three for Bayer, which run in
// turn.
// The vertex shader is develop.wgsl's.

struct Raw {
  multipliers: vec4f, // As Shot's for red, green, blue and a Bayer sensor's second green, the smallest 1
  pattern: vec4f, // which of those each place of a Bayer sensor's 2 × 2 pattern is, row by row
  white: f32, // the sensor value of a full pixel
}

@group(0) @binding(0) var sensor: texture_2d<u32>;
@group(0) @binding(1) var sensorSampler: sampler;
@group(0) @binding(2) var<uniform> raw: Raw;
@group(0) @binding(3) var blackLevels: texture_2d<f32>; // repeats over the photo

// The values at `at`, from 0 for black to 1 for a full pixel. Noise around black stays, some of it below 0.
fn levels(at: vec2u) -> vec4f {
  _ = sensorSampler; // keeps the sampler in the automatic bind group layout, like develop.wgsl's entry points
  let black = textureLoad(blackLevels, at % textureDimensions(blackLevels), 0);
  return (vec4f(textureLoad(sensor, at, 0)) - black) / (raw.white - black);
}

// A lens-shading map, as readGainMaps() in gain-maps.js gives it. Pairs are (down, across), or a first and an end.
struct GainMap {
  topLeft: vec2u,
  bottomRight: vec2u,
  pitch: vec2u,
  planes: vec2u,
  points: vec2u,
  start: vec2f,
  step: vec2f,
  mapPlanes: u32,
  first: u32, // where its own start in `gains`
  list: u32,
}

@group(0) @binding(5) var<storage, read> gainMaps: array<GainMap>;
@group(0) @binding(6) var<storage, read> gains: array<f32>;

const SENSOR_LIST = 2; // of the maps for the sensor's values
const COLOUR_LIST = 3; // of those for the three colours

// The colours at `at` through the maps of `list`, each of which clips them, as the DNG specification has it.
fn withGains(values: vec4f, at: vec2u, list: u32) -> vec4f {
  let place = at.yx;
  var gained = values;
  for (var i = 0u; i < arrayLength(&gainMaps); i++) {
    let map = gainMaps[i];
    if (map.list != list || any(place < map.topLeft) || any(place >= map.bottomRight)) { continue; }
    if (any((place - map.topLeft) % map.pitch != vec2u(0))) { continue; }
    // Between the four points around it, or past the grid's edge, on that edge.
    let last = map.points - 1;
    let position = clamp(map.start + vec2f(place) * map.step, vec2f(0), vec2f(last));
    let near = vec2u(position);
    let far = min(near + 1, last);
    let between = position - vec2f(near);
    for (var plane = map.planes.x; plane < map.planes.y; plane++) {
      let mapPlane = min(plane, map.mapPlanes - 1);
      let above = mix(gainAt(map, near, mapPlane), gainAt(map, vec2u(near.x, far.y), mapPlane), between.y);
      let below = mix(gainAt(map, vec2u(far.x, near.y), mapPlane), gainAt(map, far, mapPlane), between.y);
      gained[plane] = min(gained[plane] * mix(above, below, between.x), 1);
    }
  }
  return gained;
}

fn gainAt(map: GainMap, point: vec2u, plane: u32) -> f32 {
  return gains[map.first + (point.x * map.points.y + point.y) * map.mapPlanes + plane];
}

// What the sensor recorded at `at`, corrected.
fn sensorValues(at: vec2u) -> vec4f {
  return withGains(levels(at), at, SENSOR_LIST);
}

@fragment
fn developLinear(@builtin(position) position: vec4f) -> @location(0) vec4f {
  // Clipped after the multipliers, as a full pixel would else turn pink: its green has the smallest one.
  let at = vec2u(position.xy);
  return withGains(vec4f(min(sensorValues(at).rgb * raw.multipliers.rgb, vec3f(1)), 1), at, COLOUR_LIST);
}

@fragment
fn developMonochrome(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = vec2u(position.xy);
  let grey = min(sensorValues(at).r, 1);
  return vec4f(withGains(vec4f(grey), at, COLOUR_LIST).rrr, 1);
}

// Bayer sensors, after D. Menon, S. Andriani and G. Calvagno, "Demosaicing With Directional Filtering and a Posteriori
// Decision", IEEE Transactions on Image Processing 16(1), 2007. It fills colours in along edges instead of across them:
// 1. developBayerDifferences estimates green at the red and blue pixels twice, from the pixels across and those down.
// 2. chooseBayerDirection keeps the one with fewer changes of colour around it.
// 3. developBayer smooths that along its direction, then fills in red and blue from their differences to green.
// A difference is always a red or blue pixel's own value minus its green, which changes far less than either does.

@group(0) @binding(0) var estimates: texture_2d<f32>; // developBayerDifferences' output
@group(0) @binding(4) var chosen: texture_2d<f32>; // chooseBayerDirection's

const ACROSS = vec2i(1, 0);
const DOWN = vec2i(0, 1);

// Past the photo's edge, its pixels mirrored around the last one, which keeps the pattern going.
fn mirrored(at: vec2i, size: vec2u) -> vec2i {
  let last = vec2i(size) - 1;
  return last - abs(last - abs(at));
}

fn bayerPlace(at: vec2i) -> u32 {
  return u32(raw.pattern[(at.y & 1) * 2 + (at.x & 1)]);
}

// 0 red, 1 green, 2 blue.
fn bayerColour(at: vec2i) -> u32 {
  return select(bayerPlace(at), 1, bayerPlace(at) == 3);
}

// The pixel's own value, clipped after its multiplier, as in developLinear().
fn bayerValue(position: vec2i) -> f32 {
  let at = mirrored(position, textureDimensions(sensor));
  return min(sensorValues(vec2u(at)).r * raw.multipliers[bayerPlace(at)], 1);
}

// The mean of the greens beside it on either side, corrected by how its own colour curves there. Unlike in the paper, it
// stays between those three values, as past them it fringes slanted edges and tints the corners of clipped areas more.
fn greenAlong(step: vec2i, at: vec2i, value: f32) -> f32 {
  let before = bayerValue(at - step);
  let after = bayerValue(at + step);
  let sameColour = bayerValue(at - 2 * step) + bayerValue(at + 2 * step);
  let green = (before + after) / 2 + (2 * value - sameColour) / 4;
  return clamp(green, min(value, min(before, after)), max(value, max(before, after)));
}

// A red or blue pixel's difference with its green estimated across, and down; 0 for a green one.
@fragment
fn developBayerDifferences(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = vec2i(position.xy);
  if (bayerColour(at) == 1) { return vec4f(0); }
  let value = bayerValue(at);
  return vec4f(value - greenAlong(ACROSS, at, value), value - greenAlong(DOWN, at, value), 0, 0);
}

fn estimate(at: vec2i) -> vec2f {
  return textureLoad(estimates, mirrored(at, textureDimensions(estimates)), 0).rg;
}

// A red or blue pixel's difference in the better direction, and 1 if that is down, else 0. Better is where the differences
// change less between each two pixels of the same colour in the 5 × 5 around it.
@fragment
fn chooseBayerDirection(@builtin(position) position: vec4f) -> @location(0) vec4f {
  _ = sensorSampler; // as in levels()
  let at = vec2i(position.xy);
  var changeAcross = 0.0;
  var changeDown = 0.0;
  for (var beside = -2; beside <= 2; beside++) {
    for (var along = -2 + (beside & 1); along <= 0; along += 2) {
      let across = at + vec2i(along, beside);
      let down = at + vec2i(beside, along);
      changeAcross += abs(estimate(across).x - estimate(across + 2 * ACROSS).x);
      changeDown += abs(estimate(down).y - estimate(down + 2 * DOWN).y);
    }
  }
  let isDown = changeDown < changeAcross;
  return vec4f(select(estimate(at).x, estimate(at).y, isDown), f32(isDown), 0, 0);
}

fn chosenAt(at: vec2i) -> vec2f {
  return textureLoad(chosen, mirrored(at, textureDimensions(chosen)), 0).rg;
}

// The paper's refining step: the mean of a red or blue pixel's difference and those of the greens beside it along its
// direction, each itself the mean of the two differences around it.
fn difference(at: vec2i) -> f32 {
  let own = chosenAt(at);
  let step = select(ACROSS, DOWN, own.y == 1);
  return own.x * 2 / 3 + (chosenAt(at - 2 * step).x + chosenAt(at + 2 * step).x) / 6;
}

@fragment
fn developBayer(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = vec2i(position.xy);
  let own = bayerColour(at);
  let value = bayerValue(at);
  var colour = vec3f(value);
  if (own == 1) {
    // Its red is beside it and its blue above and below it, or the other way round.
    let across = bayerColour(at + ACROSS);
    colour[across] += (difference(at - ACROSS) + difference(at + ACROSS)) / 2;
    colour[2 - across] += (difference(at - DOWN) + difference(at + DOWN)) / 2;
  } else {
    let ownDifference = difference(at);
    colour[1] -= ownDifference;
    // Red from blue or blue from red, by how far apart they are at the two greens along the direction.
    let step = select(ACROSS, DOWN, chosenAt(at).y == 1);
    let side = step.yx;
    let others = difference(at - step - side) + difference(at - step + side) + difference(at + step - side) + difference(at + step + side);
    let sameColour = 2 * ownDifference + difference(at - 2 * step) + difference(at + 2 * step);
    colour[2 - own] += (others - sameColour) / 4;
  }
  // An estimate can pass a full pixel, beside a clipped area.
  return withGains(vec4f(min(colour, vec3f(1)), 1), vec2u(at), COLOUR_LIST);
}
