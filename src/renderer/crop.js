// The Crop: the part of the photo that is kept, and which way up it is. The arithmetic of its frame.
//
// The photo is first flipped across if `flipped`, then turned clockwise by `turns` quarter turns, and then straightened:
// turned clockwise around its middle by `angle` tenths of a degree. { x, y, width, height } are whole photo pixels, from the
// top-left corner that the photo has before it's straightened.
import { clamp } from './adjustments.js';

/** The shapes the frame can hold. Free holds none. */
export const SHAPES = ['Free', 'Original', '1:1', '4:5', '3:2', '16:9'];
const LONG_BY_SHORT = { '1:1': 1, '4:5': 5 / 4, '3:2': 3 / 2, '16:9': 16 / 9 };

/** The frame's least side in photo pixels, so that there is something left to drag. */
const MIN_SIDE = 10;

/** The Straighten slider, defined like an Adjustment (see adjustments.js). */
export const STRAIGHTEN = { key: 'straighten', label: 'Straighten', min: -450, max: 450, default: 0, step: 1, decimals: 1 };

/** The Crop that leaves `photo` as it is. */
export const wholePhoto = ({ width, height }) => ({ x: 0, y: 0, width, height, angle: 0, turns: 0, flipped: false });

/** Whether `crop` leaves `photo` as it is. */
export const isWhole = (crop, photo) => keepsAll(crop, photo) && !crop.turns && !crop.flipped;

/** The width and height of `photo` once it's turned by the quarter turns of `crop`. */
export const turned = ({ width, height }, crop) => (crop.turns % 2 ? { width: height, height: width } : { width, height });

function keepsAll(crop, photo) {
  const { width, height } = turned(photo, crop);
  return crop.width === width && crop.height === height && !crop.angle;
}

/** The width by height that `shape` holds, turned like `crop`, or like the photo if that is square. Null for Free. */
export function ratioOf(shape, crop, photo) {
  if (shape === 'Free') return null;
  const longByShort = LONG_BY_SHORT[shape] ?? Math.max(photo.width, photo.height) / Math.min(photo.width, photo.height);
  const { width, height } = crop.width === crop.height ? turned(photo, crop) : crop;
  return width < height ? 1 / longByShort : longByShort;
}

/** Whether `crop` has `shape`, to the pixel. */
export function hasShape(crop, shape, photo) {
  const ratio = ratioOf(shape, crop, photo);
  return ratio === null || Math.abs(crop.width - crop.height * ratio) <= 0.501 + 0.5 * ratio; // each side is rounded
}

/** The shape that `crop` has. All of the photo is Free. */
export function shapeOf(crop, photo) {
  return (!keepsAll(crop, photo) && SHAPES.slice(1).find((shape) => hasShape(crop, shape, photo))) || 'Free';
}

/**
 * `crop` at width by height `ratio`, around the same middle: with the same long side, or filling the photo if it did.
 * Null leaves it as it is.
 */
export function withRatio(crop, ratio, photo) {
  if (ratio === null) return crop;
  if (crop.angle) {
    const larger = 1 + 4 / Math.max(crop.width, crop.height); // by more than rounding can take away
    const fills = !isInside(sized(crop, 0, 0, crop.width * larger, crop.height * larger), photo);
    const long = fills ? photo.width + photo.height : Math.max(crop.width, crop.height);
    return sizedInside(crop, 0, 0, long * Math.min(ratio, 1), long * Math.min(1 / ratio, 1), photo);
  }
  const size = turned(photo, crop);
  const fills = crop.width === size.width || crop.height === size.height;
  const long = fills ? Infinity : Math.max(crop.width, crop.height);
  const width = Math.min(size.width, size.height * ratio, long * Math.min(ratio, 1));
  return movedInside(sized(crop, 0, 0, width, width / ratio), photo);
}

/** `crop` moved by (dx, dy) photo pixels, as far as it goes. */
export function move(crop, dx, dy, photo) {
  return movedInside({ ...crop, x: crop.x + dx, y: crop.y + dy }, photo);
}

/**
 * `crop` with the edge or corner `handle` ('n', 'ne', 'e' and so on, with north up) dragged by (dx, dy) photo pixels, as far
 * as the photo's edges, holding width by height `ratio` unless that's null.
 */
