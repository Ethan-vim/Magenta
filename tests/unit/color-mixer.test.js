const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeSrgb } = require('../../src/renderer/tiff.js');
const { COLOR_RANGES, MIXER_KEYS, MIXER_TABLE_SIZE, colorMixerTable, hueOf, mixerDrag, placeOf } = require('../../src/renderer/color-mixer.js');

const neutral = Object.fromEntries(MIXER_KEYS.map((key) => [key, 0]));
/** What the table has for the hue `degrees`: { turn, chroma, stops }, the turn in degrees. */
function entry(changes, degrees) {
  const table = colorMixerTable({ ...neutral, ...changes });
  assert.equal(table.length, MIXER_TABLE_SIZE * 4);
  const [turn, chroma, stops] = table.slice(degrees * 4, degrees * 4 + 3);
  return { turn: (turn * 180) / Math.PI, chroma, stops };
}
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-4, `${message ?? ''} ${actual} is not ${expected}`);
const key = ({ name }, property) => name.toLowerCase() + property;

test('there are 8 Color ranges with 3 Adjustments each', () => {
  assert.deepEqual(COLOR_RANGES.map(({ name }) => name), ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']);
  assert.equal(MIXER_KEYS.length, 24);
  assert.ok(MIXER_KEYS.includes('blueLuminance'));
});

test('a hue is in the Color range before it and part of the way to the next, across 0° too', () => {
  assert.deepEqual(placeOf(25), { index: 0, towardsNext: 0 });
  assert.deepEqual(placeOf(40), { index: 0, towardsNext: 0.5 });
  assert.deepEqual(placeOf(225), { index: 4, towardsNext: 0.5 }); // teal, between Aqua and Blue
  assert.deepEqual(placeOf(345), { index: 7, towardsNext: 0 });
  assert.deepEqual(placeOf(5), { index: 7, towardsNext: 0.5 }); // between Magenta and Red
  assert.deepEqual(placeOf(355), { index: 7, towardsNext: 0.25 });
});

test('at 0 every hue stays as it is', () => {
  const table = colorMixerTable(neutral);
  for (let i = 0; i < table.length; i += 4) assert.deepEqual([...table.slice(i, i + 4)], [0, 1, 0, 0]);
});

test('a Color range changes its own centre fully, its neighbours not at all, and what is between partly', () => {
  assert.equal(entry({ blueSaturation: -100 }, 255).chroma, 0);
  assert.equal(entry({ blueSaturation: 100 }, 255).chroma, 2);
  close(entry({ blueLuminance: 100 }, 255).stops, 1.5);
  close(entry({ blueLuminance: -50 }, 255).stops, -0.75);
  for (const neighbour of [195, 300, 25]) assert.deepEqual(entry({ blueHue: 50, blueSaturation: 50, blueLuminance: 50 }, neighbour), { turn: 0, chroma: 1, stops: 0 });
  close(entry({ blueSaturation: -100 }, 225).chroma, 0.5);
  close(entry({ magentaLuminance: 100 }, 5).stops, 0.75); // halfway to Red, past 0°
});

test('neighbours at the same value change everything between them by it', () => {
  const both = { aquaSaturation: 40, blueSaturation: 40, aquaLuminance: 40, blueLuminance: 40 };
  for (let hue = 195; hue <= 255; hue++) {
    close(entry(both, hue).chroma, 1.4, `at ${hue}`);
    close(entry(both, hue).stops, 0.6, `at ${hue}`);
  }
});

test('Hue at 100 takes a centre to the next one, and at -100 to the one before', () => {
  COLOR_RANGES.forEach((range, i) => {
    const next = COLOR_RANGES[(i + 1) % 8].hue;
    const before = COLOR_RANGES[(i + 7) % 8].hue;
    close((range.hue + entry({ [key(range, 'Hue')]: 100 }, range.hue).turn) % 360, next, range.name);
    close((range.hue + entry({ [key(range, 'Hue')]: -100 }, range.hue).turn + 360) % 360, before, range.name);
  });
});

test('one Hue slider never turns a hue past another', () => {
  for (const range of COLOR_RANGES) {
    for (const value of [-100, -40, 40, 100]) {
      const table = colorMixerTable({ ...neutral, [key(range, 'Hue')]: value });
      const turned = Array.from({ length: 361 }, (_, hue) => hue + (table[(hue % 360) * 4] * 180) / Math.PI);
      for (let hue = 1; hue <= 360; hue++) assert.ok(turned[hue] - turned[hue - 1] > -1e-4, `${range.name} ${value} at ${hue}`);
    }
  }
});

test('hueOf gives the OKLCH hue of a colour however bright, and none for a grey or almost grey', () => {
  const linear = (levels) => levels.map((level) => decodeSrgb(level / 255));
  // From Björn Ottosson's reference values.
  for (const [levels, hue] of [[[255, 0, 0], 29.23], [[255, 255, 0], 109.77], [[0, 255, 0], 142.5], [[0, 0, 255], 264.05], [[255, 0, 255], 328.36]]) {
    assert.ok(Math.abs(hueOf(linear(levels)) - hue) < 0.05, `${levels}: ${hueOf(linear(levels))}`);
    assert.ok(Math.abs(hueOf(linear(levels).map((value) => value * 5)) - hue) < 0.05, `${levels} past white`);
  }
  for (const grey of [[0, 0, 0], [128, 128, 128], [255, 255, 255], [128, 132, 138]]) assert.equal(hueOf(linear(grey)), null, String(grey));
});

test("a drag on a Color range's centre moves only that range, up to 100 either way, from where it was", () => {
  const drag = mixerDrag(255, 'Luminance', { ...neutral, blueLuminance: 20 });
  assert.deepEqual([drag.name, drag.key], ['Blue', 'blueLuminance']);
  assert.deepEqual(drag.changes(0), { blueLuminance: 20, purpleLuminance: 0 });
  assert.deepEqual(drag.changes(35), { blueLuminance: 55, purpleLuminance: 0 });
  assert.deepEqual(drag.changes(-500), { blueLuminance: -100, purpleLuminance: 0 });
  assert.deepEqual(drag.changes(500), { blueLuminance: 100, purpleLuminance: 0 });
});

test('a drag between two Color ranges moves both, by how much the colour belongs to each, so that it changes by the distance', () => {
  assert.deepEqual(mixerDrag(5, 'Hue', neutral).changes(30), { magentaHue: 30, redHue: 30 }); // halfway, past 0°
  for (const property of ['Saturation', 'Luminance']) {
    for (let hue = 195; hue < 255; hue += 5) {
      const { name, changes } = mixerDrag(hue, property, neutral);
      if (hue !== 225) assert.equal(name, hue < 225 ? 'Aqua' : 'Blue', `at ${hue}`);
      const { chroma, stops } = entry(changes(40), hue);
      const changed = property === 'Saturation' ? chroma - 1 : stops / 1.5;
      assert.ok(Math.abs(changed - 0.4) < 0.01, `${property} at ${hue}: ${changed}`);
    }
  }
});
