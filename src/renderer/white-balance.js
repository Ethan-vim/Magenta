// White balance: a Raw photo's Temp and Tint as Lightroom has them, after the DNG SDK's model, and the matrix with which the
// develop pass shows any photo's Temp and Tint. Pure, so it's tested in Node.
import { adjustmentsFor, clamp } from './adjustments.js';

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** How many Tint steps a distance of 1 off the Planckian locus is, in CIE 1960 (u, v): Adobe's scale. */
const TINT_SCALE = 3000;
/** The least a camera records of a white, as a fraction of its strongest channel, as in the DNG SDK: a far Tint can go below 0. */
const LEAST_RESPONSE = 0.001;
/** From where a channel counts as clipped, linear: what rounds to level 255. */
const CLIPPED = 0.9955;

/** The menu of light sources, with the Temp and Tint that Lightroom gives each. As Shot's are the photo's own. */
export const LIGHT_SOURCES = [
  { name: 'As Shot' },
  { name: 'Daylight', temp: 5500, tint: 10 },
  { name: 'Cloudy', temp: 6500, tint: 10 },
  { name: 'Shade', temp: 7500, tint: 10 },
  { name: 'Tungsten', temp: 2850, tint: 0 },
  { name: 'Fluorescent', temp: 3800, tint: 21 },
  { name: 'Flash', temp: 5500, tint: 0 },
];

/**
 * Robertson's isotemperature lines (Wyszecki and Stiles, Color Science), which cross the Planckian locus: each one's mireds,
 * the (u, v) where it crosses, and its slope. u at 325 is 0.24792, as the book's 0.24702 is a misprint.
 */
const LINES = [
  [0, 0.18006, 0.26352, -0.24341], [10, 0.18066, 0.26589, -0.25479], [20, 0.18133, 0.26846, -0.26876],
  [30, 0.18208, 0.27119, -0.28539], [40, 0.18293, 0.27407, -0.3047], [50, 0.18388, 0.27709, -0.32675],
  [60, 0.18494, 0.28021, -0.35156], [70, 0.18611, 0.28342, -0.37915], [80, 0.1874, 0.28668, -0.40955],
  [90, 0.1888, 0.28997, -0.44278], [100, 0.19032, 0.29326, -0.47888], [125, 0.19462, 0.30141, -0.58204],
  [150, 0.19962, 0.30921, -0.70471], [175, 0.20525, 0.31647, -0.84901], [200, 0.21142, 0.32312, -1.0182],
  [225, 0.21807, 0.32909, -1.2168], [250, 0.22511, 0.33439, -1.4512], [275, 0.23247, 0.33904, -1.7298],
  [300, 0.2401, 0.34308, -2.0637], [325, 0.24792, 0.34655, -2.4681], [350, 0.25591, 0.34951, -2.9641],
  [375, 0.264, 0.352, -3.5814], [400, 0.27218, 0.35407, -4.3633], [425, 0.28039, 0.35577, -5.3762],
  [450, 0.28863, 0.35714, -6.7262], [475, 0.29685, 0.35823, -8.5955], [500, 0.30505, 0.35907, -11.324],
  [525, 0.3132, 0.35968, -15.628], [550, 0.32129, 0.36011, -23.325], [575, 0.32931, 0.36038, -40.77],
  [600, 0.33724, 0.36051, -116.45],
].map(([mireds, u, v, slope]) => ({ mireds, u, v, du: 1 / Math.hypot(1, slope), dv: slope / Math.hypot(1, slope) }));

/** The isotemperature line `t` of the way from line `i` to the next. */
function lineAt(i, t) {
  const mix = (key) => LINES[i][key] * (1 - t) + LINES[i + 1][key] * t;
  const length = Math.hypot(mix('du'), mix('dv'));
  return { mireds: mix('mireds'), u: mix('u'), v: mix('v'), du: mix('du') / length, dv: mix('dv') / length };
}

/** The white point, as CIE 1931 [x, y], of the light that `temp`, in Kelvin from 2,000 to 50,000, and `tint` are right for. */
export function whitePoint(temp, tint) {
  const mireds = 1e6 / temp;
  const i = LINES.findLastIndex((line) => line.mireds <= mireds);
  const line = lineAt(i, (mireds - LINES[i].mireds) / (LINES[i + 1].mireds - LINES[i].mireds));
  const u = line.u - (line.du * tint) / TINT_SCALE;
  const v = line.v - (line.dv * tint) / TINT_SCALE;
  return [1.5 * u, v].map((value) => value / (u - 4 * v + 2));
}

/**
 * The Temp and Tint, in whole numbers within a raw's ranges, that make neutral what a camera needs `multipliers` for.
 * `xyzToCamera` is its matrix.
 */
export function asShot(multipliers, xyzToCamera) {
  const [X, Y, Z] = transform(inverse(xyzToCamera), multipliers.map((multiplier) => 1 / multiplier));
  const [u, v] = [4 * X, 6 * Y].map((value) => value / (X + 15 * Y + 3 * Z));
  // How far it is from each line, across it: above 0 while the light is warmer than the line's.
  const distances = LINES.map((line) => (v - line.v) * line.du - (u - line.u) * line.dv);
  const past = distances.findIndex((distance) => distance <= 0);
  const i = clamp({ min: 0, max: LINES.length - 2 }, (past < 0 ? LINES.length : past) - 1);
  const line = lineAt(i, clamp({ min: 0, max: 1 }, distances[i] / (distances[i] - distances[i + 1])));
  const tint = -TINT_SCALE * ((u - line.u) * line.du + (v - line.v) * line.dv);
  const [tempRange, tintRange] = adjustmentsFor({ camera: true });
  return { temp: clamp(tempRange, Math.round(1e6 / line.mireds)), tint: clamp(tintRange, Math.round(tint)) + 0 }; // no -0
}

