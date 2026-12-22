// Develops a Raw photo's sensor values, which pipeline.js runs once, as the photo opens, before finish.wgsl: black and white
// levels, the As Shot white balance, and clipped areas made white. There's an entry point for each layout in raw.js.
// The vertex shader is develop.wgsl's.

struct Raw {
  multipliers: vec3f, // As Shot's, the smallest 1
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

@fragment
fn developLinear(@builtin(position) position: vec4f) -> @location(0) vec4f {
  // Clipped after the multipliers, as a full pixel would else turn pink: its green has the smallest one.
  return vec4f(min(levels(vec2u(position.xy)).rgb * raw.multipliers, vec3f(1)), 1);
}

@fragment
fn developMonochrome(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return vec4f(vec3f(min(levels(vec2u(position.xy)).r, 1)), 1);
}
