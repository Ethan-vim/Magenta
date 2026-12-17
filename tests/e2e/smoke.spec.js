const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('node:path');

const fixture = (name) => path.join(__dirname, '..', 'fixtures', name);

let electronApp;
let page;

test.beforeEach(async () => {
  electronApp = await electron.launch({ args: [path.join(__dirname, '..', '..')] });
  page = await electronApp.firstWindow();
  // Messages sent before the renderer script registers its listeners are dropped.
  await page.waitForLoadState('domcontentloaded');
});

test.afterEach(async () => {
  await electronApp.close();
});

// The native file dialog can't be driven by Playwright, so make it return `filePath` (null = cancel).
async function stubOpenDialog(filePath) {
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () =>
      filePath ? { canceled: false, filePaths: [filePath] } : { canceled: true, filePaths: [] };
  }, filePath);
}

// Native menus can't be clicked by Playwright, so click File → Open… from the main process.
async function clickFileOpen() {
  await electronApp.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu().getMenuItemById('file-open').click(null, BrowserWindow.getAllWindows()[0]);
  });
}

// Replaces the native error dialog with one that records its title and message, so tests can read them.
async function recordErrorBoxes() {
  await electronApp.evaluate(({ dialog }) => {
    globalThis.errorBoxes = [];
    dialog.showErrorBox = (title, content) => globalThis.errorBoxes.push({ title, content });
  });
}

function errorBoxes() {
  return electronApp.evaluate(() => globalThis.errorBoxes);
}

// A WebGPU canvas can't be read with getImageData, so this screenshots it and leaves the decoded pixels in the
// page as `canvasShot`, a 2D context. The backgrounds behind it are hidden, so its transparent pixels stay so.
async function shootCanvas() {
  // Set on the elements because the page's Content-Security-Policy blocks injected style sheets.
  await page.evaluate(() => {
    for (const element of [document.documentElement, document.querySelector('.canvas')]) {
      element.style.background = 'transparent';
    }
  });
  const png = await page.locator('#document-canvas').screenshot({ omitBackground: true });
  await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
    globalThis.canvasShot = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    canvasShot.drawImage(bitmap, 0, 0);
  }, png.toString('base64'));
}

// The RGBA pixel of the Canvas at an offset (in CSS px) from its centre.
async function canvasPixel(dx, dy) {
  await shootCanvas();
  return page.evaluate(
    ([dx, dy]) => {
      const { width, height } = canvasShot.canvas;
      const dpr = window.devicePixelRatio;
      const x = Math.round(width / 2 + dx * dpr);
      const y = Math.round(height / 2 + dy * dpr);
      return [...canvasShot.getImageData(x, y, 1, 1).data];
    },
    [dx, dy],
  );
}

// How the Document sits on the Canvas, in device px: the canvas's backing size and on-screen size,
// the drawn Document's size, and the gaps around it along the centre row and column.
async function documentLayout() {
  await shootCanvas();
  return page.evaluate(() => {
    const surface = document.getElementById('document-canvas');
    const dpr = window.devicePixelRatio;
    const { width, height } = canvasShot.canvas;
    const opaque = (x, y) => canvasShot.getImageData(x, y, 1, 1).data[3] > 0;
    const midX = Math.floor(width / 2);
    const midY = Math.floor(height / 2);
    let left = 0, right = width - 1, top = 0, bottom = height - 1;
    while (left < width && !opaque(left, midY)) left++;
    while (right >= 0 && !opaque(right, midY)) right--;
    while (top < height && !opaque(midX, top)) top++;
    while (bottom >= 0 && !opaque(midX, bottom)) bottom--;
    return {
      dpr,
      backing: { width: surface.width, height: surface.height },
      onScreen: { width: surface.clientWidth * dpr, height: surface.clientHeight * dpr },
      gaps: { left, right: width - 1 - right, top, bottom: height - 1 - bottom },
      drawn: { width: right - left + 1, height: bottom - top + 1 },
    };
  });
}

