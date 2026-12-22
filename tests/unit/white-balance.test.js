const test = require('node:test');
const assert = require('node:assert/strict');
const { asShot, lightSourceOf, lightSources, pickedBalance, whiteBalance, whitePoint } = require('../../src/renderer/white-balance.js');
const { defaultDevelopSettings } = require('../../src/renderer/adjustments.js');
const { readRaw } = require('../../src/renderer/raw.js');
const { buildDng, neutralIn, CAMERA } = require('../tiff-file.js');

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const D65 = [0.3127, 0.329];
const D55 = [0.3324, 0.3474];
const ILLUMINANT_A = [0.4476, 0.4074];

function assertClose(actual, expected, tolerance, what = '') {
  assert.equal(actual.length, expected.length, what);
  for (const [i, value] of expected.entries()) assert.ok(Math.abs(actual[i] - value) <= tolerance, `${what} [${actual}] is not [${expected}]`);
}

/** The As Shot of the camera of tiff-file.js in light whose white point is `white`. */
const seenIn = (white) => Object.values(asShot(neutralIn(white).map((value) => 1 / value), CAMERA.matrix));

/** The linear Rec.709 colour that a grey of 1 turns into. */
const greyThrough = (matrix) => [0, 3, 6].map((row) => matrix[row] + matrix[row + 1] + matrix[row + 2]);
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** A Raw photo, as far as its white balance goes. */
async function rawPhoto() {
  const { width, height, camera, defaults } = await readRaw(buildDng({ width: 64, height: 64 }, () => [0, 0, 0]));
  return { width, height, camera, defaults: { ...defaults, temp: 5200, tint: 8 } };
}

// Daylight is greener than the glow of a hot body that Tint 0 is on, so it's at about +10, as in the DNG SDK and Lightroom.
test("Kelvin and Tint give the white points of the CIE's illuminants, and the other way round", () => {
  assertClose(whitePoint(6504, 10), D65, 0.0005);
  assertClose(whitePoint(5503, 10), D55, 0.0005);
  assertClose(whitePoint(2856, 0), ILLUMINANT_A, 0.0005);

  assertClose(seenIn(D65), [6504, 10], 10);
  assertClose(seenIn(D55), [5503, 10], 10);
  assertClose(seenIn(ILLUMINANT_A), [2856, 0], 5);
});

test('Kelvin and Tint come back from their white point', () => {
  for (const temp of [2000, 2850, 3077, 4321, 5500, 7500, 12000, 50000]) {
    for (const tint of [-150, -40, 0, 21, 150]) {
      const [backTemp, backTint] = seenIn(whitePoint(temp, tint));
      assertClose([1e6 / backTemp, backTint], [1e6 / temp, tint], 1, `${temp} K, ${tint}:`);
    }
  }
});

test('As Shot is in whole numbers within the ranges, whatever the light', () => {
  assert.equal(seenIn([0.6, 0.38])[0], 2000); // a candle's
  assert.equal(seenIn([0.24, 0.24])[0], 50000); // a blue sky's
  assert.equal(seenIn([0.3, 0.6])[1], 150); // a green lamp's
  assert.equal(seenIn([0.4, 0.2])[1], -150); // a pink one's
});

test('at As Shot a raw is left exactly as it was developed', async () => {
  const photo = await rawPhoto();
  assert.deepEqual(whiteBalance(photo, defaultDevelopSettings(photo)), IDENTITY);
});

test('below As Shot grey turns blue, above it amber, and a positive Tint makes it magenta, all as bright as before', async () => {
  const photo = await rawPhoto();
  const grey = (temp, tint) => {
    const colour = greyThrough(whiteBalance(photo, { temp, tint }));
    assert.ok(Math.abs(luminance(colour.map((value) => Math.max(value, 0))) - 1) < 1e-9);
    return colour;
  };
  const [coolR, , coolB] = grey(4000, 8);
  assert.ok(coolB > coolR + 0.1);
  const [warmR, , warmB] = grey(8000, 8);
  assert.ok(warmR > warmB + 0.1);
  const [magentaR, magentaG, magentaB] = grey(5200, 40);
  assert.ok(magentaG < Math.min(magentaR, magentaB) - 0.05);
  const [greenR, greenG, greenB] = grey(5200, -40);
  assert.ok(greenG > Math.max(greenR, greenB) + 0.05);
  for (const [temp, tint] of [[2000, 150], [2000, -150], [50000, 150], [50000, -150]]) grey(temp, tint);
});

test('the Temp and Tint of the light make neutral what the camera recorded of a grey in it', async () => {
  const photo = await rawPhoto();
  const { temp, tint } = photo.defaults;
  const developed = (light) => {
    const [shot, own] = [neutralIn(whitePoint(temp, tint)), neutralIn(light)].map((neutral) => neutral.map((value) => value / neutral[1]));
    const colour = own.map((value, c) => value / shot[c]);
    return [0, 3, 6].map((row) => photo.camera.cameraToSrgb.slice(row, row + 3).reduce((sum, value, c) => sum + value * colour[c], 0));
  };
  const light = whitePoint(3000, -12);
  const cast = developed(light);
  const matrix = whiteBalance(photo, { temp: 3000, tint: -12 });
  const [r, g, b] = [0, 3, 6].map((row) => cast.reduce((sum, value, c) => sum + matrix[row + c] * value, 0));
  assertClose([r / g, b / g], [1, 1], 1e-6);
});

test("a Rendered photo's Temp and Tint are the gains they always were", () => {
  const photo = { width: 400, height: 300 };
  assert.deepEqual(whiteBalance(photo, { temp: 0, tint: 0 }), IDENTITY);
  const gains = [1.125 * 0.96, 1.08, 0.875 * 0.96];
  const expected = gains.map((gain) => gain / luminance(gains));
  assertClose(whiteBalance(photo, { temp: 50, tint: -40 }), [expected[0], 0, 0, 0, expected[1], 0, 0, 0, expected[2]], 1e-12);
});

