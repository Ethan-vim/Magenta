const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const { createDocumentFile } = require('./document.js');
const { readCameraInfo, writeExif } = require('./exif.js');
const { createExporter } = require('./export.js');
const { createSidecar } = require('./sidecar.js');

// Set by .claude/settings.json, so runs started by Claude don't take focus from what the user is doing.
const inBackground = process.env.MAGENTA_BACKGROUND === '1';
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
const exporter = createExporter({
  showSaveDialog: (...args) => dialog.showSaveDialog(...args),
  showMessageBox: (...args) => dialog.showMessageBox(...args),
  showErrorBox: (...args) => dialog.showErrorBox(...args),
  showItemInFolder: (...args) => shell.showItemInFolder(...args),
  onRunningChange: updateExportItem,
});
const sidecar = createSidecar({
  showMessageBox: (...args) => dialog.showMessageBox(...args),
  showErrorBox: (...args) => dialog.showErrorBox(...args),
});

/** How long a closing window waits for its page, in ms. */
const FROZEN_AFTER = 3000;

/** Whether the windows are closing because the app is quitting. */
let quitting = false;
app.on('before-quit', () => (quitting = true));

// File → Export… works while a Document is open and no Export is running, and Export Edits… while one is open.
function updateExportItem() {
  const menu = Menu.getApplicationMenu();
  const isOpen = documentFile.current() !== null;
  menu.getMenuItemById('file-export').enabled = isOpen && !exporter.isRunning();
  menu.getMenuItemById('file-export-edits').enabled = isOpen;
}

// Nothing is open any more: a reloaded page starts empty, and on a Mac the app outlives its window.
function forgetDocument() {
  documentFile.forget();
  sidecar.forget();
  exporter.abandon();
  updateExportItem();
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    backgroundColor: '#1e1e1e',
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
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) forgetDocument();
  });
  win.on('close', async (event) => {
    if (!sidecar.hasUnsaved()) {
      // Closing waits for the page to handle its last input (see beforeunload in renderer.js), but not if it's frozen.
      setTimeout(() => win.isDestroyed() || win.destroy(), FROZEN_AFTER);
      return;
    }
    event.preventDefault(); // which stops quitting too
    const wasQuitting = quitting;
    quitting = false;
    if (!(await sidecar.leave(win))) return;
    if (wasQuitting) app.quit();
    else if (!win.isDestroyed()) win.close();
  });
  win.on('closed', forgetDocument);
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
        {
          id: 'file-export',
          label: 'Export…',
          accelerator: 'CmdOrCtrl+Shift+E',
          enabled: false,
          click: (_item, win) => win?.webContents.send('menu:export'),
        },
        {
          id: 'file-export-edits',
          label: 'Export Edits…',
          enabled: false,
          click: (_item, win) => win?.webContents.send('menu:export-edits'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      // The role's own menu, but its Undo and Redo work only on text boxes. These leave it to the renderer, which also
      // handles their keys, so that they aren't used up by a text box first.
      role: 'editMenu',
      submenu: [
        { id: 'edit-undo', label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: (_item, win) => win?.webContents.send('menu:undo') },
        { id: 'edit-redo', label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: (_item, win) => win?.webContents.send('menu:redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? [
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
              { type: 'separator' },
              { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
            ]
          : [{ role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }]),
      ],
    },
    {
      // The role's own menu, with the photo's own items first; its zoom items zoom the whole window.
      role: 'viewMenu',
      submenu: [
        {
          id: 'view-before',
          label: 'Before',
          accelerator: '\\',
          // The renderer handles the key, as it can be typed in a text box and sits elsewhere on some keyboards. On a Mac
          // the menu only gets the key if the renderer didn't take it.
          registerAccelerator: false,
          click: (_item, win) => win?.webContents.send('menu:before'),
        },
        // No accelerators, as R and Z on a Mac would then never reach a text box: the renderer handles the keys.
        { id: 'view-crop', label: 'Crop', click: (_item, win) => win?.webContents.send('menu:crop') },
        { id: 'view-zoom', label: 'Switch Between Fit and 100%', click: (_item, win) => win?.webContents.send('menu:zoom') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('document:open', (event) => documentFile.choose(BrowserWindow.fromWebContents(event.sender)));
ipcMain.handle('document:prepare', async (event, id, cameraDetails) => {
  const file = documentFile.waiting(id);
  if (!file || !(await sidecar.leave(BrowserWindow.fromWebContents(event.sender)))) return null;
  if (cameraDetails) file.exif = writeExif(cameraDetails);
  file.edits = await sidecar.read(file);
  return { edits: file.edits, cameraInfo: readCameraInfo(file.exif) };
});
ipcMain.on('document:opened', (_event, id) => {
  const file = documentFile.waiting(id);
  documentFile.opened(id);
  if (file) sidecar.open(file, file.edits);
  updateExportItem();
});
ipcMain.on('document:edits-unreadable', (_event, problem) => sidecar.unreadable(problem));
ipcMain.on('document:change-edits', (_event, edits) => sidecar.change(edits));
ipcMain.on('document:open-failed', (_event, id, cause) => documentFile.openFailed(id, cause));
ipcMain.handle('document:choose-export', (event) =>
  exporter.choose(BrowserWindow.fromWebContents(event.sender), documentFile.current()),
);
ipcMain.handle('document:write-export', (_event, bytes) => exporter.write(bytes));
ipcMain.on('document:export-failed', (_event, cause) => exporter.failed(cause));
ipcMain.handle('document:export-edits', (event, edits) => {
  const original = documentFile.current();
  return original && exporter.exportEdits(BrowserWindow.fromWebContents(event.sender), original, edits, app.getPath('downloads'));
});
ipcMain.on('document:reveal-export', () => exporter.reveal());

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// A change that arrived while the last window was closing is still being saved.
app.on('will-quit', (event) => {
  if (!sidecar.hasUnsaved()) return;
  event.preventDefault();
  sidecar.leave().then(() => app.quit());
});

app.on('window-all-closed', () => {
  // In the background there's no Dock icon to reopen or quit the app from.
  if (inBackground || process.platform !== 'darwin') app.quit();
});
