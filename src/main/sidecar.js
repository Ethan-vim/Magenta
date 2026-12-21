// The open Document's Sidecar: the file next to a photo that keeps its edits. The renderer reads and makes what's in it
// (src/renderer/sidecar.js) and sends every change here, so they can be saved without it when the window closes.
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeFailedReason, writeWhole } = require('./export.js');

/** How long after a change to save, in ms, so that a drag isn't saved at every move. */
const SAVE_DELAY = 300;

const sidecarPath = (file) => `${file.path}.magenta`;

/** Takes the two native dialogs it needs, with the same arguments as Electron's. */
function createSidecar({ showMessageBox, showErrorBox }) {
  /**
   * The open Document's edits, or null. `text` is what the Sidecar should hold and `saved` what it does, null for no file.
   * `unreadable` is whether the file there couldn't be read, so it has to be set aside before anything is saved.
   */
  let current = null;
  /** Settles once the files are as the last call left them. They are changed one at a time, in order. */
  let last = Promise.resolve();
  let running = 0;
  /** The leave() in progress, or null. */
  let leaving = null;

  // Resolves to what `work` gives, or to { error } if it throws.
  function inOrder(work) {
    running++;
    last = last.then(work).catch((error) => ({ error })).finally(() => running--);
    return last;
  }

  function save(edits) {
    clearTimeout(edits.timer);
    return inOrder(async () => {
      while (edits.text !== edits.saved) {
        const { text } = edits;
        if (edits.unreadable) await setAside(edits);
        if (text === null) await fs.rm(sidecarPath(edits.file), { force: true });
        else await writeWhole(sidecarPath(edits.file), text, () => true);
        edits.saved = text;
      }
    });
  }

  async function saveOrTell(edits) {
    const failed = await save(edits);
    if (!failed || edits.told) return;
    edits.told = true;
    showErrorBox("Couldn't save edits", `Couldn't save your edits to ${edits.file.name}: ${writeFailedReason(failed.error.code)} You can keep editing.`);
  }

  async function saveOrAsk(win) {
    const edits = current;
    if (!edits) return last.then(() => true); // after a reload, its last save
    const failed = await save(edits);
    if (!failed) return true;
    edits.told = true;
    const buttons = ['Discard edits', 'Cancel'];
    const { response } = await showMessageBox(win, {
      type: 'warning',
      message: `Your edits to “${edits.file.name}” couldn't be saved. Do you want to discard them?`,
      detail: `Couldn't save: ${writeFailedReason(failed.error.code)} To keep them, cancel and use File → Export Edits….`,
      buttons,
      defaultId: 1,
      cancelId: 1,
    });
    if (buttons[response] !== 'Discard edits') return false;
    edits.saved = edits.text; // or they would be asked about again
    return true;
  }

  return {
    /** The text of the Sidecar of `file`, a { name, path }: null if it has none, '' if there is one that can't be read. */
    async read(file) {
      await last; // it can be this Document's own, still being saved
      return fs.readFile(sidecarPath(file), 'utf8').catch((error) => (error.code === 'ENOENT' ? null : ''));
    },

    /** `file` is now the open Document, and `text` is what read() gave for it. */
    open(file, text) {
      if (current) save(current); // a change made since leave()
      current = { file, text, saved: text, unreadable: false, told: false, timer: null };
    },

    /** The renderer couldn't use the open Document's Sidecar, because of `problem`. Renames it and tells the user why. */
    async unreadable(problem) {
      const edits = current;
      if (!edits) return;
      Object.assign(edits, { text: null, saved: null, unreadable: true });
      const { error, kept } = await inOrder(() => setAside(edits));
      const why = problem === 'newer' ? 'were saved by a newer version of Magenta' : 'are damaged';
      const where = error ? '' : ` They were kept as ${kept}.`;
      showErrorBox("Couldn't read edits", `The edits saved for ${edits.file.name} ${why}, so it opened without them.${where}`);
    },

    /** The open Document's edits are now `text`, or null if there are none. Saves them shortly after the last change. */
    change(text) {
      if (!current) return;
      const edits = current;
      edits.text = text;
      clearTimeout(edits.timer);
      edits.timer = setTimeout(() => saveOrTell(edits), SAVE_DELAY);
    },

    hasUnsaved: () => running > 0 || (current !== null && current.text !== current.saved),

    /** Saves now, before the open Document closes. If that fails, asks on `win`. Resolves to whether it may close. */
    leave(win) {
      leaving ??= saveOrAsk(win).finally(() => (leaving = null));
      return leaving;
    },

    /** Nothing is open any more: the page reloaded or the window closed. */
    forget() {
      if (current) save(current);
      current = null;
    },
  };
}

// Renames an unreadable Sidecar to a free name, so that saving can't replace it. Resolves to { kept }, the new name.
async function setAside(edits) {
  const sidecar = sidecarPath(edits.file);
  let kept = `${sidecar}.bak`;
  for (let number = 2; existsSync(kept); number++) kept = `${sidecar}-${number}.bak`;
  await fs.rename(sidecar, kept).catch((error) => {
    if (error.code !== 'ENOENT') throw error; // someone else has moved it already
  });
  edits.unreadable = false;
  return { kept: path.basename(kept) };
}

module.exports = { createSidecar };
