// What a Sidecar holds: JSON with a format version, the Develop settings and the Crop. src/main/sidecar.js keeps the file.
import { adjustmentsFor, clamp, defaultDevelopSettings } from './adjustments.js';
import { MIXER_KEYS } from './color-mixer.js';
import { STRAIGHTEN, fitted, isWhole, surrounding, wholePhoto } from './crop.js';
import { CURVES } from './tone-curve.js';

/** The newest version, which added the Color Mixer. Version 2 added the Crop with all that it holds. Older ones are still read. */
const VERSION = 3;

/**
 * The text of a Sidecar with these Develop settings, and this Crop of `photo`. Without a Crop it's version 1, which a
 * Magenta from before the Crop can still read. With one it's version 2, or that Magenta would open the photo uncropped
 * and drop the Crop at its next save. With the Color Mixer in use it's version 3, for the same reason; its Adjustments at 0
 * are left out. A raw's Temp or Tint at As Shot is left out too, so that it follows an As Shot that a later Magenta reads
 * better.
 */
export function sidecarText(developSettings, crop, photo) {
  developSettings = { ...developSettings };
  for (const key of MIXER_KEYS) if (developSettings[key] === 0) delete developSettings[key];
  if (photo.camera) {
    for (const key of ['temp', 'tint']) if (developSettings[key] === photo.defaults[key]) delete developSettings[key];
  }
  const cropped = !isWhole(crop, photo);
  const version = MIXER_KEYS.some((key) => key in developSettings) ? VERSION : cropped ? 2 : 1;
  return JSON.stringify({ version, developSettings, ...(cropped && { crop }) }, null, 2);
}

/** The text of the Sidecar to keep for these edits of `photo`, or null when they're all at its defaults, as then it has none. */
export function sidecarToKeep(developSettings, crop, photo) {
  const text = sidecarText(developSettings, crop, photo);
  return text === sidecarText(defaultDevelopSettings(photo), wholePhoto(photo), photo) ? null : text;
}

/**
 * The Develop settings and the Crop of `photo` in a Sidecar's `text`, or the photo's defaults if it's null. The file can come from
 * anyone, so every value is checked, and one missing or bad is at its default. One that can't be read gives the defaults too, with `problem`: 'damaged', or 'newer' for
 * a newer version's.
 */
export function readSidecar(text, photo) {
  const developSettings = defaultDevelopSettings(photo);
  const crop = wholePhoto(photo);
  if (text === null) return { developSettings, crop };
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    // Left undefined, so it's damaged.
  }
  if (saved?.version > VERSION) return { developSettings, crop, problem: 'newer' };
  const values = saved?.developSettings;
  if (![1, 2, VERSION].includes(saved?.version) || typeof values !== 'object' || values === null || Array.isArray(values)) {
    return { developSettings, crop, problem: 'damaged' };
  }
  for (const adjustment of adjustmentsFor(photo)) {
    const value = values[adjustment.key];
    if (typeof value === 'number') developSettings[adjustment.key] = Math.round(clamp(adjustment, value));
  }
  for (const { key } of CURVES) developSettings[key] = readCurve(values[key]) ?? developSettings[key];
  return { developSettings, crop: readCrop(saved.crop, photo) ?? crop };
}

// The part of a Crop that's inside `photo`, in whole pixels. Undefined if there is none, or it isn't a rectangle.
function readCrop(crop, photo) {
  const { x, y, width, height, angle, turns, flipped } = crop ?? {};
  if (![x, y, width, height].every((value) => typeof value === 'number')) return undefined;
  const view = {
    ...wholePhoto(photo),
    angle: typeof angle === 'number' ? Math.round(clamp(STRAIGHTEN, angle)) + 0 : 0, // no -0
    turns: [1, 2, 3].includes(turns) ? turns : 0,
    flipped: flipped === true,
  };
  const area = surrounding(view, photo);
  const [left, right] = [x, x + width].map((at) => Math.round(clamp({ min: area.x, max: area.x + area.width }, at)));
  const [top, bottom] = [y, y + height].map((at) => Math.round(clamp({ min: area.y, max: area.y + area.height }, at)));
  if (!(right > left && bottom > top)) return undefined;
  return fitted({ ...view, x: left, y: top, width: right - left, height: bottom - top }, photo);
}

// A curve's points, in range, sorted and at most one per input, as the spline needs them. Undefined if they make no curve.
function readCurve(points) {
  const isPoint = (point) => Array.isArray(point) && point.length === 2 && point.every((level) => typeof level === 'number');
  if (!Array.isArray(points) || !points.every(isPoint)) return undefined;
  const checked = points
    .map((point) => point.map((level) => Math.round(clamp({ min: 0, max: 255 }, level))))
    .sort(([a], [b]) => a - b)
    .filter(([input], i, sorted) => input !== sorted[i - 1]?.[0]);
  return checked.length >= 2 ? checked : undefined;
}
