// The renderer's only bridge to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('openlr', {
  // Resolves to { name, bytes } for the chosen file, or null if the user cancelled or it couldn't be read.
  openDocument: () => ipcRenderer.invoke('document:open'),
  // Reports that the file openDocument() last returned couldn't be decoded; the main process tells the user.
  reportDocumentOpenFailed: () => ipcRenderer.send('document:open-failed'),
  // Calls `callback` when the user picks File → Open… or presses Cmd/Ctrl+O.
  onMenuOpen: (callback) => ipcRenderer.on('menu:open', () => callback()),
});
