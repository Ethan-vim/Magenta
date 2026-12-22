// The renderer's only bridge to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('magenta', {
  // Resolves to { id, name, bytes } for the chosen file, or null if there's nothing to open: the user cancelled, it
  // couldn't be read, or a file picked later was ready first.
  openDocument: () => ipcRenderer.invoke('document:open'),
  // Call before showing the file with this `id`: saves the open Document's edits, and asks the user if that fails.
  // `cameraDetails` is what readRaw() gives of a raw, which the main process can't read, or undefined for other photos.
  // Resolves to null if the open Document stays, or to { edits, cameraInfo }: the text of the file's Sidecar or null if it
  // has none, and { iso, focalLength, aperture, exposureTime }, each left out if the photo doesn't have it.
  prepareDocument: (id, cameraDetails) => ipcRenderer.invoke('document:prepare', id, cameraDetails),
  // Reports that the file with this `id` is now the open Document.
  reportDocumentOpened: (id) => ipcRenderer.send('document:opened', id),
  // Reports that the file with this `id` couldn't be shown; the main process tells the user.
  // `cause` is { reason: 'too-large', limit }, { reason: 'out-of-memory' } or { reason: 'unsupported-tiff', kind }, or
  // undefined if it couldn't be decoded.
  reportDocumentOpenFailed: (id, cause) => ipcRenderer.send('document:open-failed', id, cause),
  // Reports that the open Document's Sidecar couldn't be used, as it's 'damaged' or from a 'newer' version; the main
  // process renames it and tells the user.
  reportEditsUnreadable: (problem) => ipcRenderer.send('document:edits-unreadable', problem),
  // Saves `edits`, the text for the open Document's Sidecar or null for none, shortly after the last call.
  changeEdits: (edits) => ipcRenderer.send('document:change-edits', edits),
  // Calls `callback` when the user picks File → Open… or presses Cmd/Ctrl+O.
  onMenuOpen: (callback) => ipcRenderer.on('menu:open', () => callback()),

  // Call `callback` when the user picks Edit → Undo or Redo.
  onMenuUndo: (callback) => ipcRenderer.on('menu:undo', () => callback()),
  onMenuRedo: (callback) => ipcRenderer.on('menu:redo', () => callback()),
  // Calls `callback` when the user picks View → Crop.
  onMenuCrop: (callback) => ipcRenderer.on('menu:crop', () => callback()),
  // Calls `callback` when the user picks View → Before.
  onMenuBefore: (callback) => ipcRenderer.on('menu:before', () => callback()),
  // Calls `callback` when the user picks View → Switch Between Fit and 100%.
  onMenuZoom: (callback) => ipcRenderer.on('menu:zoom', () => callback()),

  // Asks the user where to Export the open Document. Resolves to { type }, the MIME type to encode it as, or null if
  // they cancelled. After that, main waits for exactly one of writeExport and reportExportFailed.
  chooseExport: () => ipcRenderer.invoke('document:choose-export'),
  // Writes the encoded file's `bytes` where the user chose. Resolves to { name }, or null if it failed, which the main
  // process tells the user.
  writeExport: (bytes) => ipcRenderer.invoke('document:write-export', bytes),
  // Reports that the Document couldn't be rendered; the main process tells the user.
  // `cause` is { reason: 'out-of-memory' }, or undefined for anything else.
  reportExportFailed: (cause) => ipcRenderer.send('document:export-failed', cause),
  // Asks the user where to write `edits`, the text for a Sidecar, and writes it there. Resolves to { name }, or null if they
  // cancelled or it failed, which the main process tells the user.
  exportEdits: (edits) => ipcRenderer.invoke('document:export-edits', edits),
  // Shows the last exported file in Finder, or the system's file manager.
  revealExport: () => ipcRenderer.send('document:reveal-export'),
  // Calls `callback` when the user picks File → Export… or presses Cmd/Ctrl+Shift+E.
  onMenuExport: (callback) => ipcRenderer.on('menu:export', () => callback()),
  // Calls `callback` when the user picks File → Export Edits….
  onMenuExportEdits: (callback) => ipcRenderer.on('menu:export-edits', () => callback()),
});
