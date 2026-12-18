const test = require('node:test');
const assert = require('node:assert/strict');
const { barHeights, latestOnly } = require('../../src/renderer/histogram.js');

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
