// Writes TIFF files and ICC profiles for the tests. Written from the TIFF 6.0 and ICC specs, apart from
// src/renderer/tiff.js, so the two can check each other.
const zlib = require('node:zlib');

const SHORT = 3, LONG = 4, UNDEFINED = 7;
const SIZES = { [SHORT]: 2, [LONG]: 4, [UNDEFINED]: 1 };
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
 * replaces what this writes, as { [tag]: [type, values] }, or null to leave one out.
 */
function buildTiff(options, pixelAt) {
  const { width, height, bits = 8, compression = 'none', predictor = false, tile, rowsPerStrip = height } = options;
  const { planar = false, littleEndian = true, orientation, extraSamples = [], icc, tags = {} } = options;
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

  const blocks = [];
  for (const plane of planar ? pixelAt(0, 0).keys() : [null]) {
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
  // An object's whole-number keys come in ascending order, as a directory's tags have to.
  const directory = Object.entries(entries).filter(([, entry]) => entry).map(([tag, [type, values]]) => {
    const value = numbers(values, SIZES[type]);
    const inEntry = value.length <= 4 ? Buffer.concat([value, Buffer.alloc(4 - value.length)]) : numbers([store(value)], 4);
    return Buffer.concat([numbers([Number(tag), type], 2), numbers([values.length], 4), inEntry]);
  });
  const header = Buffer.concat([Buffer.from(littleEndian ? 'II' : 'MM'), numbers([42], 2), numbers([end], 4)]);
  return Buffer.concat([header, ...parts, numbers([directory.length], 2), ...directory, Buffer.alloc(4)]);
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

module.exports = { buildTiff, buildIcc, buildLookupIcc, PRIMARIES, SHORT, LONG };
