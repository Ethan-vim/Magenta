const test = require('node:test');
const assert = require('node:assert/strict');
// crop.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { SHAPES, isWhole, move, ratioOf, resize, shapeOf, wholePhoto, withRatio } = require('../../src/renderer/crop.js');

const photo = { width: 3000, height: 2000 };
const crop = { x: 1000, y: 500, width: 600, height: 400 };

test('without a shape, an edge moves only itself and a corner both its edges', () => {
  const drag = (handle, dx, dy) => resize(crop, handle, dx, dy, null, photo);
  assert.deepEqual(drag('e', 100, 50), { x: 1000, y: 500, width: 700, height: 400 });
  assert.deepEqual(drag('w', 100, 50), { x: 1100, y: 500, width: 500, height: 400 });
  assert.deepEqual(drag('n', 100, 50), { x: 1000, y: 550, width: 600, height: 350 });
  assert.deepEqual(drag('s', 100, 50), { x: 1000, y: 500, width: 600, height: 450 });
  assert.deepEqual(drag('nw', -100, -50), { x: 900, y: 450, width: 700, height: 450 });
  assert.deepEqual(drag('se', 100.4, -50.4), { x: 1000, y: 500, width: 700, height: 350 });
});

test('the frame stops at the edges of the photo, and before it is too small to grab', () => {
  assert.deepEqual(resize(crop, 'nw', -9999, -9999, null, photo), { x: 0, y: 0, width: 1600, height: 900 });
  assert.deepEqual(resize(crop, 'se', 9999, 9999, null, photo), { x: 1000, y: 500, width: 2000, height: 1500 });
  assert.deepEqual(resize(crop, 'nw', 9999, 9999, null, photo), { x: 1590, y: 890, width: 10, height: 10 });
  assert.deepEqual(resize(crop, 'e', -9999, 0, 1, photo), { x: 1000, y: 695, width: 10, height: 10 });
  const tiny = { width: 4, height: 6 };
  assert.deepEqual(resize(wholePhoto(tiny), 'e', -1, 0, null, tiny), { x: 0, y: 0, width: 4, height: 6 });
});

test('with a shape, a corner keeps the opposite corner in place', () => {
  assert.deepEqual(resize(crop, 'se', 300, 0, 1.5, photo), { x: 1000, y: 500, width: 900, height: 600 });
  assert.deepEqual(resize(crop, 'nw', 0, -200, 1.5, photo), { x: 700, y: 300, width: 900, height: 600 });
  assert.deepEqual(resize(crop, 'ne', 9999, -9999, 1.5, photo), { x: 1000, y: 0, width: 1350, height: 900 });
});

test('with a shape, an edge keeps the opposite edge in place and grows around its middle, or away from the photo\'s edge', () => {
  assert.deepEqual(resize(crop, 'e', 300, 0, 1.5, photo), { x: 1000, y: 400, width: 900, height: 600 });
  assert.deepEqual(resize(crop, 'n', 0, -200, 1.5, photo), { x: 850, y: 300, width: 900, height: 600 });
  assert.deepEqual(resize({ x: 1000, y: 0, width: 600, height: 400 }, 'e', 300, 0, 1.5, photo), { x: 1000, y: 0, width: 900, height: 600 });
});

test('dragging any handle by any amount holds the shape to the pixel, inside the photo', () => {
  for (const shape of SHAPES) {
    for (const start of [crop, { x: 1000, y: 500, width: 400, height: 600 }]) {
      const ratio = ratioOf(shape, start, photo);
      const framed = withRatio(start, ratio, photo);
      for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
        for (let by = -4000; by <= 4000; by += 137) {
          const { x, y, width, height } = resize(framed, handle, by, by / 3, ratio, photo);
          const where = `${shape} ${ratio} ${handle} ${by}: ${[x, y, width, height]}`;
          assert.ok([x, y, width, height].every(Number.isInteger) && width >= 10 && height >= 10, where);
          assert.ok(x >= 0 && y >= 0 && x + width <= photo.width && y + height <= photo.height, where);
          if (ratio) assert.ok(Math.abs(width - height * ratio) <= 0.501 + 0.5 * ratio, where);
        }
      }
    }
  }
});

test('the frame moves over the photo as far as its edges', () => {
  assert.deepEqual(move(crop, 10.4, -20.6, photo), { x: 1010, y: 479, width: 600, height: 400 });
  assert.deepEqual(move(crop, -9999, 9999, photo), { x: 0, y: 1600, width: 600, height: 400 });
});

test('a shape is portrait or landscape like the frame, and for a square frame like the photo', () => {
  const portrait = { x: 0, y: 0, width: 400, height: 600 };
  const square = { x: 0, y: 0, width: 400, height: 400 };
  assert.equal(ratioOf('Free', crop, photo), null);
  assert.equal(ratioOf('1:1', portrait, photo), 1);
  assert.equal(ratioOf('4:5', crop, photo), 1.25);
  assert.equal(ratioOf('4:5', portrait, photo), 0.8);
  assert.equal(ratioOf('16:9', square, photo), 16 / 9);
  assert.equal(ratioOf('16:9', square, { width: 2000, height: 3000 }), 9 / 16);
  assert.equal(ratioOf('Original', portrait, { width: 3000, height: 1000 }), 1 / 3);
});

test('a new shape keeps the frame\'s middle and long side, or fills the photo if the frame did', () => {
  assert.deepEqual(withRatio(crop, 1, photo), { x: 1000, y: 400, width: 600, height: 600 });
  assert.deepEqual(withRatio(crop, 1 / 1.5, photo), { x: 1100, y: 400, width: 400, height: 600 });
  assert.deepEqual(withRatio(wholePhoto(photo), 1, photo), { x: 500, y: 0, width: 2000, height: 2000 });
  assert.deepEqual(withRatio({ x: 500, y: 0, width: 2000, height: 2000 }, 1.5, photo), wholePhoto(photo));
  // Moved to stay inside the photo.
  assert.deepEqual(withRatio({ x: 0, y: 0, width: 600, height: 400 }, 1, photo), { x: 0, y: 0, width: 600, height: 600 });
  // Never without a pixel.
  assert.deepEqual(withRatio({ x: 0, y: 0, width: 100, height: 1 }, 1 / 100, { width: 100, height: 1 }), { x: 50, y: 0, width: 1, height: 1 });
});

test('the shape of a Crop is found again, and the whole photo is Free', () => {
  assert.equal(shapeOf(wholePhoto(photo), photo), 'Free');
  assert.equal(shapeOf({ x: 5, y: 5, width: 700, height: 700 }, photo), '1:1');
  assert.equal(shapeOf({ x: 5, y: 5, width: 563, height: 1000 }, photo), '16:9');
  assert.equal(shapeOf({ x: 5, y: 5, width: 701, height: 497 }, photo), 'Free');
  assert.equal(isWhole(wholePhoto(photo), photo), true);
  assert.equal(isWhole({ x: 0, y: 0, width: 3000, height: 1999 }, photo), false);
});
