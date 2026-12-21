const test = require('node:test');
const assert = require('node:assert/strict');
// fit.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { fitLevel, photoPixelAt, place, whole, zoomAt, zoomLevel } = require('../../src/renderer/fit.js');

// Where a Document is drawn at Fit.
function fit(documentW, documentH, canvasW, canvasH, pixelRatio) {
  const [photo, canvas] = [{ width: documentW, height: documentH }, { width: canvasW, height: canvasH }];
  return whole(place(photo, canvas, fitLevel(photo, canvas, pixelRatio), 0, 0));
}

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

const canvas = { width: 800, height: 600 };
const photo = { width: 2000, height: 1000 };

test('a zoomed Document is as big as its zoom level says, and never leaves a gap beside it', () => {
  assert.deepEqual(place(photo, canvas, 1, -300, -100), { x: -300, y: -100, w: 2000, h: 1000 });
  assert.deepEqual(place(photo, canvas, 1, 50, 50), { x: 0, y: 0, w: 2000, h: 1000 });
  assert.deepEqual(place(photo, canvas, 1, -5000, -5000), { x: -1200, y: -400, w: 2000, h: 1000 });
});

test('a side smaller than the Canvas stays centred', () => {
  assert.deepEqual(place(photo, canvas, 0.5, -90, -90), { x: -90, y: 50, w: 1000, h: 500 });
  assert.deepEqual(place({ width: 100, height: 3000 }, canvas, 1, 0, -90), { x: 350, y: -90, w: 100, h: 3000 });
});

test('zooming keeps the point under the cursor where it is', () => {
  const rect = { x: -300, y: -100, w: 2000, h: 1000 };
  // (100, 200) is over photo pixel (400, 300), which 400% puts at (1600, 1200) of the photo.
  assert.deepEqual(zoomAt(photo, canvas, rect, 4, 100, 200), { x: -1500, y: -1000, w: 8000, h: 4000 });
  assert.deepEqual(zoomAt(photo, canvas, rect, 1, 100, 200), rect);
});

test('many small zooms in and back out end where they started', () => {
  const start = { x: -300, y: -100, w: 2000, h: 1000 };
  let rect = start;
  for (let i = 1; i <= 100; i++) rect = zoomAt(photo, canvas, rect, 1.01 ** i, 123, 456);
  for (let i = 99; i >= 0; i--) rect = zoomAt(photo, canvas, rect, 1.01 ** i, 123, 456);
  for (const key of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(rect[key] - start[key]) < 0.001, `${key}: ${rect[key]}`);
});

test('zooming freely stops at Fit and at 400%', () => {
  assert.equal(zoomLevel(1, 2, 0.4), 2);
  assert.equal(zoomLevel(3, 2, 0.4), 4);
  assert.equal(zoomLevel(1, 0.5, 0.4), 0.5);
  assert.equal(zoomLevel(1, 0.1, 0.4), 0.4);
});

test('a small photo on a Retina screen, whose 100% is smaller than its Fit, stops at 100% from there and at Fit from above', () => {
  assert.equal(zoomLevel(1, 0.5, 2), 1);
  assert.equal(zoomLevel(1, 1.5, 2), 1.5);
  assert.equal(zoomLevel(1.5, 0.1, 2), 1);
  assert.equal(zoomLevel(3, 0.1, 2), 2);
  // With the window itself zoomed in, Fit can even be past 400%. Zooming in never makes the photo smaller.
  assert.equal(zoomLevel(5, 1.5, 5), 5);
});
