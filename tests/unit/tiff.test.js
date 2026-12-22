const test = require('node:test');
const assert = require('node:assert/strict');
// tiff.js is an ES module (the renderer folder is "type": "module"); require() of ESM needs Node 22+.
const { readTiff } = require('../../src/renderer/tiff.js');
const { buildTiff, buildIcc, buildLookupIcc, PRIMARIES, SHORT, LONG } = require('../tiff-file.js');

const decodeSrgb = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function assertClose(actual, expected, tolerance = 0.001, what = '') {
  assert.equal(actual.length, expected.length, what);
  const wrong = expected.findIndex((value, i) => !(Math.abs(actual[i] - value) <= tolerance));
  assert.equal(wrong, -1, `${what} ${wrong}: ${actual[wrong]} is not ${expected[wrong]}`);
}

// Flat on the left and noise on the right, as whole numbers of `bits`: LZW's table fills up on the noise, and
// PackBits has runs to pack on the flat part.
function patchesAndNoise(bits, samples = 3, width = 70) {
  const white = 2 ** bits - 1;
  const noise = (x, y, c) => Number((BigInt(x * 7919 + y * 104729 + c * 1299709 + 1) * 48271n * 48271n) % 2147483647n) & white;
  return (x, y) => Array.from({ length: samples }, (_, c) => (x < width / 2 ? [white, 0, white >> 1, white >> 2][(c + (y >> 3)) % 4] : noise(x, y, c)));
}

// The linear RGBA that sRGB samples stand for, from top left to bottom right. A grey sample is all three colours.
function linearPixels({ width, height, bits = 8 }, pixelAt) {
  const pixels = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g = r, b = r] = pixelAt(x, y).map((level) => decodeSrgb(level / (2 ** bits - 1)));
      pixels.push(r, g, b, 1);
    }
  }
  return pixels;
}

const layouts = {
  'one strip': {},
  strips: { rowsPerStrip: 16 }, // the last one is shorter
  tiles: { tile: [32, 16] }, // past the right and bottom edges
};
for (const compression of ['none', 'lzw', 'deflate', 'packbits']) {
  test(`reads 8 and 16 bits with ${compression} compression, in strips and tiles, chunky and planar, in both byte orders`, async () => {
    for (const bits of [8, 16]) {
      for (const [layoutName, layout] of Object.entries(layouts)) {
        for (const planar of [false, true]) {
          for (const littleEndian of [false, true]) {
            for (const predictor of ['lzw', 'deflate'].includes(compression) ? [false, true] : [false]) {
              const options = { width: 70, height: 50, bits, compression, planar, littleEndian, predictor, ...layout };
              const pixelAt = patchesAndNoise(bits);
              const photo = await readTiff(buildTiff(options, pixelAt));
              const what = `${bits} bits, ${layoutName}, ${JSON.stringify({ planar, littleEndian, predictor })}`;
              assert.deepEqual([photo.width, photo.height, photo.orientation, photo.matrix], [70, 50, 1, IDENTITY], what);
              assertClose(photo.pixels, linearPixels(options, pixelAt), 0.0005, what);
            }
          }
        }
      }
    }
  });
}

const flat = { width: 2, height: 2 };
const firstPixel = async (options, pixel) => [...(await readTiff(buildTiff({ ...flat, ...options }, () => pixel))).pixels.slice(0, 4)];

test('reads grey, with black or white as 0', async () => {
  const grey = decodeSrgb(100 / 255);
  assertClose(await firstPixel({}, [100]), [grey, grey, grey, 1]);
  assertClose(await firstPixel({ tags: { 262: [SHORT, [0]] } }, [155]), [grey, grey, grey, 1]);
  assertClose(await firstPixel({ bits: 16, planar: true }, [100 * 257]), [grey, grey, grey, 1]);
});

test('alpha is kept, and undone from colours already multiplied by it; other extra samples are left out', async () => {
  const [r, g, b] = [200, 100, 50].map((level) => decodeSrgb(level / 255));
  for (const planar of [false, true]) {
    assertClose(await firstPixel({ planar, extraSamples: [2] }, [200, 100, 50, 51]), [r, g, b, 0.2]);
    assertClose(await firstPixel({ planar, extraSamples: [1] }, [100, 50, 25, 127]), [r, g, b, 0.498], 0.01);
    assertClose(await firstPixel({ planar, extraSamples: [0] }, [200, 100, 50, 51]), [r, g, b, 1]);
    assertClose(await firstPixel({ planar, extraSamples: [0, 2] }, [200, 100, 50, 0, 51]), [r, g, b, 0.2]);
  }
  assertClose(await firstPixel({ extraSamples: [2] }, [200, 51]), [r, r, r, 0.2]);
  assertClose(await firstPixel({ extraSamples: [1] }, [0, 0, 0, 0]), [0, 0, 0, 0]);
});

