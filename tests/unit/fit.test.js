const test = require('node:test');
const assert = require('node:assert/strict');
// fit.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { fit, photoPixelAt } = require('../../src/renderer/fit.js');

// A Canvas of 800×600 CSS px, in device px at each pixel ratio.
const at1 = [800, 600, 1];
const at1_5 = [1200, 900, 1.5];
const at2 = [1600, 1200, 2];

test('a Document smaller than the Canvas stays at 100% and is centred', () => {
  assert.deepEqual(fit(201, 101, ...at1), { x: 300, y: 250, w: 201, h: 101 });
  assert.deepEqual(fit(201, 101, ...at1_5), { x: 449, y: 374, w: 302, h: 152 });
  assert.deepEqual(fit(201, 101, ...at2), { x: 599, y: 499, w: 402, h: 202 });
});

test('a wide Document is limited by the Canvas width', () => {
  assert.deepEqual(fit(2000, 501, ...at1), { x: 0, y: 200, w: 800, h: 200 });
  assert.deepEqual(fit(2000, 501, ...at1_5), { x: 0, y: 300, w: 1200, h: 301 });
  assert.deepEqual(fit(2000, 501, ...at2), { x: 0, y: 400, w: 1600, h: 401 });
});

test('a tall Document is limited by the Canvas height', () => {
  assert.deepEqual(fit(501, 2000, ...at1), { x: 325, y: 0, w: 150, h: 600 });
  assert.deepEqual(fit(501, 2000, ...at1_5), { x: 487, y: 0, w: 225, h: 900 });
  assert.deepEqual(fit(501, 2000, ...at2), { x: 650, y: 0, w: 301, h: 1200 });
});

test('a Document exactly the Canvas size fills it', () => {
  assert.deepEqual(fit(800, 600, ...at1), { x: 0, y: 0, w: 800, h: 600 });
  assert.deepEqual(fit(800, 600, ...at1_5), { x: 0, y: 0, w: 1200, h: 900 });
  assert.deepEqual(fit(800, 600, ...at2), { x: 0, y: 0, w: 1600, h: 1200 });
});

test('the photo pixel under a point on the Canvas, at 100%', () => {
  const rect = fit(201, 101, ...at1); // { x: 300, y: 250, w: 201, h: 101 }
  assert.deepEqual(photoPixelAt(rect, 201, 101, 300, 250), { x: 0, y: 0 });
  assert.deepEqual(photoPixelAt(rect, 201, 101, 500.9, 350.9), { x: 200, y: 100 });
  assert.deepEqual(photoPixelAt(rect, 201, 101, 400.5, 300), { x: 100, y: 50 });
});

test('the photo pixel under a point on a Document shrunk to fit is at full resolution', () => {
  const rect = fit(2000, 501, ...at1); // { x: 0, y: 200, w: 800, h: 200 }
  assert.deepEqual(photoPixelAt(rect, 2000, 501, 400, 300), { x: 1000, y: 250 });
  assert.deepEqual(photoPixelAt(rect, 2000, 501, 799.9, 399.9), { x: 1999, y: 500 });
});

test('a point on the empty Canvas around the Document has no photo pixel', () => {
  const rect = fit(201, 101, ...at1);
  for (const [px, py] of [[299.9, 260], [501, 260], [350, 249.9], [350, 351]]) {
    assert.equal(photoPixelAt(rect, 201, 101, px, py), null, `${px}, ${py}`);
  }
});