// The Document is redrawn sharp and centred at its own aspect ratio, and is either fitted (touching two
// opposite Canvas edges, with a real gap on the other axis) or shown at 100% because the Canvas is bigger.
async function expectFitted({ width: documentW, height: documentH }) {
  await waitForRedraw();
  const { dpr, gaps, drawn } = await documentLayout();
  const gapX = gaps.left + gaps.right;
  const gapY = gaps.top + gaps.bottom;
  expect(Math.abs(gaps.left - gaps.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(gaps.top - gaps.bottom)).toBeLessThanOrEqual(1);
  expect(drawn.width / drawn.height).toBeCloseTo(documentW / documentH, 1);
  const atFullSize = Math.abs(drawn.width - documentW * dpr) <= 2;
  if (!atFullSize) {
    expect(Math.min(gapX, gapY)).toBeLessThanOrEqual(1);
    expect(Math.max(gapX, gapY)).toBeGreaterThan(1); // not cropped or overflowing
  }
}

// Waits until the canvas's backing pixels match its on-screen size, i.e. it has been redrawn at that size.
async function waitForRedraw() {
  await expect
    .poll(async () => {
      const { backing, onScreen } = await documentLayout();
      return Math.abs(backing.width - onScreen.width) <= 1 && Math.abs(backing.height - onScreen.height) <= 1;
    })
    .toBe(true);
}

// Changes the window from the main process and waits until the Canvas has a new size.
async function changeWindow(change) {
  const sizeBefore = await page.evaluate(() => [innerWidth, innerHeight].join());
  await electronApp.evaluate(({ BrowserWindow }, change) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (change.size) win.setSize(...change.size);
    else win[change.call]();
  }, change);
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight].join())).not.toBe(sizeBefore);
}

test('app opens an empty OpenLR window with Canvas and Inspector', async () => {
  await expect(page).toHaveTitle('OpenLR');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
  await expect(page.getByText('or press')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Adjustments' })).toBeVisible();
  await expect(page.getByText('Open an image to start editing')).toBeVisible();
});

test('in the background the window opens without focus, and closing it quits the app', async () => {
  const backgroundApp = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, OPENLR_BACKGROUND: '1' },
  });
  try {
    await backgroundApp.firstWindow();
    const windowState = () =>
      backgroundApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return { visible: win.isVisible(), focused: win.isFocused() };
      });
    await expect.poll(async () => (await windowState()).visible).toBe(true);
    expect((await windowState()).focused).toBe(false);

    if (process.platform === 'darwin') {
      // Behind other apps' windows until the app is used. The events are faked so the test never takes focus.
      // Electron reports any level other than the normal one as "always on top", including the one below it.
      const levelChangedAfter = (event) =>
        backgroundApp.evaluate(({ app, BrowserWindow }, event) => {
          if (event) app.emit(event);
          return BrowserWindow.getAllWindows()[0].isAlwaysOnTop();
        }, event);
      expect(await levelChangedAfter(null)).toBe(true);
      expect(await levelChangedAfter('did-become-active')).toBe(false);
      expect(await levelChangedAfter('did-resign-active')).toBe(true);
    }

    const quit = backgroundApp.waitForEvent('close', { timeout: 5000 });
    await backgroundApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await quit;
  } finally {
    await backgroundApp.close();
  }
});

test('the Open image button opens a JPG as the Document, fitted and centred', async () => {
  await stubOpenDialog(fixture('opaque.jpg'));

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeHidden();
  await expect(page.getByText('Open an image to start editing')).toBeHidden();
  // opaque.jpg is 400×300, orange on the left half and teal on the right, drawn at 100% in the middle.
  const [r, g, b] = await canvasPixel(-100, 0);
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
  const [r2, , b2] = await canvasPixel(100, 0);
  expect(b2).toBeGreaterThan(130);
  expect(r2).toBeLessThan(60);
  // Outside the Document the Canvas stays empty.
  const [, , , alpha] = await canvasPixel(-250, 0);
  expect(alpha).toBe(0);
});

