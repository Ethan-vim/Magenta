const test = require('node:test');
const assert = require('node:assert/strict');
// crop.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { SHAPES, flip, hasShape, inPhoto, isWhole, move, ratioOf, resize, shapeOf, straighten, surrounding, toPhoto, turn, turned, wholePhoto, withRatio } = require('../../src/renderer/crop.js');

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
  assert.deepEqual(resize(wholePhoto(tiny), 'e', -1, 0, null, tiny), wholePhoto(tiny));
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
  assert.deepEqual(withRatio(wholePhoto(photo), 1, photo), { ...wholePhoto(photo), x: 500, width: 2000 });
  assert.deepEqual(withRatio({ ...wholePhoto(photo), x: 500, y: 0, width: 2000, height: 2000 }, 1.5, photo), wholePhoto(photo));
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

// Every pixel of the frame has its centre in the photo, worked out from the photo's side: each corner is turned back.
function assertInside(crop, photo, where) {
  const { width, height } = turned(photo, crop);
  const angle = (-crop.angle / 1800) * Math.PI;
  assert.ok([crop.x, crop.y, crop.width, crop.height].every(Number.isInteger) && crop.width > 0 && crop.height > 0, where);
  for (const x of [crop.x + 0.5, crop.x + crop.width - 0.5]) {
    for (const y of [crop.y + 0.5, crop.y + crop.height - 0.5]) {
      const [dx, dy] = [x - width / 2, y - height / 2];
      const across = width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle);
      const down = height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle);
      assert.ok(across > -0.001 && across < width + 0.001 && down > -0.001 && down < height + 0.001, `${where}: ${across}, ${down}`);
    }
  }
}

test('straightening the whole photo keeps its middle and shape, as large as fits', () => {
  const square = { width: 1000, height: 1000 };
  // The largest upright square in one turned by 45° is 1/√2 of its side: 707.1.
  const { width, height, x, y } = straighten(wholePhoto(square), 450, null, square);
  assert.ok(width === height && width >= 706 && width <= 707, `${width} × ${height}`);
  assert.ok(Math.abs(x - (1000 - width) / 2) <= 0.5 && Math.abs(y - (1000 - height) / 2) <= 0.5);
  assert.deepEqual(straighten(wholePhoto(square), 0, null, square), wholePhoto(square));
});

test('a frame keeps the same spot of the photo in its middle while straightened, and its size where that fits', () => {
  // The middle, 1000 px left of the photo's, moves up as the photo turns clockwise: by 1000 × sin 30° = 500.
  const left = { ...wholePhoto(photo), x: 400, y: 950, width: 200, height: 100 };
  const straightened = straighten(left, 300, null, photo);
  assert.deepEqual(straightened, { ...left, angle: 300, x: Math.round(1500 - 866.03 - 100), y: 450 });
});

test('at any angle and shape, no way of changing the frame lets it out of the photo', () => {
  for (const photo of [{ width: 3000, height: 2000 }, { width: 701, height: 1999 }, { width: 5000, height: 300 }, { width: 40, height: 31 }]) {
    for (const angle of [-450, -449, -123, -1, 1, 37, 300, 450]) {
      for (const shape of SHAPES) {
        for (const start of [wholePhoto(photo), turn({ ...wholePhoto(photo), width: Math.ceil(photo.width / 3), height: Math.ceil(photo.height / 2) }, photo)]) {
          const ratio = ratioOf(shape, start, photo);
          const framed = straighten(withRatio(start, ratio, photo), angle, ratio, photo);
          const check = (crop, what) => {
            const where = `${photo.width} × ${photo.height}, ${angle}, ${shape}, ${what}: ${JSON.stringify(crop)}`;
            assertInside(crop, photo, where);
            assert.ok(hasShape(crop, shape, photo), where);
          };
          check(framed, 'straightened');
          for (const by of [-9000, -90, -7.3, 11.8, 240, 9000]) {
            const moved = move(framed, by, by / 3, photo);
            check(moved, `moved by ${by}`);
            assert.deepEqual([moved.width, moved.height], [framed.width, framed.height]);
            for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) check(resize(moved, handle, by, -by / 2, ratio, photo), `moved, and ${handle} by ${by}`);
            check(straighten(moved, -angle, ratio, photo), `moved by ${by}, and straightened the other way`);
          }
          for (const other of SHAPES) {
            const changed = withRatio(framed, ratioOf(other, framed, photo), photo);
            assertInside(changed, photo, `${shape} to ${other}`);
            assert.ok(hasShape(changed, other, photo), `${shape} to ${other}`);
          }
        }
      }
    }
  }
});

