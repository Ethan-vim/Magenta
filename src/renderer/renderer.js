import { defaultDevelopSettings } from './adjustments.js';
import { createCanvas } from './canvas.js';
import { createColorDrag } from './color-drag.js';
import { createCropBox } from './crop-box.js';
import { decode } from './decode.js';
import { createHistogram } from './histogram.js';
import { createInspector } from './inspector.js';
import { createPipeline } from './pipeline.js';
import { readSidecar, sidecarText, sidecarToKeep } from './sidecar.js';
import { createSteps } from './steps.js';
import { pickedBalance } from './white-balance.js';

const inspectorPlaceholder = document.querySelector('.inspector-placeholder');
const exportButton = document.getElementById('export');
const exportEditsButton = document.getElementById('export-edits');
const exportStatus = document.getElementById('export-status');
const revealButton = document.getElementById('reveal-export');
const undoButton = document.getElementById('undo');
const redoButton = document.getElementById('redo');
const cropButton = document.getElementById('crop');
const beforeButton = document.getElementById('before');
const beforeLabel = document.getElementById('before-label');
const zoomButton = document.getElementById('zoom');
const toolbarNote = document.getElementById('toolbar-note');
const isMac = navigator.userAgent.includes('Mac');

/** @type {{ name: string, photo: import('./pipeline.js').Photo, crop: object, developSettings: Record<string, number>, cameraInfo: object } | null} */
let currentDocument = null;

/** The current Document's Steps. */
let steps = createSteps();

const inspector = createInspector(document.querySelector('.inspector'), (developSettings, removed) => {
  if (!currentDocument) return; // Modules can be removed before a photo opens
  change({ developSettings }, removed);
}, () => {
  if (coloring && !inspector.mixerTab()) setColoring(false);
});

const eyedropperButton = document.getElementById('eyedropper'); // the Inspector made it
const colorDragButton = document.getElementById('color-drag'); // and this

/** The Crop from when Crop mode was entered, which Esc puts back, or null outside it. */
let cropBefore = null;
const cropBox = createCropBox(document.querySelector('.crop-box'), (crop) => change({ crop }), () => setCropMode(false));

/** Changes `edits`, the current Document's Develop settings or its Crop, as part of the current Step. */
function change(edits, removed) {
  typing = false; // a number box now shows the applied value, so there is no typing left to undo
  const { developSettings, crop } = currentDocument;
  steps.change({ developSettings, crop }, { developSettings, crop, ...edits }, removed);
  Object.assign(currentDocument, edits);
  showDocument();
  updateToolbar();
  saveEdits();
}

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
    (crop) => change({ crop }),
    pickNeutral,
    { ...colorDrag, press: pressColor },
  );
  if (pipeline) {
    histogram = createHistogram(document.getElementById('histogram'), pipeline, canvas.showClipping, inspector.showCounts);
  } else inspectorPlaceholder.hidden = true;
});

/** Shows the current Document on the Canvas and in the Histogram: as it now looks, or its Before. */
function showDocument(before = false) {
  beforeButton.ariaPressed = String(before);
  beforeLabel.hidden = !before;
  const { photo, crop, cameraInfo } = currentDocument;
  const developSettings = before ? defaultDevelopSettings(photo) : currentDocument.developSettings;
  if (!cropBefore) cropBox.hide();
  canvas.show(photo, crop, developSettings, cropBefore && cropBox.show(photo, crop));
  histogram.show(photo, crop, developSettings, cameraInfo);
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
  // Alone, they change nothing, but can lock a curve's drag. On a Mac, :active misses one that began with Control held.
  if (event.key === 'Shift' || event.key === 'Control') return;
  // While the mouse is held, as :active says, a key such as J isn't the end of its drag.
  if (!event.repeat && !document.querySelector(':active')) steps.end();
}, true);

