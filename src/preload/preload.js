// The renderer's only bridge to the main process. Ticket #2 adds openImage() here.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('openps', {});
