/** The largest zoom level, 400%. Levels are in screen pixels per photo pixel, so 1 is 100%. */
const MAX_ZOOM = 4;

/**
 * The zoom level at which `photo` fits `canvas` (both { width, height }, the Canvas in device px), never enlarged past
 * one photo pixel per CSS px.
 */
export function fitLevel(photo, canvas, pixelRatio) {
  return Math.min(canvas.width / photo.width, canvas.height / photo.height, pixelRatio);
}

/** `rect` in whole device px, as it is drawn, so the photo's edges stay crisp. */
export function whole({ x, y, w, h }) {
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * Where `photo` zoomed to `level` goes on `canvas` (both { width, height }) with its top-left corner as near
 * (x, y) as it may be: a side longer than the Canvas leaves no gap beside it, and a shorter one stays centred. In
 * device px, not rounded, so that many small moves add up.
 */
export function place(photo, canvas, level, x, y) {
  const start = (at, length, room) => (length <= room ? (room - length) / 2 : Math.min(Math.max(at, room - length), 0));
  const w = photo.width * level;
  const h = photo.height * level;
  return { x: start(x, w, canvas.width), y: start(y, h, canvas.height), w, h };
}

/** Where the `photo` now at `rect` (from place()) goes at `level`, so that its point at (px, py) stays there. */
export function zoomAt(photo, canvas, rect, level, px, py) {
  const by = (photo.width * level) / rect.w;
  return place(photo, canvas, level, px - (px - rect.x) * by, py - (py - rect.y) * by);
}

/**
 * The zoom level `by` times `level`, between Fit's (`fitted`) and 400%. A small photo on a Retina screen has its 100%
 * below its Fit, so from there it may go down to 100%. A tiny one's Fit can even be past 400%, and is then the most.
 */
export function zoomLevel(level, by, fitted) {
  return Math.max(Math.min(level * by, MAX_ZOOM), level < fitted ? 1 : fitted);
}

/**
 * The photo pixel ({ x, y }) under the point (px, py) on the Canvas, in device px, with a Document of
 * documentW × documentH drawn at `rect` (from whole()). Null on the empty Canvas around it.
 */
export function photoPixelAt(rect, documentW, documentH, px, py) {
  const x = Math.floor(((px - rect.x) / rect.w) * documentW);
  const y = Math.floor(((py - rect.y) / rect.h) * documentH);
  return x >= 0 && x < documentW && y >= 0 && y < documentH ? { x, y } : null;
}
