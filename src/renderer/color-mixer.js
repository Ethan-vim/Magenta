// The Color Mixer's maths. develop.wgsl applies it to each pixel through the table that colorMixerTable() bakes.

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
    // Colours near a centre follow it almost fully. Not so for Hue, where it would turn some hues past their neighbours.
    const smooth = towardsNext * towardsNext * (3 - 2 * towardsNext);
    const blend = (property) => value(i, property) * (1 - smooth) + value(i + 1, property) * smooth;
    table[hue * 4] = turn(i) * (1 - towardsNext) + turn(i + 1) * towardsNext;
    table[hue * 4 + 1] = 1 + blend('Saturation');
    table[hue * 4 + 2] = LUMINANCE_STOPS * blend('Luminance');
  }
  return table;
}