test('File → Open… opens the Document through the same path', async () => {
  await stubOpenDialog(fixture('opaque.jpg'));

  await clickFileOpen();

  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
});

test('cancelling the file dialog changes nothing', async () => {
  await stubOpenDialog(null);

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('OpenLR');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
});

test('the Document re-fits the Canvas as the window is resized, maximised and restored', async () => {
  // large.jpg is 1600×1200, bigger than the Canvas at the default window size.
  const large = { width: 1600, height: 1200 };
  await stubOpenDialog(fixture('large.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('large.jpg — OpenLR');
  await expectFitted(large);

  await changeWindow({ size: [800, 500] }); // the minimum size set in src/main/main.js
  await expectFitted(large);

  await changeWindow({ size: [1280, 500] }); // width only
  await expectFitted(large);

  await changeWindow({ call: 'maximize' });
  await expectFitted(large);

  await changeWindow({ call: 'unmaximize' });
  await expectFitted(large);
});

// Colour runs along the Canvas's centre row between two offsets (CSS px) from its centre:
// each run is a stretch of identical pixels, with its RGBA colour and length in device px.
async function rowRuns(fromDx, toDx) {
  await shootCanvas();
  return page.evaluate(
    ([fromDx, toDx]) => {
      const { width, height } = canvasShot.canvas;
      const dpr = window.devicePixelRatio;
      const x0 = Math.round(width / 2 + fromDx * dpr);
      const x1 = Math.round(width / 2 + toDx * dpr);
      const y = Math.floor(height / 2);
      const data = canvasShot.getImageData(x0, y, x1 - x0, 1).data;
      const runs = [];
      for (let i = 0; i < data.length; i += 4) {
        const rgba = [...data.slice(i, i + 4)];
        const last = runs.at(-1);
        if (last && last.rgba.join() === rgba.join()) last.length++;
        else runs.push({ rgba, length: 1 });
      }
      return { dpr, runs };
    },
    [fromDx, toDx],
  );
}

// Transparent parts of the Document show alternating 8 CSS px squares in two opaque greys.
async function expectCheckerboard() {
  // transparent.png is 400×300 at 100%: its left half (-200..0 from the centre) is fully transparent.
  const { dpr, runs } = await rowRuns(-190, -10);
  const greys = new Set(runs.map((run) => run.rgba.join()));
  expect(greys.size).toBe(2);
  for (const { rgba: [r, g, b, a] } of runs) {
    expect([g, b, a]).toEqual([r, r, 255]);
  }
  for (const run of runs.slice(1, -1)) {
    expect(Math.abs(run.length - 8 * dpr)).toBeLessThanOrEqual(1);
  }
}

test('transparent parts of a PNG show a checkerboard, only under the Document', async () => {
  await stubOpenDialog(fixture('transparent.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('transparent.png — OpenLR');

  await expectCheckerboard();
  // The opaque half is drawn as it is, and the Canvas around the Document stays empty.
  const [r, , b, a] = await canvasPixel(100, 0);
  expect(r).toBeLessThan(60);
  expect(b).toBeGreaterThan(130);
  expect(a).toBe(255);
  const [, , , outside] = await canvasPixel(-250, 0);
  expect(outside).toBe(0);

  await changeWindow({ size: [800, 500] });
  await waitForRedraw();
  await expectCheckerboard();
});

test('white hidden under the transparent parts of a PNG does not show', async () => {
  await stubOpenDialog(fixture('hidden-white.png')); // laid out like transparent.png
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('hidden-white.png — OpenLR');

  await expectCheckerboard();
});

test('fine stripes shrink to an even grey, averaged in linear light', async () => {
  // 6400×4800 of 1 px black and white columns, so it's shown at under half size even on a 2× screen.
  await stubOpenDialog(fixture('stripes.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('stripes.png — OpenLR');

  const { runs } = await rowRuns(-190, 190);
  for (const { rgba: [r, g, b] } of runs) {
    // Half the light of white is sRGB 188. Averaging the encoded values instead would give 128.
    for (const channel of [r, g, b]) expect(Math.abs(channel - 188)).toBeLessThanOrEqual(5);
  }
});

const openFailedError = (name, reason = 'the file is damaged or not a supported image.') => ({
  title: "Couldn't open file",
  content: `Couldn't open ${name}: ${reason}`,
});

test('a damaged file shows an error and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');

  await stubOpenDialog(fixture('corrupt.png'));
  await clickFileOpen();

  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('a damaged file with nothing open shows an error and keeps the empty state', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('corrupt.png'));
  await page.getByRole('button', { name: 'Open image' }).click();

  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);
  await expect(page).toHaveTitle('OpenLR');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
  await expect(page.getByText('Open an image to start editing')).toBeVisible();
});

test('a file that cannot be read shows the same error and the app keeps working', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('missing.png')); // e.g. deleted after it was picked
  await page.getByRole('button', { name: 'Open image' }).click();

  await expect.poll(errorBoxes).toEqual([openFailedError('missing.png')]);
  await expect(page).toHaveTitle('OpenLR');

  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
});

// Opens `name` but holds its decoding until finishLoading(), so another photo can be opened meanwhile.
async function openSlowly(name) {
  await page.evaluate(() => {
    const decode = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async (...args) => {
      globalThis.createImageBitmap = decode;
      await new Promise((resolve) => (globalThis.finishDecoding = resolve));
      return decode(...args);
    };
  });
  await stubOpenDialog(fixture(name));
  await clickFileOpen();
  await page.waitForFunction(() => globalThis.finishDecoding);
}

async function finishLoading() {
  await page.evaluate(() => globalThis.finishDecoding());
  await page.waitForTimeout(500); // long enough for the photo to be shown, or an error reported
}

for (const first of ['large.jpg', 'corrupt.png']) {
  test(`opening a second photo while ${first} is still loading keeps the second`, async () => {
    await recordErrorBoxes();
    await openSlowly(first);
    await stubOpenDialog(fixture('opaque.jpg'));
    await clickFileOpen();
    await expect(page).toHaveTitle('opaque.jpg — OpenLR');

    await finishLoading();

    await expect(page).toHaveTitle('opaque.jpg — OpenLR');
    const [r, , b] = await canvasPixel(-100, 0); // opaque.jpg's orange half
    expect(r).toBeGreaterThan(200);
    expect(b).toBeLessThan(80);
    expect(await errorBoxes()).toEqual([]);
  });
}

test('a damaged second photo does not bring back the first, which was still loading', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await clickFileOpen();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  await openSlowly('large.jpg');
  await stubOpenDialog(fixture('corrupt.png'));
  await clickFileOpen();
  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);

  await finishLoading();

  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  expect(await errorBoxes()).toHaveLength(1);
});

