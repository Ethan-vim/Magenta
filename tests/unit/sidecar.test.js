const test = require('node:test');
const assert = require('node:assert/strict');
// sidecar.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { readSidecar, sidecarText } = require('../../src/renderer/sidecar.js');
const { defaultDevelopSettings } = require('../../src/renderer/adjustments.js');

const defaults = defaultDevelopSettings();
const read = (developSettings) => readSidecar(JSON.stringify({ version: 1, developSettings }));

test('the text of a Sidecar reads back as the same Develop settings, curves included', () => {
  const settings = { ...defaults, exposure: -125, vignetteMidpoint: 0, redCurve: [[0, 10], [128, 178], [250, 255]] };

  assert.deepEqual(readSidecar(sidecarText(settings)), { developSettings: settings });
});

test('no Sidecar gives the defaults', () => {
  assert.deepEqual(readSidecar(null), { developSettings: defaults });
});

test('a missing value is at its default, and an unknown key is ignored', () => {
  assert.deepEqual(read({ contrast: 20, sparkle: 5 }), { developSettings: { ...defaults, contrast: 20 } });
});

test('a value out of range is clamped, and one with decimals is rounded', () => {
  assert.deepEqual(read({ exposure: 9000, contrast: -101, sharpeningRadius: 0, tint: 12.6 }), {
    developSettings: { ...defaults, exposure: 500, contrast: -100, sharpeningRadius: 5, tint: 13 },
  });
});

test('a value of the wrong kind is at its default', () => {
  const wrong = { exposure: '100', contrast: null, tint: [5], temp: {}, whites: true, pointCurve: 7, redCurve: { 0: [0, 0] } };
  assert.deepEqual(read(wrong), { developSettings: defaults });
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
    assert.deepEqual(read({ pointCurve: curve }), { developSettings: { ...defaults, pointCurve: expected } });
  });
}

for (const text of [
  '', '{"version": 1, "developSettings": {"expo', 'null', '7', '[]', '{}',
  '{"version": "1", "developSettings": {}}', '{"version": 0, "developSettings": {}}',
  '{"version": 1}', '{"version": 1, "developSettings": null}', '{"version": 1, "developSettings": []}',
]) {
  test(`${text || 'an empty file'} is damaged, and gives the defaults`, () => {
    assert.deepEqual(readSidecar(text), { developSettings: defaults, problem: 'damaged' });
  });
}

test('a Sidecar from a newer version gives the defaults, whatever it holds', () => {
  assert.deepEqual(readSidecar('{"version": 2, "somethingElse": true}'), { developSettings: defaults, problem: 'newer' });
});
