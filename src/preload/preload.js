// The renderer's only bridge to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('openlr', {
  // Resolves to { name, bytes } for the chosen file, or null if the user cancelled or it couldn't be read.
  openDocument: () => ipcRenderer.invoke('document:open'),
  // Reports that the file openDocument() last returned couldn't be shown; the main process tells the user.
  // `cause` is { reason: 'too-large', limit } or { reason: 'out-of-memory' }, or undefined if it couldn't be decoded.
  reportDocumentOpenFailed: (cause) => ipcRenderer.send('document:open-failed', cause),
  // Calls `callback` when the user picks File → Open… or presses Cmd/Ctrl+O.
  onMenuOpen: (callback) => ipcRenderer.on('menu:open', () => callback()),
});
