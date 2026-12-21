import { fitLevel, photoPixelAt, place, whole, zoomAt, zoomLevel } from './fit.js';

/** Checkerboard square size in CSS px. */
const CHECKER_SQUARE_SIZE = 8;

/** How far the mouse may move between press and release, in CSS px, and still click. Further, it drags. */
const CLICK_SLOP = 3;

/** The most that one scroll event zooms by. A mouse wheel's notch is far bigger than any step of a pinch. */
const MAX_ZOOM_STEP = 25;

/** How long after its last event a pinch counts as over, in ms. */
const PINCH_END = 200;

/**
 * Runs everything in `region`, the Canvas: the Document, the checkerboard behind it and the empty state.
 * If `pipeline` is null, it says that this computer's graphics aren't supported, and returns null.
 * @param {(pixel: { x: number, y: number } | null) => void} onHover called as the cursor moves, with the photo pixel
 *   under it, or null when it's off the photo
 * @param {(level: string) => void} onZoom called with the zoom level, "Fit" or such as "100%", when it changes
 */
export function createCanvas(region, pipeline, onHover, onZoom) {
  const emptyState = region.querySelector('.canvas-empty');
  if (!pipeline) {
    emptyState.hidden = true;
    region.querySelector('#unsupported').hidden = false;
    return null;
  }

  const surface = region.querySelector('canvas');
  const context = pipeline.configure(surface);
  const style = getComputedStyle(region);
  const checkerColours = {
    light: style.getPropertyValue('--checker-light'),
    dark: style.getPropertyValue('--checker-dark'),
  };

  /** The photo on show and its Develop settings, or null in the empty state. */
  let shown = null;
  /** Which Clipping to mark on the Document. */
  let clippingOverlay = { shadows: false, highlights: false };

  /** The surface's exact on-screen size in device pixels, as the ResizeObserver last reported it. */
  let surfaceSize = { width: 0, height: 0 };

  /** The zoom level, in screen pixels per photo pixel, or null at Fit. */
  let zoom = null;
  /** Where the photo is while zoomed, from place(). */
  let zoomedRect = null;
  /** Where the cursor is on the Canvas, in device px, or null. */
  let pointer = null;
  /** The press of the mouse under way: where it last panned from, in CSS px, and whether it has become a drag. Or null. */
  let press = null;
  /** The timer that runs out once the pinch under way is over, or null. */
  let pinching = null;

  const fitted = () => fitLevel(shown.photo, surfaceSize, devicePixelRatio);
  /** Where the photo is now, not rounded (see place()). */
  const photoRect = () => (zoom === null ? place(shown.photo, surfaceSize, fitted(), 0, 0) : zoomedRect);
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
      zoomedRect = zoomAt(shown.photo, surfaceSize, photoRect(), exact, x, y);
    }
    zoom = level;
    onZoom(zoom === null ? 'Fit' : `${percent()}%`);
    moved();
  }

  /** Switches between Fit and 100%, at the point (x, y) on the Canvas in device px, or its centre. */
  function switchZoom(x = surfaceSize.width / 2, y = surfaceSize.height / 2) {
    if (shown) zoomTo(zoom === null ? 1 : null, x, y);
  }

  /** Moves the photo by (dx, dy) device px, as far as it goes. */
  function pan(dx, dy) {
    if (zoom === null) return;
    const { x, y, w } = zoomedRect;
    zoomedRect = place(shown.photo, surfaceSize, w / shown.photo.width, x + dx, y + dy);
    moved();
  }

  function moved() {
    hover();
    drawSoon();
  }

  /** The photo pixel under the cursor, or null. */
  function hoveredPixel() {
    const { width, height } = shown.photo;
    return pointer && photoPixelAt(whole(photoRect()), width, height, pointer.x, pointer.y);
  }

  function hover() {
    onHover(hoveredPixel());
  }

  const toDevice = ({ offsetX, offsetY }) => ({ x: offsetX * devicePixelRatio, y: offsetY * devicePixelRatio });

  surface.addEventListener('pointerdown', (event) => {
    if (!shown || event.button !== 0) return;
    surface.setPointerCapture(event.pointerId); // so a drag goes on past the Canvas's edge
    press = { x: event.offsetX, y: event.offsetY, dragging: false };
  });
  surface.addEventListener('pointermove', (event) => {
    if (!shown) return;
    pointer = toDevice(event);
    hover();
    if (!press) return;
    const [dx, dy] = [event.offsetX - press.x, event.offsetY - press.y];
    if (!press.dragging && Math.hypot(dx, dy) <= CLICK_SLOP) return;
    press = { x: event.offsetX, y: event.offsetY, dragging: true };
    pan(dx * devicePixelRatio, dy * devicePixelRatio);
  });
  surface.addEventListener('pointerup', (event) => {
    const clicked = press && !press.dragging;
    press = null;
    pointer = toDevice(event);
    if (clicked && hoveredPixel()) switchZoom(pointer.x, pointer.y);
  });
  surface.addEventListener('pointercancel', () => (press = null));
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
    if (!shown) return;
    const step = Math.min(Math.max(deltaY, -MAX_ZOOM_STEP), MAX_ZOOM_STEP);
    const level = zoomLevel(zoom ?? fitted(), Math.exp(-step / 100), fitted());
    clearTimeout(pinching);
    pinching = setTimeout(() => {
      pinching = null;
      drawSoon();
    }, PINCH_END);
    zoomTo(level === fitted() ? null : level, x, y);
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

    const { photo, developSettings } = shown;
    const sharp = zoom !== null && (percent() === 100 || percent() >= 200);
    const size = Math.round(CHECKER_SQUARE_SIZE * devicePixelRatio);
    const checker = { ...checkerColours, size };
    pipeline.draw(context, photo, developSettings, whole(photoRect()), sharp, checker, clippingOverlay, pinching !== null);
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
     * Shows `photo` through `developSettings` from the next animation frame. The photo is only borrowed: destroy it
     * yourself, after showing the one that replaces it. Another photo starts at Fit.
     */
    show(photo, developSettings) {
      if (photo !== shown?.photo) {
        zoom = null;
        press = null;
        onZoom('Fit');
      }
      shown = { photo, developSettings };
      emptyState.hidden = true;
      drawSoon();
    },

    /** Marks the Clipping that `overlay` ({ shadows, highlights }) says on the Document, now and from then on. */
    showClipping(overlay) {
      clippingOverlay = overlay;
      if (shown) drawSoon();
    },

    /** Switches between Fit and 100%, at the Canvas's centre. */
    switchZoom: () => switchZoom(),

    /** Zooms in for a scroll up (`deltaY` below 0) or out for one down, at the Canvas's centre. */
    scrollZoom: (deltaY) => scrollZoom(deltaY),
  };
}
