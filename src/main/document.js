// The file half of the open Document: which file it came from, and everything about choosing one.
// The renderer decides whether a photo could be shown and reports back by ID, so the two can't disagree.
const fs = require('node:fs/promises');
const path = require('node:path');
const { extractExif, readCameraDetails, writeExif } = require('./exif.js');

const RAWS = [
  ...['3fr', 'arw', 'cr2', 'cr3', 'crw', 'dcr', 'dng', 'erf', 'fff', 'iiq', 'kdc', 'mef', 'mos', 'mrw', 'nef', 'nrw', 'orf', 'pef'],
  ...['raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'x3f'],
];
// The renderer decodes all of these (see decode.js). Upper case too, as some systems' dialogs match extensions by case.
const PHOTOS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'jxl', 'tif', 'tiff', ...RAWS];

/** Takes the two native dialogs it needs, with the same arguments as Electron's. */
function createDocumentFile({ showOpenDialog, showErrorBox }) {
  let lastId = 0;
  /** Files with a lower ID are dropped once read: a file picked later was read first, or forget() was called. */
  let dropBelow = 0;
  /** @type {{ name: string, path: string, exif: Buffer | null } | null} */
  let current = null;
  /** The files the renderer hasn't reported on yet, by ID. */
  const waiting = new Map();

  function showOpenError(name, reason = 'the file is damaged or not a supported image.') {
    showErrorBox("Couldn't open file", `Couldn't open ${name}: ${reason}`);
  }

  // The file with this ID, or undefined if it isn't waiting for a report. `id` comes from the renderer, so it can be anything.
  // Stops waiting for older files too: the renderer drops those when it gets a newer one.
  function settle(id) {
    const file = waiting.get(id);
    if (!file) return undefined;
    for (const waitingId of waiting.keys()) if (waitingId <= id) waiting.delete(waitingId);
    return file;
  }

  return {
    /**
     * Shows the open dialog on `win`. Resolves to { id, name, bytes }, or null if cancelled, unreadable or dropped (see
     * dropBelow).
     */
    async choose(win) {
      const { canceled, filePaths } = await showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: 'Photos', extensions: [...PHOTOS, ...PHOTOS.map((extension) => extension.toUpperCase())] }],
      });
      if (canceled || filePaths.length === 0) return null;
      const id = ++lastId;
      const file = { name: path.basename(filePaths[0]), path: filePaths[0] };
      const bytes = await fs.readFile(file.path).catch(() => null);
      if (id < dropBelow) return null;
      if (!bytes) {
        // Unreadable (no permission, deleted after it was picked): same as a damaged file for the user.
        showOpenError(file.name);
        return null;
      }
      // Kept for Export, because the file can be moved or deleted meanwhile. A raw's comes from the renderer, once decoded.
      file.exif = /\.tiff?$/i.test(file.name) ? writeExif(readCameraDetails(bytes)) : extractExif(bytes);
      dropBelow = id;
      waiting.set(id, file);
      return { id, name: file.name, bytes };
    },

    /** The file with this ID, { name, path, exif }, or undefined if the renderer has reported on it or on a newer one. */
    waiting: (id) => waiting.get(id),

    /** The renderer is now showing the Document from this file. */
    opened(id) {
      current = settle(id) ?? current;
    },

    /** The renderer couldn't show this file, so the open Document stays as it was. Tells the user why. */
    openFailed(id, cause) {
      const file = settle(id);
      if (file) showOpenError(file.name, openFailedReason(cause));
    },

    /** The open Document's { name, path, exif }, or null. `exif` is its EXIF block, or null if it has none. */
    current: () => current,

    /** Nothing is open any more: the page reloaded or the window closed. */
    forget() {
      current = null;
      waiting.clear();
      dropBelow = ++lastId;
    },
  };
}

// What to tell the user for the cause the renderer gave, or undefined if it's missing or not one we know.
function openFailedReason(cause) {
  if (cause?.reason === 'out-of-memory') return "there isn't enough graphics memory (VRAM) to show this photo.";
  if (cause?.reason === 'unsupported-tiff' && typeof cause.kind === 'string') return `this kind of TIFF isn't supported (${cause.kind}).`;
  if (cause?.reason === 'jpeg-xl-raw') {
    const onIphone = ' On iPhone, set Settings → Camera → Formats → Pro Default to JPEG Lossless.';
    return `it's a DNG compressed with JPEG XL, which Magenta can't read yet.${cause.isApple === true ? onIphone : ''}`;
  }
  if (cause?.reason === 'raw-layout') return "its camera's sensor layout isn't supported.";
  if (cause?.reason === 'raw-colours') {
    return "Magenta doesn't know this camera's colours yet. Converting it to DNG with Adobe DNG Converter may help.";
  }
  if (cause?.reason === 'too-large' && Number.isInteger(cause.limit)) {
    return `the photo is larger than this computer's graphics card (GPU) can show. The limit is ${cause.limit} pixels per side.`;
  }
}

module.exports = { createDocumentFile };
