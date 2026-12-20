const test = require('node:test');
const assert = require('node:assert/strict');
const { barHeights, cameraInfoText, clipping, latestOnly, rgbText } = require('../../src/renderer/histogram.js');

// A channel of 256 bins, all 0 except `counts`, given as { bin: count }.
const channel = (counts) => Float64Array.from({ length: 256 }, (_, bin) => counts[bin] ?? 0);

test('bar heights scale to the tallest bar of any channel, ignoring the first and last bins', () => {
  const [red, green] = barHeights([channel({ 0: 1000, 10: 20, 255: 500 }), channel({ 100: 40 })]);
  assert.equal(red[10], 0.5);
  assert.equal(green[100], 1);
  assert.equal(red[0], 1); // runs off the top
  assert.equal(red[255], 1);
  assert.equal(red[50], 0);
});

test('a combed channel, where a strong Adjustment left every other level empty, draws without gaps', () => {
  const combed = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [40 + 2 * i, 100]));
  const [heights] = barHeights([channel(combed)]);
  for (let bin = 40; bin <= 120; bin++) assert.ok(heights[bin] > 0.75, `bin ${bin} is ${heights[bin]}`);
  // Gaps wider than 4 levels still show.
  const [wide] = barHeights([channel({ 100: 1, 106: 1 })]);
  assert.equal(wide[103], 0);
});

test('a single level shows as a narrow peak, and the first and last bins do not spread', () => {
  const [heights] = barHeights([channel({ 0: 50, 128: 10, 255: 50 })]);
  assert.equal(heights[128], 1);
  assert.ok(heights[127] > 0 && heights[127] === heights[129]);
  assert.equal(heights[125], 0);
  assert.equal(heights[1], 0);
  assert.equal(heights[254], 0);
});

test('with nothing between the ends, the ends still show at full height', () => {
  const [grey] = barHeights([channel({ 0: 3, 255: 5 })]);
  assert.equal(grey[0], 1);
  assert.equal(grey[255], 1);
  assert.equal(grey.slice(1, 255).every((height) => height === 0), true);
  assert.equal(barHeights([channel({})])[0].every((height) => height === 0), true);
});

// Counts as pipeline.histogram() gives them, from { channel: { bin: count } }.
const counts = (channels) =>
  Object.fromEntries(['red', 'green', 'blue', 'luminance'].map((name) => [name, channel(channels[name] ?? {})]));

const RGB = ['red', 'green', 'blue'];

test('Clipping lists the channels given with more than 0.01% of their pixels at the black or white end', () => {
  // 10 000 pixels each: 1 pixel is exactly 0.01%, 2 are more.
  const grey = { 0: 2, 128: 9996, 255: 2 };
  assert.deepEqual(clipping(counts({ red: grey, green: grey, blue: grey }), RGB), {
    shadows: RGB,
    highlights: RGB,
  });
  const mixed = counts({ red: { 128: 9998, 255: 2 }, green: { 0: 1, 128: 9999 }, blue: { 0: 5000, 128: 5000 } });
  assert.deepEqual(clipping(mixed, RGB), { shadows: ['blue'], highlights: ['red'] });
});

test('Clipping of 0.01% or less, or none at all, does not count', () => {
  const none = { shadows: [], highlights: [] };
  assert.deepEqual(clipping(counts({ red: { 0: 1, 128: 9998, 255: 1 } }), RGB), none);
  assert.deepEqual(clipping(counts({ red: { 1: 5, 254: 5 }, green: { 128: 1 } }), RGB), none);
  assert.deepEqual(clipping(counts({}), RGB), none); // nothing counted at all
});

test('Clipping looks only at the channels given, so it follows the Histogram tab', () => {
  const clipped = counts({ red: { 128: 90, 255: 10 }, blue: { 0: 10, 128: 90 }, luminance: { 0: 10, 128: 90 } });
  assert.deepEqual(clipping(clipped, ['red']), { shadows: [], highlights: ['red'] });
  assert.deepEqual(clipping(clipped, ['green']), { shadows: [], highlights: [] });
  assert.deepEqual(clipping(clipped, ['luminance']), { shadows: ['luminance'], highlights: [] });
});

