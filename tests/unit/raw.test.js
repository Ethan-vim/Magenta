const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { readRaw } = require('../../src/renderer/raw.js');
const { buildDng, CAMERA, X_TRANS, neutralIn, RATIONAL, SRATIONAL, DETAILS_TAGS, BYTE, ASCII, SHORT, LONG, UNDEFINED } = require('../tiff-file.js');

const size = { width: 64, height: 66 };
const linearAt = (x, y) => [1000 + x, 2000 + y, 3000 + x + y];
const greyAt = (x, y) => [1000 + x + y * 64];
const RGGB = [0, 1, 1, 2];

const multiply = (a, b) => a.map((_, i) => [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k] * b[k * 3 + (i % 3)], 0));
const SRGB_TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];

function assertClose(actual, expected, tolerance, what = '') {
  assert.equal(actual.length, expected.length, what);
  const wrong = expected.findIndex((value, i) => !(Math.abs(actual[i] - value) <= tolerance));
  assert.equal(wrong, -1, `${what} ${wrong}: ${actual[wrong]} is not ${expected[wrong]}`);
}

test('reads the visible area of a linear raw, three values and a spare one per pixel', async () => {
  const raw = await readRaw(buildDng({ ...size, margins: [4, 6, 2, 8] }, linearAt));
  assert.equal(raw.layout, 'linear');
  assert.deepEqual([raw.width, raw.height], [64, 66]);
  assert.equal(raw.values.length, 64 * 66 * 4);
  for (const [x, y] of [[0, 0], [63, 0], [0, 65], [63, 65], [20, 30]]) {
    const at = (y * 64 + x) * 4;
    assert.deepEqual([...raw.values.subarray(at, at + 3)], linearAt(x, y), `${x}, ${y}`);
  }
});

test('reads a floating-point raw packed with Deflate, as merged HDR ones are, scaled to whole numbers', async () => {
  // Each row holds the values' first bytes, then their second ones and so on, each as its difference from 3 before it.
  const rows = Array.from({ length: size.height }, (_, y) => {
    const floats = Buffer.alloc(size.width * 3 * 4);
    for (let i = 0; i < size.width * 3; i++) floats.writeFloatBE(linearAt(Math.floor(i / 3), y)[i % 3] / 10000, i * 4);
    const row = Buffer.from(floats.map((_, i) => floats[(i % (size.width * 3)) * 4 + Math.floor(i / (size.width * 3))]));
    for (let i = row.length - 1; i >= 3; i--) row[i] -= row[i - 3];
    return row;
  });
  const tags = { 258: [SHORT, [32, 32, 32]], 259: [SHORT, [8]], 317: [SHORT, [3]], 339: [SHORT, [3, 3, 3]] };
  const raw = await readRaw(buildDng({ ...size, white: 1, packed: zlib.deflateSync(Buffer.concat(rows)), tags }, linearAt));
  for (const [x, y] of [[0, 0], [63, 65], [20, 30]]) {
    const at = (y * 64 + x) * 4;
    assertClose([...raw.values.subarray(at, at + 3)].map((value) => value / raw.white), linearAt(x, y).map((value) => value / 10000), 0.0001);
  }
});

test('reads a raw packed with lossy JPEG', async () => {
  const jpeg = await fs.readFile(path.join(__dirname, '..', 'fixtures', 'opaque.jpg'));
  const tags = { 258: [SHORT, [8, 8, 8]], 259: [SHORT, [34892]] };
  const raw = await readRaw(buildDng({ width: 400, height: 300, white: 255, packed: jpeg, tags }, () => [0, 0, 0]));
  assert.deepEqual([raw.layout, raw.width, raw.height, raw.white], ['linear', 400, 300, 65535]);
  const orange = [230, 120, 40].map((level) => (level / 255 + 0.055) / 1.055).map((value) => value ** 2.4 * 65535);
  assertClose([...raw.values.subarray(0, 3)], orange, 800);
});

