const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { extractExif, insertExif, readCameraDetails, readCameraInfo, writeExif } = require('../../src/main/exif.js');
const { buildExif, jpegWithExif, pngWithExif } = require('../exif-block.js');
const { buildTiff, DETAILS, DETAILS_TAGS, ASCII, SHORT, LONG, RATIONAL } = require('../tiff-file.js');

const fixture = (name) => readFileSync(path.join(__dirname, '..', 'fixtures', name));
// Both are 400×300, and have no EXIF, like a file that was just encoded.
const jpeg = jpegWithExif(fixture('opaque.jpg'), null);
const png = fixture('patches.png');

test('EXIF is found in a JPEG and in a PNG, and is null if there is none', () => {
  const exif = buildExif();

  assert.deepEqual(extractExif(jpegWithExif(jpeg, exif)), exif);
  assert.deepEqual(extractExif(pngWithExif(png, exif)), exif);
  assert.equal(extractExif(jpeg), null);
  assert.equal(extractExif(png), null);
});

test('EXIF is found after other segments, and XMP is not mistaken for it', () => {
  const exif = buildExif();
  const xmp = Buffer.from('\xff\xe1\0\x20http://ns.adobe.com/xap/1.0/\0\0', 'latin1');
  const withBoth = jpegWithExif(jpeg, exif);

  assert.deepEqual(extractExif(Buffer.concat([withBoth.subarray(0, 20), xmp, withBoth.subarray(20)])), exif);
});

test('a damaged file has no EXIF to find, and never throws', () => {
  const withExif = jpegWithExif(jpeg, buildExif());
  for (const bytes of [Buffer.alloc(0), Buffer.from('not an image'), jpeg.subarray(0, 3), png.subarray(0, 10), fixture('corrupt.png'), withExif.subarray(0, 30).fill(0xff, 2)]) {
    assert.equal(extractExif(bytes), null);
  }
});

// The exported file is 400×300, upright and sRGB, and has no thumbnail. Everything else has to stay byte for byte.
for (const littleEndian of [true, false]) {
  const byteOrder = littleEndian ? 'little' : 'big';
  const original = buildExif({ littleEndian });
  const corrected = buildExif({ littleEndian, orientation: 1, width: 400, height: 300, colorSpace: 1, thumbnail: false });

  test(`${byteOrder}-endian EXIF is corrected and added after the JPEG's first segment`, () => {
    assert.deepEqual(insertExif(jpeg, original), jpegWithExif(jpeg, corrected));
  });

  test(`${byteOrder}-endian EXIF is corrected and added after the PNG's first chunk`, () => {
    assert.deepEqual(insertExif(png, original), pngWithExif(png, corrected));
  });
}

test('the original EXIF is left alone, so a second Export starts from the same one', () => {
  const exif = buildExif();
  insertExif(jpeg, exif);
  assert.deepEqual(exif, buildExif());
});

test('a missing field is not added', () => {
  // One entry: Make, "OLR".
  const exif = Buffer.from('II*\0\x08\0\0\0\x01\0\x0f\x01\x02\0\x04\0\0\0OLR\0\0\0\0\0', 'latin1');
  assert.deepEqual(insertExif(jpeg, exif), jpegWithExif(jpeg, exif));
});

test("the size in the Interoperability directory, which some cameras write, is the exported file's too", () => {
  // Three directories of one, one and three entries: the details, Interoperability, then its index, width and height.
  const exif = (width, height) =>
    Buffer.from(
      'MM\0*\0\0\0\x08' +
        '\0\x01\x87\x69\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0' +
        '\0\x01\xa0\x05\0\x04\0\0\0\x01\0\0\0\x2c\0\0\0\0' +
        `\0\x03\0\x01\0\x02\0\0\0\x04R98\0\x10\x01\0\x03\0\0\0\x01${width}\0\0\x10\x02\0\x03\0\0\0\x01${height}\0\0\0\0\0\0`,
      'latin1',
    );
  assert.deepEqual(insertExif(jpeg, exif('\x17\x70', '\x0f\xa0')), jpegWithExif(jpeg, exif('\x01\x90', '\x01\x2c')));

  // One that can't be read says no size, so the rest is kept.
  const broken = exif('\x17\x70', '\x0f\xa0');
  broken.writeUInt32BE(5000, 0x1a + 2 + 8);
  assert.deepEqual(insertExif(jpeg, broken), jpegWithExif(jpeg, broken));
});