function updateToolbar() {
  undoButton.disabled = !steps.canUndo();
  redoButton.disabled = !steps.canRedo();
  cropButton.disabled = !currentDocument;
  cropButton.ariaPressed = String(cropBefore !== null);
  beforeButton.disabled = !currentDocument;
  eyedropperButton.disabled = colorDragButton.disabled = cropBefore !== null; // without a Document, their Modules are
  zoomButton.disabled = !currentDocument || cropBefore !== null; // Crop mode is at Fit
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

/** Shows `edits`, the Develop settings and Crop, with the Module `removed` by the Step, if any, in Main or not. */
function restore(edits, removed, inMain) {
  Object.assign(currentDocument, edits);
  inspector.open(edits.developSettings, currentDocument.photo);
  if (removed) inspector.setInMain(removed, inMain);
  showDocument();
  updateToolbar();
  saveEdits();
}

/** Saves the current Document's edits in its Sidecar, which it has only if it isn't at its photo's defaults. */
function saveEdits() {
  const { photo, crop, developSettings } = currentDocument;
  window.magenta.changeEdits(sidecarToKeep(developSettings, crop, photo));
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

function setCropMode(on) {
  if (!currentDocument) return;
  if (typing) document.activeElement.blur(); // applies what was typed, as from the menu the box is still in use
  setPicking(false);
  setColoring(false);
  cropBefore = on ? currentDocument.crop : null;
  showDocument(beforeButton.ariaPressed === 'true');
  updateToolbar();
}

/** The button that was clicked with the mouse and still has the focus, or null. */
let clickedButton = null;
window.addEventListener('focusin', () => (clickedButton = null));
window.addEventListener('click', (event) => {
  if (event.detail > 0) clickedButton = event.target.closest('button'); // 0 from the keyboard
});

const toggleCropMode = () => setCropMode(cropBefore === null);
cropButton.addEventListener('click', toggleCropMode);
window.magenta.onMenuCrop(toggleCropMode);
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || isTextBox(event.target)) return;
  if (event.key.toLowerCase() === 'r' && !event.repeat) toggleCropMode();
  if (!cropBefore) return;
  if (event.key === 'Escape') {
    if (currentDocument.crop !== cropBefore) change({ crop: cropBefore }); // a change turns Before off
    setCropMode(false);
  } else if (event.key === 'Enter' && (event.target === clickedButton || !event.target.matches('button'))) {
    event.preventDefault(); // or it presses that button again
    setCropMode(false);
  }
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

/** Whether the white balance eyedropper is on, so that a click on the photo picks what should be neutral. */
let picking = false;

function setPicking(on) {
  picking = on;
  eyedropperButton.ariaPressed = String(on);
  showNote(openingNote);
  canvas.setPicking(on);
}

function togglePicking() {
  if (!currentDocument || cropBefore) return;
  setPicking(!picking);
  if (!picking) return;
  setColoring(false);
  showDocument(); // no longer its Before
}

/** Sets Temp and Tint so that the photo is neutral around `pixel` ({ x, y }), or only ends the eyedropper for null. */
async function pickNeutral(pixel) {
  if (!pixel) return setPicking(false);
  showNote(openingNote);
  const { photo, crop } = currentDocument;
  const balance = pickedBalance(photo, await pipeline.patch(photo, crop, pixel.x, pixel.y));
  if (!picking || photo !== currentDocument.photo) return; // ended meanwhile
  if (!balance) return showNote('That spot is too bright to judge');
  setPicking(false);
  change({ developSettings: { ...currentDocument.developSettings, ...balance } });
  inspector.open(currentDocument.developSettings, photo);
}

eyedropperButton.addEventListener('click', togglePicking);
window.addEventListener('click', ({ target }) => {
  // The Canvas says itself where on it a click is.
  if (picking && !target.closest('#eyedropper, #document-canvas')) setPicking(false);
});
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || isTextBox(event.target)) return;
  if (event.key.toLowerCase() === 'w') togglePicking();
  else if (event.key === 'Escape' && picking) setPicking(false);
});