// A run() whose calls are recorded and finish when the test says.
function controlledRun() {
  const calls = [];
  const run = (job) => new Promise((resolve, reject) => calls.push({ job, resolve, reject }));
  return { calls, run };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('only one job runs at a time, and when it finishes only the newest waiting one runs next', async () => {
  const { calls, run } = controlledRun();
  const request = latestOnly(run);

  request('a');
  request('b');
  request('c');
  await settle();
  assert.deepEqual(calls.map((call) => call.job), ['a']);

  calls[0].resolve();
  await settle();
  assert.deepEqual(calls.map((call) => call.job), ['a', 'c']);

  calls[1].resolve();
  await settle();
  assert.equal(calls.length, 2);

  request('d'); // once idle, a new job starts at once
  await settle();
  assert.deepEqual(calls.map((call) => call.job), ['a', 'c', 'd']);
});

test('a failed job does not stop the next one', async () => {
  const { calls, run } = controlledRun();
  const request = latestOnly(run);
  const errors = [];
  const consoleError = console.error;
  console.error = (error) => errors.push(error);
  try {
    request('a');
    request('b');
    await settle();
    calls[0].reject(new Error('lost'));
    await settle();
    assert.deepEqual(calls.map((call) => call.job), ['a', 'b']);
    assert.equal(errors[0].message, 'lost');
  } finally {
    console.error = consoleError;
  }
});

test('the camera info line shows ISO, focal length, aperture and shutter speed, leaving out what is missing', () => {
  assert.equal(cameraInfoText({ iso: 100, focalLength: 35, aperture: 2.8, exposureTime: 1 / 250 }), 'ISO 100   35 mm   ƒ/2.8   1/250 sec');
  assert.equal(cameraInfoText({ aperture: 4, iso: 400 }), 'ISO 400   ƒ/4');
  assert.equal(cameraInfoText({}), '');
});

test('shutter speeds under a second are 1/N sec, and longer ones seconds with at most one decimal', () => {
  const shutter = (exposureTime) => cameraInfoText({ exposureTime });
  assert.equal(shutter(1 / 250), '1/250 sec');
  assert.equal(shutter(1 / 2), '1/2 sec');
  assert.equal(shutter(10 / 25000), '1/2500 sec');
  assert.equal(shutter(0.0031), '1/323 sec'); // N rounded to a whole number
  assert.equal(shutter(1), '1 sec');
  assert.equal(shutter(2), '2 sec');
  assert.equal(shutter(1.3), '1.3 sec');
  assert.equal(shutter(1.25), '1.3 sec');
  assert.equal(shutter(30), '30 sec');
});

test('aperture shows one decimal without a trailing .0, and focal length whole millimetres', () => {
  assert.equal(cameraInfoText({ aperture: 2.8 }), 'ƒ/2.8');
  assert.equal(cameraInfoText({ aperture: 8 }), 'ƒ/8');
  assert.equal(cameraInfoText({ aperture: 1.4142 }), 'ƒ/1.4');
  assert.equal(cameraInfoText({ aperture: 5.95 }), 'ƒ/6');
  assert.equal(cameraInfoText({ focalLength: 35 }), '35 mm');
  assert.equal(cameraInfoText({ focalLength: 23.6 }), '24 mm');
});

test('the RGB readout gives each channel as a percentage with one decimal', () => {
  assert.equal(rgbText([115, 102, 95, 255]), 'R \u200745.1 %  G \u200740.0 %  B \u200737.3 %');
  assert.equal(rgbText([255, 0, 13, 255]), 'R 100.0 %  G \u2007\u20070.0 %  B \u2007\u20075.1 %');
});

test('the RGB readout keeps the same number of characters for any values, padding with figure spaces', () => {
  const lengths = [[0, 0, 0], [5, 50, 255], [255, 255, 255]].map((levels) => rgbText([...levels, 255]).length);
  assert.deepEqual(new Set(lengths).size, 1);
});
