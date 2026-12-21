// Exporting the open Document: where the file goes, keeping other files safe, and writing it.
// The renderer draws and encodes the photo, but never names a file.
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { insertExif } = require('./exif.js');
const { formatsFor, resolveName, suggestName } = require('./export-name.js');

const SOMETHING_WRONG = 'something went wrong while writing the file.';

/**
 * Takes the parts of Electron it needs, with the same arguments. Calls `onRunningChange` whenever isRunning() may have
 * changed.
 */
function createExporter({ showSaveDialog, showMessageBox, showErrorBox, showItemInFolder, onRunningChange }) {
  /**
   * The Export in progress, or null. `target` is the file to write, once the user has chosen it.
   * @type {{ original: { name: string, path: string, exif: Buffer | null }, target: string | null, writing: boolean } | null}
   */
  let running = null;
  /** The path of the last exported file, or null. */
  let exported = null;

  function setRunning(next) {
    running = next;
    onRunningChange();
  }

  function showExportError(original, reason = SOMETHING_WRONG) {
    showErrorBox("Couldn't export photo", `Couldn't export ${original.name}: ${reason}`);
  }

  async function confirmReplace(win, name) {
    const buttons = ['Replace', 'Cancel'];
    const { response } = await showMessageBox(win, {
      type: 'warning',
      message: `“${name}” already exists. Do you want to replace it?`,
      buttons,
      defaultId: 1,
      cancelId: 1,
    });
    return buttons[response] === 'Replace';
  }

  return {
    /**
     * Asks on `win` where to export `original`, the open Document's { name, path, exif }, until it's a safe place.
     * Resolves to { type }, the MIME type to encode it as, or null if the user cancelled. Then call write() or failed().
     */
    async choose(win, original) {
      if (running || !original) return null;
      const job = { original, target: null, writing: false };
      setRunning(job);
      const folder = path.dirname(original.path);
      const options = {
        defaultPath: path.join(folder, suggestName(original.name, (name) => existsSync(path.join(folder, name)))),
        filters: formatsFor(original.name).map(({ name, extensions }) => ({ name, extensions })),
        properties: ['showOverwriteConfirmation'], // or Linux replaces files without asking
      };
      while (running === job) {
        const { canceled, filePath } = await showSaveDialog(win, options);
        if (canceled || !filePath) break;
        const chosenName = path.basename(filePath);
        const { name, format } = resolveName(chosenName, original.name);
        const target = path.join(path.dirname(filePath), name);
        if (await isSameFile(target, original.path)) {
          showErrorBox('Choose another name', "Export can't replace the original photo.");
          continue;
        }
        // The system has asked about the chosen name, but not about one we added an extension to.
        if (name !== chosenName && existsSync(target) && !(await confirmReplace(win, name))) continue;
        if (running !== job) break;
        job.target = target;
        return { type: format.type };
      }
      if (running === job) setRunning(null);
      return null;
    },

    /**
     * Writes the encoded file's `bytes` where the user chose, with the original's EXIF. Resolves to its { name }, or null
     * after showing an error.
     */
    async write(bytes) {
      const job = running;
      if (!job?.target || job.writing) return null;
      job.writing = true;
      const isWanted = () => running === job;
      try {
        // `bytes` is a plain Uint8Array here; this is a Buffer of the same memory.
        const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        await writeWhole(job.target, insertExif(file, job.original.exif), isWanted);
        if (!isWanted()) return null;
        exported = job.target;
        return { name: path.basename(exported) };
      } catch (error) {
        if (isWanted()) showExportError(job.original, writeFailedReason(error.code));
        return null;
      } finally {
        if (isWanted()) setRunning(null);
      }
    },

    /** The renderer couldn't render the Document. Tells the user why. */
    failed(cause) {
      if (!running || running.writing) return;
      const { original } = running;
      setRunning(null);
      showExportError(original, renderFailedReason(cause));
    },

    /**
     * Asks on `win` where to write `edits`, the text for a Sidecar of `original`, and writes it there. The dialog starts in
     * `folder`. Resolves to the file's { name }, or null if the user cancelled or after showing an error.
     */
    async exportEdits(win, original, edits, folder) {
      const options = {
        defaultPath: path.join(folder, `${original.name}.magenta`),
        filters: [{ name: 'Magenta edits', extensions: ['magenta'] }],
        properties: ['showOverwriteConfirmation'],
      };
      for (;;) {
        const { canceled, filePath } = await showSaveDialog(win, options);
        if (canceled || !filePath) return null;
        // Always with this extension, so it can't replace a photo.
        const target = path.extname(filePath).toLowerCase() === '.magenta' ? filePath : `${filePath}.magenta`;
        const name = path.basename(target);
        if (target !== filePath && existsSync(target) && !(await confirmReplace(win, name))) continue;
        try {
          await writeWhole(target, edits, () => true);
        } catch (error) {
          showErrorBox("Couldn't export edits", `Couldn't export the edits to ${original.name}: ${writeFailedReason(error.code)}`);
          return null;
        }
        exported = target;
        return { name };
      }
    },

    /** Shows the last exported file in the system's file manager. */
    reveal() {
      if (exported) showItemInFolder(exported);
    },

    isRunning: () => running !== null,

    /** Drops the Export in progress: the page reloaded or the window closed. */
    abandon() {
      setRunning(null);
    },
  };
}

// By identity rather than by path, so links, `..` and different letter case don't hide the original.
async function isSameFile(a, b) {
  const [statA, statB] = await Promise.all([a, b].map((file) => fs.stat(file, { bigint: true }).catch(() => null)));
  return statA !== null && statB !== null && statA.dev === statB.dev && statA.ino === statB.ino;
}

// Puts `bytes` in `target` unless `isWanted` says no once they're written. `target` only ever holds a complete file:
// the bytes go to a temporary file next to it, and renaming that is a single step.
// shortcut: quitting in the middle of a write can leave the temporary file behind, clean up on start if users report it.
async function writeWhole(target, bytes, isWanted) {
  const temporary = path.join(path.dirname(target), `.magenta-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, bytes, { flush: true });
    if (isWanted()) await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {}); // already gone if it was renamed
  }
}

// What to tell the user.
function writeFailedReason(code) {
  if (code === 'ENOSPC') return "there isn't enough space on the disk.";
  if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return "you don't have permission to save in that folder.";
  return SOMETHING_WRONG;
}

function renderFailedReason(cause) {
  if (cause?.reason === 'out-of-memory') return "there isn't enough graphics memory (VRAM) to export this photo.";
}

module.exports = { createExporter, writeFailedReason, writeWhole };