export function resize(crop, handle, dx, dy, ratio, photo) {
  // Which way each side grows: 1 from its left or top, -1 from its right or bottom, or 0 from its middle.
  const across = handle.includes('e') - handle.includes('w');
  const down = handle.includes('s') - handle.includes('n');
  const size = turned(photo, crop);
  // How long a side can get. In a straightened photo that depends on the other side, so largest() finds it.
  const room = (way, start, side, photoSide) => (crop.angle ? Infinity : [photoSide, photoSide - start, start + side].at(way));
  const maxWidth = room(across, crop.x, crop.width, size.width);
  const maxHeight = room(down, crop.y, crop.height, size.height);
  const limit = (side, min, max) => clamp({ min: Math.min(min, max), max }, side);

  let width = crop.width + across * dx;
  let height = crop.height + down * dy;
  if (ratio === null) {
    width = limit(width, MIN_SIDE, maxWidth);
    height = limit(height, MIN_SIDE, maxHeight);
    if (crop.angle) {
      // Each side as far as it goes by itself, so that one far outside doesn't take the other's room.
      const [w, h] = [width, height];
      if (across) width = largest((share) => sized(crop, across, down, w * share, down ? 1 : h), photo).width;
      if (down) height = largest((share) => sized(crop, across, down, across ? 1 : w, h * share), photo).height;
    }
  } else {
    if (across === 0) width = height * ratio;
    else if (down !== 0) width = Math.max(width, height * ratio);
    width = limit(width, MIN_SIDE * Math.max(ratio, 1), Math.min(maxWidth, maxHeight * ratio));
    height = width / ratio;
  }
  if (crop.angle) return sizedInside(crop, across, down, width, height, photo);
  return movedInside(sized(crop, across, down, width, height), photo);
}

/**
 * `crop` with the photo straightened to `angle`: around the same spot of the photo and as large as before, or as fits, at
 * width by height `ratio`, or its own if that's null.
 */
export function straighten(crop, angle, ratio, photo) {
  const size = turned(photo, crop);
  const [x, y] = rotated(...rotated(...middleOf(crop, size), -crop.angle), angle);
  const around = { ...crop, x: x + (size.width - crop.width) / 2, y: y + (size.height - crop.height) / 2, angle };
  const sameSize = sized(around, 0, 0, crop.width, crop.height);
  if (isInside(sameSize, photo)) return sameSize;
  return sizedInside(around, 0, 0, crop.width, crop.width / (ratio ?? crop.width / crop.height), photo);
}

/** `crop` with the photo and its frame turned 90° clockwise. */
export function turn(crop, photo) {
  const { x, y, width, height } = crop;
  return { ...crop, x: turned(photo, crop).height - y - height, y: x, width: height, height: width, turns: (crop.turns + 1) % 4 };
}

/** `crop` with the photo and its frame flipped across: left becomes right. */
export function flip(crop, photo) {
  const { x, width, angle, turns, flipped } = crop;
  return { ...crop, x: turned(photo, crop).width - x - width, angle: 0 - angle, turns: (4 - turns) % 4, flipped: !flipped };
}

/** The part to show for all of the photo, turned and straightened as `crop` says: the pixels that it touches. */
export function surrounding(crop, photo) {
  const { width, height } = turned(photo, crop);
  const [across, down] = reach(width, height, crop.angle);
  const [x, y] = [Math.floor(width / 2 - across), Math.floor(height / 2 - down)];
  return { x, y, width: width - 2 * x, height: height - 2 * y };
}

/** `crop`, moved inside the photo and made smaller around its middle if it reaches out of it. */
export function fitted(crop, photo) {
  if (isInside(crop, photo)) return crop;
  return sizedInside(movedInside(crop, photo), 0, 0, crop.width, crop.height, photo);
}

/**
 * Which way across and down a turned, flipped and straightened photo go in the photo itself, as [acrossX, acrossY, downX,
 * downY] in 65536ths: (x, y) from the middle is at (x * acrossX + y * acrossY, x * downX + y * downY) from the photo's own.
 * In whole numbers, so that every shader gets the same pixel from them.
 */
export function toPhoto(crop) {
  const [cos, sin] = rotated(65536, 0, crop.angle).map(Math.round);
  let [across, down] = [[cos, sin], [-sin, cos]];
  for (let turns = 0; turns < crop.turns; turns += 1) [across, down] = [down, across.map((way) => -way)];
  if (crop.flipped) across = across.map((way) => -way);
  return [...across, ...down].map((way) => way + 0); // no -0
}

