import { move, ratioOf, resize, surrounding } from './crop.js';
import { fitLevel, photoPixelAt, place, whole, zoomAt, zoomLevel } from './fit.js';

/** Checkerboard square size in CSS px. */
const CHECKER_SQUARE_SIZE = 8;

/** How far the mouse may move between press and release, in CSS px, and still click. Further, it drags. */
const CLICK_SLOP = 3;

/** The most that one scroll event zooms by. A mouse wheel's notch is far bigger than any step of a pinch. */
const MAX_ZOOM_STEP = 25;

/** How long after its last event a pinch, or straightening, counts as over, in ms. */
const PINCH_END = 200;

/** How much of the way back to its place is left, one animation frame later, to a photo dragged behind the Crop's frame. */
const SLIDE_BACK = 0.7;

/**
 * Runs everything in `region`, the Canvas: the Document, the checkerboard behind it, the Crop's frame and the empty state.
 * If `pipeline` is null, it says that this computer's graphics aren't supported, and returns null.
 * @param {(pixel: { x: number, y: number } | null) => void} onHover called as the cursor moves, with the photo pixel
 *   under it, or null when it's off the photo
 * @param {(level: string) => void} onZoom called with the zoom level, "Fit" or such as "100%", when it changes
 * @param {(crop: object) => void} onCrop called with the new Crop as the user drags its frame, or the photo behind it
 * @param {(pixel: { x: number, y: number } | null) => void} onPick called when the user clicks while picking (see
 *   setPicking()), with the photo pixel there, or null when it's off the photo
 * @param {object} colorDrag what a press on the photo does during Color drag (see setColorDrag()): press(pixel, place) is
 *   called with the photo pixel there and where it is on the Canvas in CSS px, move(distance) once it has become a drag,
 *   with how far up the mouse is from there, and release() when it ends
 */
