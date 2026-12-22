// Carries a photo's EXIF (date, camera, GPS and so on) over to its exported file, which the browser encodes without it: a
// JPEG's or PNG's own block, or for a TIFF or a raw a new one of its camera details.
// An EXIF block is laid out like a TIFF file: directories of 12-byte entries, linked by their offsets in the block.
const { crc32 } = require('node:zlib');

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');
const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const PNG_IHDR_END = 33;
/** A JPEG segment's length is stored in 2 bytes, and counts those and the header too. */
const JPEG_EXIF_LIMIT = 0xffff - 2 - EXIF_HEADER.length;

/** The EXIF block of a JPEG or PNG file, as a copy, or null if it has none that can be found. */
function extractExif(file) {
  try {
    const exif = isPng(file) ? exifInPng(file) : exifInJpeg(file);
    return exif ? Buffer.from(exif) : null;
  } catch {
    return null; // a damaged file, read past its end
  }
}

/**
 * `file`, a JPEG or PNG without EXIF, with `exif` added and corrected to describe it. Without EXIF, or if it's malformed
 * or too big for a JPEG, the file is returned as it is.
 */
function insertExif(file, exif) {
  if (!exif) return file;
  const png = isPng(file);
  const corrected = correctExif(exif, png ? pngSize(file) : jpegSize(file));
  if (!corrected || (!png && corrected.length > JPEG_EXIF_LIMIT)) return file;
  const at = png ? PNG_IHDR_END : jfifEnd(file);
  return Buffer.concat([file.subarray(0, at), ...(png ? pngChunk(corrected) : jpegSegment(corrected)), file.subarray(at)]);
}

function isPng(file) {
  return file.subarray(0, 8).equals(PNG_SIGNATURE);
}

function exifInPng(file) {
  for (let start = 8; start < file.length; ) {
    const end = start + 12 + file.readUInt32BE(start);
    if (file.toString('latin1', start + 4, start + 8) === 'eXIf') return file.subarray(start + 8, end - 4);
    start = end;
  }
}

