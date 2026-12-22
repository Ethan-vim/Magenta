// Reads raws through LibRaw, compiled to WebAssembly (see scripts/libraw/). It runs in decode-worker.js, and in Node for its
// unit tests.
import { readGainMaps } from './gain-maps.js';
import createLibRaw from './vendor/libraw.js';
import { asShot } from './white-balance.js';

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** What every Raw photo starts at instead of 0, or it would look soft and speckled. */
const DEFAULTS = { sharpeningAmount: 40, noiseReductionColor: 25 };
// EXIF's Orientation for each of LibRaw's: 1 mirrors it across, 2 mirrors it down and 4 swaps the two.
const ORIENTATIONS = [1, 2, 4, 3, 5, 8, 6, 7];

/**
 * Everything LibRaw knows of the raw in a file's `bytes`:
 * - refused: why it can't be read, if so: 'jpeg-xl', 'layout' or 'unreadable'. Then only the camera details may be there.
 * - layout: 'bayer', 'x-trans', 'linear' (every pixel has all three colours) or 'monochrome'.
 * - width, height, values: the visible area's sensor values, a Uint16Array: 1 per pixel, or 4 for a linear raw, the last unused.
 * - patternSize, pattern: a Bayer or X-Trans sensor's square of colours, row by row from the visible area's top left: 0 red,
 *   1 green, 2 blue, 3 a Bayer sensor's second green.
 * - blackSize ([w, h]), black: the levels that repeat over the visible area, as many per pixel as in `values`.
 * - white: the level of a full pixel; linearMax: up to where the camera says each colour is exact, or zeros.
 * - multipliers: As Shot's for red, green, blue and the second green; the daylight ones if the camera recorded none.
 * - xyzToCamera, cameraToSrgb: 3 × 3, row by row, for D65. Missing if LibRaw doesn't know the camera, or it's monochrome.
 *   xyzToCamera is missing too if a DNG's matrix can't be undone. cameraToSrgb takes values that were multiplied, so that
 *   white stays white.
 * - flip: LibRaw's orientation.
 * - opcodeList2, opcodeList3: a DNG's, as Uint8Arrays, or missing.
 * - make, model, lens, iso, exposureTime (s), aperture, focalLength (mm): '' or 0 if unknown. dateTaken, as in EXIF, and
 *   latitude, longitude (°, north and east positive) and altitude (m): missing if unknown.
 */
export async function unpackRaw(bytes) {
  const libRaw = await createLibRaw({ raw: {} });
  const file = libRaw._malloc(bytes.length) >>> 0; // its addresses can pass 2 GB
  if (!file) return { refused: 'unreadable' };
  libRaw.HEAPU8.set(bytes, file);
  libRaw._unpackRaw(file, bytes.length);
  return libRaw.raw;
}

/**
 * Reads the raw in a file's `bytes`. Throws if it can't, or if it isn't one that pipeline.js can develop. The error's
 * `cause` is { reason: 'jpeg-xl-raw', isApple }, { reason: 'raw-layout' } or { reason: 'raw-colours' }, or undefined.
 * Resolves to what unpackRaw() gives, with the smallest of `multipliers` as 1, and with `matrix` and `orientation` as in
 * readTiff(), its `gainMaps`, the photo's `defaults`, and its `cameraDetails` for the main process. Unless it's monochrome,
 * the defaults have the As Shot Temp and Tint, and `camera` has the matrices that whiteBalance() needs.
 */
export async function readRaw(bytes) {
  const raw = await unpackRaw(bytes);
  if (raw.refused === 'jpeg-xl') throw new Error('JPEG XL DNG', { cause: { reason: 'jpeg-xl-raw', isApple: raw.make === 'Apple' } });
  // Damaged too if there is nothing between black and white, or everything would come out infinite.
  if (raw.refused === 'unreadable' || raw.black?.some((level) => level >= raw.white)) throw new Error('Not a raw that LibRaw reads');
  const isMonochrome = raw.layout === 'monochrome';
  if (raw.refused || raw.layout === 'x-trans') throw new Error('Sensor layout', { cause: { reason: 'raw-layout' } });
  if (!isMonochrome && !raw.xyzToCamera) throw new Error('Unknown camera', { cause: { reason: 'raw-colours' } });
  const { xyzToCamera, cameraToSrgb } = raw;
  // shortcut: Nikon's small raws come with the camera's white balance applied, so their As Shot Temp and Tint are wrong, though
  // their colours aren't; have wrapper.cpp give the camera's own multipliers too if someone opens one.
  const smallest = Math.min(...raw.multipliers);
  const { make, model, lens, iso, exposureTime, aperture, focalLength, dateTaken, latitude, longitude } = raw;
  const altitude = raw.altitude || undefined; // LibRaw says 0 if the camera recorded a place without one
  return {
    ...raw,
    multipliers: raw.multipliers.map((multiplier) => multiplier / smallest),
    matrix: isMonochrome ? IDENTITY : cameraToSrgb,
    orientation: ORIENTATIONS[raw.flip],
    gainMaps: readGainMaps(raw),
    cameraDetails: { make, model, lens, iso, exposureTime, aperture, focalLength, dateTaken, latitude, longitude, altitude },
    defaults: isMonochrome ? DEFAULTS : { ...DEFAULTS, ...asShot(raw.multipliers, xyzToCamera) },
    camera: isMonochrome ? undefined : { xyzToCamera, cameraToSrgb },
  };
}
