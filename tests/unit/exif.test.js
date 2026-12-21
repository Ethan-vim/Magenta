const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { extractExif, insertExif, readCameraInfo } = require('../../src/main/exif.js');
const { buildExif, jpegWithExif, pngWithExif } = require('../exif-block.js');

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
