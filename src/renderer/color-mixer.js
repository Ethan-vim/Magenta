// The Color Mixer's maths. develop.wgsl applies it to each pixel through the table that colorMixerTable() bakes, and Color
// drag moves the sliders by it.

/** The Color ranges, in order: each one's name and its centre, as an OKLCH hue in degrees. */
export const COLOR_RANGES = [
  { name: 'Red', hue: 25 },
  { name: 'Orange', hue: 55 },
  { name: 'Yellow', hue: 100 },
  { name: 'Green', hue: 140 },
  { name: 'Aqua', hue: 195 },
  { name: 'Blue', hue: 255 },
  { name: 'Purple', hue: 300 },
  { name: 'Magenta', hue: 345 },
];

/** What each Color range has an Adjustment for, which are the Module's tabs too. */
export const COLOR_PROPERTIES = ['Hue', 'Saturation', 'Luminance'];

/** The Develop settings key of a Color range's Adjustment: redHue. */
export const mixerKey = (range, property) => range.name.toLowerCase() + property;

/** The keys of all of them. While every one is at 0, the Color Mixer changes nothing. */
export const MIXER_KEYS = COLOR_RANGES.flatMap((range) => COLOR_PROPERTIES.map((property) => mixerKey(range, property)));

/** How many hues the table holds: one per degree, so that every centre has an entry of its own. */
export const MIXER_TABLE_SIZE = 360;
/** How much brighter Luminance +100 makes a colour, in stops. */
const LUMINANCE_STOPS = 1.5;

/** The OKLCH chroma below which a colour is too close to grey to say what hue it has. */
const LEAST_CHROMA = 0.02;

const RADIANS = Math.PI / 180;
const at = (i) => (i + COLOR_RANGES.length) % COLOR_RANGES.length;
/** The degrees from the centre of the Color range at `i` to that of the next one. */
const gapAfter = (i) => (COLOR_RANGES[at(i + 1)].hue - COLOR_RANGES[at(i)].hue + 360) % 360;

/** The Color range that `hue`, in degrees, is in or just past, as its index, and how far it is towards the next one, 0…1. */
export function placeOf(hue) {
  const i = COLOR_RANGES.findIndex((range, i) => (hue - range.hue + 360) % 360 < gapAfter(i));
  return { index: i, towardsNext: ((hue - COLOR_RANGES[i].hue + 360) % 360) / gapAfter(i) };
}

/**
 * How much a colour that is `towardsNext` of the way to the next Color range belongs to it, 0…1. The rest belongs to the
 * range it's in. Colours near a centre follow it almost fully, but not for Hue, where that would turn some hues past their
 * neighbours.
 */
const weightOfNext = (towardsNext, property) => (property === 'Hue' ? towardsNext : towardsNext * towardsNext * (3 - 2 * towardsNext));

/**
 * The Color Mixer's lookup texture, as develop.wgsl reads it: for a hue of each whole degree, how far to turn it in radians,
 * what to multiply its chroma by, and how many stops brighter to make it. The fourth number is unused.
 */
export function colorMixerTable(developSettings) {
  const value = (i, property) => developSettings[mixerKey(COLOR_RANGES[at(i)], property)] / 100;
  // At 100 a Color range's centre goes to the next one's, and at -100 to the previous one's.
  const turn = (i) => value(i, 'Hue') * (value(i, 'Hue') > 0 ? gapAfter(i) : gapAfter(i - 1)) * RADIANS;
  const table = new Float32Array(MIXER_TABLE_SIZE * 4);
  for (let hue = 0; hue < MIXER_TABLE_SIZE; hue++) {
    const { index: i, towardsNext } = placeOf(hue);
    const blend = (property, amount) => {
      const next = weightOfNext(towardsNext, property);
      return amount(i) * (1 - next) + amount(i + 1) * next;
    };
    table[hue * 4] = blend('Hue', turn);
    table[hue * 4 + 1] = 1 + blend('Saturation', (i) => value(i, 'Saturation'));
    table[hue * 4 + 2] = LUMINANCE_STOPS * blend('Luminance', (i) => value(i, 'Luminance'));
  }
  return table;
}

/** The OKLCH hue, in degrees, of a linear Rec.709 colour, or null if it's grey. */
export function hueOf([r, g, b]) {
  // As in develop.wgsl: to the cone responses, then the a and b of OKLab.
  const [l, m, s] = [
    Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
  ];
  const labA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const labB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  if (Math.hypot(labA, labB) < LEAST_CHROMA) return null;
  return (Math.atan2(labB, labA) / RADIANS + 360) % 360;
}

/**
 * A drag on a colour of `hue` that changes `property` from what it is in `developSettings`: the `name` and Develop settings
 * `key` of the Color range the colour belongs to most, and changes(distance), the new values, by key, once dragged that far
 * up. The two ranges it's between share it so that the colour itself changes by `distance`, wherever between them it is.
 */
export function mixerDrag(hue, property, developSettings) {
  const { index, towardsNext } = placeOf(hue);
  const next = weightOfNext(towardsNext, property);
  const shares = [1 - next, next].map((weight, i) => {
    const range = COLOR_RANGES[at(index + i)];
    return { name: range.name, key: mixerKey(range, property), rate: weight / ((1 - next) ** 2 + next ** 2) };
  });
  const { name, key } = shares[next > 0.5 ? 1 : 0];
  const moved = ({ key, rate }, distance) => Math.round(Math.max(-100, Math.min(developSettings[key] + rate * distance, 100))) + 0; // no -0
  return { name, key, changes: (distance) => Object.fromEntries(shares.map((share) => [share.key, moved(share, distance)])) };
}
