import { fit, photoPixelAt } from './fit.js';

/** Checkerboard square size in CSS px. */
const CHECKER_SQUARE_SIZE = 8;

/**
 * Runs everything in `region`, the Canvas: the Document, the checkerboard behind it and the empty state.
 * If `pipeline` is null, it says that this computer's graphics aren't supported, and returns null.
 * @param {(pixel: { x: number, y: number } | null) => void} onHover called as the cursor moves, with the photo pixel
 *   under it, or null when it's off the photo
 */
export function createCanvas(region, pipeline, onHover) {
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

  // Redraw whenever the surface's size in device pixels changes: window resizes, and moves to a screen
  // with a different pixel ratio. Using the reported size keeps the backing pixels 1:1 with the screen.
  // It already runs at most once per frame, and waiting for the next one would show the Document stretched.
  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
    surfaceSize = { width: inlineSize, height: blockSize };
    onHover(null); // the photo moved under the cursor, so the pixel it was over may not be there any more
    if (shown) draw();
  }).observe(surface, { box: 'device-pixel-content-box' });

  surface.addEventListener('pointermove', (event) => {
    if (!shown) return;
    const { width, height } = shown.photo;
    const rect = fit(width, height, surfaceSize.width, surfaceSize.height, devicePixelRatio);
    onHover(photoPixelAt(rect, width, height, event.offsetX * devicePixelRatio, event.offsetY * devicePixelRatio));
  });
  surface.addEventListener('pointerleave', () => onHover(null));

  function draw() {
    const { width, height } = surfaceSize;
    surface.width = width;
    surface.height = height;

    const { photo, developSettings } = shown;
    const { x, y, w, h } = fit(photo.width, photo.height, width, height, devicePixelRatio);
    const size = Math.round(CHECKER_SQUARE_SIZE * devicePixelRatio);
    pipeline.draw(context, photo, developSettings, [x, y, w, h], { ...checkerColours, size }, clippingOverlay);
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
     * yourself, after showing the one that replaces it.
     */
    show(photo, developSettings) {
      shown = { photo, developSettings };
      emptyState.hidden = true;
      drawSoon();
    },

    /** Marks the Clipping that `overlay` ({ shadows, highlights }) says on the Document, now and from then on. */
    showClipping(overlay) {
      clippingOverlay = overlay;
      if (shown) drawSoon();
    },
  };
}
