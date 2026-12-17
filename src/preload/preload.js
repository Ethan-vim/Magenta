// The renderer's only bridge to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('openlr', {
  // Resolves to { id, name, bytes } for the chosen file, or null if there's nothing to open: the user cancelled,
  // it couldn't be read, or a file picked later was ready first.
  openDocument: () => ipcRenderer.invoke('document:open'),
  // Reports that the file with this `id` is now the open Document.
  reportDocumentOpened: (id) => ipcRenderer.send('document:opened', id),
  // Reports that the file with this `id` couldn't be shown; the main process tells the user.
  // `cause` is { reason: 'too-large', limit } or { reason: 'out-of-memory' }, or undefined if it couldn't be decoded.
  reportDocumentOpenFailed: (id, cause) => ipcRenderer.send('document:open-failed', id, cause),
  // Calls `callback` when the user picks File → Open… or presses Cmd/Ctrl+O.
  onMenuOpen: (callback) => ipcRenderer.on('menu:open', () => callback()),
});