function pngSize(file) {
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

function pngChunk(exif) {
  const body = Buffer.concat([Buffer.from('eXIf', 'latin1'), exif]);
  return [uint32(exif.length), body, uint32(crc32(body))];
}

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

// The segments of a JPEG up to its pixels: each one's marker, and where it starts and ends.
function* jpegSegments(file) {
  if (file.readUInt16BE(0) !== 0xffd8) return;
  for (let start = 2; file[start] === 0xff && file[start + 1] !== 0xda; ) {
    const marker = file[start + 1];
    if (marker === 0xff) {
      start++; // padding
      continue;
    }
    const end = start + 2 + file.readUInt16BE(start + 2);
    yield { marker, start, end };
    start = end;
  }
}

function exifInJpeg(file) {
  for (const { marker, start, end } of jpegSegments(file)) {
    const contents = file.subarray(start + 4, end);
    if (marker === 0xe1 && contents.subarray(0, 6).equals(EXIF_HEADER)) return contents.subarray(6);
  }
}

function jpegSize(file) {
  for (const { marker, start } of jpegSegments(file)) {
    const isFrame = marker >= 0xc0 && marker <= 0xc2;
    if (isFrame) return { width: file.readUInt16BE(start + 7), height: file.readUInt16BE(start + 5) };
  }
  throw new Error('Not a JPEG');
}

// Where the JFIF segment (APP0) ends, which has to come first.
function jfifEnd(file) {
  const first = jpegSegments(file).next().value;
  return first.marker === 0xe0 ? first.end : 2;
}

function jpegSegment(exif) {
  const start = Buffer.from([0xff, 0xe1, 0, 0]);
  start.writeUInt16BE(2 + EXIF_HEADER.length + exif.length, 2);
  return [start, EXIF_HEADER, exif];
}

const BYTE = 1;
const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const SIZES = { [BYTE]: 1, [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8 };

/**
 * Reads the TIFF structure of an EXIF block, or of a whole TIFF file: its numbers, directories and entries. Throws if it
 * isn't TIFF, and any of these throws on reading a number outside the block.
 */
function readTiff(exif) {
  const view = new DataView(exif.buffer, exif.byteOffset, exif.length);
  const byteOrder = exif.toString('latin1', 0, 2);
  if (byteOrder !== 'II' && byteOrder !== 'MM') throw new RangeError('Unknown byte order');
  const littleEndian = byteOrder === 'II';
  const short = (at) => view.getUint16(at, littleEndian);
  const long = (at) => view.getUint32(at, littleEndian);
  if (short(2) !== 42) throw new RangeError('Not TIFF');

  // Where each entry of the directory at `start` is, by its tag, and where the directory ends.
  function readDirectory(start) {
    const end = start + 2 + short(start) * 12;
    const entries = new Map();
    for (let entry = start + 2; entry < end; entry += 12) entries.set(short(entry), entry);
    return { entries, end };
  }

  // The numbers in an entry of one of `types`.
  function readNumbers(entry, types = [SHORT, LONG]) {
    if (entry === undefined) return [];
    const type = short(entry + 2);
    if (!types.includes(type)) throw new RangeError('Not the right kind of number');
    const read = { [BYTE]: (at) => view.getUint8(at), [SHORT]: short, [LONG]: long, [RATIONAL]: (at) => long(at) / long(at + 4) }[type];
    const count = long(entry + 4);
    if (count > 0xffff) throw new RangeError('Too many numbers'); // a damaged TIFF could claim as many as it has bytes
    const start = startOf(entry);
    return Array.from({ length: count }, (_, i) => read(start + i * SIZES[type]));
  }

  // The text in an entry, which a zero byte ends, up to its first 1000 bytes.
  function readText(entry) {
    if (entry === undefined) return undefined;
    if (short(entry + 2) !== ASCII) throw new RangeError('Not text');
    const start = startOf(entry);
    return exif.toString('utf8', start, start + Math.min(long(entry + 4), 1000)).split('\0')[0];
  }

  // Where an entry's value is: in the entry itself if it fits in 4 bytes, or else where that says.
  function startOf(entry) {
    return long(entry + 4) * SIZES[short(entry + 2)] <= 4 ? entry + 8 : long(entry + 8);
  }

  return { view, littleEndian, short, long, readDirectory, readNumbers, readText };
}

/**
 * What the camera recorded, from an EXIF block: { iso, focalLength (mm), aperture (the f-number), exposureTime (sec) }.
 * Each is left out if it's missing or isn't a positive number; all are if the block is null or malformed.
 */
function readCameraInfo(exif) {
  if (!exif) return {};
  try {
    const { long, readDirectory, readNumbers } = readTiff(exif);
    const [detailsDirectory] = readNumbers(readDirectory(long(4)).entries.get(0x8769));
    if (detailsDirectory === undefined) return {};
    const { entries } = readDirectory(detailsDirectory);
    const read = (tag, types) => readNumbers(entries.get(tag), types)[0];
    const iso = read(0x8827); // ISOSpeedRatings
    const values = {
      // 65535 also stands for anything above it, which is in ISOSpeed or RecommendedExposureIndex instead.
      iso: iso === 0xffff ? read(0x8833) || read(0x8832) || iso : iso,
      focalLength: read(0x920a, [RATIONAL]),
      aperture: read(0x829d, [RATIONAL]), // FNumber
      exposureTime: read(0x829a, [RATIONAL]),
    };
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value > 0 && Number.isFinite(value)));
  } catch {
    return {}; // an offset outside the block, or an entry that isn't the number it should be
  }
}

/**
 * What the camera recorded, from the bytes of a TIFF file: readCameraInfo()'s fields, and { make, model, lens, dateTaken,
 * latitude, longitude, altitude }, as in raw.js. Each is left out if it's missing, and once one can't be read, the ones
 * after it are too. They are as the file has them, so they can be anything.
 */
function readCameraDetails(file) {
  const details = readCameraInfo(file);
  try {
    const { long, readDirectory, readNumbers, readText } = readTiff(file);
    const main = readDirectory(long(4)).entries;
    details.make = readText(main.get(0x010f));
    details.model = readText(main.get(0x0110));
    const [shotDirectory] = readNumbers(main.get(0x8769));
    if (shotDirectory !== undefined) {
      const { entries } = readDirectory(shotDirectory);
      details.dateTaken = readText(entries.get(0x9003)); // DateTimeOriginal
      details.lens = readText(entries.get(0xa434)); // LensModel
    }
    const [gpsDirectory] = readNumbers(main.get(0x8825));
    if (gpsDirectory !== undefined) {
      const { entries } = readDirectory(gpsDirectory);
      const readAngle = (referenceTag, tag) => {
        const [degrees, minutes, seconds] = readNumbers(entries.get(tag), [RATIONAL]);
        const sign = { N: 1, E: 1, S: -1, W: -1 }[readText(entries.get(referenceTag))];
        return sign * (degrees + minutes / 60 + seconds / 3600);
      };
      details.latitude = readAngle(1, 2);
      details.longitude = readAngle(3, 4);
      const [altitude] = readNumbers(entries.get(6), [RATIONAL]);
      const [isBelowSea] = readNumbers(entries.get(5), [BYTE]);
      details.altitude = isBelowSea ? -altitude : altitude;
    }
  } catch {
    // Not TIFF, an offset outside the file, or an entry that isn't what it should be.
  }
  return Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
}

