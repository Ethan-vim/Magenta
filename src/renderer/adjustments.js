// The Adjustments, in the order they are shown. To add one, add it here, in the Uniforms struct in develop.wgsl in the same
// order, and as a step in developed() there, which applies them in its own order.
// Values are whole numbers; `decimals` is how many of their digits are shown after the point.
export const ADJUSTMENTS = [
  { key: 'temp', label: 'Temp', group: 'White balance', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'tint', label: 'Tint', group: 'White balance', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'exposure', label: 'Exposure', group: 'Tone', min: -500, max: 500, default: 0, step: 1, decimals: 2 },
  { key: 'contrast', label: 'Contrast', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'highlights', label: 'Highlights', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'shadows', label: 'Shadows', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'whites', label: 'Whites', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'blacks', label: 'Blacks', group: 'Tone', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vibrance', label: 'Vibrance', group: 'Presence', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'saturation', label: 'Saturation', group: 'Presence', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteAmount', label: 'Vignette Amount', group: 'Effects', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteMidpoint', label: 'Vignette Midpoint', group: 'Effects', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
  { key: 'vignetteRoundness', label: 'Vignette Roundness', group: 'Effects', min: -100, max: 100, default: 0, step: 1, decimals: 0 },
  { key: 'vignetteFeather', label: 'Vignette Feather', group: 'Effects', min: 0, max: 100, default: 50, step: 1, decimals: 0 },
];

export function defaultDevelopSettings() {
  return Object.fromEntries(ADJUSTMENTS.map((adjustment) => [adjustment.key, adjustment.default]));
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
