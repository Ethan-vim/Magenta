const test = require('node:test');
const assert = require('node:assert/strict');
const { ADJUSTMENTS, defaultDevelopSettings, clamp, format, parse } = require('../../src/renderer/adjustments.js');

const exposure = ADJUSTMENTS.find(({ key }) => key === 'exposure');

test('Develop settings start with every Adjustment at its default', () => {
  assert.deepEqual(defaultDevelopSettings(), { exposure: 0 });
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

test('parse accepts decimals only for Adjustments shown with them', () => {
  const whole = { ...exposure, decimals: 0 };
  assert.equal(parse(whole, '+12'), 12);
  assert.equal(parse(whole, '1.5'), null);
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
