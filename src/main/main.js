const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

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

function showOpenError(name, reason = 'the file is damaged or not a supported image.') {
  dialog.showErrorBox("Couldn't open file", `Couldn't open ${name}: ${reason}`);
}

// The name of the file last handed to the renderer, so a failed open can be reported
// without trusting a name sent back by the page.
let lastOpenedName = null;

// What to tell the user for the cause the renderer gave, or undefined if it's missing or not one we know.
function openFailedReason(cause) {
  if (cause?.reason === 'out-of-memory') return "there isn't enough graphics memory (VRAM) to show this photo.";
  if (cause?.reason === 'too-large' && Number.isInteger(cause.limit)) {
    return `the photo is larger than this computer's graphics card (GPU) can show. The limit is ${cause.limit} pixels per side.`;
  }
}

// The renderer couldn't show the file it was last given.
ipcMain.on('document:open-failed', (_event, cause) => {
  if (lastOpenedName) showOpenError(lastOpenedName, openFailedReason(cause));
});

// Shows the file dialog and returns the chosen file's name and bytes, or null if cancelled or unreadable.
ipcMain.handle('document:open', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }],
  });
  if (canceled || filePaths.length === 0) return null;
  const filePath = filePaths[0];
  const name = path.basename(filePath);
  try {
    const bytes = await fs.readFile(filePath);
    lastOpenedName = name;
    return { name, bytes };
  } catch {
    // Unreadable (no permission, deleted after it was picked): same as a damaged file for the user.
    showOpenError(name);
    return null;
  }
});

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