export function createCanvas(region, pipeline, onHover, onZoom, onCrop, onPick, colorDrag) {
  const emptyState = region.querySelector('.canvas-empty');
  if (!pipeline) {
    emptyState.hidden = true;
    region.querySelector('#unsupported').hidden = false;
    return null;
  }

  const surface = region.querySelector('canvas');
  const frame = region.querySelector('.crop-frame');
  const context = pipeline.configure(surface);
  const style = getComputedStyle(region);
  const checkerColours = {
    light: style.getPropertyValue('--checker-light'),
    dark: style.getPropertyValue('--checker-dark'),
  };

  /**
   * The photo on show, its Crop and Develop settings, the shape its frame holds or null outside Crop mode, and `area`, the
   * part of the photo on show: the Crop, or in Crop mode all of it (see surrounding()). Null in the empty state.
   */
  let shown = null;
  /** Which Clipping to mark on the Document. */
  let clippingOverlay = { shadows: false, highlights: false };

  /** The surface's exact on-screen size in device pixels, as the ResizeObserver last reported it. */
  let surfaceSize = { width: 0, height: 0 };

  /** The zoom level, in screen pixels per photo pixel, or null at Fit. */
  let zoom = null;
  /** Where the photo is while zoomed, from place(). */
  let zoomedRect = null;
  /** Whether a click picks a pixel instead of zooming. */
  let picking = false;
  /** Whether a press on the photo changes the colour there instead of panning or zooming. */
  let coloring = false;
  /** Where the cursor is on the Canvas, in device px, or null. */
  let pointer = null;
  /**
   * The press of the mouse under way: where it last panned from, in CSS px, and whether it has become a drag. In Crop mode,
   * where it started, the Crop and `slide` then, and the frame's edge or corner it is on (see resize()) or undefined. During
   * Color drag, `coloring` and where it started. Or null.
   */
  let press = null;
  /** How far the photo is from its place at Fit, in device px: it follows a drag behind the Crop's frame, then slides back. */
  let slide = { x: 0, y: 0 };
  /** The timer that runs out once the pinch or straightening under way is over, or null. */
  let pinching = null;

  const fitted = () => fitLevel(shown.area, surfaceSize, devicePixelRatio);
  /** Where the photo's `area` is now, not rounded (see place()). */
  function photoRect() {
    if (zoom !== null) return zoomedRect;
    const rect = place(shown.area, surfaceSize, fitted(), 0, 0);
    return { ...rect, x: rect.x + slide.x, y: rect.y + slide.y };
  }
  /** The zoom level in whole per cent. */
  const percent = () => Math.round(zoom * 100);

  // Redraw whenever the surface's size in device pixels changes: window resizes, and moves to a screen
  // with a different pixel ratio. Using the reported size keeps the backing pixels 1:1 with the screen.
  // It already runs at most once per frame, and waiting for the next one would show the Document stretched.
  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
    const grownBy = [inlineSize - surfaceSize.width, blockSize - surfaceSize.height];
    surfaceSize = { width: inlineSize, height: blockSize };
    if (shown && zoom !== null) {
      if (zoom < Math.min(fitted(), 1)) zoomTo(null); // the Canvas outgrew the photo
      else pan(grownBy[0] / 2, grownBy[1] / 2); // keeps its middle in the middle
    }
    pointer = null;
    onHover(null); // the photo moved under the cursor, so the pixel it was over may not be there any more
    if (shown) draw();
  }).observe(surface, { box: 'device-pixel-content-box' });

  /** Zooms to `level` (null for Fit). The photo's point at (x, y) on the Canvas, in device px, stays there. */
  function zoomTo(level, x, y) {
    if (level !== null) {
      // What reads 100% is exactly that, or its pixels would blur.
      const exact = Math.round(level * 100) === 100 ? 1 : level;
      zoomedRect = zoomAt(shown.area, surfaceSize, photoRect(), exact, x, y);
    }
    zoom = level;
    onZoom(zoom === null ? 'Fit' : `${percent()}%`);
    moved();
  }

  /** Switches between Fit and 100%, at the point (x, y) on the Canvas in device px, or its centre. */
  function switchZoom(x = surfaceSize.width / 2, y = surfaceSize.height / 2) {
    if (shown && !shown.shape) zoomTo(zoom === null ? 1 : null, x, y);
  }

  /** Moves the photo by (dx, dy) device px, as far as it goes. */
  function pan(dx, dy) {
    if (zoom === null) return;
    const { x, y, w } = zoomedRect;
    zoomedRect = place(shown.area, surfaceSize, w / shown.area.width, x + dx, y + dy);
    moved();
  }

  function moved() {
    hover();
    drawSoon();
  }

  /** The photo pixel under the cursor, or null if there is none or it's outside the Crop. */
  function hoveredPixel() {
    const { area, crop } = shown;
    const pixel = pointer && photoPixelAt(whole(photoRect()), area.width, area.height, pointer.x, pointer.y);
    if (!pixel) return null;
    const [x, y] = [pixel.x + area.x, pixel.y + area.y];
    const inside = x >= crop.x && x < crop.x + crop.width && y >= crop.y && y < crop.y + crop.height;
    return inside ? { x, y } : null;
  }

  function hover() {
    const pixel = hoveredPixel();
    surface.classList.toggle('picking', picking && pixel !== null);
    surface.classList.toggle('coloring', coloring && pixel !== null);
    onHover(pixel);
  }

  const toDevice = ({ offsetX, offsetY }) => ({ x: offsetX * devicePixelRatio, y: offsetY * devicePixelRatio });

  // The frame lets the mouse through to the photo, except on its edges and corners.
  region.addEventListener('pointerdown', (event) => {
    const { handle } = event.target.dataset;
    if (!shown || event.button !== 0 || (event.target !== surface && !handle)) return;
    surface.setPointerCapture(event.pointerId); // so a drag goes on past the Canvas's edge
    const { left, top } = surface.getBoundingClientRect();
    press = { x: event.clientX - left, y: event.clientY - top, dragging: false, crop: shown.crop, handle, slide, coloring };
    surface.style.cursor = getComputedStyle(event.target).cursor;
    if (!coloring) return;
    pointer = toDevice(event);
    const pixel = hoveredPixel();
    if (pixel) colorDrag.press(pixel, { x: press.x, y: press.y });
  });
  surface.addEventListener('pointermove', (event) => {
    if (!shown) return;
    pointer = toDevice(event);
    hover();
    if (!press) return;
    const [dx, dy] = [event.offsetX - press.x, event.offsetY - press.y];
    if (shown.shape) {
      dragCrop((dx * devicePixelRatio) / fitted(), (dy * devicePixelRatio) / fitted());
      return;
    }
    if (!press.dragging && Math.hypot(dx, dy) <= CLICK_SLOP) return;
    if (press.coloring) {
      press.dragging = true;
      colorDrag.move(-dy);
      return;
    }
    Object.assign(press, { x: event.offsetX, y: event.offsetY, dragging: true });
    pan(dx * devicePixelRatio, dy * devicePixelRatio);
  });

  /** The mouse is now (dx, dy) photo pixels from where it was pressed in Crop mode. */
  function dragCrop(dx, dy) {
    const { photo, shape } = shown;
    const { crop, handle } = press;
    const dragged = handle ? resize(crop, handle, dx, dy, ratioOf(shape, crop, photo), photo) : move(crop, -dx, -dy, photo);
    if (!handle) {
      slide = {
        x: press.slide.x + (crop.x - dragged.x) * fitted(),
        y: press.slide.y + (crop.y - dragged.y) * fitted(),
      };
    }
    onCrop(dragged);
  }

  function release() {
    if (press?.coloring) colorDrag.release();
    press = null;
    surface.style.cursor = '';
    if (shown) drawSoon(); // for the photo to slide back
  }

  surface.addEventListener('pointerup', (event) => {
    const clicked = press && !press.dragging && !press.coloring;
    release();
    pointer = toDevice(event);
    if (clicked && picking) onPick(hoveredPixel());
    else if (clicked && hoveredPixel()) switchZoom(pointer.x, pointer.y);
  });
  surface.addEventListener('pointercancel', release);
  surface.addEventListener('pointerleave', () => {
    pointer = null;
    onHover(null);
  });

  // A pinch on a trackpad arrives as Ctrl+scroll, with 100 × the logarithm of how much it zooms.
  surface.addEventListener('wheel', (event) => {
    if (!shown) return;
    event.preventDefault();
    if (!event.ctrlKey && !event.metaKey) {
      pan(-event.deltaX * devicePixelRatio, -event.deltaY * devicePixelRatio);
      return;
    }
    const { x, y } = toDevice(event);
    scrollZoom(event.deltaY, x, y);
  }, { passive: false });

  /** Zooms in for a scroll up (`deltaY` below 0) or out for one down, at (x, y) on the Canvas in device px, or its centre. */
  function scrollZoom(deltaY, x = surfaceSize.width / 2, y = surfaceSize.height / 2) {
    if (!shown || shown.shape) return;
    const step = Math.min(Math.max(deltaY, -MAX_ZOOM_STEP), MAX_ZOOM_STEP);
    const level = zoomLevel(zoom ?? fitted(), Math.exp(-step / 100), fitted());
    pinched();
    zoomTo(level === fitted() ? null : level, x, y);
  }

  /** The size the photo shows at has changed, and may again soon: draws from the full-size Detail copy until it settles. */
  function pinched() {
    clearTimeout(pinching);
    pinching = setTimeout(() => {
      pinching = null;
      drawSoon();
    }, PINCH_END);
  }

  document.addEventListener('keydown', (event) => {
    const typing = event.target.matches('input[type="text"], input[type="search"]');
    if (event.key.toLowerCase() !== 'z' || event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing) return;
    switchZoom(pointer?.x, pointer?.y);
  });

  function draw() {
    const { width, height } = surfaceSize;
    surface.width = width;
    surface.height = height;

    const { photo, crop, developSettings, shape, area } = shown;
    const rect = whole(photoRect());
    const sharp = zoom !== null && (percent() === 100 || percent() >= 200);
    const size = Math.round(CHECKER_SQUARE_SIZE * devicePixelRatio);
    const checker = { ...checkerColours, size };
    pipeline.draw(context, photo, crop, developSettings, area, rect, sharp, checker, clippingOverlay, pinching !== null);
    if (shape) placeFrame(crop, area, rect);
    if (!press && (slide.x || slide.y)) {
      const back = (way) => (Math.abs(way) < 1 ? 0 : way * SLIDE_BACK);
      slide = { x: back(slide.x), y: back(slide.y) };
      drawSoon();
    }
  }

  /** Puts the frame around `crop`, with `area` at `rect`, on whole device pixels like the photo. */
  function placeFrame(crop, area, rect) {
    const across = (x) => (rect.x + Math.round(((x - area.x) / area.width) * rect.w)) / devicePixelRatio;
    const down = (y) => (rect.y + Math.round(((y - area.y) / area.height) * rect.h)) / devicePixelRatio;
    const [left, top] = [across(crop.x), down(crop.y)];
    Object.assign(frame.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${across(crop.x + crop.width) - left}px`,
      height: `${down(crop.y + crop.height) - top}px`,
    });
  }

  // Draws from the next animation frame, once however many calls come before it.
  let frameRequest = null;
  function drawSoon() {
    frameRequest ??= requestAnimationFrame(() => {
      frameRequest = null;
      draw();
    });
  }

  return {
    /**
     * Shows `crop` of `photo` through `developSettings` from the next animation frame. With a `shape`, one of SHAPES in
     * crop.js, it's in Crop mode: it shows all of the photo and the frame, which holds that shape. The photo is only
     * borrowed: destroy it yourself, after showing the one that replaces it. Another photo or Crop starts at Fit.
     */
    show(photo, crop, developSettings, shape) {
      const area = shape ? surrounding(crop, photo) : crop;
      const last = shown;
      shown = { photo, crop, developSettings, shape, area };
      emptyState.hidden = true;
      frame.hidden = !shape;
      if (photo !== last?.photo || !shape !== !last.shape || JSON.stringify(area) !== JSON.stringify(last.area)) {
        zoom = null;
        slide = { x: 0, y: 0 };
        release();
        onZoom('Fit');
      }
      if (photo === last?.photo && crop.angle !== last.crop.angle) pinched();
      if (photo === last?.photo) hover(); // another pixel may be under a still cursor
      drawSoon();
    },

    /** Marks the Clipping that `overlay` ({ shadows, highlights }) says on the Document, now and from then on. */
    showClipping(overlay) {
      clippingOverlay = overlay;
      if (shown) drawSoon();
    },

    /** Whether a click on the photo now picks a pixel, with a crosshair for a cursor, instead of zooming. */
    setPicking(on) {
      picking = on;
      if (shown) hover();
    },

    /** Whether a press on the photo now starts a Color drag, with a cursor that says so, instead of panning or zooming. */
    setColorDrag(on) {
      coloring = on;
      if (shown) hover();
    },

    /** Switches between Fit and 100%, at the Canvas's centre. */
    switchZoom: () => switchZoom(),

    /** Zooms in for a scroll up (`deltaY` below 0) or out for one down, at the Canvas's centre. */
    scrollZoom: (deltaY) => scrollZoom(deltaY),
  };
}
