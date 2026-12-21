// Carries a photo's EXIF (date, camera, GPS and so on) over to its exported file, which the browser encodes without it.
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

const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;

/**
 * Reads the TIFF structure of an EXIF block: its numbers, directories and entries. Throws if it isn't TIFF, and any of
 * these throws on reading outside the block.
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

  // The numbers in an entry of one of `types`, which holds them itself if they fit in 4 bytes, or else says where they are.
  function readNumbers(entry, types = [SHORT, LONG]) {
    if (entry === undefined) return [];
    const type = short(entry + 2);
    if (!types.includes(type)) throw new RangeError('Not the right kind of number');
    const size = { [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8 }[type];
    const read = { [SHORT]: short, [LONG]: long, [RATIONAL]: (at) => long(at) / long(at + 4) }[type];
    const count = long(entry + 4);
    const start = count * size <= 4 ? entry + 8 : long(entry + 8);
    return Array.from({ length: count }, (_, i) => read(start + i * size));
  }

  return { view, littleEndian, short, long, readDirectory, readNumbers };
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
    const values = {
      // shortcut: above ISO 65535 cameras write 65535 here and the real value in ISOSpeed (0x8833), read that if users shoot that high.
      iso: read(0x8827), // ISOSpeedRatings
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

module.exports = { extractExif, insertExif, readCameraInfo };
