// Reads TIFF files, which Chromium can't, and the ICC profiles in them. It runs in decode-worker.js, and in Node for its
// unit tests. After the TIFF 6.0 and ICC.1 specs.

// The unit tests may run on Node 22, which has no Float16Array.
const Pixels = globalThis.Float16Array ?? Float32Array;

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// From XYZ to linear Rec.709, after a Bradford adaptation from the D50 white of ICC profiles to Rec.709's D65.
const XYZ_D50_TO_REC709 = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427];

const [LZW, DEFLATE, OLD_DEFLATE, PACK_BITS] = [5, 8, 32946, 32773]; // Compression
const [WHITE_IS_ZERO, BLACK_IS_ZERO, RGB, PALETTE, CMYK] = [0, 1, 2, 3, 5]; // PhotometricInterpretation

/**
 * Reads the first image in a TIFF file's `bytes`. Throws if it can't. The error's `cause` is
 * { reason: 'unsupported-tiff', kind } for a kind of TIFF this doesn't read, { reason: 'too-large', limit } if a side is
 * longer than `maxSide`, or undefined.
 * @returns {Promise<{ width: number, height: number, pixels: Float16Array, matrix: number[], orientation: number }>}
 * `pixels` are linear RGBA from 0 to 1, not premultiplied, as stored: `orientation` (1 to 8, as in EXIF) says how they turn
 * upright, and `matrix` (3 × 3, row by row) takes their colours to linear Rec.709.
 */
export async function readTiff(bytes, maxSide = Infinity) {
  const { numbers, block, littleEndian } = readDirectory(bytes);
  const number = (tag, missing) => numbers(tag)[0] ?? missing;

  const [width, height] = [number(256), number(257)];
  const bits = numbers(258)[0] ?? 1;
  const compression = number(259, 1);
  const photometric = number(262);
  const samples = number(277, 1);
  const predictor = [LZW, DEFLATE, OLD_DEFLATE].includes(compression) ? number(317, 1) : 1;
  const sampleFormat = number(339, 1);
  if (photometric === CMYK) refuse('CMYK');
  if (compression === 6 || compression === 7) refuse('JPEG-compressed');
  if (sampleFormat === 3) refuse('floating point');
  if (photometric === PALETTE) refuse('palette');
  if (bits === 1) refuse('1-bit');
  const colours = { [WHITE_IS_ZERO]: 1, [BLACK_IS_ZERO]: 1, [RGB]: 3 }[photometric];
  check(width > 0 && height > 0 && samples >= colours && sampleFormat === 1);
  check((bits === 8 || bits === 16) && numbers(258).every((each) => each === bits));
  check(predictor === 1 || predictor === 2);
  check(number(266, 1) === 1); // FillOrder: a file can store each byte's bits backwards
  if (Math.max(width, height) > maxSide) throw new Error('Photo too large', { cause: { reason: 'too-large', limit: maxSide } });

  // Tiles, or strips, which are tiles as wide as the image, but the last one ends with it. In a planar file each holds one
  // sample of its pixels, and those of the first sample come first.
  const tiled = numbers(324).length > 0;
  const [offsets, lengths] = tiled ? [numbers(324), numbers(325)] : [numbers(273), numbers(279)];
  const [blockWidth, blockHeight] = tiled ? [number(322), number(323)] : [width, Math.min(number(278, height), height)];
  check(blockWidth > 0 && blockHeight > 0);
  const [across, down] = [Math.ceil(width / blockWidth), Math.ceil(height / blockHeight)];
  const planar = number(284, 1) === 2;
  const step = planar ? 1 : samples;
  const readBlock = async (index, rows) => {
    const count = blockWidth * rows * step;
    const unpacked = await unpack(block(offsets[index], lengths[index]), compression, (count * bits) / 8);
    const levels = bits === 8 ? unpacked : words(unpacked, littleEndian);
    if (predictor === 2) undoPredictor(levels, blockWidth * step, step);
    return levels;
  };

  // What the samples after the colours are: 1 for alpha that the colours are already multiplied by, 2 for alpha they aren't.
  const alphaIndex = numbers(338).findIndex((kind) => kind === 1 || kind === 2);
  const premultiplied = numbers(338)[alphaIndex] === 1;
  const alphaSample = colours + alphaIndex;
  check(alphaIndex === -1 || alphaSample < samples);
  const white = 2 ** bits - 1;
  const { curves, matrix } = readProfile(Uint8Array.from(numbers(34675)));
  const tables = curves.map((curve) =>
    Float32Array.from({ length: white + 1 }, (_, level) => {
      const linear = curve((photometric === WHITE_IS_ZERO ? white - level : level) / white);
      return linear > 0 ? Math.min(linear, 1) : 0;
    }),
  );

  const pixels = new Pixels(width * height * 4);
  for (let row = 0; row < down; row++) {
    const top = row * blockHeight;
    const rows = tiled ? blockHeight : Math.min(blockHeight, height - top);
    for (let column = 0; column < across; column++) {
      const left = column * blockWidth;
      const index = row * across + column;
      const planes = [];
      for (let plane = 0; plane < (planar ? samples : 1); plane++) planes.push(await readBlock(plane * across * down + index, rows));
      // The levels of sample `i`, from the block's first pixel; the next pixel's is `step` later.
      const sample = (i) => (planar ? planes[i] : planes[0].subarray(i));
      const [red, green, blue] = colours === 3 ? [sample(0), sample(1), sample(2)] : [sample(0), sample(0), sample(0)];
      const alphas = alphaIndex === -1 ? null : sample(alphaSample);
      for (let y = 0; y < Math.min(rows, height - top); y++) {
        let from = y * blockWidth * step;
        let to = ((top + y) * width + left) * 4;
        for (let x = Math.min(blockWidth, width - left); x > 0; x--, from += step, to += 4) {
          const alpha = alphas ? alphas[from] : white;
          const level = (levels) => (premultiplied && alpha > 0 ? Math.min(Math.round((levels[from] * white) / alpha), white) : levels[from]);
          pixels[to] = tables[0][level(red)];
          pixels[to + 1] = tables[1][level(green)];
          pixels[to + 2] = tables[2][level(blue)];
          pixels[to + 3] = alpha / white;
        }
      }
    }
  }
  const orientation = number(274, 1);
  return { width, height, pixels, matrix, orientation: orientation >= 1 && orientation <= 8 ? orientation : 1 };
}