test('a second photo that cannot be read lets the first finish loading', async () => {
  await recordErrorBoxes();
  await openSlowly('opaque.jpg');
  await stubOpenDialog(fixture('missing.png'));
  await clickFileOpen();
  await expect.poll(errorBoxes).toEqual([openFailedError('missing.png')]);

  await finishLoading();

  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
});

test('a photo larger than the GPU allows shows the size limit and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');

  await stubOpenDialog(fixture('too-wide.png')); // a valid 40000×1 PNG
  await clickFileOpen();

  const limit = await page.evaluate(async () => (await navigator.gpu.requestAdapter()).limits.maxTextureDimension2D);
  const reason = `the photo is larger than this computer's graphics card (GPU) can show. The limit is ${limit} pixels per side.`;
  await expect.poll(errorBoxes).toEqual([openFailedError('too-wide.png', reason)]);
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('running out of graphics memory shows an error and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');

  // A real shortage can't be caused reliably, so fake the GPU's report of one.
  await page.evaluate(() => {
    GPUDevice.prototype.popErrorScope = async () => new GPUOutOfMemoryError('faked by the test');
  });
  await stubOpenDialog(fixture('large.jpg'));
  await clickFileOpen();

  const reason = "there isn't enough graphics memory (VRAM) to show this photo.";
  await expect.poll(errorBoxes).toEqual([openFailedError('large.jpg', reason)]);
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('without WebGPU the Canvas says so and opening does nothing', async () => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined }));
  await page.reload();
  await electronApp.evaluate(({ dialog }) => {
    globalThis.openDialogCalls = 0;
    dialog.showOpenDialog = async () => {
      globalThis.openDialogCalls++;
      return { canceled: true, filePaths: [] };
    };
  });
  const message = page.getByText("This computer's graphics aren't supported. OpenLR needs WebGPU.");

  await expect(message).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open image' })).toBeHidden();
  await expect(page.getByText('Open an image to start editing')).toBeHidden();

  await clickFileOpen();
  await page.waitForTimeout(500); // long enough for the dialog to have been asked for
  expect(await electronApp.evaluate(() => globalThis.openDialogCalls)).toBe(0);
  await expect(page).toHaveTitle('OpenLR');
  await expect(message).toBeVisible();
});