test('without EXIF the file stays as it is', () => {
  assert.deepEqual(insertExif(jpeg, null), jpeg);
  assert.deepEqual(insertExif(png, null), png);
});

test('malformed EXIF is left out', () => {
  const changed = (change) => {
    const exif = buildExif();
    change(exif);
    return exif;
  };
  const malformed = {
    empty: Buffer.alloc(0),
    'unknown byte order': changed((exif) => exif.write('XX', 0)),
    'not TIFF': changed((exif) => exif.writeUInt16LE(43, 2)),
    'cut off': buildExif().subarray(0, 60),
    'first directory outside the block': changed((exif) => exif.writeUInt32LE(5000, 4)),
    'thumbnail directory outside the block': changed((exif) => exif.writeUInt32LE(5000, 8 + 2 + 6 * 12)),
    'thumbnail outside the block': changed((exif) => exif.writeUInt32LE(5000, 250 + 2 + 8)),
    'thumbnail without a length': changed((exif) => exif.writeUInt16LE(0x0203, 250 + 2 + 12)),
    'orientation that is text': changed((exif) => exif.writeUInt16LE(2, 8 + 2 + 3 * 12 + 2)),
  };
  for (const [problem, exif] of Object.entries(malformed)) {
    assert.deepEqual(insertExif(jpeg, exif), jpeg, problem);
    assert.deepEqual(insertExif(png, exif), png, problem);
  }
});

test('EXIF too big for a JPEG segment is left out of a JPEG but kept in a PNG', () => {
  const padded = (length) => Buffer.concat([buildExif(), Buffer.alloc(length - 600)]);

  assert.equal(extractExif(insertExif(jpeg, padded(65527))).length, 65527); // the most that fits
  assert.deepEqual(insertExif(jpeg, padded(65528)), jpeg);
  assert.equal(extractExif(insertExif(png, padded(65528))).length, 65528);
});

test('an uncompressed thumbnail in several strips is removed too', () => {
  const exif = Buffer.from(
    'MM\0*\0\0\0\x08\0\0\0\0\0\x0e' + // no entries, then a thumbnail directory
      '\0\x02\x01\x11\0\x04\0\0\0\x02\0\0\0\x2c\x01\x17\0\x03\0\0\0\x02\0\x03\0\x02\0\0\0\0' + // its strips: 3 and 2 bytes
      '\0\0\0\x34\0\0\0\x38ABCxDEx', // at 0x34 and 0x38
    'latin1',
  );
  const inserted = extractExif(insertExif(jpeg, exif));

  assert.equal(inserted.readUInt32BE(10), 0); // not linked any more
  assert.equal(inserted.toString('latin1', 0x34), '\0\0\0x\0\0x');
});

test('the camera info is read from EXIF in either byte order', () => {
  for (const littleEndian of [true, false]) {
    assert.deepEqual(readCameraInfo(buildExif({ littleEndian })), { iso: 100, focalLength: 35, aperture: 2.8, exposureTime: 1 / 250 });
  }
  // Some cameras store rationals unreduced.
  const camera = { exposureTime: [10, 25000], fNumber: [80, 10], iso: 3200, focalLength: [5600, 100] };
  assert.deepEqual(readCameraInfo(buildExif({ camera })), { iso: 3200, focalLength: 56, aperture: 8, exposureTime: 1 / 2500 });
});

test('camera info that is missing is left out', () => {
  assert.deepEqual(readCameraInfo(buildExif({ camera: { iso: 400, fNumber: [4, 1] } })), { iso: 400, aperture: 4 });
  assert.deepEqual(readCameraInfo(buildExif({ camera: {} })), {});
  assert.deepEqual(readCameraInfo(extractExif(fixture('opaque.jpg'))), {}); // only orientation and size
  assert.deepEqual(readCameraInfo(null), {});
  // A zero denominator, or a zero the camera wrote for "unknown", isn't a value.
  assert.deepEqual(readCameraInfo(buildExif({ camera: { exposureTime: [1, 0], iso: 0, focalLength: [0, 1] } })), {});
});