function refuse(kind) {
  throw new Error(`${kind} TIFF`, { cause: { reason: 'unsupported-tiff', kind } });
}

function check(isReadable) {
  if (!isReadable) throw new Error('Damaged, or not a TIFF this reads');
}

// The first directory of tags. `numbers(tag)` gives a tag's whole numbers, none if it's missing, and `block(offset, length)`
// a part of the file. Both throw outside the file.
function readDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteOrder = view.getUint16(0);
  check(byteOrder === 0x4949 || byteOrder === 0x4d4d); // II or MM
  const littleEndian = byteOrder === 0x4949;
  const short = (at) => view.getUint16(at, littleEndian);
  const long = (at) => view.getUint32(at, littleEndian);
  check(short(2) === 42);

  const start = long(4);
  const entries = new Map();
  for (let entry = start + 2; entry < start + 2 + short(start) * 12; entry += 12) entries.set(short(entry), entry);

  function numbers(tag) {
    const entry = entries.get(tag);
    if (entry === undefined) return [];
    const type = short(entry + 2);
    const [size, read] = { 1: [1, (at) => view.getUint8(at)], 3: [2, short], 4: [4, long], 7: [1, (at) => view.getUint8(at)] }[type];
    const count = long(entry + 4);
    const at = count * size <= 4 ? entry + 8 : long(entry + 8);
    check(at + count * size <= bytes.length);
    return Array.from({ length: count }, (_, i) => read(at + i * size));
  }

  function block(offset, length) {
    check(offset + length <= bytes.length);
    return bytes.subarray(offset, offset + length);
  }
  return { numbers, block, littleEndian };
}

// The first `size` bytes that `packed` holds.
async function unpack(packed, compression, size) {
  const unpacked = { 1: () => packed, [LZW]: unpackLzw, [DEFLATE]: inflate, [OLD_DEFLATE]: inflate, [PACK_BITS]: unpackBits }[compression];
  check(unpacked);
  const bytes = await unpacked(packed, size);
  check(bytes.length >= size);
  return bytes.subarray(0, size);
}

async function inflate(packed, size) {
  const bytes = new Uint8Array(size);
  let at = 0;
  for await (const chunk of new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))) {
    bytes.set(chunk.subarray(0, size - at), at);
    at += chunk.length;
    if (at >= size) break;
  }
  return bytes.subarray(0, at);
}

function unpackBits(packed, size) {
  const bytes = new Uint8Array(size);
  let at = 0;
  for (let from = 0; from < packed.length && at < size; ) {
    const count = packed[from++];
    if (count < 128) {
      bytes.set(packed.subarray(from, from + Math.min(count + 1, size - at)), at);
      at += count + 1;
      from += count + 1;
    } else if (count > 128) {
      bytes.fill(packed[from++], at, at + 257 - count);
      at += 257 - count;
    }
  }
  return bytes.subarray(0, at);
}