test('gives the Orientation tag, or upright if it is missing or not one', async () => {
  for (const [orientation, expected] of [[undefined, 1], [3, 3], [8, 8], [9, 1]]) {
    assert.equal((await readTiff(buildTiff({ ...flat, orientation }, () => [0, 0, 0]))).orientation, expected);
  }
});

test('reads the first image of several', async () => {
  const file = buildTiff({ ...flat, compression: 'lzw' }, () => [255, 255, 255]);
  file.writeUInt32LE(8, file.length - 4); // a second directory, which isn't one
  assert.equal((await readTiff(file)).pixels[0], 1);
});

// The colours a profile's matrix gives in linear Rec.709, by colour maths of its own: a white stays white.
const apply = (matrix, [r, g, b]) => [0, 3, 6].map((row) => matrix[row] * r + matrix[row + 1] * g + matrix[row + 2] * b);

test('a matrix-and-curve ICC profile gives its curves as linear values and its matrix to Rec.709', async () => {
  const gamma = (value) => value ** 1.8;
  const icc = buildIcc({ primaries: PRIMARIES.proPhotoRgb, curve: { gamma: 1.8 } });
  const { matrix, pixels } = await readTiff(buildTiff({ ...flat, icc }, () => [200, 100, 50]));
  assertClose(pixels.slice(0, 4), [gamma(200 / 255), gamma(100 / 255), gamma(50 / 255), 1], 0.002);
  assertClose(apply(matrix, [1, 1, 1]), [1, 1, 1], 0.001);
  // Bruce Lindbloom's ProPhoto RGB to XYZ, adapted to D65 and taken to Rec.709.
  assertClose(matrix, [2.0342, -0.7274, -0.3066, -0.2288, 1.2317, -0.0029, -0.0086, -0.1533, 1.1614], 0.001);
});

test('an sRGB profile gives the same as none, whichever way it writes its curve', async () => {
  const table = Array.from({ length: 1024 }, (_, i) => Math.round(decodeSrgb(i / 1023) * 65535));
  const values = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045];
  const pixelAt = (x, y) => [x * 16 + y, 255 - x * 16 - y, 128];
  const plain = await readTiff(buildTiff({ width: 16, height: 16 }, pixelAt));
  for (const curve of [{ table }, { type: 3, values }]) {
    const icc = buildIcc({ primaries: PRIMARIES.sRgb, curve });
    const tagged = await readTiff(buildTiff({ width: 16, height: 16, icc }, pixelAt));
    assert.deepEqual(tagged.matrix, IDENTITY); // or gamut compression would dull its pure colours
    assertClose(tagged.pixels, [...plain.pixels], 0.0005);
  }
});

test('reads every kind of parametric curve', async () => {
  const x = 100 / 255;
  const kinds = [
    [0, [2], x ** 2],
    [1, [2, 1.25, -0.25], (1.25 * x - 0.25) ** 2],
    [2, [2, 0.75, -0.25, 0.25], (0.75 * x - 0.25) ** 2 + 0.25],
    [3, [2, 1, 0, 0.5, 0.75], 0.5 * x],
    [4, [2, 1, 0, 0.5, 0.75, 0, 0.125], 0.5 * x + 0.125],
    [4, [2, 0.5, 0, 0.5, 0.25, 0.125, 0], (0.5 * x) ** 2 + 0.125],
  ];
  for (const [type, values, expected] of kinds) {
    const icc = buildIcc({ primaries: PRIMARIES.adobeRgb, curve: { type, values } });
    assertClose(await firstPixel({ icc }, [100, 0, 0]).then(([r]) => [r]), [expected], 0.001, `type ${type}`);
  }
  // Below −b/a, types 1 and 2 stay flat.
  const [r] = await firstPixel({ icc: buildIcc({ primaries: PRIMARIES.adobeRgb, curve: { type: 2, values: [2, 1, -0.5, 0.25] } }) }, [50, 0, 0]);
  assertClose([r], [0.25]);
});

test('reads a grey profile, and an empty curve as already linear', async () => {
  const half = 128 / 255;
  assertClose(await firstPixel({ icc: buildIcc({ curve: { gamma: 1.8 } }) }, [128]), [half ** 1.8, half ** 1.8, half ** 1.8, 1], 0.002);
  assertClose(await firstPixel({ icc: buildIcc({ curve: { table: [] } }) }, [128]), [half, half, half, 1]);
});

