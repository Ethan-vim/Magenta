// The renderer's only bridge to the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('openlr', {
  // Resolves to { name, bytes } for the chosen file, or null if the user cancelled.
  openDocument: () => ipcRenderer.invoke('document:open'),
  // Calls `callback` when the user picks File → Open… or presses Cmd/Ctrl+O.
  onMenuOpen: (callback) => ipcRenderer.on('menu:open', () => callback()),
});