function unpackLzw(packed, size) {
  const bytes = new Uint8Array(size);
  // Each code from 258 stands for bytes that were already unpacked: where they start and how many there are.
  const [starts, lengths] = [new Uint32Array(4096), new Uint32Array(4096)];
  let held = 0, heldBits = 0;
  let next = 0, width = 9; // the next code to define, 0 before the first Clear code, and the bits in a code
  let at = 0, last = 0; // where the next bytes go, and where the last code's went, the same after a Clear code
  for (let from = 0; from < packed.length; from++) { // measured: a quarter faster than for…of
    held = (held << 8) | packed[from];
    heldBits += 8;
    if (heldBits < width) continue;
    heldBits -= width;
    const code = held >> heldBits;
    held &= (1 << heldBits) - 1;
    if (code === 256) {
      [next, width, last] = [258, 9, at];
      continue;
    }
    if (code === 257 || at >= size) break;
    check(next > 0);
    // The last code's bytes and one more, the first of this code's, which may be that very code.
    if (at > last) {
      starts[next] = last;
      lengths[next++] = at - last + 1;
    }
    last = at;
    if (code < 256) bytes[at++] = code;
    else {
      check(code < next);
      for (let copy = starts[code], end = copy + lengths[code]; copy < end; ) bytes[at++] = bytes[copy++];
    }
    if (next === (1 << width) - 1 && width < 12) width++;
  }
  return bytes.subarray(0, at);
}

function words(bytes, littleEndian) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const levels = new Uint16Array(bytes.length / 2);
  for (let i = 0; i < levels.length; i++) levels[i] = view.getUint16(i * 2, littleEndian);
  return levels;
}

// Each sample was stored as its difference from the one `step` before it in its row.
function undoPredictor(levels, rowLength, step) {
  for (let start = 0; start < levels.length; start += rowLength) {
    for (let i = start + step; i < start + rowLength; i++) levels[i] += levels[i - step];
  }
}

// The colours of an ICC profile: a function per channel from a level, 0 to 1, to its linear value, and the matrix from those
// to linear Rec.709. Without a profile they are sRGB.
// shortcut: only profiles of a matrix and curves, or of a grey's curve, are read; the others, which use lookup tables, count
// as sRGB. Read their tables if users open TIFFs that have them.
function readProfile(bytes) {
  try {
    const view = new DataView(bytes.buffer);
    const name = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
    const fixed = (at) => view.getInt32(at) / 65536;
    const tags = new Map();
    for (let i = 0; i < view.getUint32(128); i++) tags.set(name(132 + i * 12), view.getUint32(136 + i * 12));
    check(name(20) === 'XYZ ');
    if (tags.has('kTRC')) return { curves: new Array(3).fill(readCurve(view, tags.get('kTRC'))), matrix: IDENTITY };
    const curves = ['rTRC', 'gTRC', 'bTRC'].map((tag) => readCurve(view, tags.get(tag)));
    const primaries = ['rXYZ', 'gXYZ', 'bXYZ'].map((tag) => [8, 12, 16].map((at) => fixed(tags.get(tag) + at)));
    const matrix = IDENTITY.map((_, i) => {
      const row = Math.floor(i / 3) * 3;
      return primaries[i % 3].reduce((sum, value, k) => sum + XYZ_D50_TO_REC709[row + k] * value, 0);
    });
    // sRGB's own primaries come out a little off, as profiles round them.
    const isRec709 = matrix.every((value, i) => Math.abs(value - IDENTITY[i]) < 0.005);
    return { curves, matrix: isRec709 ? IDENTITY : matrix };
  } catch {
    return { curves: new Array(3).fill(decodeSrgb), matrix: IDENTITY }; // none, damaged or another kind
  }
}

function readCurve(view, at) {
  const fixed = (i) => view.getInt32(at + 12 + i * 4) / 65536;
  if (view.getUint32(at) === 0x70617261) {
    // 'para': (a x + b)^g + e from d up, and c x + f below it. The simpler types leave some of these out.
    const [g, ...rest] = Array.from({ length: [1, 3, 4, 5, 7][view.getUint16(at + 8)] }, (_, i) => fixed(i));
    const [a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = rest;
    if (rest.length === 2 || rest.length === 3) return (x) => (x >= -b / a ? (a * x + b) ** g : 0) + c;
    return (x) => (x >= d ? (a * x + b) ** g + e : c * x + f);
  }
  check(view.getUint32(at) === 0x63757276); // 'curv'
  const count = view.getUint32(at + 8);
  if (count === 0) return (x) => x;
  if (count === 1) return (x) => x ** (view.getUint16(at + 12) / 256);
  const table = Array.from({ length: count }, (_, i) => view.getUint16(at + 12 + i * 2) / 65535);
  return (x) => {
    const below = Math.min(Math.floor(x * (count - 1)), count - 2);
    return table[below] + (table[below + 1] - table[below]) * (x * (count - 1) - below);
  };
}

/** The linear value of an sRGB one, both 0 to 1. */
export function decodeSrgb(value) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