const slider = (label) => page.getByRole('slider', { name: label });
const box = (label) => page.getByRole('textbox', { name: `${label} value` });
const exposureSlider = () => slider('Exposure');
const exposureBox = () => box('Exposure');

// Every Adjustment, top to bottom, with what its number box shows by default.
const defaults = { Temp: '0', Tint: '0', Exposure: '0.00', Contrast: '0', Saturation: '0' };

// Types `text` into an Adjustment's number box and applies it.
async function enter(label, text) {
  await box(label).fill(text);
  await box(label).press('Enter');
}

// patches.png is 400×300 at 100%: mid-grey and white on top, saturated red and blue below.
const greyPatch = () => canvasPixel(-100, -75);
const whitePatch = () => canvasPixel(100, -75);
const redPatch = () => canvasPixel(-100, 75);

async function openPatches() {
  await stubOpenDialog(fixture('patches.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('patches.png — OpenLR');
}

test('the Adjustments are disabled and skipped by Tab until a Document is open', async () => {
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['White balance', 'Tone', 'Presence']);
  await expect(page.locator('.adjustment label')).toHaveText(Object.keys(defaults));
  for (const label of Object.keys(defaults)) {
    await expect(slider(label)).toBeDisabled();
    await expect(box(label)).toBeDisabled();
  }
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement.closest('.inspector'))).toBeNull();
  }

  await openPatches();

  for (const [label, text] of Object.entries(defaults)) {
    await expect(slider(label)).toBeEnabled();
    await expect(slider(label)).toHaveValue('0');
    await expect(box(label)).toBeEnabled();
    await expect(box(label)).toHaveValue(text);
  }
  const [r, g, b] = await greyPatch();
  for (const channel of [r, g, b]) expect(Math.abs(channel - 119)).toBeLessThanOrEqual(3); // drawn as it is
});

test('Exposure typed in the box brightens the Document and moves the slider', async () => {
  await openPatches();
  const [before] = await greyPatch();

  await exposureBox().fill('+1.00');
  await exposureBox().press('Enter');

  await expect(exposureSlider()).toHaveValue('100');
  const [after] = await greyPatch();
  expect(after).toBeGreaterThan(before + 30);

  // Leaving the box applies the value too.
  await exposureBox().fill('-1');
  await exposureBox().press('Tab');
  await expect(exposureBox()).toHaveValue('-1.00');
  await expect(exposureSlider()).toHaveValue('-100');
  const [darker] = await greyPatch();
  expect(darker).toBeLessThan(before - 20);
});