test('malformed EXIF has no camera info, and never throws', () => {
  const changed = (change) => {
    const exif = buildExif();
    change(exif);
    return exif;
  };
  const malformed = {
    empty: Buffer.alloc(0),
    'unknown byte order': changed((exif) => exif.write('XX', 0)),
    'not TIFF': changed((exif) => exif.writeUInt16LE(43, 2)),
    'cut off': buildExif().subarray(0, 120),
    'first directory outside the block': changed((exif) => exif.writeUInt32LE(5000, 4)),
    'details directory outside the block': changed((exif) => exif.writeUInt32LE(5000, 8 + 2 + 4 * 12 + 8)),
    'exposure time outside the block': changed((exif) => exif.writeUInt32LE(5000, 100 + 2 + 8)),
    'ISO that is text': changed((exif) => exif.writeUInt16LE(2, 100 + 2 + 2 * 12 + 2)),
  };
  for (const [problem, exif] of Object.entries(malformed)) assert.deepEqual(readCameraInfo(exif), {}, problem);
});

test('an ISO past 65535, which its own field cannot hold, is read from the field cameras write it in', () => {
  for (const tag of [0x8832, 0x8833]) { // RecommendedExposureIndex and ISOSpeed
    const tags = { 34665: [LONG, { 34855: [SHORT, [65535]], [tag]: [LONG, [102400]] }] };
    assert.deepEqual(readCameraInfo(tiffOf(tags)), { iso: 102400 });
  }
  assert.deepEqual(readCameraInfo(tiffOf({ 34665: [LONG, { 34855: [SHORT, [65535]] }] })), { iso: 65535 });
});

// Camera details: what is read from a TIFF, and what is written for a TIFF or a raw

const tiffOf = (tags, options) => buildTiff({ width: 2, height: 2, ...options, tags }, () => [0]);
const without = (details, ...names) => Object.fromEntries(Object.entries(details).filter(([name]) => !names.includes(name)));

test("the camera details are read from a TIFF's own tags, in either byte order", () => {
  for (const littleEndian of [true, false]) assert.deepEqual(readCameraDetails(tiffOf(DETAILS_TAGS, { littleEndian })), DETAILS);
  assert.deepEqual(readCameraDetails(tiffOf({})), {});
});

test('what is damaged or missing in a TIFF is left out of its camera details, and never throws', () => {
  const [, shot] = DETAILS_TAGS[34665];
  const [, gps] = DETAILS_TAGS[34853];
  const position = ['latitude', 'longitude', 'altitude'];
  const cases = [
    [{ 34853: null }, position],
    [{ 34853: [LONG, [4e9]] }, position], // outside the file
    [{ 34853: [LONG, { ...gps, 1: null }] }, position], // which half of the world isn't known
    [{ 34853: [LONG, { ...gps, 4: [RATIONAL, [151]] }] }, position],
    [{ 34853: [LONG, { ...gps, 6: [ASCII, 'high'] }] }, ['altitude']],
    [{ 34665: null }, ['lens', 'iso', 'exposureTime', 'aperture', 'focalLength', 'dateTaken']],
    [{ 34665: [LONG, { ...shot, 34855: null, 42036: null }] }, ['iso', 'lens']],
  ];
  for (const [changes, missing] of cases) {
    const read = readCameraDetails(writeExif(readCameraDetails(tiffOf({ ...DETAILS_TAGS, ...changes }))));
    assert.deepEqual(read, without(DETAILS, ...missing), missing.join());
  }
  const file = tiffOf(DETAILS_TAGS);
  for (let length = 0; length < file.length; length++) readCameraDetails(file.subarray(0, length));
  for (const bytes of [Buffer.alloc(0), Buffer.from('not a TIFF'), jpeg]) assert.deepEqual(readCameraDetails(bytes), {});
});

test('a TIFF that claims billions of numbers in a field is not read for them', () => {
  const file = Buffer.concat([tiffOf({ 34665: [LONG, { 34855: [SHORT, [400, 400, 400]] }] }), Buffer.alloc(50e6, 1)]);
  const entry = file.indexOf(Buffer.from([0x27, 0x88, SHORT, 0])); // ISO's
  file.writeUInt32LE(20e6, entry + 4);
  assert.deepEqual(readCameraDetails(file), {});
});

test('written EXIF reads back with every field equal, and describes the exported file', () => {
  for (const file of [jpeg, png]) {
    const exif = extractExif(insertExif(file, writeExif(DETAILS)));
    assert.deepEqual(readCameraDetails(exif), DETAILS);
    // The tags that describe the file, as they're stored: type, one value, and the value.
    const stored = (tag, type, value) => {
      const entry = Buffer.alloc(12);
      entry.writeUInt16LE(tag, 0);
      entry.writeUInt16LE(type, 2);
      entry.writeUInt32LE(1, 4);
      entry.writeUInt32LE(value, 8);
      return exif.includes(entry);
    };
    assert.ok(stored(0x0112, SHORT, 1), 'Orientation');
    assert.ok(stored(0xa002, LONG, 400), 'PixelXDimension');
    assert.ok(stored(0xa003, LONG, 300), 'PixelYDimension');
  }
});