/**
 * A new EXIF block of a photo's camera `details`, readCameraDetails()'s fields, for insertExif(), or null if there are none.
 * They come from any file, so each is left out unless it's one a camera could record, and nothing else is written.
 */
function writeExif(details) {
  const { make, model, lens, dateTaken, latitude, longitude, altitude } = details;
  const iso = isRecorded(details.iso) ? Math.round(details.iso) : 0;
  const isDate = /^(?!0000)\d{4}:(0[1-9]|1[0-2]):(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(dateTaken);
  // A camera that hasn't found its place yet can say it's at 0, 0.
  const hasPlace = isWithin(latitude, 90) && isWithin(longitude, 180) && (latitude !== 0 || longitude !== 0);
  const hasAltitude = isWithin(altitude, MOST);

  const shotAt = 8; // after the header
  const shot = directory(shotAt, [
    [0x829a, RATIONAL, fraction(details.exposureTime)],
    [0x829d, RATIONAL, fraction(details.aperture)], // FNumber
    [0x8827, SHORT, iso && numbers(2, Math.min(iso, 0xffff))], // ISOSpeedRatings
    [0x8833, LONG, iso > 0xffff && numbers(4, iso)], // ISOSpeed
    [0x9003, ASCII, isDate && text(dateTaken)], // DateTimeOriginal
    [0x920a, RATIONAL, fraction(details.focalLength)],
    [0xa002, LONG, numbers(4, 0)], // PixelXDimension, which insertExif() corrects, as it does the next one
    [0xa003, LONG, numbers(4, 0)], // PixelYDimension
    [0xa434, ASCII, text(lens)], // LensModel
  ]);
  const gpsAt = shotAt + shot.length;
  const gps = !hasPlace ? Buffer.alloc(0) : directory(gpsAt, [
    [1, ASCII, text(latitude < 0 ? 'S' : 'N')],
    [2, RATIONAL, angle(latitude)],
    [3, ASCII, text(longitude < 0 ? 'W' : 'E')],
    [4, RATIONAL, angle(longitude)],
    [5, BYTE, hasAltitude && numbers(1, altitude < 0 ? 1 : 0)], // 1 is below sea level
    [6, RATIONAL, hasAltitude && numbers(4, Math.round(Math.abs(altitude) * 1000), 1000)],
  ]);
  const mainAt = gpsAt + gps.length;
  const main = directory(mainAt, [
    [0x010f, ASCII, text(make)],
    [0x0110, ASCII, text(model)],
    [0x0112, SHORT, numbers(2, 1)], // Orientation: upright, because the pixels are already rotated
    [0x8769, LONG, numbers(4, shotAt)],
    [0x8825, LONG, hasPlace && numbers(4, gpsAt)],
  ]);
  const exif = Buffer.concat([Buffer.from('II*\0', 'latin1'), numbers(4, mainAt), shot, gps, main]);
  return Object.keys(readCameraDetails(exif)).length > 0 ? exif : null;
}

// A little-endian directory at `at` in its block, of the entries ([tag, type, value's bytes], in order of tag) that have a
// value, with the values too long for them after it.
function directory(at, entries) {
  const written = entries.filter(([, , bytes]) => bytes);
  const table = Buffer.alloc(2 + written.length * 12 + 4);
  table.writeUInt16LE(written.length);
  const parts = [table];
  let end = at + table.length;
  for (const [i, [tag, type, bytes]] of written.entries()) {
    const entry = 2 + i * 12;
    table.writeUInt16LE(tag, entry);
    table.writeUInt16LE(type, entry + 2);
    table.writeUInt32LE(bytes.length / SIZES[type], entry + 4);
    if (bytes.length <= 4) bytes.copy(table, entry + 8);
    else {
      table.writeUInt32LE(end, entry + 8);
      parts.push(bytes, Buffer.alloc(bytes.length % 2)); // everything starts at an even offset
      end += bytes.length + (bytes.length % 2);
    }
  }
  return Buffer.concat(parts);
}

/** More than any camera records of anything, whose thousandths still fit in 32 bits. */
const MOST = 4e6;
const isWithin = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit;
const isRecorded = (value) => isWithin(value, MOST) && value > 1e-9;

// Whole numbers of `size` bytes each.
function numbers(size, ...values) {
  const bytes = Buffer.alloc(size * values.length);
  values.forEach((value, i) => bytes.writeUIntLE(value, i * size, size));
  return bytes;
}

// A name or a date, or null if it's empty. Cut, as EXIF too big for a JPEG would be left out whole.
function text(value) {
  const written = typeof value === 'string' && value.replace(/\p{Cc}/gu, '').trim().slice(0, 200);
  return written ? Buffer.from(`${written}\0`) : null;
}

// 1/N, as cameras write a shutter speed under a second, unless that's over 2% off, such as for 0.8. Then in thousandths.
function fraction(value) {
  if (!isRecorded(value)) return null;
  const n = Math.round(1 / value);
  return value < 1 && Math.abs(n * value - 1) < 0.02 ? numbers(4, 1, n) : numbers(4, Math.round(value * 1000), 1000);
}

// Degrees, minutes and seconds, to a ten-thousandth of a second (3 mm).
function angle(degrees) {
  const total = Math.round(Math.abs(degrees) * 36e6);
  return numbers(4, Math.floor(total / 36e6), 1, Math.floor(total / 6e5) % 60, 1, total % 6e5, 1e4);
}

/**
 * A copy of `original` that's right for an upright sRGB file of this size, or null if it's malformed. Only changes bytes
 * in place, because moving any would break camera makers' private data, which relies on fixed offsets.
 */
function correctExif(original, { width, height }) {
  const exif = Buffer.from(original);
  try {
    const { view, littleEndian, short, long, readDirectory, readNumbers } = readTiff(exif);
    const correct = (entry, value) => {
      if (entry === undefined) return;
      if (readNumbers(entry).length !== 1) throw new RangeError('Not a single number');
      if (short(entry + 2) === SHORT) view.setUint16(entry + 8, value, littleEndian);
      else view.setUint32(entry + 8, value, littleEndian);
    };

    const main = readDirectory(long(4));

    // The thumbnail still shows the unedited photo. It's a JPEG, or strips of pixels.
    const thumbnailDirectory = long(main.end);
    if (thumbnailDirectory !== 0) {
      const { entries } = readDirectory(thumbnailDirectory);
      for (const [offsetsTag, lengthsTag] of [[0x0201, 0x0202], [0x0111, 0x0117]]) {
        const lengths = readNumbers(entries.get(lengthsTag));
        // fill() throws if a length is missing or the thumbnail isn't inside the block.
        readNumbers(entries.get(offsetsTag)).forEach((offset, i) => exif.fill(0, offset, offset + lengths[i]));
      }
      view.setUint32(main.end, 0, littleEndian);
    }

    correct(main.entries.get(0x0100), width); // ImageWidth, which some phones write
    correct(main.entries.get(0x0101), height); // ImageLength
    correct(main.entries.get(0x0112), 1); // Orientation: upright, because the pixels are already rotated
    const [detailsDirectory] = readNumbers(main.entries.get(0x8769));
    if (detailsDirectory !== undefined) {
      const { entries } = readDirectory(detailsDirectory);
      correct(entries.get(0xa001), 1); // ColorSpace: sRGB
      correct(entries.get(0xa002), width); // PixelXDimension
      correct(entries.get(0xa003), height); // PixelYDimension
      try {
        const related = readDirectory(...readNumbers(entries.get(0xa005))).entries;
        correct(related.get(0x1001), width); // RelatedImageWidth, which Canon writes
        correct(related.get(0x1002), height); // RelatedImageLength
      } catch {
        // No Interoperability directory, or one that can't be read, so it says no size.
      }
    }
    return exif;
  } catch {
    return null; // not TIFF, an offset outside the block, or an entry that isn't the number it should be
  }
}

module.exports = { extractExif, insertExif, readCameraDetails, readCameraInfo, writeExif };
