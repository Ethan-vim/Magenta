const test = require('node:test');
const assert = require('node:assert/strict');
// fit.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { fit } = require('../../src/renderer/fit.js');

test('a Document smaller than the Canvas stays at 100% and is centred', () => {
  assert.deepEqual(fit(200, 100, 800, 600), { x: 300, y: 250, w: 200, h: 100 });
});

test('a wide Document is limited by the Canvas width', () => {
  assert.deepEqual(fit(2000, 500, 800, 600), { x: 0, y: 200, w: 800, h: 200 });
});

test('a tall Document is limited by the Canvas height', () => {
  assert.deepEqual(fit(500, 2000, 800, 600), { x: 325, y: 0, w: 150, h: 600 });
});

test('a Document exactly the Canvas size fills it', () => {
  assert.deepEqual(fit(800, 600, 800, 600), { x: 0, y: 0, w: 800, h: 600 });
});