test('a field left out stays out of the written EXIF, and without any there is no EXIF', () => {
  for (const name of Object.keys(DETAILS)) {
    const missing = ['latitude', 'longitude'].includes(name) ? ['latitude', 'longitude', 'altitude'] : [name];
    assert.deepEqual(readCameraDetails(writeExif(without(DETAILS, name))), without(DETAILS, ...missing), name);
    assert.deepEqual(readCameraDetails(writeExif({ [name]: DETAILS[name] })), missing.length > 1 || name === 'altitude' ? {} : { [name]: DETAILS[name] });
  }
  const noGps = writeExif(without(DETAILS, 'latitude'));
  assert.equal(noGps.includes(Buffer.from([0x25, 0x88])), false); // no GPS directory
  assert.equal(writeExif({}), null);
  assert.equal(writeExif({ make: '', lens: '', iso: 0, exposureTime: 0, aperture: 0, focalLength: 0 }), null); // as LibRaw gives them
});

test('values that no camera records are left out of the written EXIF, as they can come from any file', () => {
  const wrong = {
    make: [7, {}, null, ' ', '\n\0'],
    iso: [NaN, -100, 0.2, 1e12, '400'],
    exposureTime: [Infinity, -1, 1e-12, 1e12, [1]],
    aperture: [NaN, 1e9],
    focalLength: [-35, 1e9],
    dateTaken: ['0000:00:00 00:00:00', '2026:13:01 00:00:00', '2026:01:01', '2026:03:29 02:30:00 and more', 20260329],
    latitude: [90.1, NaN, '33'],
    longitude: [-180.1, Infinity],
    altitude: [NaN, 1e12, '12'],
  };
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) {
      const missing = ['latitude', 'longitude'].includes(name) ? ['latitude', 'longitude', 'altitude'] : [name];
      assert.deepEqual(readCameraDetails(writeExif({ ...DETAILS, [name]: value })), without(DETAILS, ...missing), `${name} ${value}`);
    }
  }
  // A camera that hasn't found its place yet can say it's at 0, 0.
  assert.deepEqual(readCameraDetails(writeExif({ make: 'M', latitude: 0, longitude: 0, altitude: 0 })), { make: 'M' });
  for (const details of [7, 'text', []]) assert.equal(writeExif(details), null);
});

test('names keep their accents, and one that goes on and on is cut so that the rest still fits in a JPEG', () => {
  const { make, model } = readCameraDetails(writeExif({ make: ' Kamera Müller\0\0', model: 'x'.repeat(100000) }));
  assert.equal(make, 'Kamera Müller');
  assert.equal(model, 'x'.repeat(200));
});

test('shutter speeds under a second are written as 1/N, or as they are where that would be another speed', () => {
  const written = (exposureTime) => {
    const exif = writeExif({ exposureTime });
    const at = exif.readUInt32LE(8 + 2 + 8); // the first entry of the first directory written
    return [exif.readUInt32LE(at), exif.readUInt32LE(at + 4)];
  };
  // LibRaw's numbers are 32-bit.
  for (const n of [8000, 5556, 251, 250, 60, 25, 13, 4, 3, 2]) assert.deepEqual(written(Math.fround(1 / n)), [1, n]);
  assert.deepEqual(written(Math.fround(0.8)), [800, 1000]);
  assert.deepEqual(written(Math.fround(0.3)), [300, 1000]);
  assert.deepEqual(written(Math.fround(1.3)), [1300, 1000]);
  assert.deepEqual(written(30), [30000, 1000]);
});

test('whole seconds of a position carry over, and an ISO past 65535 keeps its value', () => {
  const { latitude, longitude } = readCameraDetails(writeExif({ latitude: 59.99999999999, longitude: -0.5 }));
  assert.deepEqual([latitude, longitude], [60, -0.5]);
  assert.deepEqual(readCameraDetails(writeExif({ iso: 102400 })), { iso: 102400 });
  assert.deepEqual(readCameraDetails(writeExif({ iso: 1253.4 })), { iso: 1253 });
});
