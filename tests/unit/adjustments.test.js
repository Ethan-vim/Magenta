const test = require('node:test');
const assert = require('node:assert/strict');
const { ADJUSTMENTS, defaultDevelopSettings, clamp, format, parse } = require('../../src/renderer/adjustments.js');

const adjustment = (key) => ADJUSTMENTS.find((candidate) => candidate.key === key);
const exposure = adjustment('exposure');
// The Adjustments that run from -100 to +100 and are shown as whole numbers.
const wholeNumberKeys = ['temp', 'tint', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation', 'vignetteAmount', 'vignetteRoundness'];
// The Adjustments that run from 0 to 100 and are shown as unsigned whole numbers.
const unsignedKeys = ['noiseReductionLuminance', 'noiseReductionColor', 'vignetteMidpoint', 'vignetteFeather', 'grainAmount', 'grainSize', 'grainRoughness'];

test('Develop settings start with every Adjustment at its default', () => {
  assert.deepEqual(defaultDevelopSettings(), {
    temp: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 0, saturation: 0,
    noiseReductionLuminance: 0, noiseReductionColor: 0,
    vignetteAmount: 0, vignetteMidpoint: 50, vignetteRoundness: 0, vignetteFeather: 50,
    grainAmount: 0, grainSize: 25, grainRoughness: 50,
  });
  assert.notEqual(defaultDevelopSettings(), defaultDevelopSettings());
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
