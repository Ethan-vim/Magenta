const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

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

  win.once('ready-to-show', () => win.show());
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

function showOpenError(name) {
  dialog.showErrorBox("Couldn't open file", `Couldn't open ${name}: the file is damaged or not a supported image.`);
}

// The name of the file last handed to the renderer, so a decode failure can be reported
// without trusting a name sent back by the page.
let lastOpenedName = null;

// The renderer couldn't decode the file it was last given.
ipcMain.on('document:open-failed', () => {
  if (lastOpenedName) showOpenError(lastOpenedName);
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
  if (process.platform !== 'darwin') app.quit();
});
