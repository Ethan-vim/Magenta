// The Crop: the part of the photo that is kept, { x, y, width, height } in whole photo pixels. The arithmetic of its frame.
import { clamp } from './adjustments.js';

/** The shapes the frame can hold. Free holds none. */
export const SHAPES = ['Free', 'Original', '1:1', '4:5', '3:2', '16:9'];
const LONG_BY_SHORT = { '1:1': 1, '4:5': 5 / 4, '3:2': 3 / 2, '16:9': 16 / 9 };

/** The frame's least side in photo pixels, so that there is something left to drag. */
const MIN_SIDE = 10;

/** The Crop that keeps all of `photo`. */
export const wholePhoto = ({ width, height }) => ({ x: 0, y: 0, width, height });

export const isWhole = (crop, photo) => crop.width === photo.width && crop.height === photo.height;

/** The width by height that `shape` holds, turned like `crop`, or like the photo if that is square. Null for Free. */
export function ratioOf(shape, crop, photo) {
  if (shape === 'Free') return null;
  const longByShort = LONG_BY_SHORT[shape] ?? Math.max(photo.width, photo.height) / Math.min(photo.width, photo.height);
  const { width, height } = crop.width === crop.height ? photo : crop;
  return width < height ? 1 / longByShort : longByShort;
}

/** Whether `crop` has `shape`, to the pixel. */
export function hasShape(crop, shape, photo) {
  const ratio = ratioOf(shape, crop, photo);
  return ratio === null || Math.abs(crop.width - crop.height * ratio) <= 0.501 + 0.5 * ratio; // each side is rounded
}

/** The shape that `crop` has. The whole photo is Free. */
export function shapeOf(crop, photo) {
  return (!isWhole(crop, photo) && SHAPES.slice(1).find((shape) => hasShape(crop, shape, photo))) || 'Free';
}

/**
 * `crop` at width by height `ratio`, around the same middle: with the same long side, or filling the photo if it did.
 * Null leaves it as it is.
 */
export function withRatio(crop, ratio, photo) {
  if (ratio === null) return crop;
  const fills = crop.width === photo.width || crop.height === photo.height;
  const long = fills ? Infinity : Math.max(crop.width, crop.height);
  const width = Math.min(photo.width, photo.height * ratio, long * Math.min(ratio, 1));
  return around(crop, 0, 0, width, width / ratio, photo);
}

/** `crop` moved by (dx, dy) photo pixels, as far as it goes. */
export function move(crop, dx, dy, photo) {
  return around({ ...crop, x: crop.x + dx, y: crop.y + dy }, 0, 0, crop.width, crop.height, photo);
}

/**
 * `crop` with the edge or corner `handle` ('n', 'ne', 'e' and so on, with north up) dragged by (dx, dy) photo pixels, as far
 * as the photo's edges, holding width by height `ratio` unless that's null.
 */
export function resize(crop, handle, dx, dy, ratio, photo) {
  // Which way each side grows: 1 from its left or top, -1 from its right or bottom, or 0 from its middle.
  const across = handle.includes('e') - handle.includes('w');
  const down = handle.includes('s') - handle.includes('n');
  const room = (way, start, side, photoSide) => [photoSide, photoSide - start, start + side].at(way);
  const maxWidth = room(across, crop.x, crop.width, photo.width);
  const maxHeight = room(down, crop.y, crop.height, photo.height);
  const limit = (side, min, max) => clamp({ min: Math.min(min, max), max }, side);

  let width = crop.width + across * dx;
  let height = crop.height + down * dy;
  if (ratio === null) {
    width = limit(width, MIN_SIDE, maxWidth);
    height = limit(height, MIN_SIDE, maxHeight);
  } else {
    if (across === 0) width = height * ratio;
    else if (down !== 0) width = Math.max(width, height * ratio);
    width = limit(width, MIN_SIDE * Math.max(ratio, 1), Math.min(maxWidth, maxHeight * ratio));
    height = width / ratio;
  }
  return around(crop, across, down, width, height, photo);
}

// A Crop of this size that keeps the left (`across` 1), right (-1) or middle (0) of `crop` in place, and likewise `down`,
// in whole pixels and moved inside the photo.
function around(crop, across, down, width, height, photo) {
  const start = (way, from, side, newSide, photoSide) => {
    const at = from + ((1 - way) / 2) * (side - newSide);
    return clamp({ min: 0, max: photoSide - newSide }, Math.round(at));
  };
  const [w, h] = [width, height].map((side) => Math.max(1, Math.round(side)));
  return {
    x: start(across, crop.x, crop.width, w, photo.width),
    y: start(down, crop.y, crop.height, h, photo.height),
    width: w,
    height: h,
  };
}
