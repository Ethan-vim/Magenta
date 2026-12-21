import { defaultDevelopSettings } from './adjustments.js';
import { createCanvas } from './canvas.js';
import { createHistogram } from './histogram.js';
import { createInspector } from './inspector.js';
import { createPipeline } from './pipeline.js';
import { readSidecar, sidecarText } from './sidecar.js';
import { createSteps } from './steps.js';

const inspectorPlaceholder = document.querySelector('.inspector-placeholder');
const exportButton = document.getElementById('export');
const exportEditsButton = document.getElementById('export-edits');
const exportStatus = document.getElementById('export-status');
const revealButton = document.getElementById('reveal-export');
const undoButton = document.getElementById('undo');
const redoButton = document.getElementById('redo');
const beforeButton = document.getElementById('before');
const beforeLabel = document.getElementById('before-label');
const zoomButton = document.getElementById('zoom');
const isMac = navigator.userAgent.includes('Mac');

/** @type {{ name: string, photo: import('./pipeline.js').Photo, developSettings: Record<string, number>, cameraInfo: object } | null} */
let currentDocument = null;

/** The current Document's Steps. */
let steps = createSteps();

const inspector = createInspector(document.querySelector('.inspector'), (developSettings, removed) => {
  if (!currentDocument) return; // Modules can be removed before a photo opens
  steps.change(currentDocument.developSettings, developSettings, removed);
  currentDocument.developSettings = developSettings;
  typing = false; // the box now shows the applied value, so there is no typing left to undo
  showDocument();
  updateToolbar();
  saveEdits();
});

/** All null until WebGPU has started, and for good if this computer can't run it. */
let pipeline = null;
let canvas = null;
let histogram = null;
const canvasReady = createPipeline().then((created) => {
  pipeline = created;
  canvas = createCanvas(
    document.querySelector('.canvas'),
    pipeline,
    (pixel) => histogram.hover(pixel),
    (level) => (zoomButton.textContent = level),
  );
  if (pipeline) {
    histogram = createHistogram(document.getElementById('histogram'), pipeline, canvas.showClipping, inspector.showCounts);
  } else inspectorPlaceholder.hidden = true;
});

/** Shows the current Document on the Canvas and in the Histogram: as it now looks, or its Before. */
function showDocument(before = false) {
  beforeButton.ariaPressed = String(before);
  beforeLabel.hidden = !before;
  const { photo, cameraInfo } = currentDocument;
  const developSettings = before ? defaultDevelopSettings() : currentDocument.developSettings;
  canvas.show(photo, developSettings);
  histogram.show(photo, developSettings, cameraInfo);
}

// Say things the way the user's platform does.
if (isMac) {
  document.getElementById('open-shortcut').textContent = '⌘O';
  undoButton.title = 'Undo (⌘Z)';
  redoButton.title = 'Redo (⇧⌘Z)';
  revealButton.textContent = 'Show in Finder';
}

document.getElementById('open-image').addEventListener('click', openDocument);
window.magenta.onMenuOpen(openDocument);
exportButton.addEventListener('click', exportDocument);
window.magenta.onMenuExport(exportDocument);
exportEditsButton.addEventListener('click', exportEdits);
window.magenta.onMenuExportEdits(exportEdits);
revealButton.addEventListener('click', () => window.magenta.revealExport());

// With a listener, even an empty one, a closing window first handles the input still waiting, so its change is saved too.
window.addEventListener('beforeunload', () => {});

const isTextBox = (element) => element.matches('input[type="text"], input[type="search"]');

/** Whether the user is typing in a text box, so there is text to undo rather than a Step. */
let typing = false;
window.addEventListener('input', (event) => (typing = isTextBox(event.target)));
window.addEventListener('focusout', () => (typing = false));
window.addEventListener('change', (event) => {
  if (event.target.type === 'text') typing = false; // applied, or put back if it was no number
});

