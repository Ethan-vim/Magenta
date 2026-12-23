const test = require('node:test');
const assert = require('node:assert/strict');
// sidecar.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { readSidecar, sidecarText, sidecarToKeep } = require('../../src/renderer/sidecar.js');
const { defaultDevelopSettings } = require('../../src/renderer/adjustments.js');
const { MIXER_KEYS } = require('../../src/renderer/color-mixer.js');
const { flip, straighten, turn, wholePhoto } = require('../../src/renderer/crop.js');

const defaults = defaultDevelopSettings();
const photo = { width: 400, height: 300 };
const whole = wholePhoto(photo);
const read = (developSettings) => readSidecar(JSON.stringify({ version: 1, developSettings }), photo);

test('the text of a Sidecar reads back as the same Develop settings, curves included', () => {
  const settings = { ...defaults, exposure: -125, vignetteMidpoint: 0, redCurve: [[0, 10], [128, 178], [250, 255]] };

  assert.deepEqual(readSidecar(sidecarText(settings, whole, photo), photo), { developSettings: settings, crop: whole });
});

test('no Sidecar gives the defaults', () => {
  assert.deepEqual(readSidecar(null, photo), { developSettings: defaults, crop: whole });
});

test('a missing value is at its default, and an unknown key is ignored', () => {
  assert.deepEqual(read({ contrast: 20, sparkle: 5 }), { developSettings: { ...defaults, contrast: 20 }, crop: whole });
});

test('a value out of range is clamped, and one with decimals is rounded', () => {
  assert.deepEqual(read({ exposure: 9000, contrast: -101, sharpeningRadius: 0, tint: 12.6 }), {
    developSettings: { ...defaults, exposure: 500, contrast: -100, sharpeningRadius: 5, tint: 13 },
    crop: whole,
  });
});

test('a value of the wrong kind is at its default', () => {
  const wrong = { exposure: '100', contrast: null, tint: [5], temp: {}, whites: true, pointCurve: 7, redCurve: { 0: [0, 0] } };
  assert.deepEqual(read(wrong), { developSettings: defaults, crop: whole });
});

for (const [what, curve, expected] of [
  ['levels out of range are clamped and rounded', [[-20, 300], [99.6, 40.2], [900, -1]], [[0, 255], [100, 40], [255, 0]]],
  ['points out of order are sorted', [[255, 255], [0, 0], [100, 40]], [[0, 0], [100, 40], [255, 255]]],
  ['of points at one input only the first is kept', [[0, 0], [100, 40], [100, 90], [255, 255]], [[0, 0], [100, 40], [255, 255]]],
  ['a single point is no curve', [[100, 40]], defaults.pointCurve],
  ['points that end up at one input are no curve', [[300, 0], [400, 9]], defaults.pointCurve],
  ['a point that is no pair of numbers makes it no curve', [[0, 0], [100, '40'], [255, 255]], defaults.pointCurve],
  ['a point with a level missing makes it no curve', [[0, 0], [100], [255, 255]], defaults.pointCurve],
  ['a point that is no list makes it no curve', [[0, 0], null, [255, 255]], defaults.pointCurve],
]) {
  test(`in a curve, ${what}`, () => {
    assert.deepEqual(read({ pointCurve: curve }), { developSettings: { ...defaults, pointCurve: expected }, crop: whole });
  });
}

for (const text of [
  '', '{"version": 1, "developSettings": {"expo', 'null', '7', '[]', '{}',
  '{"version": "1", "developSettings": {}}', '{"version": 0, "developSettings": {}}',
  '{"version": 1}', '{"version": 1, "developSettings": null}', '{"version": 1, "developSettings": []}',
]) {
  test(`${text || 'an empty file'} is damaged, and gives the defaults`, () => {
    assert.deepEqual(readSidecar(text, photo), { developSettings: defaults, crop: whole, problem: 'damaged' });
  });
}

test('a Sidecar from a newer version gives the defaults, whatever it holds', () => {
  assert.deepEqual(readSidecar('{"version": 4, "somethingElse": true}', photo), { developSettings: defaults, crop: whole, problem: 'newer' });
});

const readCrop = (crop) => readSidecar(JSON.stringify({ version: 2, developSettings: {}, crop }), photo).crop;

test('the text of a Sidecar with a Crop reads back as the same Crop', () => {
  const crop = { ...whole, x: 20, y: 10, width: 300, height: 200 };
  const straightened = straighten(crop, -73, null, photo);
  // The last is outside the photo it was taken from, as x and y count from before it's straightened.
  const corner = straighten({ ...whole, x: 380, y: 0, width: 20, height: 20 }, 450, null, photo);
  for (const each of [crop, straightened, turn(whole, photo), flip(whole, photo), flip(turn(straightened, photo), photo), corner]) {
    assert.deepEqual(readSidecar(sidecarText(defaults, each, photo), photo), { developSettings: defaults, crop: each });
  }
});

