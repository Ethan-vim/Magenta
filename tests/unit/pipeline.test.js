const test = require('node:test');
const assert = require('node:assert/strict');
// pipeline.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { surroundingsLevel } = require('../../src/renderer/pipeline.js');

test("at Highlights and Shadows' scale, the surroundings work on the smallest mip level with a short side of 256 px or more", () => {
  assert.equal(surroundingsLevel(4000, 3000, 1 / 40), 3); // 375 px; the next level would be 187
  assert.equal(surroundingsLevel(1024, 2048, 1 / 40), 2); // exactly 256
  assert.equal(surroundingsLevel(1100, 1040, 1 / 40), 2); // 260
  assert.equal(surroundingsLevel(511, 700, 1 / 40), 0); // a level down would be 255
});

test('a photo already smaller than that is used as it is', () => {
  assert.equal(surroundingsLevel(200, 150, 1 / 40), 0);
  assert.equal(surroundingsLevel(1, 1, 1 / 40), 0);
});

test('a smaller scale works on a bigger mip level, and a larger scale on a smaller one', () => {
  assert.equal(surroundingsLevel(4000, 3000, 1 / 400), 0); // needs 2560 px
  assert.equal(surroundingsLevel(8000, 6000, 1 / 400), 1); // 3000 px
  assert.equal(surroundingsLevel(4000, 3000, 1 / 10), 5); // needs 64 px: 93; the next level would be 46
});