// Each press of the mouse or a key starts a new Step, but a held key's repeats and a double-click's second press carry it on.
window.addEventListener('pointerdown', (event) => {
  // Applies what was typed before a slider moves, as the box loses focus only after that.
  if (typing && event.target !== document.activeElement) document.activeElement.blur();
  steps.end();
}, true);
window.addEventListener('mousedown', (event) => {
  if (event.detail > 1) steps.resume();
}, true);
window.addEventListener('keydown', (event) => {
  // While the mouse is held, as :active says, a key such as J isn't the end of its drag.
  if (!event.repeat && !document.querySelector(':active')) steps.end();
}, true);

function updateToolbar() {
  undoButton.disabled = !steps.canUndo();
  redoButton.disabled = !steps.canRedo();
  beforeButton.disabled = !currentDocument;
  zoomButton.disabled = !currentDocument;
}

function undo() {
  if (typing) document.execCommand('undo');
  else {
    const step = steps.undo();
    if (step) restore(step.before, step.removed, true);
  }
}

function redo() {
  if (typing) document.execCommand('redo');
  else {
    const step = steps.redo();
    if (step) restore(step.after, step.removed, false);
  }
}

/** Shows `developSettings`, with the Module `removed` by the Step, if any, in Main or not. */
function restore(developSettings, removed, inMain) {
  currentDocument.developSettings = developSettings;
  inspector.open(developSettings);
  if (removed) inspector.setInMain(removed, inMain);
  showDocument();
  updateToolbar();
  saveEdits();
}

/** Saves the current Document's edits in its Sidecar, which it has only if it isn't at the defaults. */
function saveEdits() {
  const text = sidecarText(currentDocument.developSettings);
  window.magenta.changeEdits(text === sidecarText(defaultDevelopSettings()) ? null : text);
}

undoButton.addEventListener('click', undo);
redoButton.addEventListener('click', redo);
window.magenta.onMenuUndo(undo);
window.magenta.onMenuRedo(redo);
zoomButton.addEventListener('click', () => canvas.switchZoom());
zoomButton.addEventListener('wheel', (event) => {
  event.preventDefault();
  canvas?.scrollZoom(event.deltaY);
}, { passive: false });
window.magenta.onMenuZoom(() => canvas?.switchZoom()); // no Canvas until WebGPU has started
window.addEventListener('keydown', (event) => {
  if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && (key !== 'y' || isMac)) return;
  event.preventDefault(); // or the menu, or the text box, does it as well
  if (key === 'y' || event.shiftKey) redo();
  else undo();
});

function toggleBefore() {
  if (currentDocument) showDocument(beforeButton.ariaPressed === 'false');
}

beforeButton.addEventListener('click', toggleBefore);
window.magenta.onMenuBefore(toggleBefore);
window.addEventListener('keydown', (event) => {
  // The character, as its key differs between keyboards. Alt is allowed, as some need it to type one.
  if (event.key !== '\\' || event.ctrlKey || event.metaKey || isTextBox(event.target)) return;
  event.preventDefault(); // or a Mac's menu does it as well
  if (!event.repeat) toggleBefore();
});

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
  const prepared = await window.magenta.prepareDocument(file.id);
  if (!prepared || file.id !== newestId) {
    photo.destroy();
    return;
  }
  window.magenta.reportDocumentOpened(file.id);
  const { developSettings, problem } = readSidecar(prepared.edits);
  if (problem) window.magenta.reportEditsUnreadable(problem);
  const replaced = currentDocument;
  currentDocument = { name: file.name, photo, developSettings, cameraInfo: file.cameraInfo };
  showDocument();
  // Only now that the Canvas can't draw it any more. exportDocument() frees the one it's exporting.
  if (replaced !== exportingDocument) replaced?.photo.destroy();
  inspector.open(currentDocument.developSettings);
  steps = createSteps();
  updateToolbar();

  document.title = `${file.name} — Magenta`;
  inspectorPlaceholder.hidden = true;
  showExported(null);
  updateExportButton();
  exportEditsButton.disabled = false;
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

async function exportEdits() {
  if (exportEditsButton.disabled) return; // no Document is open, or the save dialog already is
  exportEditsButton.disabled = true;
  const exported = await window.magenta.exportEdits(sidecarText(currentDocument.developSettings));
  if (exported) showExported(exported.name);
  exportEditsButton.disabled = false;
}