test('reads another kind of profile, or a damaged one, as sRGB', async () => {
  const linear = [200, 100, 50].map((level) => decodeSrgb(level / 255));
  const cut = buildIcc({ primaries: PRIMARIES.adobeRgb, curve: { gamma: 2.2 } }).subarray(0, 300);
  for (const icc of [buildLookupIcc(), cut, Buffer.from('?'), buildIcc({ curve: { gamma: 1 }, space: 'Lab ' })]) {
    const { matrix, pixels } = await readTiff(buildTiff({ ...flat, icc }, () => [200, 100, 50]));
    assert.deepEqual(matrix, IDENTITY);
    assertClose(pixels.slice(0, 3), linear);
  }
});

// The cause it gives, if it's one of its own: DecompressionStream's errors can have a cause too.
const reasonFor = (file, maxSide) =>
  readTiff(file, maxSide).then(() => assert.fail('was read'), ({ cause }) => (cause?.reason ? cause : undefined));

test('refuses the kinds of TIFF it cannot read by name', async () => {
  const kinds = [
    ['CMYK', { tags: { 262: [SHORT, [5]] } }, [0, 0, 0, 0]],
    ['JPEG-compressed', { tags: { 259: [SHORT, [7]], 262: [SHORT, [6]] } }, [0, 0, 0]],
    ['JPEG-compressed', { tags: { 259: [SHORT, [6]] } }, [0, 0, 0]],
    ['floating point', { bits: 16, tags: { 339: [SHORT, [3, 3, 3]] } }, [0, 0, 0]],
    ['floating point', { tags: { 258: [SHORT, [32, 32, 32]], 339: [SHORT, [3, 3, 3]] } }, [0, 0, 0]],
    ['palette', { tags: { 262: [SHORT, [3]] } }, [0]],
    ['1-bit', { tags: { 258: [SHORT, [1]] } }, [0]],
    ['1-bit', { tags: { 258: null, 259: [SHORT, [4]], 262: [SHORT, [0]] } }, [0]], // a fax; BitsPerSample is 1 unless given
  ];
  for (const [kind, options, pixel] of kinds) {
    assert.deepEqual(await reasonFor(buildTiff({ ...flat, ...options }, () => pixel)), { reason: 'unsupported-tiff', kind }, kind);
  }
});

test('refuses anything else it cannot read, without a reason', async () => {
  const whole = buildTiff({ width: 40, height: 40, compression: 'lzw' }, patchesAndNoise(8));
  const damaged = {
    empty: Buffer.alloc(0),
    'not a TIFF': Buffer.from('MM not a TIFF at all'),
    'cut short': whole.subarray(0, 500),
    'an unknown compression': buildTiff({ ...flat, tags: { 259: [SHORT, [50000]] } }, () => [0, 0, 0]),
    '4 bits': buildTiff({ ...flat, tags: { 258: [SHORT, [4]] } }, () => [0]),
    'different bits': buildTiff({ ...flat, tags: { 258: [SHORT, [8, 16, 8]] } }, () => [0, 0, 0]),
    'signed numbers': buildTiff({ ...flat, tags: { 339: [SHORT, [2, 2, 2]] } }, () => [0, 0, 0]),
    'another predictor': buildTiff({ ...flat, compression: 'lzw', tags: { 317: [SHORT, [3]] } }, () => [0, 0, 0]),
    'backwards bits': buildTiff({ ...flat, tags: { 266: [SHORT, [2]] } }, () => [0, 0, 0]),
    'too few samples': buildTiff({ ...flat, tags: { 262: [SHORT, [2]] } }, () => [0]),
    'no pixels': buildTiff({ ...flat, tags: { 256: [LONG, [0]] } }, () => [0, 0, 0]),
    'no width of its tiles': buildTiff({ ...flat, tile: [16, 16], tags: { 322: [LONG, [0]] } }, () => [0, 0, 0]),
    'a strip too short': buildTiff({ ...flat, tags: { 279: [LONG, [5]] } }, () => [0, 0, 0]),
    'a strip outside the file': buildTiff({ ...flat, tags: { 273: [LONG, [1e6]] } }, () => [0, 0, 0]),
    'LZW without its first Clear code': buildTiff({ ...flat, tags: { 259: [SHORT, [5]] } }, () => [0, 0, 0]),
    'damaged Deflate': buildTiff({ ...flat, tags: { 259: [SHORT, [8]] } }, () => [0, 0, 0]),
    'damaged PackBits': buildTiff({ ...flat, tags: { 259: [SHORT, [32773]] } }, () => [128, 128, 128]),
  };
  for (const [what, file] of Object.entries(damaged)) assert.equal(await reasonFor(file), undefined, what);
});

test('refuses a photo larger than the graphics card can show before reading its pixels', async () => {
  const file = buildTiff({ ...flat, tags: { 256: [LONG, [40000]] } }, () => [0, 0, 0]);
  assert.deepEqual(await reasonFor(file, 16384), { reason: 'too-large', limit: 16384 });
});
