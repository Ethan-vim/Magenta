import { fit } from './fit.js';

const surface = document.getElementById('document-canvas');
const emptyState = document.querySelector('.canvas-empty');
const inspectorPlaceholder = document.querySelector('.inspector-placeholder');

/** @type {{ name: string, bitmap: ImageBitmap } | null} */
let currentDocument = null;

/** Checkerboard square size in CSS px. */
const CHECKER_SQUARE_SIZE = 8;
const rootStyle = getComputedStyle(document.documentElement);
const checkerColours = {
  light: rootStyle.getPropertyValue('--checker-light'),
  dark: rootStyle.getPropertyValue('--checker-dark'),
};

/** The canvas's exact on-screen size in device pixels, as the ResizeObserver last reported it. */
let surfaceSize = { width: 0, height: 0 };

// Show the shortcut the way the user's platform writes it.
if (navigator.userAgent.includes('Mac')) {
  document.getElementById('open-shortcut').textContent = '⌘O';
}

document.getElementById('open-image').addEventListener('click', openDocument);
window.openlr.onMenuOpen(openDocument);

// Redraw whenever the surface's size in device pixels changes: window resizes, and moves to a screen
// with a different pixel ratio. Using the reported size keeps the backing pixels 1:1 with the screen.
new ResizeObserver(([entry]) => {
  const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
  surfaceSize = { width: inlineSize, height: blockSize };
  if (currentDocument) draw();
}).observe(surface, { box: 'device-pixel-content-box' });

async function openDocument() {
  const file = await window.openlr.openDocument();
  if (!file) return;

  // Decode before touching the current Document, so a failed open leaves it as it was.
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([file.bytes]));
  } catch {
    window.openlr.reportDocumentOpenFailed();
    return;
  }
  currentDocument?.bitmap.close();
  currentDocument = { name: file.name, bitmap };

  document.title = `${file.name} — OpenLR`;
  emptyState.hidden = true;
  inspectorPlaceholder.hidden = true;
  draw();
}

function draw() {
  const { width, height } = surfaceSize;
  surface.width = width;
  surface.height = height;

  // Fit in CSS px, then snap to whole device pixels so the Document's edges and the squares stay crisp.
  const dpr = window.devicePixelRatio;
  const { bitmap } = currentDocument;
  const fitted = fit(bitmap.width, bitmap.height, width / dpr, height / dpr);
  const [x, y, w, h] = [fitted.x, fitted.y, fitted.w, fitted.h].map((v) => Math.round(v * dpr));

  const ctx = surface.getContext('2d');
  ctx.fillStyle = checkerboard(ctx, Math.round(CHECKER_SQUARE_SIZE * dpr), x, y);
  ctx.fillRect(x, y, w, h);
  ctx.drawImage(bitmap, x, y, w, h);
}

// A repeating two-grey checkerboard with `size`-px squares, starting at (x, y), so the Document's
// transparent parts are visible.
function checkerboard(ctx, size, x, y) {
  const tile = new OffscreenCanvas(size * 2, size * 2);
  const tileCtx = tile.getContext('2d');
  tileCtx.fillStyle = checkerColours.light;
  tileCtx.fillRect(0, 0, size * 2, size * 2);
  tileCtx.fillStyle = checkerColours.dark;
  tileCtx.fillRect(size, 0, size, size);
  tileCtx.fillRect(0, size, size, size);
  const pattern = ctx.createPattern(tile, 'repeat');
  pattern.setTransform(new DOMMatrix().translate(x, y));
  return pattern;
}