test('a light source is the first one whose Temp and Tint both match, or else Custom', async () => {
  const photo = await rawPhoto();
  assert.deepEqual(lightSources(photo).map(({ name, temp, tint }) => [name, temp, tint]), [
    ['As Shot', 5200, 8], ['Daylight', 5500, 10], ['Cloudy', 6500, 10], ['Shade', 7500, 10],
    ['Tungsten', 2850, 0], ['Fluorescent', 3800, 21], ['Flash', 5500, 0],
  ]);
  for (const { name, temp, tint } of lightSources(photo)) assert.equal(lightSourceOf(photo, { temp, tint }), name);
  assert.equal(lightSourceOf(photo, { temp: 2850, tint: 1 }), 'Custom');
  assert.equal(lightSourceOf(photo, { temp: 2851, tint: 0 }), 'Custom');
  const shotAsFlash = { ...photo, defaults: { ...photo.defaults, temp: 5500, tint: 0 } };
  assert.equal(lightSourceOf(shotAsFlash, { temp: 5500, tint: 0 }), 'As Shot');
});

/** What `matrix` makes of `colour`, as sRGB levels. */
function levelsThrough(matrix, colour) {
  const linear = [0, 3, 6].map((row) => matrix[row] * colour[0] + matrix[row + 1] * colour[1] + matrix[row + 2] * colour[2]);
  return linear.map((value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055) * 255);
}
const spread = (levels) => Math.max(...levels) - Math.min(...levels);

test('the Temp and Tint picked for a tinted grey make it neutral, on a raw and on a Rendered photo', async () => {
  const [raw, rendered] = [await rawPhoto(), {}];
  for (const [photo, limit, colours] of [
    [raw, 1, [[0.3, 0.2, 0.1], [0.12, 0.2, 0.3], [0.2, 0.17, 0.2], [0.2, 0.25, 0.2], [0.2, 0.2, 0.2]]],
    [rendered, 2, [[0.24, 0.2, 0.16], [0.17, 0.2, 0.25], [0.22, 0.2, 0.22], [0.2, 0.24, 0.2], [0.2, 0.2, 0.2]]],
  ]) {
    for (const colour of colours) {
      const balance = pickedBalance(photo, [[...colour, 1]]);
      const levels = levelsThrough(whiteBalance(photo, balance), colour);
      assert.ok(spread(levels) <= limit, `[${colour}] at ${JSON.stringify(balance)} is [${levels}]`);
    }
  }
  assert.deepEqual(pickedBalance(rendered, [[0.2, 0.2, 0.2, 1]]), { temp: 0, tint: 0 });
  assert.deepEqual(pickedBalance(raw, [[0.2, 0.2, 0.2, 1]]), { temp: raw.defaults.temp, tint: raw.defaults.tint });
});

test('a picked patch counts as its mean, by alpha', () => {
  const pixels = [[0.3, 0.2, 0.1, 1], [0.1, 0.2, 0.3, 1], [0, 0, 0, 0], [0.1, 0.1, 0.1, 0.5]];
  assert.deepEqual(pickedBalance({}, pixels), { temp: 0, tint: 0 });
});

test('a pick beyond the ranges ends at their limits, in whole numbers, whatever the colour', async () => {
  assert.deepEqual(pickedBalance({}, [[0.9, 0.2, 0, 1]]), { temp: -100, tint: -100 });
  assert.deepEqual(pickedBalance({}, [[0, 0.5, 0, 1]]), { temp: 0, tint: 100 });
  const raw = await rawPhoto();
  const steps = [0, 0.001, 0.3, 0.9];
  for (const r of steps) for (const g of steps) for (const b of steps) {
    if (!r && !g && !b) continue;
    for (const [photo, [low, high], most] of [[{}, [-100, 100], 100], [raw, [2000, 50000], 150]]) {
      const picked = pickedBalance(photo, [[r, g, b, 1]]);
      if (!picked) continue; // clipped in the camera's own colours
      const { temp, tint } = picked;
      const inRange = Number.isInteger(temp) && temp >= low && temp <= high && Number.isInteger(tint) && Math.abs(tint) <= most;
      assert.ok(inRange, `[${[r, g, b]}] gives ${temp}, ${tint}`);
    }
  }
});

test('a patch with any clipped channel gives no pick, and one without any light changes nothing', async () => {
  const raw = await rawPhoto();
  const grey = [0.3, 0.3, 0.3, 1];
  for (const photo of [{}, raw]) {
    assert.equal(pickedBalance(photo, [grey, [1, 1, 1, 1], grey]), null);
    assert.deepEqual(pickedBalance(photo, [[0, 0, 0, 1], [0, 0, 0, 0]]), {});
  }
  assert.equal(pickedBalance({}, [grey, [0.2, 0.2, 1, 1]]), null);
  assert.equal(pickedBalance({}, [grey, [0.1, 0.1, 0.5, 0.5]]), null); // premultiplied
  assert.ok(pickedBalance({}, [[0.99, 0.99, 0.99, 1]])); // level 254
  // On a raw it's the camera's own channels that clip, such as a full green, which its matrix mixes into all three.
  const developed = (camera) => [0, 3, 6].map((row) => camera.reduce((sum, value, c) => sum + raw.camera.cameraToSrgb[row + c] * value, 0));
  assert.equal(pickedBalance(raw, [[...developed([0.8, 1, 0.8]), 1]]), null);
  const orange = developed([0.95, 0.6, 0.25]);
  assert.ok(orange[0] > 1);
  assert.ok(pickedBalance(raw, [[...orange, 1]]));
});