test('dragging the Exposure slider updates the box and the Document live', async () => {
  await openPatches();
  const [before] = await greyPatch();
  const { x, y, width, height } = await exposureSlider().boundingBox();

  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.75, y + height / 2, { steps: 5 });

  // Still holding the mouse button.
  await expect(exposureBox()).toHaveValue(/^\+2\.\d\d$/);
  const [during] = await greyPatch();
  expect(during).toBeGreaterThan(before + 30);
  await page.mouse.up();
});

test('opening another Document resets every Adjustment', async () => {
  await openPatches();
  for (const label of Object.keys(defaults)) {
    await enter(label, '-3');
    await expect(slider(label)).not.toHaveValue('0');
  }

  await stubOpenDialog(fixture('opaque.jpg'));
  await clickFileOpen();
  await expect(page).toHaveTitle('opaque.jpg — OpenLR');

  for (const [label, text] of Object.entries(defaults)) {
    await expect(slider(label)).toHaveValue('0');
    await expect(box(label)).toHaveValue(text);
  }
  const [r] = await canvasPixel(-100, 0); // opaque.jpg's orange half, not darkened
  expect(r).toBeGreaterThan(200);
});

test('the Adjustments leave the checkerboard behind transparent pixels alone', async () => {
  await stubOpenDialog(fixture('transparent.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('transparent.png — OpenLR');
  const before = await rowRuns(-190, -10);

  // Contrast is lowered because that's what brightens darks, and transparent pixels are black to the Adjustments.
  for (const [label, text] of [['Temp', '100'], ['Tint', '100'], ['Exposure', '5'], ['Contrast', '-100'], ['Saturation', '100']]) {
    await enter(label, text);
    await expect(slider(label)).not.toHaveValue('0');
  }

  expect(await rowRuns(-190, -10)).toEqual(before);
});

test('Contrast pushes lights and darks apart, or flattens them', async () => {
  await openPatches();
  // At Exposure 0 the grey patch is on Contrast's pivot and white is already clipped, so neither can move.
  await enter('Exposure', '-1');
  const [grey] = await greyPatch();
  const [white] = await whitePatch();

  await enter('Contrast', '+100');

  await expect(slider('Contrast')).toHaveValue('100');
  await expect(box('Contrast')).toHaveValue('+100');
  const [contrastyGrey] = await greyPatch();
  const [contrastyWhite] = await whitePatch();
  expect(contrastyGrey).toBeLessThan(grey - 15);
  expect(contrastyWhite).toBeGreaterThan(white + 40);

  await enter('Contrast', '-100');
  const [flatGrey] = await greyPatch();
  const [flatWhite] = await whitePatch();
  expect(flatWhite - flatGrey).toBeLessThan(white - grey - 20);
});

test('Saturation makes colours more vivid, or turns the Document black and white', async () => {
  await openPatches();
  const [, green] = await redPatch();

  await slider('Saturation').press('Home'); // the slider's lowest value

  await expect(box('Saturation')).toHaveValue('-100');
  const [r, g, b] = await redPatch();
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(2);
  expect(r).toBeGreaterThan(60); // red's own brightness, not black

  await enter('Saturation', '+100');
  const [, vividGreen] = await redPatch();
  expect(vividGreen).toBeLessThan(green - 10);
});

test('Temp makes the Document warmer or cooler', async () => {
  await openPatches();

  await enter('Temp', '+100');
  const [r, , b] = await whitePatch();
  expect(r).toBeGreaterThan(b + 20);

  await enter('Temp', '-100');
  const [coolR, , coolB] = await whitePatch();
  expect(coolB).toBeGreaterThan(coolR + 20);
});

test('Tint shifts the Document towards magenta or green', async () => {
  await openPatches();

  await enter('Tint', '+100');
  const [r, g, b] = await greyPatch();
  expect(g).toBeLessThan(Math.min(r, b) - 10);

  await enter('Tint', '-100');
  const [greenR, greenG, greenB] = await greyPatch();
  expect(greenG).toBeGreaterThan(Math.max(greenR, greenB) + 10);
});

test('a typed value outside the range is clamped to the nearest limit', async () => {
  await openPatches();

  for (const [label, text, shown, value] of [
    ['Contrast', '999', '+100', '100'],
    ['Contrast', '-999', '-100', '-100'],
    ['Exposure', '999', '+5.00', '500'],
  ]) {
    await enter(label, text);
    await expect(box(label)).toHaveValue(shown);
    await expect(slider(label)).toHaveValue(value);
  }
});

test('invalid text in a number box reverts and changes nothing', async () => {
  await openPatches();
  await enter('Exposure', '1');
  const before = await greyPatch();

  for (const text of ['abc', '1.2.3', '']) {
    await enter('Exposure', text);
    await expect(box('Exposure')).toHaveValue('+1.00');
    await expect(slider('Exposure')).toHaveValue('100');
  }
  expect(await greyPatch()).toEqual(before);
});

test('Arrow Up and Down step every Adjustment by 1, or by 10 with Shift', async () => {
  await openPatches();
  const [before] = await greyPatch();

  for (const label of Object.keys(defaults)) {
    const shown = (value) => (label === 'Exposure' ? `+0.${value}` : `+${value}`);
    await box(label).press('Shift+ArrowUp');
    await expect(box(label)).toHaveValue(shown(10));
    await box(label).press('ArrowUp');
    await box(label).press('ArrowUp');
    await expect(box(label)).toHaveValue(shown(12));
    await expect(slider(label)).toHaveValue('12');
    await box(label).press('ArrowDown');
    await expect(box(label)).toHaveValue(shown(11));
    await box(label).press('Shift+ArrowDown');
    await expect(slider(label)).toHaveValue('1');
    await box(label).press('ArrowDown');
    await expect(box(label)).toHaveValue(defaults[label]);
  }

  for (let i = 0; i < 10; i++) await box('Exposure').press('Shift+ArrowUp');
  await expect(box('Exposure')).toHaveValue('+1.00');
  const [after] = await greyPatch();
  expect(after).toBeGreaterThan(before + 30);
});

test('arrow keys step from what is typed in the box, and stop at the limit', async () => {
  await openPatches();

  await box('Contrast').fill('95');
  await box('Contrast').press('ArrowUp');
  await expect(box('Contrast')).toHaveValue('+96');
  await box('Contrast').press('Shift+ArrowUp');
  await expect(box('Contrast')).toHaveValue('+100');
  await expect(slider('Contrast')).toHaveValue('100');

  // Invalid text steps from the current value instead.
  await box('Contrast').fill('abc');
  await box('Contrast').press('ArrowDown');
  await expect(box('Contrast')).toHaveValue('+99');
});

test('double-clicking the label or the slider resets an Adjustment', async () => {
  // Before a Document is open it does nothing.
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const label = page.locator('.adjustment label', { hasText: 'Exposure' });
  await label.dblclick({ force: true });

  await openPatches();
  const before = await greyPatch();
  // Away from the middle of the slider, where a single click would give the default too.
  for (const doubleClick of [() => label.dblclick(), () => slider('Exposure').dblclick({ position: { x: 20, y: 8 } })]) {
    await enter('Exposure', '2');
    expect(await greyPatch()).not.toEqual(before);

    await doubleClick();

    await expect(box('Exposure')).toHaveValue('0.00');
    await expect(slider('Exposure')).toHaveValue('0');
    expect(await greyPatch()).toEqual(before);
  }
  expect(pageErrors).toEqual([]); // checked last because page errors arrive a moment late
});
