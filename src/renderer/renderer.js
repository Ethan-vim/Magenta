import { defaultDevelopSettings } from './adjustments.js';
import { createCanvas } from './canvas.js';
import { createHistogram } from './histogram.js';
import { createInspector } from './inspector.js';
import { createPipeline } from './pipeline.js';

const inspectorPlaceholder = document.querySelector('.inspector-placeholder');
const exportButton = document.getElementById('export');
const exportStatus = document.getElementById('export-status');
const revealButton = document.getElementById('reveal-export');

/** @type {{ name: string, photo: import('./pipeline.js').Photo, developSettings: Record<string, number>, cameraInfo: object } | null} */
let currentDocument = null;

const inspector = createInspector(document.querySelector('.adjustments'), (developSettings) => {
  currentDocument.developSettings = developSettings;
  showDocument();
});

/** All null until WebGPU has started, and for good if this computer can't run it. */
let pipeline = null;
let canvas = null;
let histogram = null;
const canvasReady = createPipeline().then((created) => {
  pipeline = created;
  canvas = createCanvas(document.querySelector('.canvas'), pipeline, (pixel) => histogram.hover(pixel));
  if (pipeline) {
    histogram = createHistogram(document.getElementById('histogram'), pipeline, canvas.showClipping, inspector.showCounts);
  } else inspectorPlaceholder.hidden = true;
});

/** Shows the current Document as it now looks, on the Canvas and in the Histogram. */
function showDocument() {
  const { photo, developSettings, cameraInfo } = currentDocument;
  canvas.show(photo, developSettings);
  histogram.show(photo, developSettings, cameraInfo);
}

// Say things the way the user's platform does.
if (navigator.userAgent.includes('Mac')) {
  document.getElementById('open-shortcut').textContent = '⌘O';
  revealButton.textContent = 'Show in Finder';
}

document.getElementById('open-image').addEventListener('click', openDocument);
window.magenta.onMenuOpen(openDocument);
exportButton.addEventListener('click', exportDocument);
window.magenta.onMenuExport(exportDocument);
revealButton.addEventListener('click', () => window.magenta.revealExport());

/** The ID of the newest file received, so a photo that finishes loading after a newer one arrived is dropped. */
let newestId = null;

async function openDocument() {
  await canvasReady;
  if (!pipeline) return;
  const file = await window.magenta.openDocument();
  if (!file) return;
  newestId = file.id;

  // Load the photo before touching the current Document, so a failed open leaves it as it was.
  let photo;
  try {
    photo = await pipeline.load(file.bytes);
  } catch (error) {
    if (file.id === newestId) window.magenta.reportDocumentOpenFailed(file.id, error.cause);
    return;
  }
  if (file.id !== newestId) {
    photo.destroy();
    return;
  }
  window.magenta.reportDocumentOpened(file.id);
  const replaced = currentDocument;
  currentDocument = { name: file.name, photo, developSettings: defaultDevelopSettings(), cameraInfo: file.cameraInfo };
  showDocument();
  // Only now that the Canvas can't draw it any more. exportDocument() frees the one it's exporting.
  if (replaced !== exportingDocument) replaced?.photo.destroy();
  inspector.open(currentDocument.developSettings);

  document.title = `${file.name} — Magenta`;
  inspectorPlaceholder.hidden = true;
  showExported(null);
  updateExportButton();
}

/** The Document being exported, or null. The user can open another one meanwhile. */
let exportingDocument = null;

function updateExportButton() {
  exportButton.disabled = !currentDocument || exportingDocument !== null;
}

/** Says that the file called `name` was exported, or nothing if it's null. */
function showExported(name) {
  exportStatus.textContent = name === null ? '' : `Exported ${name}`;
  exportStatus.title = name ?? ''; // the line has no room for a long one
  revealButton.hidden = name === null;
}

async function exportDocument() {
  if (!currentDocument || exportingDocument) return;
  exportingDocument = currentDocument;
  updateExportButton();
  try {
    const chosen = await window.magenta.chooseExport();
    if (!chosen) return;
    showExported(null);
    exportButton.textContent = 'Exporting…';
    const { photo, developSettings } = exportingDocument;
    const exported = await window.magenta.writeExport(await pipeline.export(photo, developSettings, chosen.type));
    if (exported) showExported(exported.name);
  } catch (error) {
    window.magenta.reportExportFailed(error.cause);
  } finally {
    if (exportingDocument !== currentDocument) exportingDocument.photo.destroy();
    exportingDocument = null;
    exportButton.textContent = 'Export';
    updateExportButton();
  }
}