/** LIGHT_SOURCES with the Temp and Tint of each for `photo`, a raw with colours. */
export const lightSources = ({ defaults: { temp, tint } }) => LIGHT_SOURCES.map((source) => ({ temp, tint, ...source }));

/** The name of the first of `photo`'s light sources that has this Temp and Tint, or 'Custom'. */
export function lightSourceOf(photo, { temp, tint }) {
  return lightSources(photo).find((source) => source.temp === temp && source.tint === tint)?.name ?? 'Custom';
}

/**
 * The white balance of `photo` with this Temp and Tint, from how it was developed: a 3 × 3 matrix, row by row, on linear
 * Rec.709 colours, which keeps the brightness of a grey.
 */
export function whiteBalance({ camera, defaults }, { temp, tint }) {
  if (!camera) {
    // shortcut: approximate gains, as a Rendered photo doesn't say what light it was balanced for.
    const [warmth, magenta] = [temp / 100, tint / 100];
    const gains = [(1 + 0.25 * warmth) * (1 + 0.1 * magenta), 1 - 0.2 * magenta, (1 - 0.25 * warmth) * (1 + 0.1 * magenta)];
    return IDENTITY.map((value, i) => (value * gains[i % 3]) / luminance(gains));
  }
  if (temp === defaults.temp && tint === defaults.tint) return IDENTITY; // exactly, so that it's as it was developed
  const { xyzToCamera, cameraToSrgb } = camera;
  const [before, after] = [neutral(defaults.temp, defaults.tint, xyzToCamera), neutral(temp, tint, xyzToCamera)];
  const balanced = cameraToSrgb.map((value, i) => (value * before[i % 3]) / after[i % 3]);
  const back = inverse(cameraToSrgb);
  const columns = [0, 1, 2].map((c) => transform(balanced, [back[c], back[c + 3], back[c + 6]]));
  const matrix = IDENTITY.map((_, i) => columns[i % 3][Math.floor(i / 3)]);
  // A grey can leave Rec.709 here, and what falls below 0 doesn't show.
  const brightness = luminance(transform(matrix, [1, 1, 1]).map((value) => Math.max(value, 0)));
  return matrix.map((value) => value / brightness);
}

/**
 * The Temp and Tint, in whole numbers within the ranges of `photo`, that make a patch of it neutral: `pixels`, each a
 * premultiplied linear [red, green, blue, alpha] from before any Develop settings. Null if any channel of theirs is clipped,
 * as its colour is lost. Neither of the two if they're all black or transparent, which has no colour to make neutral.
 */
export function pickedBalance(photo, pixels) {
  const { camera, defaults } = photo;
  const ownColours = camera ? inverse(camera.cameraToSrgb) : IDENTITY; // what the sensor clipped is a raw's own channels
  const own = pixels.map((pixel) => transform(ownColours, pixel));
  if (own.some((colour, i) => pixels[i][3] > 0 && colour.some((value) => value >= CLIPPED * pixels[i][3]))) return null;
  const [r, g, b] = [0, 1, 2].map((c) => own.reduce((sum, colour) => sum + Math.max(colour[c], 0), 0));
  if (r + g + b === 0) return {};
  if (camera) {
    const before = neutral(defaults.temp, defaults.tint, camera.xyzToCamera);
    const response = toResponse([r, g, b].map((value, c) => value * before[c]));
    return asShot(response.map((value) => 1 / value), camera.xyzToCamera);
  }
  // Solves the gains in whiteBalance(): Temp makes red and blue alike, then Tint brings green to them, or to halfway between
  // the two where Temp ends at its limit.
  const [tempRange, tintRange] = adjustmentsFor(photo);
  const temp = clamp(tempRange, Math.round((400 * (b - r)) / (r + b || 1))) + 0; // no -0
  const others = (r * (1 + 0.0025 * temp) + b * (1 - 0.0025 * temp)) / 2;
  return { temp, tint: clamp(tintRange, Math.round((100 * (g - others)) / (0.2 * g + 0.1 * others))) + 0 };
}

/** What the camera records of a white in the light that `temp` and `tint` are right for, its strongest channel as 1. */
function neutral(temp, tint, xyzToCamera) {
  const [x, y] = whitePoint(temp, tint);
  return toResponse(transform(xyzToCamera, [x / y, 1, (1 - x - y) / y]));
}

/** What a camera records, `response`, with its strongest channel as 1 and none too weak to divide by. */
function toResponse(response) {
  const strongest = Math.max(...response);
  return response.map((value) => Math.max(value / strongest, LEAST_RESPONSE));
}

const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b; // Rec.709

const transform = (m, [x, y, z]) => [0, 3, 6].map((row) => m[row] * x + m[row + 1] * y + m[row + 2] * z);

function inverse([a, b, c, d, e, f, g, h, i]) {
  const cofactors = [
    e * i - f * h, c * h - b * i, b * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d,
  ];
  const determinant = a * cofactors[0] + b * cofactors[3] + c * cofactors[6];
  return cofactors.map((value) => value / determinant);
}