const withoutMixer = Object.fromEntries(Object.entries(defaults).filter(([key]) => !MIXER_KEYS.includes(key)));

test('only a Sidecar that uses the Color Mixer has version 3, so a Magenta without it still opens the others and does not drop its changes', () => {
  const mixed = { ...defaults, exposure: 50, blueLuminance: -40 };
  const saved = JSON.parse(sidecarText(mixed, whole, photo));
  assert.deepEqual(saved, { version: 3, developSettings: { ...withoutMixer, exposure: 50, blueLuminance: -40 } });
  assert.deepEqual(readSidecar(JSON.stringify(saved), photo), { developSettings: mixed, crop: whole });

  const crop = { ...whole, width: 300 };
  assert.equal(JSON.parse(sidecarText(mixed, crop, photo)).version, 3);
  assert.deepEqual(readSidecar(sidecarText(mixed, crop, photo), photo), { developSettings: mixed, crop });

  const wrong = { redHue: 900, orangeHue: -101, blueSaturation: '5', greenLuminance: 12.6, tealHue: 5 };
  const expected = { ...defaults, redHue: 100, orangeHue: -100, greenLuminance: 13 };
  assert.deepEqual(readSidecar(JSON.stringify({ version: 3, developSettings: wrong }), photo).developSettings, expected);
});

test('only a Sidecar with a Crop has version 2, so a Magenta without Crop still opens the others and does not drop a Crop', () => {
  const uncropped = JSON.parse(sidecarText(defaults, whole, photo));
  assert.deepEqual(uncropped, { version: 1, developSettings: withoutMixer });
  for (const crop of [{ ...whole, width: 399 }, { ...whole, angle: 1 }, turn(whole, photo), flip(whole, photo)]) {
    assert.equal(JSON.parse(sidecarText(defaults, crop, photo)).version, 2, JSON.stringify(crop));
  }
});

test('a Crop that reaches past the photo is cut to it, and one with decimals is rounded', () => {
  assert.deepEqual(readCrop({ x: -50, y: 100, width: 100, height: 9000 }), { ...whole, x: 0, y: 100, width: 50, height: 200 });
  assert.deepEqual(readCrop({ x: 10.4, y: 9.6, width: 100.2, height: 100 }), { ...whole, x: 10, y: 10, width: 101, height: 100 });
  assert.deepEqual(readCrop({ x: 399, y: 0, width: 1, height: 1 }), { ...whole, x: 399, y: 0, width: 1, height: 1 });
});

test('a Crop that is no rectangle, or keeps none of the photo, means the whole photo', () => {
  for (const crop of [
    null, 7, [], {}, 'whole', { x: 0, y: 0, width: 100 }, { x: '0', y: 0, width: 100, height: 100 }, { x: null, y: 0, width: 100, height: 100 },
    { x: 0, y: 0, width: 0, height: 100 }, { x: 200, y: 0, width: -100, height: 100 }, { x: 400, y: 0, width: 100, height: 100 },
  ]) {
    assert.deepEqual(readCrop(crop), whole, JSON.stringify(crop));
  }
  // JSON reads 1e999 as Infinity.
  assert.deepEqual(readSidecar('{"version": 2, "developSettings": {}, "crop": {"x": -1e999, "y": 0, "width": 1e999, "height": 5}}', photo).crop, whole);
});

test('a Crop saved before Straighten has no angle, turn or flip, and neither has one with values that are none', () => {
  const rectangle = { x: 20, y: 10, width: 300, height: 200 };
  assert.deepEqual(readCrop(rectangle), { ...whole, ...rectangle });
  for (const [angle, turns, flipped] of [['45', '1', 'true'], [null, null, null], [[45], [1], [true]], [{}, 4, 1], [true, -1, {}], [0.2, 1.5, 0]]) {
    assert.deepEqual(readCrop({ ...rectangle, angle, turns, flipped }), { ...whole, ...rectangle }, JSON.stringify([angle, turns, flipped]));
  }
});

test('an angle out of range is clamped, and one with decimals is rounded', () => {
  const small = { x: 190, y: 140, width: 20, height: 20 };
  for (const [angle, expected] of [[9000, 450], [-451, -450], [12.6, 13]]) {
    assert.deepEqual(readCrop({ ...small, angle }), { ...whole, ...small, angle: expected });
  }
});