test('reads the visible area of a monochrome raw, one value per pixel, and needs no matrix for it', async () => {
  const raw = await readRaw(buildDng({ ...size, margins: [2, 2, 2, 2] }, greyAt));
  assert.equal(raw.layout, 'monochrome');
  assert.deepEqual([raw.width, raw.height], [64, 66]);
  assert.deepEqual([...raw.values], Array.from({ length: 64 * 66 }, (_, i) => greyAt(i % 64, Math.floor(i / 64))[0]));
  assert.deepEqual(raw.matrix, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
});

test('gives the black level of each value, or of each place in its repeating pattern, and the white level', async () => {
  const linear = await readRaw(buildDng({ ...size, black: [100, 200, 300], white: 16383 }, linearAt));
  assert.deepEqual(linear.blackSize, [1, 1]);
  assert.deepEqual(linear.black.slice(0, 3), [100, 200, 300]);
  assert.equal(linear.white, 16383);

  const grey = await readRaw(buildDng({ ...size, black: [512], white: 4095 }, greyAt));
  assert.deepEqual([grey.blackSize, grey.black, grey.white], [[1, 1], [512], 4095]);

  const tiled = await readRaw(buildDng({ ...size, black: [10, 20, 30, 40, 50, 60], blackRepeat: [2, 3] }, greyAt));
  assert.deepEqual([tiled.blackSize, tiled.black], [[3, 2], [10, 20, 30, 40, 50, 60]]);
});

test("gives the As Shot multipliers, the smallest as 1, and LibRaw's daylight ones without an As Shot", async () => {
  const { multipliers } = await readRaw(buildDng(size, linearAt));
  assertClose(multipliers, [2, 1, 1.6, 1], 1e-6);

  const daylight = await readRaw(buildDng({ ...size, tags: { 50728: null } }, linearAt));
  const response = [0, 3, 6].map((row) => multiply(CAMERA.matrix, SRGB_TO_XYZ).slice(row, row + 3).reduce((a, b) => a + b));
  const brightest = Math.max(...response);
  assertClose(daylight.multipliers.slice(0, 3), response.map((value) => brightest / value), 0.001);
});

test('gives the matrices from XYZ to the camera and from the camera to linear sRGB, where white stays white', async () => {
  const { matrix, xyzToCamera } = await readRaw(buildDng(size, linearAt));
  assertClose(xyzToCamera, CAMERA.matrix, 0.0005);
  assertClose([0, 3, 6].map((row) => matrix[row] + matrix[row + 1] + matrix[row + 2]), [1, 1, 1], 1e-5);
  // Back to back, the two only scale each channel, by the camera's response to white.
  const both = multiply(multiply(xyzToCamera, SRGB_TO_XYZ), matrix);
  assertClose([1, 2, 3, 5, 6, 7].map((i) => both[i]), [0, 0, 0, 0, 0, 0], 0.001);
});

test('takes the D65 matrix of a DNG with two', async () => {
  const tungsten = CAMERA.matrix.map((value) => value * 0.8 + 0.05);
  const tags = { 50721: [10, tungsten], 50722: [10, CAMERA.matrix], 50778: [SHORT, [17]], 50779: [SHORT, [21]] };
  assertClose((await readRaw(buildDng({ ...size, tags }, linearAt))).xyzToCamera, CAMERA.matrix, 0.0005);
});

test('starts at the Temp and Tint of its AsShotNeutral, and a monochrome raw has neither', async () => {
  const tags = { 50728: [RATIONAL, neutralIn([0.3324, 0.3474])] }; // in D55 light
  const { camera, defaults } = await readRaw(buildDng({ ...size, tags }, linearAt));
  assertClose([defaults.temp, defaults.tint], [5503, 10], 10);
  assert.ok(camera);
  assert.equal((await readRaw(buildDng(size, greyAt))).camera, undefined);
});

test('gives the orientation as in EXIF', async () => {
  for (let orientation = 1; orientation <= 8; orientation++) {
    assert.equal((await readRaw(buildDng({ ...size, orientation }, greyAt))).orientation, orientation);
  }
});

test("gives the camera details, with the date as on the camera's clock, and starts sharpened", async () => {
  const raw = await readRaw(buildDng(size, greyAt));
  assert.equal(raw.make, 'Magenta Cameras');
  assert.equal(raw.model, 'M1');
  assert.equal(raw.lens, 'Nifty Thirty-Five');
  assert.equal(raw.dateTaken, '2026:03:29 02:30:00'); // an hour that Europe's clocks skipped
  assertClose([raw.iso, raw.exposureTime, raw.aperture, raw.focalLength], [400, 1 / 250, 2.8, 35], 1e-6);
  assertClose([raw.latitude, raw.longitude, raw.altitude], [-33.85833, 151.21, -12.5], 1e-4);
  const { make, model, lens, iso, exposureTime, aperture, focalLength, dateTaken, latitude, longitude, altitude } = raw;
  assert.deepEqual(raw.cameraDetails, { make, model, lens, iso, exposureTime, aperture, focalLength, dateTaken, latitude, longitude, altitude });
  assert.deepEqual(raw.defaults, { sharpeningAmount: 40, noiseReductionColor: 25 });

  const bare = await readRaw(buildDng({ ...size, tags: { 34665: null, 34853: null } }, greyAt));
  assert.deepEqual([bare.latitude, bare.dateTaken, bare.lens], [undefined, undefined, '']);
  const [, gps] = DETAILS_TAGS[34853];
  const flat = await readRaw(buildDng({ ...size, tags: { 34853: [LONG, { ...gps, 5: null, 6: null }] } }, greyAt));
  assert.equal(flat.cameraDetails.altitude, undefined);
});

test('gives the bytes of OpcodeList2 and OpcodeList3', async () => {
  const [second, third] = [[0, 0, 0, 0, 7, 8], [0, 0, 0, 0, 9]];
  const raw = await readRaw(buildDng({ ...size, tags: { 51009: [UNDEFINED, second], 51022: [UNDEFINED, third] } }, greyAt));
  assert.deepEqual([[...raw.opcodeList2], [...raw.opcodeList3]], [second, third]);
  assert.equal((await readRaw(buildDng(size, greyAt))).opcodeList2, undefined);
});

const causeOf = (file) => readRaw(file).then(() => assert.fail('was read'), ({ cause }) => cause);

test('refuses what the app cannot develop with its reason, and anything else without one', async () => {
  const jpegXl = { 259: [SHORT, [52546]] };
  assert.deepEqual(await causeOf(buildDng({ ...size, tags: jpegXl }, linearAt)), { reason: 'jpeg-xl-raw', isApple: false });
  assert.deepEqual(await causeOf(buildDng({ ...size, tags: { ...jpegXl, 271: [ASCII, 'Apple'] } }, linearAt)), { reason: 'jpeg-xl-raw', isApple: true });
  const layouts = {
    'four colours': buildDng({ ...size, tags: { 50721: null, 50728: null } }, (x, y) => [x, y, 0, 0]),
    'Sigma Foveon': Buffer.concat([Buffer.from('FOVb'), Buffer.alloc(1000)]),
  };
  for (const [what, file] of Object.entries(layouts)) assert.deepEqual(await causeOf(file), { reason: 'raw-layout' }, what);
  for (const cfa of [undefined, RGGB]) {
    assert.deepEqual(await causeOf(buildDng({ ...size, cfa, tags: { 50721: null } }, cfa ? greyAt : linearAt)), { reason: 'raw-colours' });
  }
  const flat = [1, 0, 0, 0, 1, 0, 1, 1, 0]; // a matrix that can't be undone
  assert.deepEqual(await causeOf(buildDng({ ...size, tags: { 50721: [SRATIONAL, flat] } }, linearAt)), { reason: 'raw-colours' });
  const noRange = buildDng({ ...size, black: [4000], white: 4000 }, greyAt);
  for (const file of [Buffer.alloc(0), Buffer.from('not a raw at all'), buildDng(size, greyAt).subarray(0, 3000), noRange]) {
    assert.equal(await causeOf(file), undefined);
  }
});

test('reads a Bayer raw, with the pattern and the black levels from the visible area', async () => {
  for (const margins of [[0, 0, 0, 0], [2, 4, 0, 0]]) {
    const raw = await readRaw(buildDng({ ...size, margins, cfa: RGGB, black: [11, 22, 33, 44], blackRepeat: [2, 2] }, greyAt));
    assert.equal(raw.layout, 'bayer');
    assert.equal(raw.patternSize, 2);
    assert.deepEqual(raw.pattern.map((colour) => (colour === 3 ? 1 : colour)), RGGB);
    assert.deepEqual([raw.blackSize, raw.black], [[2, 2], [11, 22, 33, 44]]);
    assert.deepEqual([...raw.values.subarray(0, 3)], [1000, 1001, 1002]);
  }
});

test('reads an X-Trans raw, with its 6 × 6 pattern and the black levels from the visible area', async () => {
  for (const margins of [[0, 0, 0, 0], [1, 2, 0, 0]]) {
    const raw = await readRaw(buildDng({ ...size, margins, cfa: X_TRANS, black: X_TRANS.map((_, i) => i), blackRepeat: [6, 6] }, greyAt));
    assert.deepEqual([raw.layout, raw.patternSize, raw.pattern], ['x-trans', 6, X_TRANS]);
    assert.deepEqual([raw.blackSize, raw.black], [[6, 6], X_TRANS.map((_, i) => i)]);
    assert.deepEqual([...raw.values.subarray(0, 3)], [1000, 1001, 1002]);
  }
});
