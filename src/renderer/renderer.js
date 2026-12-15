import { fit } from './fit.js';

const surface = document.getElementById('document-canvas');
const emptyState = document.querySelector('.canvas-empty');
const inspectorPlaceholder = document.querySelector('.inspector-placeholder');

/** @type {{ name: string, bitmap: ImageBitmap } | null} */
let currentDocument = null;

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
  const bitmap = await createImageBitmap(new Blob([file.bytes]));
  currentDocument?.bitmap.close();
  currentDocument = { name: file.name, bitmap };

  document.title = `${file.name} — OpenLR`;
  emptyState.hidden = true;
  inspectorPlaceholder.hidden = true;
  draw();
}

function draw() {
  surface.width = surfaceSize.width;
  surface.height = surfaceSize.height;

  // Lay out in CSS px, like the rest of the page; the transform maps them to device pixels.
  const dpr = window.devicePixelRatio;
  const ctx = surface.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { bitmap } = currentDocument;
  const { x, y, w, h } = fit(bitmap.width, bitmap.height, surfaceSize.width / dpr, surfaceSize.height / dpr);
  ctx.drawImage(bitmap, x, y, w, h);
}
