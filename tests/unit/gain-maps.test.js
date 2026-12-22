const test = require('node:test');
const assert = require('node:assert/strict');
const { readGainMaps } = require('../../src/renderer/gain-maps.js');
const { buildOpcodes } = require('../tiff-file.js');

const size = { width: 80, height: 50 };
const read = (list) => readGainMaps({ ...size, opcodeList2: list && Uint8Array.from(list) });
const map = { area: [1, 0, 50, 80], plane: 1, planes: 2, pitch: [2, 4], points: [3, 2], spacing: [0.5, 1], mapPlanes: 2, gains: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] };

test('reads the GainMaps of both lists in turn, with their places in pixels', () => {
  const other = { id: 1, bytes: Buffer.alloc(68) };
  const small = { area: [0, 0, 9, 9], points: [1, 1], spacing: [0, 0], gains: [1.5] };
  const maps = readGainMaps({ ...size, opcodeList2: Uint8Array.from(buildOpcodes([other, map, other])), opcodeList3: Uint8Array.from(buildOpcodes([small])) });
  assert.deepEqual(maps, [
    {
      list: 2, topLeft: [1, 0], bottomRight: [50, 80], planes: [1, 3], pitch: [2, 4], points: [3, 2],
      start: [0.02, 0.00625], step: [0.04, 0.0125], mapPlanes: 2, gains: Float32Array.from(map.gains),
    },
    {
      list: 3, topLeft: [0, 0], bottomRight: [9, 9], planes: [0, 1], pitch: [1, 1], points: [1, 1],
      start: [0, 0], step: [0, 0], mapPlanes: 1, gains: Float32Array.of(1.5),
    },
  ]);
});

test('has no maps without a list, or from one that is cut short anywhere', () => {
  assert.deepEqual(read(undefined), []);
  const list = buildOpcodes([map]);
  for (let length = 0; length < list.length; length++) assert.deepEqual(read(list.slice(0, length)), [], `${length} bytes`);
  assert.equal(read(list).length, 1);
});

test('skips a map with numbers that make no sense, and keeps the next one', () => {
  const damaged = {
    'no points': { points: [0, 2] },
    'more points than bytes': { points: [0xffffffff, 0xffffffff] },
    'no planes': { mapPlanes: 0 },
    'more planes than bytes': { mapPlanes: 0xffffffff },
    'no pitch': { pitch: [0, 1] },
    'no spacing': { spacing: [0, 1] },
    'a spacing that is no number': { spacing: [NaN, 1] },
    'an endless origin': { origin: [0, Infinity] },
    'a gain that is no number': { gains: map.gains.with(5, NaN) },
    'an endless gain': { gains: map.gains.with(5, Infinity) },
    'a gain below 0': { gains: map.gains.with(5, -1) },
  };
  for (const [what, change] of Object.entries(damaged)) {
    assert.deepEqual(read(buildOpcodes([{ ...map, ...change }, map])), read(buildOpcodes([map])), what);
  }
});

test('stops at 16 maps, which each pixel would have to go through', () => {
  assert.equal(read(buildOpcodes(new Array(1000).fill(map))).length, 16);
});
