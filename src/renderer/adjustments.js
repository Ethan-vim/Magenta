// The Adjustments with a slider. To add one, add it here, in the Uniforms struct in develop.wgsl in the same order (pipeline.js
// packs them in this order), as a step in developed() there, which applies them in its own order, and to its Module in MODULES.
// Values are whole numbers; `decimals` is how many of their digits are shown after the point.
export const ADJUSTMENTS = [
  { key: 'temp', label: 'Temp', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'tint', label: 'Tint', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'exposure', label: 'Exposure', min: -500, max: 500, default: 0, step: 1, decimals: 2 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'whites', label: 'Whites', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'texture', label: 'Texture', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'clarity', label: 'Clarity', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'dehaze', label: 'Dehaze', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'sharpeningAmount', label: 'Sharpening Amount', min: 0, max: 150, default: 0, step: 1, decimals: 0 },
  { key: 'sharpeningRadius', label: 'Sharpening Radius', min: 5, max: 30, default: 10, step: 1, decimals: 1 },
  { key: 'noiseReductionLuminance', label: 'Noise Reduction Luminance', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'noiseReductionColor', label: 'Noise Reduction Color', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteAmount', label: 'Vignette Amount', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteMidpoint', label: 'Vignette Midpoint', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
  { key: 'vignetteRoundness', label: 'Vignette Roundness', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteFeather', label: 'Vignette Feather', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
  { key: 'grainAmount', label: 'Grain Amount', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'grainSize', label: 'Grain Size', min: 0, max: 100, default: 25, step: 1, decimals: 0 },
  { key: 'grainRoughness', label: 'Grain Roughness', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
];

/**
 * The Modules, in the order they are shown: each one's id, title, and either its headings with the keys of the Adjustments
 * under each, in order (a heading with no title shows none), or `toneCurve` for the Tone Curve's curves (see tone-curve.js).
 */
export const MODULES = [
  {
    id: 'basic',
    title: 'Basic',
    headings: [
      { title: 'White balance', keys: ['temp', 'tint'] },
      { title: 'Tone', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] },
      { title: 'Presence', keys: ['vibrance', 'saturation'] },
    ],
  },
  { id: 'toneCurve', title: 'Tone Curve', toneCurve: true },
  { id: 'localContrast', title: 'Local contrast', headings: [{ keys: ['texture', 'clarity', 'dehaze'] }] },
  {
    id: 'detail',
    title: 'Detail',
    headings: [
      { title: 'Sharpening', keys: ['sharpeningAmount', 'sharpeningRadius'] },
      { title: 'Noise Reduction', keys: ['noiseReductionLuminance', 'noiseReductionColor'] },
    ],
  },
  {
    id: 'effects',
    title: 'Effects',
    headings: [
      { title: 'Vignette', keys: ['vignetteAmount', 'vignetteMidpoint', 'vignetteRoundness', 'vignetteFeather'] },
      { title: 'Grain', keys: ['grainAmount', 'grainSize', 'grainRoughness'] },
    ],
  },
];

/**
 * The defaults of `photo`, the Document's: every Adjustment at its default, and the Tone Curve's Point, Red, Green and Blue
 * Curves (see tone-curve.js) as straight lines, then the photo's own `defaults` over them, if it has any. Without a photo
 * they're the ones in ADJUSTMENTS. Everything that means "the defaults" while a Document is open asks with its photo.
 */
export function defaultDevelopSettings(photo) {
  return {
    ...Object.fromEntries(ADJUSTMENTS.map((adjustment) => [adjustment.key, adjustment.default])),
    pointCurve: [[0, 0], [255, 255]],
    redCurve: [[0, 0], [255, 255]],
    greenCurve: [[0, 0], [255, 255]],
    blueCurve: [[0, 0], [255, 255]],
    ...photo?.defaults,
  };
}

export function clamp({ min, max }, value) {
  return Math.min(Math.max(value, min), max);
}

/** The text shown for `value`: +1.25, 0.00 or -1.25 with two decimals. Unsigned when the Adjustment can't go below 0. */
export function format({ min, decimals }, value) {
  return (value > 0 && min < 0 ? '+' : '') + (value / 10 ** decimals).toFixed(decimals);
}

/** The value (not clamped) that `text` stands for, or null if it isn't a number this Adjustment can show. */
export function parse({ decimals }, text) {
  const number = decimals > 0 ? /^[+-]?(\d+\.?\d*|\.\d+)$/ : /^[+-]?\d+$/;
  if (!number.test(text.trim())) return null;
  return Math.round(Number(text) * 10 ** decimals) + 0; // + 0 turns -0 into 0
}
