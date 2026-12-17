const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const path = require('node:path');
const { createDocumentFile } = require('./document.js');

// Set by .claude/settings.json, so runs started by Claude don't take focus from what the user is doing.
const inBackground = process.env.OPENLR_BACKGROUND === '1';
const staysBehind = inBackground && process.platform === 'darwin';
if (staysBehind) {
  app.setActivationPolicy('accessory');
  app.on('did-become-active', () => BrowserWindow.getAllWindows().forEach((win) => win.setAlwaysOnTop(false)));
  app.on('did-resign-active', () => BrowserWindow.getAllWindows().forEach(putBehind));
}

// One level below normal windows, so every other app's windows cover it. Mac only: Windows and Linux
// ignore the level and would keep the window on top instead.
function putBehind(win) {
  win.setAlwaysOnTop(true, 'normal', -1);
}

// Looked up on each call, because the end-to-end tests replace the dialogs while the app runs.
const documentFile = createDocumentFile({
  showOpenDialog: (...args) => dialog.showOpenDialog(...args),
  showErrorBox: (...args) => dialog.showErrorBox(...args),
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    backgroundColor: '#1a1a1a',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (staysBehind) putBehind(win);
  win.once('ready-to-show', () => (inBackground ? win.showInactive() : win.show()));
  // A reloaded page starts empty, and on a Mac the app outlives its window.
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) documentFile.forget();
  });
  win.on('closed', () => documentFile.forget());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        {
          id: 'file-open',
          label: 'Open…',
          accelerator: 'CmdOrCtrl+O',
          // The renderer runs the same open flow as its "Open image" button.
          click: (_item, win) => win?.webContents.send('menu:open'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('document:open', (event) => documentFile.choose(BrowserWindow.fromWebContents(event.sender)));
ipcMain.on('document:opened', (_event, id) => documentFile.opened(id));
ipcMain.on('document:open-failed', (_event, id, cause) => documentFile.openFailed(id, cause));

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // In the background there's no Dock icon to reopen or quit the app from.
  if (inBackground || process.platform !== 'darwin') app.quit();
});
