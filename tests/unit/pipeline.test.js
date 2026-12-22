const test = require('node:test');
const assert = require('node:assert/strict');
// pipeline.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { surroundingsLevel, hazeColour } = require('../../src/renderer/pipeline.js');

test("at Highlights and Shadows' scale, the surroundings work on the smallest mip level with a short side of 256 px or more", () => {
  assert.equal(surroundingsLevel(4000, 3000, 1 / 40), 3); // 375 px; the next level would be 187
  assert.equal(surroundingsLevel(1024, 2048, 1 / 40), 2); // exactly 256
  assert.equal(surroundingsLevel(1100, 1040, 1 / 40), 2); // 260
  assert.equal(surroundingsLevel(511, 700, 1 / 40), 0); // a level down would be 255
});

test('a photo already smaller than that is used as it is', () => {
  assert.equal(surroundingsLevel(200, 150, 1 / 40), 0);
  assert.equal(surroundingsLevel(1, 1, 1 / 40), 0);
});

test('a smaller scale works on a bigger mip level, and a larger scale on a smaller one', () => {
  assert.equal(surroundingsLevel(4000, 3000, 1 / 400), 0); // needs 2560 px
  assert.equal(surroundingsLevel(8000, 6000, 1 / 400), 1); // 3000 px
  assert.equal(surroundingsLevel(4000, 3000, 1 / 10), 5); // needs 64 px: 93; the next level would be 46
});

// Bytes as a reduced mip level of the photo holds them: sRGB-encoded, premultiplied, rows `bytesPerRow` long.
function mipBytes(pixels, width, bytesPerRow = width * 4) {
  const bytes = new Uint8Array(bytesPerRow * Math.ceil(pixels.length / width));
  pixels.forEach((pixel, i) => bytes.set(pixel, Math.floor(i / width) * bytesPerRow + (i % width) * 4));
  return bytes;
}
const black = [0, 0, 0, 255];
const assertColour = (actual, expected, tolerance = 0.001) =>
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= tolerance, `${actual} is not ${expected}`));

test('the haze colour is the linear colour of the haziest pixel, by its darkest channel, not its brightest', () => {
  const pixels = Array(98).fill(black);
  pixels[10] = [188, 188, 188, 255]; // linear 0.503
  pixels[20] = [255, 255, 0, 255]; // brighter, but a clear colour
  assertColour(hazeColour(mipBytes(pixels, 10), 10, 10, 40), [0.503, 0.503, 0.503]);
});

test('the haze colour averages the haziest 0.1% of the pixels', () => {
  const pixels = Array(2000).fill(black);
  pixels[5] = [188, 188, 188, 255];
  pixels[1500] = [255, 255, 255, 255];
  assertColour(hazeColour(mipBytes(pixels, 100), 100, 20, 400), [0.7515, 0.7515, 0.7515]);
});

test('the haze colour skips transparent pixels and row padding, and undoes premultiplied alpha', () => {
  // 2 px wide in rows of 256 bytes, padded with white.
  const bytes = mipBytes([[255, 255, 255, 0], [138, 138, 138, 128], black, black], 2, 256);
  for (const row of [0, 1]) bytes.fill(255, row * 256 + 8, (row + 1) * 256);
  assertColour(hazeColour(bytes, 2, 2, 256), [0.506, 0.506, 0.506], 0.01);
});

test('the haze colour of a float photo is measured on its linear values', () => {
  const dark = [0, 0, 0, 1];
  const pixels = [[0.9, 0.9, 0, 1], [0.25, 0.3, 0.2, 0.5], dark, dark]; // the second is brighter, at half alpha
  const values = Float32Array.from([...pixels[0], ...pixels[1], 9, 9, ...pixels[2], ...pixels[3], 9, 9]); // padded rows
  assertColour(hazeColour(values, 2, 2, 10), [0.5, 0.6, 0.4]);
});

test('a photo with nothing opaque has white haze', () => {
  assert.deepEqual(hazeColour(mipBytes([[0, 0, 0, 0]], 1, 256), 1, 1, 256), [1, 1, 1]);
});