/** The pixel of `photo` itself, as [x, y], that is at pixel (x, y) once it's turned, flipped and straightened like `crop`. */
export function inPhoto(crop, photo, x, y) {
  const { width, height } = turned(photo, crop);
  const [acrossX, acrossY, downX, downY] = toPhoto(crop);
  const [dx, dy] = [x + (1 - width) / 2, y + (1 - height) / 2]; // from its middle to the pixel's
  const [left, top] = [(dx * acrossX + dy * acrossY) / 65536, (dx * downX + dy * downY) / 65536];
  return [Math.floor(left + photo.width / 2), Math.floor(top + photo.height / 2)];
}

// (x, y) turned clockwise by `angle` around (0, 0), with y down.
function rotated(x, y, angle = 0) {
  const [cos, sin] = [Math.cos((angle / 1800) * Math.PI), Math.sin((angle / 1800) * Math.PI)];
  return [x * cos - y * sin, x * sin + y * cos];
}

// How far a rectangle of this size reaches across and down from its middle once it's turned by `angle`.
function reach(width, height, angle) {
  const [cos, sin] = rotated(1, 0, angle).map(Math.abs);
  return [(width * cos + height * sin) / 2, (width * sin + height * cos) / 2];
}

// Where the middle of `crop` is, from that of a photo of this `size`.
const middleOf = (crop, size) => [crop.x + (crop.width - size.width) / 2, crop.y + (crop.height - size.height) / 2];

// Whether `crop` would fit in the photo and has the middle of each of its pixels there. That's as close as whole pixels get
// to a straightened photo's edge, and rounding a Crop that is inside to whole pixels keeps it so.
function isInside(crop, photo) {
  const size = turned(photo, crop);
  const middle = rotated(...middleOf(crop, size), -(crop.angle ?? 0));
  const fits = reach(crop.width, crop.height, crop.angle);
  const pixels = reach(crop.width - 1, crop.height - 1, crop.angle);
  return [size.width, size.height].every((side, i) => Math.max(fits[i], Math.abs(middle[i]) + pixels[i]) <= side / 2 + 1e-6);
}

// `crop` in whole pixels and moved inside the photo, if it isn't too large for it.
function movedInside(crop, photo) {
  const size = turned(photo, crop);
  const middle = rotated(...middleOf(crop, size), -(crop.angle ?? 0));
  const reaches = reach(crop.width, crop.height, crop.angle);
  const [x, y] = rotated(...[size.width, size.height].map((side, i) => {
    const max = Math.max(0, side / 2 - reaches[i]);
    return clamp({ min: -max, max }, middle[i]);
  }), crop.angle);
  return { ...crop, ...rounded(x + (size.width - crop.width) / 2, y + (size.height - crop.height) / 2) };
}

const rounded = (x, y) => ({ x: Math.round(x) + 0, y: Math.round(y) + 0 }); // no -0

// `crop` at this size in whole pixels, with its left (`across` 1), right (-1) or middle (0) in place, and likewise `down`.
function sized(crop, across, down, width, height) {
  const [w, h] = [width, height].map((side) => Math.max(1, Math.round(side)));
  const start = (way, from, side, newSide) => from + ((1 - way) / 2) * (side - newSide);
  return { ...crop, ...rounded(start(across, crop.x, crop.width, w), start(down, crop.y, crop.height, h)), width: w, height: h };
}

// sized(), but with both sides smaller in proportion where that would reach out of the photo.
const sizedInside = (crop, across, down, width, height, photo) => (
  largest((share) => sized(crop, across, down, width * share, height * share), photo));

// The largest frame that is inside the photo, of those that `frameAt` gives for a share of the size asked for, 0 to 1.
function largest(frameAt, photo) {
  let best = frameAt(1);
  if (isInside(best, photo)) return best;
  best = movedInside(frameAt(0), photo);
  let [inside, outside] = [0, 1];
  while (outside - inside > 1e-6) {
    const share = (inside + outside) / 2;
    const frame = frameAt(share);
    if (isInside(frame, photo)) [best, inside] = [frame, share];
    else outside = share;
  }
  return best;
}
