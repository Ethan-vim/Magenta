# Plan 0001: Basic window

The first runnable version of OpenLR: a resizable window that opens a JPG or PNG as the **Document**, shows it in the **Canvas** on the left, and has an empty **Inspector** on the right for future controls. Terms follow [CONTEXT.md](../../CONTEXT.md).

## Goals

- `npm start` opens a resizable window.
- The user can open a `.jpg`, `.jpeg` or `.png` file, which appears fitted in the Canvas.
- A fixed Inspector panel on the right is ready for later work.
- `package.json` has scripts to run, package, make and test.

## Out of scope

Zoom and pan, drag-and-drop, tabs or several Documents, remembering window size and position, a resizable or collapsible Inspector, signed installers (DMG, Squirrel, deb), WebGL.

## Folder structure

```
src/
  main/main.js            window, application menu, file dialog, IPC handlers
  preload/preload.js      contextBridge: exposes window.openlr.openDocument()
  renderer/index.html     layout: Canvas + Inspector
  renderer/renderer.js    ES module: open flow, drawing, resize handling
  renderer/fit.js         pure fit-to-Canvas maths (unit-tested)
  renderer/styles.css     palette variables + layout
tests/
  unit/fit.test.js        node:test
  e2e/smoke.spec.js       Playwright (_electron)
  fixtures/
    opaque.jpg            small opaque JPG
    transparent.png       small PNG with an alpha channel
    corrupt.png           bytes that do not decode
forge.config.js
```

`main` and `preload` are CommonJS (the `package.json` already has `"type": "commonjs"`, and sandboxed preloads require it). The renderer uses `<script type="module">`. There's no bundler and no framework.

## Window

- `BrowserWindow` at 1280×800, `minWidth: 800`, `minHeight: 500`, resizable and maximisable.
- `backgroundColor: '#1a1a1a'` and `show: false`, then show on `ready-to-show`, so there's no white flash.
- `webPreferences`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `preload: src/preload/preload.js`.
- Title: `OpenLR` when empty, `<filename> — OpenLR` after a Document is opened. The main process sets it once the open succeeds.
- A Content-Security-Policy `<meta>` in `index.html`: `default-src 'self'; img-src 'self' blob: data:`.
- Standard lifecycle: quit when all windows close, except on macOS. On macOS, `activate` re-creates the window.

## Opening a Document

**Entry points:** an application menu item, File → Open… (accelerator `CmdOrCtrl+O`), and an "Open image" button shown in the empty Canvas. Both go through the same renderer function.

**Flow:**
1. The renderer calls `window.openlr.openDocument()`. The preload forwards it with `ipcRenderer.invoke('document:open')`.
   - The menu item sends `menu:open` to the renderer, which runs the same function. This keeps one code path.
2. The main process runs `dialog.showOpenDialog` with filter `{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }` and a single file. If the user cancels, it returns `null`.
3. The main process reads the file with `fs.promises.readFile` and returns `{ name, bytes }`; `createImageBitmap` sniffs the format from the bytes.
4. The renderer builds a `Blob`, decodes it with `createImageBitmap`, and replaces the current Document only once decoding succeeds.
5. If decoding fails, the renderer calls `window.openlr.reportDocumentOpenFailed()`. The main process, which remembers the name it last returned, shows `dialog.showErrorBox` (title "Couldn't open file", message "Couldn't open <name>: the file is damaged or not a supported image."). A read failure in the main process shows the same dialog. The current Document is left untouched.
6. On success, the renderer sets `document.title`, which Electron mirrors to the window title.

One Document per window: a new successful open replaces the old one, and the old `ImageBitmap` is `close()`d.

## Canvas

- Fills the space left of the Inspector. Background `--canvas-bg`.
- **Empty state:** centred "Open image" button and a muted hint, "or press ⌘O / Ctrl+O". Hidden once a Document is open.
- Draws with a 2D `<canvas>`, sized to its container × `devicePixelRatio` so it stays sharp on HiDPI screens.
- **Fit rule** (`fit.js`, pure function `fit(imageW, imageH, boxW, boxH) → { x, y, w, h }`): scale = `min(boxW / imageW, boxH / imageH, 1)`, so the image is never enlarged past 100%, and it's centred in the box.
- A `ResizeObserver` on the Canvas container redraws on every resize.
- **Transparency:** draw a subtle grey checkerboard (two greys from the palette, 8 CSS-px squares) under the image's fitted rectangle only, then draw the image on top.

## Inspector

- Fixed `280px` wide, full height, background `--inspector-bg`, 1px left border in `--border`.
- Contents: heading "Adjustments" and the muted placeholder "Open an image to start editing".
- No interactivity yet.

## Palette (`styles.css`)

```css
:root {
  --app-bg: #1a1a1a;
  --canvas-bg: #252525;
  --inspector-bg: #2e2e2e;
  --border: #3a3a3a;
  --text: #e6e6e6;
  --text-muted: #8a8a8a;
}
```

Use the system UI font stack. Keep spacing consistent (multiples of 4px). Per STYLE.md it should look deliberate, not like default browser chrome: styled button, no default focus glow (use a visible custom focus ring instead, for accessibility).

## Tooling and `package.json`

Install as dev dependencies: `electron`, `@electron-forge/cli`, `@electron-forge/maker-zip`, `@playwright/test`.

```json
{
  "name": "opensource-lr",
  "productName": "OpenLR",
  "main": "src/main/main.js",
  "scripts": {
    "start": "electron-forge start",
    "package": "electron-forge package",
    "make": "electron-forge make",
    "test": "node --test tests/unit/",
    "test:e2e": "playwright test tests/e2e"
  }
}
```

`forge.config.js`: `packagerConfig: { name: 'OpenLR' }`, and a single `@electron-forge/maker-zip` maker for the current platform. Add `out/` and `node_modules/` to `.gitignore`.

## Tests

**Unit (`node:test`), `tests/unit/fit.test.js`:**
- An image smaller than the box stays at 1:1 and is centred.
- A wide image is limited by the box width; a tall one by the box height.
- An image exactly the size of the box fills it.

**E2E (Playwright `_electron`), `tests/e2e/smoke.spec.js`:**
- Launches the app; the window appears with title `OpenLR` and the empty state visible.
- Stubs `dialog.showOpenDialog` in the main process (via `electronApp.evaluate`) to return `tests/fixtures/opaque.jpg`. Triggers open; asserts the title becomes `opaque.jpg — OpenLR` and the Canvas has non-background pixels.
- Same with `transparent.png`: asserts the title updates and the Canvas drew something.
- Stubs it to return `corrupt.png`, and also stubs `dialog.showErrorBox` to record its call. Asserts the error was shown and the title and Canvas still show the previous Document.
- Resizes the window to its minimum size; asserts the Canvas redraws and the image stays inside it.

## Build order

1. Install Forge, Electron and Playwright; set up `package.json`, `forge.config.js` and `.gitignore`.
2. Main process plus a blank window with the secure `webPreferences`; `npm start` works.
3. Layout and palette: Canvas, Inspector, empty state.
4. `fit.js` and its unit tests.
5. Open flow: menu, shortcut, button, IPC, decode, draw, title, error dialog.
6. Resize redraw and checkerboard.
7. Fixtures and Playwright smoke test.
8. Check that `npm run make` produces a zip.

## Done when

- `npm start`, `npm test`, `npm run test:e2e` and `npm run make` all succeed.
- Opening a JPG and a PNG shows each fitted in the Canvas, and the image re-fits as the window resizes.
- Opening a corrupt file shows the error dialog and keeps the current Document.