test('a Crop that reaches out of the straightened or turned photo is moved inside and made smaller', () => {
  // Turned, the photo is 300 × 400.
  assert.deepEqual(readCrop({ x: 200, y: 0, width: 200, height: 400, turns: 1 }), { ...whole, x: 200, width: 100, height: 400, turns: 1 });
  // The whole photo's frame no longer fits once it's straightened: the largest at its shape does. See straighten().
  assert.deepEqual(readCrop({ ...whole, angle: 100 }), straighten(whole, 100, null, photo));
  // From an empty corner beside the photo at 45°, straight to the photo's left edge, 185.9 px from its middle.
  assert.deepEqual(readCrop({ x: -47, y: -97, width: 20, height: 20, angle: 450 }), { ...whole, x: 59, y: 9, width: 20, height: 20, angle: 450 });
});

// A photo whose defaults differ from today's, as a Raw photo's will.
const raw = { width: 400, height: 300, defaults: { sharpeningAmount: 40, noiseReductionColor: 25 } };
const rawDefaults = { ...defaults, sharpeningAmount: 40, noiseReductionColor: 25 };
const readRaw = (developSettings) => readSidecar(JSON.stringify({ version: 1, developSettings }), raw).developSettings;

test("no Sidecar, and a missing or bad value, give the photo's own defaults", () => {
  assert.deepEqual(readSidecar(null, raw), { developSettings: rawDefaults, crop: wholePhoto(raw) });
  assert.deepEqual(readRaw({ contrast: 20 }), { ...rawDefaults, contrast: 20 });
  assert.deepEqual(readRaw({ sharpeningAmount: '0', noiseReductionColor: null }), rawDefaults);
  assert.deepEqual(readSidecar('{}', raw).developSettings, rawDefaults);
});

test("a Document is kept without a Sidecar only while everything is at its photo's defaults", () => {
  assert.equal(sidecarToKeep(defaults, whole, photo), null);
  assert.equal(sidecarToKeep(rawDefaults, wholePhoto(raw), raw), null);
  assert.equal(sidecarToKeep(defaults, wholePhoto(raw), raw), sidecarText(defaults, wholePhoto(raw), raw));
  assert.equal(sidecarToKeep(rawDefaults, whole, photo), sidecarText(rawDefaults, whole, photo));
  const cropped = { ...whole, width: 399 };
  assert.equal(sidecarToKeep(defaults, cropped, photo), sidecarText(defaults, cropped, photo));
});

// A Raw photo with colours, whose Temp and Tint are in Kelvin.
const kelvin = { ...raw, camera: {}, defaults: { ...raw.defaults, temp: 5230, tint: 8 } };
const wholeKelvin = wholePhoto(kelvin);
const kelvinDefaults = defaultDevelopSettings(kelvin);
const readKelvin = (developSettings) => readSidecar(JSON.stringify({ version: 1, developSettings }), kelvin).developSettings;

test("a raw's Sidecar keeps Temp and Tint in Kelvin, and leaves out each that is at As Shot, which it then follows", () => {
  const savedWith = (changes) => JSON.parse(sidecarText({ ...kelvinDefaults, exposure: 50, ...changes }, wholeKelvin, kelvin)).developSettings;
  for (const [changes, saved] of [[{}, []], [{ temp: 7000 }, [7000]], [{ tint: -20 }, [undefined, -20]], [{ temp: 7000, tint: -20 }, [7000, -20]]]) {
    const { temp, tint } = savedWith(changes);
    assert.deepEqual([temp, tint], [saved[0], saved[1]]);
    assert.deepEqual(readKelvin(savedWith(changes)), { ...kelvinDefaults, exposure: 50, ...changes });
  }
  const betterRead = { ...kelvin, defaults: { ...kelvin.defaults, temp: 5400 } };
  assert.equal(readSidecar(sidecarText({ ...kelvinDefaults, exposure: 50 }, wholeKelvin, kelvin), betterRead).developSettings.temp, 5400);
  assert.equal(sidecarToKeep(kelvinDefaults, wholeKelvin, kelvin), null);
  assert.equal(JSON.parse(sidecarText({ ...defaults, exposure: 50 }, whole, photo)).developSettings.temp, 0); // a Rendered photo's stays
});

test("a raw's Temp and Tint are clamped to its own ranges, and to -100 to 100 on a photo without a camera", () => {
  assert.deepEqual([readKelvin({ temp: 0 }).temp, readKelvin({ temp: 60000 }).temp], [2000, 50000]);
  assert.deepEqual([readKelvin({ tint: -999 }).tint, readKelvin({ tint: 120 }).tint], [-150, 120]);
  assert.equal(readKelvin({ temp: '6000' }).temp, 5230);
  assert.deepEqual([readRaw({ temp: 5200 }).temp, readRaw({ tint: -120 }).tint], [100, -100]);
});