/** Whether Color drag is on, so that dragging on a colour in the photo changes it. */
let coloring = false;
const colorDrag = createColorDrag(
  document.querySelector('.color-bar'),
  (changes) => inspector.changeMixer(changes),
  () => showNote('That spot has no color to change'),
);

function setColoring(on) {
  coloring = on;
  colorDragButton.ariaPressed = String(on);
  showNote(openingNote);
  colorDrag.cancel();
  canvas.setColorDrag(on);
}

function toggleColoring() {
  if (!currentDocument || cropBefore || !inspector.mixerTab()) return;
  setColoring(!coloring);
  if (!coloring) return;
  setPicking(false);
  showDocument(); // no longer its Before
}

/** The user pressed on `pixel` ({ x, y }) of the photo, at `place` on the Canvas, to drag its colour. */
function pressColor({ x, y }, place) {
  showNote(openingNote);
  const { photo, crop, developSettings } = currentDocument;
  const reading = pipeline.mixerInput(photo, crop, developSettings, x, y);
  colorDrag.press(place, reading, inspector.mixerTab(), developSettings);
}

colorDragButton.addEventListener('click', toggleColoring);
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || isTextBox(event.target)) return;
  if (event.key.toLowerCase() === 'm') toggleColoring();
  else if (event.key === 'Escape' && coloring) setColoring(false);
});

/** The ID of the newest file received, so a photo that finishes loading after a newer one arrived is dropped. */
let newestId = null;
/** What the Toolbar says while a photo opens, or nothing. */
let openingNote = '';

async function openDocument() {
  await canvasReady;
  if (!pipeline) return;
  const file = await window.magenta.openDocument();
  if (!file) return;
  newestId = file.id;
  showNote((openingNote = `Opening ${file.name}…`));
  try {
    await showFile(file);
  } finally {
    if (file.id === newestId) showNote((openingNote = '')); // shown, failed or given up, and no newer file has taken the note
  }
}

/** Says `text` in the Toolbar, or nothing if it's empty. */
function showNote(text) {
  toolbarNote.textContent = text;
  toolbarNote.title = text; // the Toolbar has no room for a long name
}

/** Loads the photo of `file` and shows it as the Document, unless a newer file arrives meanwhile. */
async function showFile(file) {
  // Load the photo before touching the current Document, so a failed open leaves it as it was.
  let photo, cameraDetails;
  try {
    const decoded = await decode(file.bytes, file.name, pipeline.maxSide);
    cameraDetails = decoded.cameraDetails;
    photo = await pipeline.load(decoded);
  } catch (error) {
    if (file.id === newestId) window.magenta.reportDocumentOpenFailed(file.id, error.cause);
    return;
  }
  if (file.id !== newestId) {
    photo.destroy();
    return;
  }
  const prepared = await window.magenta.prepareDocument(file.id, cameraDetails);
  if (!prepared || file.id !== newestId) {
    photo.destroy();
    return;
  }
  window.magenta.reportDocumentOpened(file.id);
  const { developSettings, crop, problem } = readSidecar(prepared.edits, photo);
  if (problem) window.magenta.reportEditsUnreadable(problem);
  const replaced = currentDocument;
  currentDocument = { name: file.name, photo, crop, developSettings, cameraInfo: prepared.cameraInfo };
  cropBefore = null;
  setPicking(false);
  setColoring(false);
  showDocument();
  // Only now that the Canvas can't draw it any more. exportDocument() frees the one it's exporting.
  if (replaced !== exportingDocument) replaced?.photo.destroy();
  inspector.open(currentDocument.developSettings, photo);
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
    const { photo, crop, developSettings } = exportingDocument;
    const exported = await window.magenta.writeExport(await pipeline.export(photo, crop, developSettings, chosen.type));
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
  const { photo, crop, developSettings } = currentDocument;
  const exported = await window.magenta.exportEdits(sidecarText(developSettings, crop, photo));
  if (exported) showExported(exported.name);
  exportEditsButton.disabled = false;
}
