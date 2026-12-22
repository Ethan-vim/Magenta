const test = require('node:test');
const assert = require('node:assert/strict');
const { ADJUSTMENTS, defaultDevelopSettings, clamp, format, parse } = require('../../src/renderer/adjustments.js');

const adjustment = (key) => ADJUSTMENTS.find((candidate) => candidate.key === key);
const exposure = adjustment('exposure');
// The Adjustments that run from -100 to +100 and are shown as whole numbers.
const wholeNumberKeys = ['temp', 'tint', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation', 'texture', 'clarity', 'dehaze', 'vignetteAmount', 'vignetteRoundness'];
// The Adjustments that run from 0 to 100 and are shown as unsigned whole numbers.
const unsignedKeys = ['noiseReductionLuminance', 'noiseReductionColor', 'vignetteMidpoint', 'vignetteFeather', 'grainAmount', 'grainSize', 'grainRoughness'];

test('Develop settings start with every Adjustment at its default', () => {
  assert.deepEqual(defaultDevelopSettings(), {
    temp: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 0, saturation: 0,
    texture: 0, clarity: 0, dehaze: 0, sharpeningAmount: 0, sharpeningRadius: 10, noiseReductionLuminance: 0, noiseReductionColor: 0,
    vignetteAmount: 0, vignetteMidpoint: 50, vignetteRoundness: 0, vignetteFeather: 50,
    grainAmount: 0, grainSize: 25, grainRoughness: 50,
    pointCurve: [[0, 0], [255, 255]], redCurve: [[0, 0], [255, 255]], greenCurve: [[0, 0], [255, 255]], blueCurve: [[0, 0], [255, 255]],
  });
  assert.notEqual(defaultDevelopSettings(), defaultDevelopSettings());
});

test("a photo's defaults are today's with its own changes, and no photo has today's", () => {
  const photo = { width: 400, height: 300, defaults: { sharpeningAmount: 40, noiseReductionColor: 25 } };
  assert.deepEqual(defaultDevelopSettings(photo), { ...defaultDevelopSettings(), sharpeningAmount: 40, noiseReductionColor: 25 });
  assert.deepEqual(defaultDevelopSettings({ width: 400, height: 300 }), defaultDevelopSettings());
  assert.deepEqual(defaultDevelopSettings(null), defaultDevelopSettings());
  assert.notEqual(defaultDevelopSettings(photo), defaultDevelopSettings(photo));
});

test('Exposure is shown in signed stops and reads back as the same value', () => {
  for (const [value, text] of [[125, '+1.25'], [-125, '-1.25'], [0, '0.00'], [5, '+0.05'], [-500, '-5.00'], [29, '+0.29']]) {
    assert.equal(format(exposure, value), text);
    assert.equal(parse(exposure, text), value);
  }
});

test('parse accepts missing signs and decimals, spaces, and extra decimals', () => {
  for (const [text, value] of [['1.25', 125], ['  +1.25 ', 125], ['2', 200], ['.5', 50], ['1.', 100], ['-0', 0], ['-0.001', 0], ['0.126', 13]]) {
    assert.equal(parse(exposure, text), value, text);
  }
});

for (const key of wholeNumberKeys) {
  test(`${key} is shown as a signed whole number and reads back as the same value`, () => {
    for (const [value, text] of [[12, '+12'], [0, '0'], [-12, '-12'], [100, '+100'], [-100, '-100']]) {
      assert.equal(format(adjustment(key), value), text);
      assert.equal(parse(adjustment(key), text), value);
    }
    assert.equal(parse(adjustment(key), ' 12 '), 12);
    assert.equal(parse(adjustment(key), '1.5'), null);
  });

  test(`clamp keeps ${key} between -100 and +100`, () => {
    assert.equal(clamp(adjustment(key), 999), 100);
    assert.equal(clamp(adjustment(key), -101), -100);
    assert.equal(clamp(adjustment(key), 12), 12);
  });
}

for (const key of unsignedKeys) {
  test(`${key} is shown as an unsigned whole number and clamped between 0 and 100`, () => {
    for (const [value, text] of [[0, '0'], [50, '50'], [100, '100']]) {
      assert.equal(format(adjustment(key), value), text);
      assert.equal(parse(adjustment(key), text), value);
    }
    assert.equal(parse(adjustment(key), '+12'), 12);
    assert.equal(clamp(adjustment(key), 999), 100);
    assert.equal(clamp(adjustment(key), -1), 0);
  });
}

test('Sharpening Amount is an unsigned whole number clamped between 0 and 150', () => {
  const amount = adjustment('sharpeningAmount');
  assert.equal(format(amount, 150), '150');
  assert.equal(parse(amount, '40'), 40);
  assert.equal(clamp(amount, 999), 150);
  assert.equal(clamp(amount, -1), 0);
});

test('Sharpening Radius is shown in photo pixels with one decimal and clamped between 0.5 and 3.0', () => {
  const radius = adjustment('sharpeningRadius');
  for (const [value, text] of [[10, '1.0'], [5, '0.5'], [25, '2.5'], [30, '3.0']]) {
    assert.equal(format(radius, value), text);
    assert.equal(parse(radius, text), value);
  }
  assert.equal(parse(radius, '1.25'), 13);
  assert.equal(clamp(radius, 999), 30);
  assert.equal(clamp(radius, 0), 5);
});

test('parse rejects junk', () => {
  for (const text of ['', ' ', 'abc', '1.2.3', '.', '+', '+-1', '1e2', '0x10', '1 2', 'Infinity']) {
    assert.equal(parse(exposure, text), null, text);
  }
});

test('clamp keeps Exposure within five stops either way', () => {
  assert.equal(clamp(exposure, 99900), 500);
  assert.equal(clamp(exposure, -501), -500);
  assert.equal(clamp(exposure, 125), 125);
});
