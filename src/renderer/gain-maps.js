// Reads the lens-shading maps that phones store in a DNG, as the GainMap opcodes of its opcode lists, for demosaic.wgsl.

const GAIN_MAP = 9; // its opcode ID
const GAIN_MAP_HEADER = 76; // the bytes before its gains
const COLOURS = 3;
// Every pixel goes through every map, so a damaged file with thousands could hang the GPU. Phones store 4, one for each
// place of the Bayer pattern.
const MAX_MAPS = 16;
// Of each list, so that both together fit the 128 MB that WebGPU always lets a shader read as one buffer.
const MAX_GAINS = 2 ** 24;

/**
 * The GainMaps of a raw, as raw.js gives it, in the order they apply. The bytes come from any file, so a list that is cut
 * short ends there, and a map that makes no sense is left out. Each map is:
 * - list: 2 if it applies to the sensor's values, or 3 if to the three colours they were developed into.
 * - topLeft, bottomRight, pitch: it applies to every pitch-th [row, column] from topLeft up to, but not at, bottomRight.
 * - planes: the first of the colours it applies to, and the one after its last.
 * - points, gains: its grid's [rows, columns], and the gains there, `mapPlanes` for each point in turn.
 * - start, step: where pixel 0 is on the grid, and how far apart pixels are, both [down, across].
 */
export function readGainMaps({ width, height, opcodeList2, opcodeList3 }) {
  return [readList(opcodeList2, 2, width, height), readList(opcodeList3, 3, width, height)].flat();
}

function readList(bytes, list, width, height) {
  const maps = [];
  if (!bytes || bytes.length < 4) return maps;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length); // big-endian, whatever the file is
  const count = view.getUint32(0);
  let gainsLeft = MAX_GAINS;
  for (let i = 0, at = 4; i < count && at + 16 <= bytes.length && maps.length < MAX_MAPS; i++) {
    const [id, size] = [view.getUint32(at), view.getUint32(at + 12)]; // its version and flags are in between
    const start = at + 16;
    at = start + size;
    // shortcut: other opcodes are skipped, also those not marked optional, add them (WarpRectilinear and FixVignetteRadial
    // first) when lens corrections come to Magenta.
    if (id !== GAIN_MAP || at > bytes.length) continue;
    const map = readGainMap(new DataView(bytes.buffer, bytes.byteOffset + start, size), width, height);
    if (!map || map.gains.length > gainsLeft) continue;
    gainsLeft -= map.gains.length;
    maps.push({ list, ...map });
  }
  return maps;
}

function readGainMap(view, width, height) {
  if (view.byteLength < GAIN_MAP_HEADER) return null;
  const [top, left, bottom, right, plane, planes, rowPitch, columnPitch, rows, columns] = Array.from({ length: 10 }, (_, i) => view.getUint32(i * 4));
  const mapPlanes = view.getUint32(72);
  const count = rows * columns * mapPlanes;
  if (!count || !rowPitch || !columnPitch || GAIN_MAP_HEADER + count * 4 > view.byteLength) return null;
  const gains = Float32Array.from({ length: count }, (_, i) => view.getFloat32(GAIN_MAP_HEADER + i * 4));
  // The grid's spacing and origin are fractions of the photo's visible area, in which a pixel is at its middle. Those of a
  // single point mean nothing, and may be 0.
  const along = (points, pixels, spacing, origin) => (points === 1 ? [0, 0] : [(0.5 / pixels - origin) / spacing, 1 / (pixels * spacing)]);
  const down = along(rows, height, view.getFloat64(40), view.getFloat64(56));
  const across = along(columns, width, view.getFloat64(48), view.getFloat64(64));
  if (![...down, ...across].every((value) => Number.isFinite(Math.fround(value)))) return null;
  if (!gains.every((gain) => gain >= 0 && gain < Infinity)) return null;
  return {
    topLeft: [top, left],
    bottomRight: [bottom, right],
    pitch: [rowPitch, columnPitch],
    planes: [plane, Math.min(plane + planes, COLOURS)],
    points: [rows, columns],
    start: [down[0], across[0]],
    step: [down[1], across[1]],
    mapPlanes,
    gains,
  };
}
