const test = require('node:test');
const assert = require('node:assert/strict');
// tone-curve.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { spline, curveTable, curvesTable, isStraight } = require('../../src/renderer/tone-curve.js');

const sCurve = [[0, 0], [32, 22], [64, 56], [128, 128], [192, 196], [255, 255]];

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`);

test('two control points make a straight line between them', () => {
  const curve = spline([[0, 20], [200, 220]]);
  for (const x of [0, 50, 100, 150, 200]) close(curve(x), x + 20, `at ${x}`);
});

// Hand-computed: the natural cubic spline (second derivative 0 at both ends), which is what the DNG SDK's solver makes.
test('three control points give the hand-computed natural cubic spline', () => {
  // In units of 64 the points are (0, 0), (1, 2), (2, 2), and the slopes 2.5, 1 and −0.5. Halfway along each piece,
  // the Hermite weights are 1/2, 1/8, 1/2, −1/8: 2.5/8 + 2/2 − 1/8 = 1.1875, and 2/2 + 1/8 + 2/2 + 0.5/8 = 2.1875.
  const curve = spline([[0, 0], [64, 128], [128, 128]]);
  close(curve(32), 1.1875 * 64, 'at 32');
  close(curve(64), 128, 'at 64');
  close(curve(96), 2.1875 * 64, 'at 96');
});

test('five control points give the hand-computed natural cubic spline', () => {
  // Symmetric about 120: slopes −3/7, 6/7, 0, −6/7, 3/7 in units of 100 / 60.
  const curve = spline([[0, 0], [60, 0], [120, 100], [180, 0], [240, 0]]);
  close(curve(30), (-9 / 56) * 100, 'at 30'); // it overshoots below 0 between the first two
  close(curve(90), (0.5 + 6 / 56) * 100, 'at 90');
  close(curve(150), (0.5 + 6 / 56) * 100, 'at 150');
  close(curve(120), 100, 'at 120');
});

test('the spline is flat outside its end points', () => {
  const curve = spline([[30, 40], [128, 100], [220, 200]]);
  close(curve(0), 40, 'at 0');
  close(curve(29), 40, 'at 29');
  close(curve(230), 200, 'at 230');
  close(curve(255), 200, 'at 255');
});

test('the lookup table holds the curve over 4096 entries from 0 to 1, clamped to 0…1', () => {
  const straight = curveTable([[0, 0], [255, 255]]);
  assert.equal(straight.length, 4096);
  for (const i of [0, 1, 2048, 4095]) assert.ok(Math.abs(straight[i] - i / 4095) < 1e-6, `entry ${i}`); // as float32

  const curve = spline(sCurve);
  const table = curveTable(sCurve);
  for (const i of [0, 500, 2000, 4095]) assert.ok(Math.abs(table[i] - curve((i / 4095) * 255) / 255) < 1e-6, `entry ${i}`);

  // A spline that overshoots past black and white.
  const overshoot = curveTable([[0, 0], [20, 250], [40, 0], [215, 255], [235, 0], [255, 255]]);
  assert.ok(overshoot.every((value) => value >= 0 && value <= 1));
  assert.ok(overshoot.some((value) => value === 1) && overshoot.some((value) => value === 0));
});

test('only a curve along the diagonal from black to white counts as straight', () => {
  assert.ok(isStraight([[0, 0], [255, 255]]));
  assert.ok(isStraight([[0, 0], [100, 100], [255, 255]]));
  assert.ok(!isStraight([[0, 20], [255, 235]])); // a straight line, but not the diagonal
  assert.ok(!isStraight([[10, 10], [255, 255]])); // flat below 10
  assert.ok(!isStraight(sCurve));
});

test('the lookup texture holds the Red, Green and Blue Curves in red, green and blue, and the Point Curve in alpha', () => {
  const straight = [[0, 0], [255, 255]];
  const raised = [[0, 0], [128, 178], [255, 255]];
  const table = curvesTable({ pointCurve: sCurve, redCurve: raised, greenCurve: straight, blueCurve: sCurve });
  assert.equal(table.length, 4096 * 4);
  const [point, red, green] = [curveTable(sCurve), curveTable(raised), curveTable(straight)];
  for (const i of [0, 1000, 2048, 4095]) {
    assert.deepEqual(Array.from(table.slice(i * 4, i * 4 + 4)), [red[i], green[i], point[i], point[i]], `entry ${i}`);
  }
});
