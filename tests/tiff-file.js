// Writes TIFF files, ICC profiles and DNG raws for the tests. Written from the TIFF 6.0, ICC and DNG specs, apart from
// src/renderer/tiff.js, so the two can check each other.
const zlib = require('node:zlib');

const BYTE = 1, ASCII = 2, SHORT = 3, LONG = 4, RATIONAL = 5, UNDEFINED = 7, SRATIONAL = 10;
const SIZES = { [BYTE]: 1, [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 4, [UNDEFINED]: 1, [SRATIONAL]: 4 };
const DENOMINATOR = 10000; // of every fraction
const COMPRESSIONS = {
  none: { tag: 1, pack: (bytes) => bytes },
  lzw: { tag: 5, pack: packLzw },
  deflate: { tag: 8, pack: (bytes) => zlib.deflateSync(bytes) },
  packbits: { tag: 32773, pack: packBits },
};

/**
 * A `width` × `height` TIFF whose pixel at (x, y) is `pixelAt(x, y)`, an array of its samples as whole numbers of `bits`.
 * It's in tiles of `tile` ([w, h]), or else in strips of `rowsPerStrip`. `extraSamples` says what each sample after the
 * colours is: 1 for alpha that the colours are already multiplied by, 2 for alpha they aren't. `tags` adds tags, or
 * replaces what this writes, as { [tag]: [type, values] }, or null to leave one out. ASCII's values are a string, and
 * LONG's can be the tags of another directory, which the tag then points to. `packed` is stored as the only strip as it is.
 */
function buildTiff(options, pixelAt) {
  const { width, height, bits = 8, compression = 'none', predictor = false, tile, rowsPerStrip = height } = options;
  const { planar = false, littleEndian = true, orientation, extraSamples = [], icc, tags = {}, packed } = options;
  const samples = pixelAt(0, 0).length;
  const [blockWidth, blockHeight] = tile ?? [width, rowsPerStrip];

  // One tile or strip: all samples of its pixels, or only sample `plane`.
  function block(left, top, plane) {
    const rows = [];
    for (let y = top; y < (tile ? top + blockHeight : Math.min(top + blockHeight, height)); y++) {
      const row = [];
      for (let x = left; x < left + blockWidth; x++) {
        const pixel = x < width && y < height ? pixelAt(x, y) : new Array(samples).fill(7); // a tile's padding
        row.push(...(plane === null ? pixel : [pixel[plane]]));
      }
      const step = plane === null ? samples : 1;
      if (predictor) for (let i = row.length - 1; i >= step; i--) row[i] = (row[i] - row[i - step]) & (2 ** bits - 1);
      rows.push(...row);
    }
    return COMPRESSIONS[compression].pack(numbers(rows, bits / 8));
  }

  function numbers(values, size) {
    const bytes = Buffer.alloc(values.length * size);
    values.forEach((value, i) => (littleEndian ? bytes.writeUIntLE(value, i * size, size) : bytes.writeUIntBE(value, i * size, size)));
    return bytes;
  }

  const blocks = packed ? [packed] : [];
  for (const plane of packed ? [] : planar ? pixelAt(0, 0).keys() : [null]) {
    for (let top = 0; top < height; top += blockHeight) {
      for (let left = 0; left < width; left += blockWidth) blocks.push(block(left, top, plane));
    }
  }
  const parts = [];
  let end = 8; // after the header
  const store = (bytes) => {
    const at = end;
    parts.push(bytes, Buffer.alloc(bytes.length % 2)); // everything starts at an even offset
    end += bytes.length + (bytes.length % 2);
    return at;
  };
  const offsets = blocks.map(store);
  const [offsetsTag, lengthsTag] = tile ? [324, 325] : [273, 279];

  const entries = {
    256: [LONG, [width]],
    257: [LONG, [height]],
    258: [SHORT, new Array(samples).fill(bits)], // BitsPerSample
    259: [SHORT, [COMPRESSIONS[compression].tag]],
    262: [SHORT, [samples - extraSamples.length === 3 ? 2 : 1]], // PhotometricInterpretation: RGB, or grey with 0 as black
    277: [SHORT, [samples]], // SamplesPerPixel
    284: [SHORT, [planar ? 2 : 1]], // PlanarConfiguration
    [offsetsTag]: [LONG, offsets],
    [lengthsTag]: [LONG, blocks.map((bytes) => bytes.length)],
    ...(tile ? { 322: [LONG, [blockWidth]], 323: [LONG, [blockHeight]] } : { 278: [LONG, [rowsPerStrip]] }),
    ...(orientation && { 274: [SHORT, [orientation]] }),
    ...(predictor && { 317: [SHORT, [2]] }),
    ...(extraSamples.length > 0 && { 338: [SHORT, extraSamples] }),
    ...(icc && { 34675: [UNDEFINED, [...icc]] }),
    ...tags,
  };
  const storeDirectory = (entries) => {
    // An object's whole-number keys come in ascending order, as a directory's tags have to.
    const directory = Object.entries(entries).filter(([, entry]) => entry).map(([tag, [type, values]]) => {
      if (type === ASCII) values = [...Buffer.from(`${values}\0`, 'latin1')];
      else if (!Array.isArray(values)) values = [storeDirectory(values)];
      const isFraction = type === RATIONAL || type === SRATIONAL;
      const stored = isFraction ? values.flatMap((value) => [Math.round(value * DENOMINATOR) >>> 0, DENOMINATOR]) : values;
      const value = numbers(stored, SIZES[type]);
      const inEntry = value.length <= 4 ? Buffer.concat([value, Buffer.alloc(4 - value.length)]) : numbers([store(value)], 4);
      return Buffer.concat([numbers([Number(tag), type], 2), numbers([values.length], 4), inEntry]);
    });
    return store(Buffer.concat([numbers([directory.length], 2), ...directory, Buffer.alloc(4)]));
  };
  const start = storeDirectory(entries);
  const header = Buffer.concat([Buffer.from(littleEndian ? 'II' : 'MM'), numbers([42], 2), numbers([start], 4)]);
  return Buffer.concat([header, ...parts]);
}

/**
 * The colours of the camera that buildDng() writes raws of: `matrix` is its ColorMatrix1, from XYZ to what its sensor
 * records, for D65 light, and `neutral` its AsShotNeutral, what the sensor recorded of a grey as a fraction of white.
 */
const CAMERA = { matrix: [0.7, -0.2, -0.05, -0.45, 1.25, 0.22, -0.08, 0.2, 0.6], neutral: [0.5, 1, 0.625] };

/** The colours of Fujifilm's X-Trans filter as a CFAPattern, 6 × 6: 0 red, 1 green, 2 blue. */
const X_TRANS = [...'110112112110201021112110110112021201'].map(Number);

/** What the sensor of CAMERA records of a grey in light whose white point is `white` ([x, y]), as an AsShotNeutral. */
function neutralIn([x, y]) {
  const xyz = [x / y, 1, (1 - x - y) / y];
  const response = [0, 3, 6].map((row) => xyz.reduce((sum, value, c) => sum + CAMERA.matrix[row + c] * value, 0));
  return response.map((value) => value / Math.max(...response));
}

/** What the sensor of CAMERA records of a linear sRGB `colour`, from 0 to 1, in the light that its As Shot is right for. */
function recorded(colour) {
  const { matrix, neutral } = CAMERA;
  const srgbToXyz = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
  const response = ([r, g, b]) => {
    const xyz = [0, 3, 6].map((row) => srgbToXyz[row] * r + srgbToXyz[row + 1] * g + srgbToXyz[row + 2] * b);
    return [0, 3, 6].map((row) => matrix[row] * xyz[0] + matrix[row + 1] * xyz[1] + matrix[row + 2] * xyz[2]);
  };
  const white = response([1, 1, 1]);
  return response(colour).map((value, c) => (value / white[c]) * neutral[c]);
}

/** What the camera recorded, as src/main/exif.js reads it. */
const DETAILS = {
  make: 'Magenta Cameras',
  model: 'M1',
  lens: 'Nifty Thirty-Five',
  iso: 400,
  exposureTime: 1 / 250,
  aperture: 2.8,
  focalLength: 35,
  dateTaken: '2026:03:29 02:30:00',
  latitude: -(33 + 51 / 60 + 30 / 3600),
  longitude: 151 + 12 / 60 + 36 / 3600,
  altitude: -12.5,
};
/** The same, as the tags of a TIFF or DNG, with a maker note that names the camera's serial number. */
const DETAILS_TAGS = {
  271: [ASCII, 'Magenta Cameras'], // Make
  272: [ASCII, 'M1'], // Model
  34665: [LONG, { // the EXIF directory
    33434: [RATIONAL, [1 / 250]], // ExposureTime
    33437: [RATIONAL, [2.8]], // FNumber
    34855: [SHORT, [400]], // ISO
    36867: [ASCII, '2026:03:29 02:30:00'], // DateTimeOriginal
    37386: [RATIONAL, [35]], // FocalLength
    37500: [UNDEFINED, [...Buffer.from('serial number 1234567')]], // MakerNote
    42036: [ASCII, 'Nifty Thirty-Five'], // LensModel
  }],
  34853: [LONG, { // the GPS directory: latitude, longitude, altitude below sea level
    1: [ASCII, 'S'],
    2: [RATIONAL, [33, 51, 30]],
    3: [ASCII, 'E'],
    4: [RATIONAL, [151, 12, 36]],
    5: [BYTE, [1]],
    6: [RATIONAL, [12.5]],
  }],
};

/**
 * A DNG raw of 16 bits whose visible area is `width` × `height`, with the sensor value or values `pixelAt(x, y)` there: 3
 * for a linear raw, 1 for a monochrome one, or for a Bayer or X-Trans one if there is a `cfa`, its CFAPattern, 2 × 2 or 6 × 6.
 * `margins` ([top, left, bottom, right]) are around it. `black` has the levels of a `blackRepeat` ([rows, columns]) pattern.
 * `tags` is buildTiff()'s.
 */
function buildDng(options, pixelAt) {
  const { width, height, margins = [0, 0, 0, 0], black = [0], blackRepeat, white = 65535, cfa, tags = {}, ...rest } = options;
  const [top, left, bottom, right] = margins;
  const isVisible = (x, y) => x >= 0 && y >= 0 && x < width && y < height;
  const masked = pixelAt(0, 0).map(() => 54321);
  const isColour = cfa || masked.length === 3;
  const size = { width: left + width + right, height: top + height + bottom };
  const dngTags = {
    262: [SHORT, [cfa ? 32803 : 34892]], // PhotometricInterpretation: CFA or LinearRaw
    ...DETAILS_TAGS,
    33421: cfa && [SHORT, new Array(2).fill(Math.sqrt(cfa.length))], // CFARepeatPatternDim
    33422: cfa && [BYTE, cfa], // CFAPattern
    50706: [BYTE, [1, 4, 0, 0]], // DNGVersion
    50708: [ASCII, 'Magenta M1'], // UniqueCameraModel
    50713: blackRepeat && [SHORT, blackRepeat], // BlackLevelRepeatDim
    50714: [LONG, black], // BlackLevel
    50717: [LONG, new Array(masked.length).fill(white)], // WhiteLevel
    50721: isColour && [SRATIONAL, CAMERA.matrix], // ColorMatrix1
    50728: isColour && [RATIONAL, CAMERA.neutral], // AsShotNeutral
    50778: isColour && [SHORT, [21]], // CalibrationIlluminant1: D65
    50829: [LONG, [top, left, top + height, left + width]], // ActiveArea
    ...tags,
  };
  const valueAt = (x, y) => (isVisible(x - left, y - top) ? pixelAt(x - left, y - top) : masked);
  return buildTiff({ ...size, bits: 16, ...rest, tags: dngTags }, valueAt);
}

/**
 * An opcode list, as the values of a DNG's OpcodeList2 or OpcodeList3 tag. Each of `opcodes` is a GainMap's settings, or
 * { id, bytes } for another opcode. A GainMap has the `gains` of its `points` ([rows, columns]), of its `mapPlanes` for each
 * in turn. `spacing` and `origin` are fractions of the photo's [height, width]. It covers `area` ([top, left, bottom, right]).
 */
function buildOpcodes(opcodes) {
  const uint32s = (values) => Buffer.concat(values.map(uint32));
  const gainMap = ({ area, plane = 0, planes = 1, pitch = [1, 1], points, spacing = [1, 1], origin = [0, 0], mapPlanes = 1, gains }) => {
    const doubles = Buffer.alloc(32);
    [...spacing, ...origin].forEach((value, i) => doubles.writeDoubleBE(value, i * 8));
    const floats = Buffer.alloc(gains.length * 4);
    gains.forEach((gain, i) => floats.writeFloatBE(gain, i * 4));
    return Buffer.concat([uint32s([...area, plane, planes, ...pitch, ...points]), doubles, uint32(mapPlanes), floats]);
  };
  const stored = opcodes.map(({ id = 9, bytes, ...settings }) => {
    bytes ??= gainMap(settings);
    return Buffer.concat([uint32s([id, 0x01030000, 0, bytes.length]), bytes]); // its version, 1.3, and no flags: not optional
  });
  return [...Buffer.concat([uint32(opcodes.length), ...stored])];
}

// The strings seen so far, by the code of all but their last byte and that byte.
function packLzw(bytes) {
  const [CLEAR, END] = [256, 257];
  const packed = [];
  let held = 0, heldBits = 0; // waiting to fill a byte
  let width, next, table;
  const write = (code) => {
    held = (held << width) | code;
    for (heldBits += width; heldBits >= 8; heldBits -= 8) packed.push((held >> (heldBits - 8)) & 255);
    held &= (1 << heldBits) - 1;
  };
  const clear = () => {
    write(CLEAR);
    [width, next, table] = [9, 258, new Map()];
  };
  width = 9;
  clear();
  let string = null;
  for (const byte of bytes) {
    const longer = string * 256 + byte;
    if (string === null) string = byte;
    else if (table.has(longer)) string = table.get(longer);
    else {
      write(string);
      table.set(longer, next);
      if (next === 4094) clear();
      else if (++next === 1 << width) width++;
      string = byte;
    }
  }
  if (string !== null) write(string);
  if (next + 1 === 1 << width && width < 12) width++;
  write(END);
  if (heldBits > 0) packed.push((held << (8 - heldBits)) & 255);
  return Buffer.from(packed);
}

// Runs of the same byte as one, and the bytes between them as they are, both up to 128 long.
function packBits(bytes) {
  const packed = [];
  const startsRun = (at) => at + 1 < bytes.length && bytes[at] === bytes[at + 1];
  for (let at = 0, end; at < bytes.length; at = end) {
    end = at + 1;
    if (startsRun(at)) {
      while (end - at < 128 && bytes[end] === bytes[at]) end++;
      packed.push(257 - (end - at), bytes[at]);
    } else {
      while (end - at < 128 && end < bytes.length && !startsRun(end)) end++;
      packed.push(end - at - 1, ...bytes.subarray(at, end));
    }
  }
  packed.push(128); // does nothing
  return Buffer.from(packed);
}

/** What an ICC profile stores for each primary: its [X, Y, Z], adapted to D50. */
const PRIMARIES = {
  sRgb: [[0.43607, 0.22249, 0.01392], [0.38515, 0.71687, 0.09708], [0.14307, 0.06061, 0.7141]],
  adobeRgb: [[0.60974, 0.31111, 0.01947], [0.20528, 0.62567, 0.06087], [0.14919, 0.06322, 0.74457]],
  displayP3: [[0.51512, 0.2412, -0.00105], [0.29198, 0.69225, 0.04189], [0.1571, 0.06657, 0.78407]],
  proPhotoRgb: [[0.79767, 0.28804, 0], [0.13519, 0.71188, 0], [0.03134, 0.00009, 0.82491]],
};

/**
 * An ICC profile of `primaries`, with one curve for all three, or of a grey if there are no primaries. `curve` is
 * { gamma }, { table } of 16-bit levels, or { type, values }, a parametric curve. `space` is its connection space.
 */
function buildIcc({ primaries, curve, space = 'XYZ ' }) {
  const curveTag = 'table' in curve ? curveOf(curve.table) : 'gamma' in curve ? curveOf([Math.round(curve.gamma * 256)]) : parametric(curve);
  const tags = primaries
    ? [...primaries.map((xyz, i) => [`${'rgb'[i]}XYZ`, Buffer.concat([text('XYZ \0\0\0\0'), ...xyz.map(fixed)])]), ...['r', 'g', 'b'].map((c) => [`${c}TRC`, curveTag])]
    : [['kTRC', curveTag]];
  return profile(primaries ? 'RGB ' : 'GRAY', space, tags);
}

/** An ICC profile that maps colours through a lookup table instead, such as a printer's. */
const buildLookupIcc = () => profile('RGB ', 'Lab ', [['A2B0', Buffer.from('mft2 and its table', 'latin1')]]);

const text = (string) => Buffer.from(string, 'latin1');
const uint32 = (value) => Buffer.from([value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const fixed = (value) => uint32(Math.round(value * 65536));
const curveOf = (values) => Buffer.concat([text('curv\0\0\0\0'), uint32(values.length), ...values.map((value) => uint32(value).subarray(2))]);
const parametric = ({ type, values }) => Buffer.concat([text('para\0\0\0\0'), Buffer.from([0, type, 0, 0]), ...values.map(fixed)]);

function profile(colours, space, tags) {
  const header = Buffer.alloc(128);
  header.write(`mntr${colours}${space}`, 12, 'latin1');
  header.write('acsp', 36, 'latin1');
  let at = 128 + 4 + tags.length * 12;
  const table = tags.map(([name, bytes]) => {
    const entry = Buffer.concat([text(name), uint32(at), uint32(bytes.length)]);
    at += bytes.length;
    return entry;
  });
  const file = Buffer.concat([header, uint32(tags.length), ...table, ...tags.map(([, bytes]) => bytes)]);
  file.writeUInt32BE(file.length, 0);
  return file;
}

module.exports = { buildTiff, buildDng, buildOpcodes, CAMERA, X_TRANS, neutralIn, SRATIONAL, DETAILS, DETAILS_TAGS, recorded, buildIcc, buildLookupIcc, PRIMARIES, BYTE, ASCII, SHORT, LONG, RATIONAL, UNDEFINED };