test('in a straightened photo an edge or corner follows the mouse as far as the photo, with the opposite one in place', () => {
  const framed = straighten({ ...wholePhoto(photo), ...crop }, 100, null, photo);
  assert.deepEqual(resize(framed, 'se', 40, 30, null, photo), { ...framed, width: framed.width + 40, height: framed.height + 30 });
  const far = resize(framed, 'se', 9000, 9000, null, photo);
  assert.deepEqual([far.x, far.y], [framed.x, framed.y]);
  assert.ok(far.width > 1000 && far.height > 800, JSON.stringify(far));
  const wide = resize(framed, 'w', -9000, 0, null, photo);
  assert.deepEqual([wide.x + wide.width, wide.y, wide.height], [framed.x + framed.width, framed.y, framed.height]);
  assert.ok(wide.width > framed.width);
});

test('the frame turns and flips with the photo', () => {
  const framed = { ...wholePhoto(photo), ...crop, angle: 25 }; // 1000 from the left and 1400 from the right, 500 from the top and 1100 from the bottom
  assert.deepEqual(turn(framed, photo), { x: 1100, y: 1000, width: 400, height: 600, angle: 25, turns: 1, flipped: false });
  assert.deepEqual(flip(framed, photo), { x: 1400, y: 500, width: 600, height: 400, angle: -25, turns: 0, flipped: true });
  // Four turns, or two flips, change nothing, whatever came before. A turn, a flip, a turn and a flip don't either.
  for (const start of [framed, turn(framed, photo), flip(turn(framed, photo), photo), wholePhoto(photo)]) {
    const [turnIt, flipIt] = [(crop) => turn(crop, photo), (crop) => flip(crop, photo)];
    assert.deepEqual([turnIt, turnIt, turnIt, turnIt].reduce((crop, way) => way(crop), start), start);
    assert.deepEqual(flipIt(flipIt(start)), start);
    assert.deepEqual([turnIt, flipIt, turnIt, flipIt].reduce((crop, way) => way(crop), start), start);
  }
});

test('a pixel of a turned or flipped photo is found at its place in the photo itself, exactly', () => {
  // From (3, 5) of the photo's middle, in 65536ths.
  const from = (crop) => {
    const [acrossX, acrossY, downX, downY] = toPhoto(crop);
    return [(acrossX * 3 + acrossY * 5) / 65536, (downX * 3 + downY * 5) / 65536];
  };
  const whole = wholePhoto(photo);
  assert.deepEqual(from(whole), [3, 5]);
  assert.deepEqual(from(turn(whole, photo)), [5, -3]); // right of the middle was above it before a turn clockwise
  assert.deepEqual(from(flip(whole, photo)), [-3, 5]);
  assert.deepEqual(from(flip(turn(whole, photo), photo)), [5, 3]);
  const [x, y] = from({ ...whole, angle: 300 });
  assert.ok(Math.abs(x - (3 * 0.866025 + 5 * 0.5)) < 0.001 && Math.abs(y - (5 * 0.866025 - 3 * 0.5)) < 0.001, `${x}, ${y}`);
});

test("a place in a turned, flipped or straightened photo is found among the photo's own pixels", () => {
  const whole = wholePhoto(photo);
  assert.deepEqual(inPhoto(whole, photo, 7, 9), [7, 9]);
  assert.deepEqual(inPhoto(turn(whole, photo), photo, 7, 9), [9, 1992]); // its top left was its bottom left
  assert.deepEqual(inPhoto(flip(whole, photo), photo, 7, 9), [2992, 9]);
  assert.deepEqual(inPhoto({ ...whole, angle: 300 }, photo, 1500, 1000), [1500, 1000]); // the middle stays
  // 400 to the right of it is 400 × cos 30° to the right in the photo itself, and 400 × sin 30° up.
  assert.deepEqual(inPhoto({ ...whole, angle: 300 }, photo, 1900, 1000), [1847, 800]);
});

test('Crop mode shows all of a straightened photo, in whole pixels around the same middle', () => {
  assert.deepEqual(surrounding(wholePhoto(photo), photo), { x: 0, y: 0, width: 3000, height: 2000 });
  assert.deepEqual(surrounding(turn(wholePhoto(photo), photo), photo), { x: 0, y: 0, width: 2000, height: 3000 });
  // 3000 × cos 30° + 2000 × sin 30° = 3598.08, and 3000 × sin 30° + 2000 × cos 30° = 3232.05
  assert.deepEqual(surrounding({ ...wholePhoto(photo), angle: 300 }, photo), { x: -300, y: -617, width: 3600, height: 3234 });
});

test('a turned, flipped or straightened photo is not whole, and a turned one is still Free', () => {
  const whole = wholePhoto(photo);
  for (const changed of [turn(whole, photo), flip(whole, photo), { ...whole, angle: 1 }]) assert.equal(isWhole(changed, photo), false);
  assert.equal(shapeOf(turn(whole, photo), photo), 'Free');
  assert.equal(ratioOf('16:9', { ...turn(whole, photo), width: 500, height: 500 }, photo), 9 / 16);
});
