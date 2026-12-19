// Builds EXIF blocks for the tests, and puts them into image files. Written from the EXIF and TIFF specs, apart from
// src/main/exif.js, so the two can check each other.
const zlib = require('node:zlib');

const ASCII = 2, SHORT = 3, LONG = 4, RATIONAL = 5, UNDEFINED = 7;
const THUMBNAIL = Buffer.from('\xff\xd8 the unedited photo, small \xff\xd9', 'latin1');

/** What the camera recorded, as stored: rationals as [numerator, denominator]. */
const CAMERA = { exposureTime: [1, 250], fNumber: [28, 10], iso: 100, focalLength: [35, 1] };

/**
 * An EXIF block as a camera would write it: camera, lens, date, GPS, a maker note and a thumbnail. Each option is
 * stored as it's given; a `camera` value left out isn't written. Without `thumbnail`, its directory isn't linked and its
 * bytes are zero.
 */
function buildExif({ littleEndian = true, orientation = 6, width = 4000, height = 3000, colorSpace = 0xffff, thumbnail = true, camera = CAMERA } = {}) {
  const exif = Buffer.alloc(600);
  const u16 = (value, at) => (littleEndian ? exif.writeUInt16LE(value, at) : exif.writeUInt16BE(value, at));
  const u32 = (value, at) => (littleEndian ? exif.writeUInt32LE(value, at) : exif.writeUInt32BE(value, at));

  let free = 300; // directories go before this, and the data they point to after it
  const store = (bytes) => {
    const at = free;
    free += bytes.copy(exif, at);
    return at;
  };
  // Each entry is [tag, type, value], with bytes for a value that doesn't fit in the entry.
  const directory = (at, entries, next = 0) => {
    u16(entries.length, at);
    for (const [i, [tag, type, value]] of entries.entries()) {
      const entry = at + 2 + i * 12;
      u16(tag, entry);
      u16(type, entry + 2);
      u32(Buffer.isBuffer(value) ? value.length / (type === RATIONAL ? 8 : 1) : 1, entry + 4);
      if (Buffer.isBuffer(value)) u32(store(value), entry + 8);
      else if (type === SHORT) u16(value, entry + 8);
      else u32(value, entry + 8);
    }
    u32(next, at + 2 + entries.length * 12);
  };
  const text = (string) => Buffer.from(`${string}\0`, 'latin1');
  const rational = ([numerator, denominator]) => {
    const bytes = Buffer.alloc(8);
    bytes[littleEndian ? 'writeUInt32LE' : 'writeUInt32BE'](numerator, 0);
    bytes[littleEndian ? 'writeUInt32LE' : 'writeUInt32BE'](denominator, 4);
    return bytes;
  };
  const cameraEntry = (tag, type, value) => (value === undefined ? [] : [[tag, type, type === RATIONAL ? rational(value) : value]]);

  exif.write(littleEndian ? 'II' : 'MM', 0, 'latin1');
  u16(42, 2);
  u32(8, 4);
  directory(8, [
    [0x0100, LONG, width], // ImageWidth, which some phones write
    [0x0101, LONG, height],
    [0x010f, ASCII, text('Magenta Cameras')],
    [0x0112, SHORT, orientation],
    [0x8769, LONG, 100], // where the next directory is
    [0x8825, LONG, 230], // and the GPS one
  ], thumbnail ? 250 : 0);
  directory(100, [
    ...cameraEntry(0x829a, RATIONAL, camera.exposureTime),
    ...cameraEntry(0x829d, RATIONAL, camera.fNumber),
    ...cameraEntry(0x8827, SHORT, camera.iso), // ISOSpeedRatings
    [0x9003, ASCII, text('2026:05:17 08:30:00')], // DateTimeOriginal
    ...cameraEntry(0x920a, RATIONAL, camera.focalLength),
    [0x927c, UNDEFINED, Buffer.from('maker note with offsets of its own', 'latin1')],
    [0xa001, SHORT, colorSpace],
    [0xa002, SHORT, width], // PixelXDimension, which can be either type
    [0xa003, LONG, height],
    [0xa434, ASCII, text('Nifty Fifty')], // LensModel
  ]);
  directory(230, [
    [0x0002, RATIONAL, Buffer.from('37 degrees, 46 minutes..', 'latin1')], // GPSLatitude, 3 × 8 bytes
  ]);
  directory(250, [
    [0x0201, LONG, store(thumbnail ? THUMBNAIL : Buffer.alloc(THUMBNAIL.length))],
    [0x0202, LONG, THUMBNAIL.length],
  ]);
  return exif;
}

/** A JPEG that starts with a JFIF (APP0) segment, with `exif` right after it, instead of any that was there. */
function jpegWithExif(jpeg, exif) {
  const at = 4 + jpeg.readUInt16BE(4);
  const rest = jpeg.subarray(jpeg.readUInt16BE(at) === 0xffe1 ? at + 2 + jpeg.readUInt16BE(at + 2) : at);
  if (!exif) return Buffer.concat([jpeg.subarray(0, at), rest]);
  const header = Buffer.from('\xff\xe1\0\0Exif\0\0', 'latin1');
  header.writeUInt16BE(2 + 6 + exif.length, 2);
  return Buffer.concat([jpeg.subarray(0, at), header, exif, rest]);
}

/** A PNG with `exif` added after its IHDR chunk. */
function pngWithExif(png, exif) {
  const body = Buffer.concat([Buffer.from('eXIf', 'latin1'), exif]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(exif.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([png.subarray(0, 33), length, body, crc, png.subarray(33)]);
}

module.exports = { buildExif, jpegWithExif, pngWithExif };
