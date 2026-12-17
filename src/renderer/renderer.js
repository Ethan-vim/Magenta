import { defaultDevelopSettings } from './adjustments.js';
import { fit } from './fit.js';
import { createInspector } from './inspector.js';
import { createPipeline } from './pipeline.js';

const surface = document.getElementById('document-canvas');
const emptyState = document.querySelector('.canvas-empty');
const inspectorPlaceholder = document.querySelector('.inspector-placeholder');

/** @type {{ name: string, texture: GPUTexture, developSettings: Record<string, number> } | null} */
let currentDocument = null;

const inspector = createInspector(document.querySelector('.adjustments'), (developSettings) => {
  currentDocument.developSettings = developSettings;
  requestDraw();
});

/** Checkerboard square size in CSS px. */
const CHECKER_SQUARE_SIZE = 8;
const rootStyle = getComputedStyle(document.documentElement);
const checkerColours = {
  light: rootStyle.getPropertyValue('--checker-light'),
  dark: rootStyle.getPropertyValue('--checker-dark'),
};

/** Draws the Document; null until it has started, and for good if this computer can't run WebGPU. */
let pipeline = null;
const pipelineReady = createPipeline(surface).then((created) => {
  pipeline = created;
  if (pipeline) return;
  emptyState.hidden = true;
  inspectorPlaceholder.hidden = true;
  document.getElementById('unsupported').hidden = false;
});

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
// It already runs at most once per frame, and waiting for the next one would show the Document stretched.
new ResizeObserver(([entry]) => {
  const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0];
  surfaceSize = { width: inlineSize, height: blockSize };
  if (currentDocument) draw();
}).observe(surface, { box: 'device-pixel-content-box' });

/** The ID of the newest file received, so a photo that finishes loading after a newer one arrived is dropped. */
let newestId = null;

async function openDocument() {
  await pipelineReady;
  if (!pipeline) return;
  const file = await window.openlr.openDocument();
  if (!file) return;
  newestId = file.id;

  // Decode and upload before touching the current Document, so a failed open leaves it as it was.
  let texture;
  try {
    const bitmap = await createImageBitmap(new Blob([file.bytes]), { premultiplyAlpha: 'none' });
    texture = await pipeline.upload(bitmap);
  } catch (error) {
    if (file.id === newestId) window.openlr.reportDocumentOpenFailed(file.id, error.cause);
    return;
  }
  if (file.id !== newestId) {
    texture.destroy();
    return;
  }
  window.openlr.reportDocumentOpened(file.id);
  currentDocument?.texture.destroy();
  currentDocument = { name: file.name, texture, developSettings: defaultDevelopSettings() };
  inspector.open(currentDocument.developSettings);

  document.title = `${file.name} — OpenLR`;
  emptyState.hidden = true;
  inspectorPlaceholder.hidden = true;
  requestDraw();
}

// Draws on the next animation frame, once however many changes ask for it before then.
let frameRequest = null;
function requestDraw() {
  frameRequest ??= requestAnimationFrame(() => {
    frameRequest = null;
    draw();
  });
}

function draw() {
  const { width, height } = surfaceSize;
  surface.width = width;
  surface.height = height;

  // Fit in CSS px, then snap to whole device pixels so the Document's edges and the squares stay crisp.
  const dpr = window.devicePixelRatio;
  const { texture, developSettings } = currentDocument;
  const fitted = fit(texture.width, texture.height, width / dpr, height / dpr);
  const [x, y, w, h] = [fitted.x, fitted.y, fitted.w, fitted.h].map((v) => Math.round(v * dpr));

  pipeline.draw(texture, developSettings, [x, y, w, h], { ...checkerColours, size: Math.round(CHECKER_SQUARE_SIZE * dpr) });
}
