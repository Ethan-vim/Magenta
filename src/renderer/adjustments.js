// The Adjustments, in the order they are shown. To add one, add it here, in the Uniforms struct in develop.wgsl in the same
// order, and as a step in developed() there, which applies them in its own order.
// `panel` is its Panel's name in the Panel menu in index.html, and `group` the heading it sits under there. Values are whole numbers; `decimals` is how many of their digits are shown after the point.
export const ADJUSTMENTS = [
  { key: 'temp', label: 'Temp', panel: 'Basic', group: 'White balance', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'tint', label: 'Tint', panel: 'Basic', group: 'White balance', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'exposure', label: 'Exposure', panel: 'Basic', group: 'Tone', min: -500, max: 500, default: 0, step: 1, decimals: 2 },
  { key: 'contrast', label: 'Contrast', panel: 'Basic', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'highlights', label: 'Highlights', panel: 'Basic', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'shadows', label: 'Shadows', panel: 'Basic', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'whites', label: 'Whites', panel: 'Basic', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'blacks', label: 'Blacks', panel: 'Basic', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vibrance', label: 'Vibrance', panel: 'Basic', group: 'Presence', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'saturation', label: 'Saturation', panel: 'Basic', group: 'Presence', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'texture', label: 'Texture', panel: 'Effects', group: 'Detail', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'clarity', label: 'Clarity', panel: 'Effects', group: 'Detail', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'dehaze', label: 'Dehaze', panel: 'Effects', group: 'Detail', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'sharpeningAmount', label: 'Sharpening Amount', panel: 'Effects', group: 'Sharpening', min: 0, max: 150, default: 0, step: 1, decimals: 0 },
  { key: 'sharpeningRadius', label: 'Sharpening Radius', panel: 'Effects', group: 'Sharpening', min: 5, max: 30, default: 10, step: 1, decimals: 1 },
  { key: 'noiseReductionLuminance', label: 'Noise Reduction Luminance', panel: 'Effects', group: 'Noise Reduction', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'noiseReductionColor', label: 'Noise Reduction Color', panel: 'Effects', group: 'Noise Reduction', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteAmount', label: 'Vignette Amount', panel: 'Effects', group: 'Vignette', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteMidpoint', label: 'Vignette Midpoint', panel: 'Effects', group: 'Vignette', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
  { key: 'vignetteRoundness', label: 'Vignette Roundness', panel: 'Effects', group: 'Vignette', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteFeather', label: 'Vignette Feather', panel: 'Effects', group: 'Vignette', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
  { key: 'grainAmount', label: 'Grain Amount', panel: 'Effects', group: 'Grain', min: 0, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'grainSize', label: 'Grain Size', panel: 'Effects', group: 'Grain', min: 0, max: 100, default: 25, step: 1, decimals: 0 },
  { key: 'grainRoughness', label: 'Grain Roughness', panel: 'Effects', group: 'Grain', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
];

/** Every Adjustment at its default, and the Tone Curve's Point, Red, Green and Blue Curves (see tone-curve.js) as straight lines. */
export function defaultDevelopSettings() {
  return {
    ...Object.fromEntries(ADJUSTMENTS.map((adjustment) => [adjustment.key, adjustment.default])),
    pointCurve: [[0, 0], [255, 255]],
    redCurve: [[0, 0], [255, 255]],
    greenCurve: [[0, 0], [255, 255]],
    blueCurve: [[0, 0], [255, 255]],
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
