// What a Sidecar holds: JSON with a format version and the Develop settings. src/main/sidecar.js keeps the file.
import { ADJUSTMENTS, clamp, defaultDevelopSettings } from './adjustments.js';
import { CURVES } from './tone-curve.js';

const VERSION = 1;

/** The text of a Sidecar with these Develop settings. */
export function sidecarText(developSettings) {
  return JSON.stringify({ version: VERSION, developSettings }, null, 2);
}

/**
 * The Develop settings in a Sidecar's `text`, or the defaults if it's null. The file can come from anyone, so every value
 * is checked. One that can't be read gives the defaults too, with `problem`: 'damaged', or 'newer' for a newer version's.
 */
export function readSidecar(text) {
  const developSettings = defaultDevelopSettings();
  if (text === null) return { developSettings };
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    // Left undefined, so it's damaged.
  }
  if (saved?.version > VERSION) return { developSettings, problem: 'newer' };
  const values = saved?.developSettings;
  if (saved?.version !== VERSION || typeof values !== 'object' || values === null || Array.isArray(values)) {
    return { developSettings, problem: 'damaged' };
  }
  for (const adjustment of ADJUSTMENTS) {
    const value = values[adjustment.key];
    if (typeof value === 'number') developSettings[adjustment.key] = Math.round(clamp(adjustment, value));
  }
  for (const { key } of CURVES) developSettings[key] = readCurve(values[key]) ?? developSettings[key];
  return { developSettings };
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
