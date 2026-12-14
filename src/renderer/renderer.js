import { fit } from './fit.js';

const canvas = document.querySelector('.canvas');
const surface = document.getElementById('document-canvas');
const emptyState = document.querySelector('.canvas-empty');
const inspectorPlaceholder = document.querySelector('.inspector-placeholder');

/** @type {{ name: string, bitmap: ImageBitmap } | null} */
let currentDocument = null;

// Show the shortcut the way the user's platform writes it.
if (navigator.userAgent.includes('Mac')) {
  document.getElementById('open-shortcut').textContent = '⌘O';
}

document.getElementById('open-image').addEventListener('click', openDocument);
window.openlr.onMenuOpen(openDocument);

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
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio;
  surface.width = Math.round(width * dpr);
  surface.height = Math.round(height * dpr);

  const ctx = surface.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { bitmap } = currentDocument;
  const { x, y, w, h } = fit(bitmap.width, bitmap.height, width, height);
  ctx.drawImage(bitmap, x, y, w, h);
}
