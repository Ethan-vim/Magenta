const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildExif, jpegWithExif, pngWithExif } = require('../exif-block.js');
const { buildTiff, buildDng, buildOpcodes, X_TRANS, DETAILS, DETAILS_TAGS, recorded, neutralIn, RATIONAL, buildIcc, PRIMARIES, ASCII, SHORT, LONG, UNDEFINED } = require('../tiff-file.js');
const { extractExif, readCameraDetails } = require('../../src/main/exif.js');

const fixture = (name) => path.join(__dirname, '..', 'fixtures', name);

let electronApp;
let page;
let userData;

// Each test has its own folder for what the app saves, so nothing leaks between tests or into the user's own Magenta.
const makeUserData = () => fs.mkdtemp(path.join(os.tmpdir(), 'magenta-e2e-'));
const removeUserData = (folder) => fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
// The pixel tests read points beside edges at the 200% of a Retina screen, so other systems are set to that whatever their
// screen's own scale. Macs keep their own.
const launch = (folder, { scale = 2, ...options } = {}) => {
  const scaleArgs = process.platform === 'darwin' ? [] : [`--force-device-scale-factor=${scale}`];
  // In the background, or using the computer during a run takes focus from the window, which ends a test's drag.
  const env = { ...process.env, MAGENTA_BACKGROUND: '1' };
  return electron.launch({ args: [path.join(__dirname, '..', '..'), `--user-data-dir=${folder}`, ...scaleArgs], env, ...options });
};

async function start(options) {
  electronApp = await launch(userData, options);
  page = await electronApp.firstWindow();
  // The computer's own mouse can end a drag or a hover in the middle of a test. Playwright's mouse still works.
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  // Messages sent before the renderer script registers its listeners are dropped.
  await page.waitForLoadState('domcontentloaded');
}

test.beforeEach(async () => {
  userData = await makeUserData();
  await start();
});

test.afterEach(async () => {
  await electronApp.close();
  await removeUserData(userData);
});

// The native file dialog can't be driven by Playwright, so make it return `filePath` (null = cancel).
// A fixture opens as a new copy, so its edits aren't saved next to the fixture, or seen by a later open.
async function stubOpenDialog(filePath) {
  if (filePath && path.dirname(filePath) === fixture('')) {
    const copy = path.join(await fs.mkdtemp(path.join(userData, 'photo-')), path.basename(filePath));
    await fs.copyFile(filePath, copy).catch(() => {}); // missing.png stays missing
    filePath = copy;
  }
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

test('app opens an empty Magenta window with Canvas and Inspector', async () => {
  await expect(page).toHaveTitle('Magenta');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
  await expect(page.getByText('or press')).toBeVisible();
  await expect(headings()).toHaveText(['Basic', 'Tone Curve']);
  for (const name of ['Basic', 'Tone Curve']) await expect(moduleHeader(name)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Open an image to start editing')).toBeVisible();
});

test('in the background the window opens without focus, and closing it quits the app', async () => {
  const backgroundUserData = await makeUserData();
  const backgroundApp = await launch(backgroundUserData);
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
    await removeUserData(backgroundUserData);
  }
});

test('the Open image button opens a JPG as the Document, fitted and centred', async () => {
  await stubOpenDialog(fixture('opaque.jpg'));

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('opaque.jpg — Magenta');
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

  await expect(page).toHaveTitle('opaque.jpg — Magenta');
});

test('cancelling the file dialog changes nothing', async () => {
  await stubOpenDialog(null);

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('Magenta');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
});

test('the Document re-fits the Canvas as the window is resized, maximised and restored', async () => {
  // large.jpg is 1600×1200, bigger than the Canvas at the default window size.
  const large = { width: 1600, height: 1200 };
  await stubOpenDialog(fixture('large.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('large.jpg — Magenta');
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

// Colour runs along the Canvas's centre row (or the row `dy` CSS px below it) between two offsets (CSS px) from its centre:
// each run is a stretch of identical pixels, with its RGBA colour and length in device px.
async function rowRuns(fromDx, toDx, dy = 0) {
  await shootCanvas();
  return page.evaluate(
    ([fromDx, toDx, dy]) => {
      const { width, height } = canvasShot.canvas;
      const dpr = window.devicePixelRatio;
      const x0 = Math.round(width / 2 + fromDx * dpr);
      const x1 = Math.round(width / 2 + toDx * dpr);
      const y = Math.floor(height / 2 + dy * dpr);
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
    [fromDx, toDx, dy],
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
  await expect(page).toHaveTitle('transparent.png — Magenta');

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
  await expect(page).toHaveTitle('hidden-white.png — Magenta');

  await expectCheckerboard();
});

test('fine stripes shrink to an even grey, averaged in linear light', async () => {
  // 6400×4800 of 1 px black and white columns, so it's shown at under half size even on a 2× screen.
  await stubOpenDialog(fixture('stripes.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('stripes.png — Magenta');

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
  await expect(page).toHaveTitle('opaque.jpg — Magenta');

  await stubOpenDialog(fixture('corrupt.png'));
  await clickFileOpen();

  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('a damaged file with nothing open shows an error and keeps the empty state', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('corrupt.png'));
  await page.getByRole('button', { name: 'Open image' }).click();

  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);
  await expect(page).toHaveTitle('Magenta');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
  await expect(page.getByText('Open an image to start editing')).toBeVisible();
});

test('a file that cannot be read shows the same error and the app keeps working', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('missing.png')); // e.g. deleted after it was picked
  await page.getByRole('button', { name: 'Open image' }).click();

  await expect.poll(errorBoxes).toEqual([openFailedError('missing.png')]);
  await expect(page).toHaveTitle('Magenta');

  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
});

// Opens the photo at `filePath` but holds its decoding until finishLoading(), so another photo can be opened meanwhile.
async function openSlowly(filePath) {
  await page.evaluate(() => {
    const decode = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async (...args) => {
      globalThis.createImageBitmap = decode;
      await new Promise((resolve) => (globalThis.finishDecoding = resolve));
      return decode(...args);
    };
  });
  await stubOpenDialog(filePath);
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
    await openSlowly(fixture(first));
    await stubOpenDialog(fixture('opaque.jpg'));
    await clickFileOpen();
    await expect(page).toHaveTitle('opaque.jpg — Magenta');

    await finishLoading();

    await expect(page).toHaveTitle('opaque.jpg — Magenta');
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
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await openSlowly(fixture('large.jpg'));
  await stubOpenDialog(fixture('corrupt.png'));
  await clickFileOpen();
  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);

  await finishLoading();

  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  expect(await errorBoxes()).toHaveLength(1);
});

test('a second photo that cannot be read lets the first finish loading', async () => {
  await recordErrorBoxes();
  await openSlowly(fixture('opaque.jpg'));
  await stubOpenDialog(fixture('missing.png'));
  await clickFileOpen();
  await expect.poll(errorBoxes).toEqual([openFailedError('missing.png')]);
  await expect(openingNote()).toHaveText('Opening opaque.jpg…');

  await finishLoading();

  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(openingNote()).toBeEmpty();
});

test('a photo larger than the GPU allows shows the size limit and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');

  await stubOpenDialog(fixture('too-wide.png')); // a valid 40000×1 PNG
  await clickFileOpen();

  const limit = await page.evaluate(async () => (await navigator.gpu.requestAdapter()).limits.maxTextureDimension2D);
  const reason = `the photo is larger than this computer's graphics card (GPU) can show. The limit is ${limit} pixels per side.`;
  await expect.poll(errorBoxes).toEqual([openFailedError('too-wide.png', reason)]);
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('running out of graphics memory shows an error and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');

  // A real shortage can't be caused reliably, so fake the GPU's report of one.
  await page.evaluate(() => {
    GPUDevice.prototype.popErrorScope = async () => new GPUOutOfMemoryError('faked by the test');
  });
  await stubOpenDialog(fixture('large.jpg'));
  await clickFileOpen();

  const reason = "there isn't enough graphics memory (VRAM) to show this photo.";
  await expect.poll(errorBoxes).toEqual([openFailedError('large.jpg', reason)]);
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(80);
});

test('running out of graphics memory while measuring the haze shows the same error and keeps the current Document', async () => {
  await recordErrorBoxes();
  await stubOpenDialog(fixture('opaque.jpg'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');

  // Short of memory, the buffer Dehaze reads the haze through can't be made, so reading it fails too.
  await page.evaluate(() => {
    GPUDevice.prototype.popErrorScope = async () => new GPUOutOfMemoryError('faked by the test');
    GPUBuffer.prototype.mapAsync = async () => {
      throw new DOMException('faked by the test', 'OperationError');
    };
  });
  await stubOpenDialog(fixture('large.jpg'));
  await clickFileOpen();

  const reason = "there isn't enough graphics memory (VRAM) to show this photo.";
  await expect.poll(errorBoxes).toEqual([openFailedError('large.jpg', reason)]);
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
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
  const message = page.getByText("This computer's graphics aren't supported. Magenta needs WebGPU.");

  await expect(message).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open image' })).toBeHidden();
  await expect(page.getByText('Open an image to start editing')).toBeHidden();

  await clickFileOpen();
  await page.waitForTimeout(500); // long enough for the dialog to have been asked for
  expect(await electronApp.evaluate(() => globalThis.openDialogCalls)).toBe(0);
  await expect(page).toHaveTitle('Magenta');
  await expect(message).toBeVisible();
});

const slider = (label) => page.getByRole('slider', { name: label, exact: true });
const box = (label) => page.getByRole('textbox', { name: `${label} value`, exact: true });
const exposureSlider = () => slider('Exposure');
const exposureBox = () => box('Exposure');

// Every Adjustment but the Color Mixer's, top to bottom, with what its number box shows by default.
const defaults = {
  Temp: '0', Tint: '0', Exposure: '0.00', Contrast: '0', Highlights: '0', Shadows: '0', Whites: '0', Blacks: '0', Vibrance: '0', Saturation: '0',
  Texture: '0', Clarity: '0', Dehaze: '0', 'Sharpening Amount': '0', 'Sharpening Radius': '1.0', 'Noise Reduction Luminance': '0', 'Noise Reduction Color': '0',
  'Vignette Amount': '0', 'Vignette Midpoint': '50', 'Vignette Roundness': '0', 'Vignette Feather': '50',
  'Grain Amount': '0', 'Grain Size': '25', 'Grain Roughness': '50',
};
// How many decimals an Adjustment's number box shows.
const decimalsOf = (label) => (defaults[label].split('.')[1] ?? '').length;
// What an Adjustment's slider holds by default: its value without the point, as Exposure's hundredths.
const defaultValue = (label) => String(Math.round(Number(defaults[label]) * 10 ** decimalsOf(label)));

const moduleNames = ['Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Detail', 'Effects'];
// The Color Mixer's tab that `label` is on, if it's one of its Adjustments: Luminance for Blue Luminance.
const mixerTab = (label) => /^(?:Red|Orange|Yellow|Green|Aqua|Blue|Purple|Magenta) (Hue|Saturation|Luminance)$/.exec(label)?.[1];
// The Module each Adjustment, or curve, is in.
const moduleOf = (label) =>
  /^(Texture|Clarity|Dehaze)/.test(label) ? 'Local contrast'
  : /^(Sharpening|Noise Reduction)/.test(label) ? 'Detail'
  : /^(Vignette|Grain)/.test(label) ? 'Effects'
  : /Curve$/.test(label) ? 'Tone Curve'
  : mixerTab(label) ? 'Color Mixer'
  : 'Basic';
const moduleHeader = (name) => page.getByRole('button', { name, exact: true });
const mixerTabButton = (name) => page.getByRole('tablist', { name: 'Color Mixer' }).getByRole('tab', { name });
const inspectorTab = (name) => page.getByRole('tab', { name, exact: true });
// On the tab that shows: the cross in Main, or the Module library's button for a Module in Main.
const removeButton = (name) => page.getByRole('button', { name: `Remove ${name}` });
// The Module library's button for a Module not in Main.
const addButton = (name) => page.getByRole('button', { name: `Add ${name}`, exact: true });
// Makes sure the Module `name` is in Main and expanded, with Main showing.
async function showModule(name) {
  const header = moduleHeader(name);
  if (await header.isHidden()) {
    await inspectorTab('Modules').click();
    if (await addButton(name).isVisible()) await addButton(name).click();
    await inspectorTab('Main').click();
  }
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
}
async function showAllModules() {
  for (const name of moduleNames) await showModule(name);
}
async function expandModuleOf(label) {
  await showModule(moduleOf(label));
  if (mixerTab(label)) await mixerTabButton(mixerTab(label)).click();
}

// Types `text` into an Adjustment's number box and applies it.
async function enter(label, text) {
  await expandModuleOf(label);
  await box(label).fill(text);
  await box(label).press('Enter');
}

// patches.png is 400×300 at 100%: mid-grey and white on top, saturated red and blue below.
const greyPatch = () => canvasPixel(-100, -75);
const whitePatch = () => canvasPixel(100, -75);
const redPatch = () => canvasPixel(-100, 75);
const bluePatch = () => canvasPixel(100, 75);

async function openPatches() {
  await stubOpenDialog(fixture('patches.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('patches.png — Magenta');
}

test('the Adjustments are disabled and skipped by Tab until a Document is open', async () => {
  // Each says only what its heading doesn't: "Amount" under Vignette. Its slider and number box have the full name.
  const names = Object.keys(defaults).map((label) => label.replace(/^(Sharpening|Noise Reduction|Vignette|Grain) /, ''));
  names.splice(names.indexOf('Texture'), 0, ...RANGE_NAMES, ...RANGE_NAMES, ...RANGE_NAMES); // the Color Mixer's three tabs
  await expect(page.locator('.inspector .adjustment label')).toHaveText(names);
  for (const label of Object.keys(defaults)) {
    await expandModuleOf(label);
    await expect(slider(label)).toBeDisabled();
    await expect(box(label)).toBeDisabled();
  }
  await showModule('Color Mixer');
  for (const name of ['Hue', 'Saturation', 'Luminance']) await expect(mixerTabButton(name)).toBeDisabled();
  await expect(slider('Red Hue')).toBeDisabled();
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    // The Inspector's scrolling area itself can take focus when it overflows, so the keyboard can scroll it. The Module
    // headers and the Inspector's tabs work before a Document is open.
    expect(await page.evaluate(() => document.activeElement.matches('.inspector :not(.inspector-scroll, .module-header button, .inspector-tabs button)'))).toBe(false);
  }

  await openPatches();

  for (const [label, text] of Object.entries(defaults)) {
    await expandModuleOf(label);
    await expect(slider(label)).toBeEnabled();
    await expect(slider(label)).toHaveValue(defaultValue(label));
    await expect(box(label)).toBeEnabled();
    await expect(box(label)).toHaveValue(text);
  }
  const [r, g, b] = await greyPatch();
  for (const channel of [r, g, b]) expect(Math.abs(channel - 119)).toBeLessThanOrEqual(3); // drawn as it is
});

test('every Module shows in one list, and its header collapses and expands it on its own', async () => {
  await showAllModules();
  await expect(page.getByRole('combobox', { name: 'Panel' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(moduleNames);
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['White balance', 'Tone', 'Presence', 'Sharpening', 'Noise Reduction', 'Vignette', 'Grain']);
  for (const name of moduleNames) await expect(moduleHeader(name)).toHaveAttribute('aria-expanded', 'true');

  // The chevron or the name, before a Document is open.
  await moduleHeader('Effects').locator('.module-chevron').click();
  await expect(moduleHeader('Effects')).toHaveAttribute('aria-expanded', 'false');
  await expect(slider('Vignette Amount')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Grain' })).toBeHidden();
  await expect(slider('Sharpening Amount')).toBeVisible(); // the others stay open
  await moduleHeader('Detail').getByText('Detail').click();
  await expect(slider('Sharpening Amount')).toBeHidden();
  await moduleHeader('Effects').getByText('Effects').click();
  await expect(moduleHeader('Effects')).toHaveAttribute('aria-expanded', 'true');
  await expect(slider('Vignette Amount')).toBeVisible();
  await expect(slider('Sharpening Amount')).toBeHidden();
  await moduleHeader('Detail').press('Enter');
  await expect(slider('Sharpening Amount')).toBeVisible();

  // The list scrolls under the Histogram, which stays put.
  const histogramBox = await histogram().boundingBox();
  await page.locator('#main-panel').evaluate((scroll) => scroll.scrollTo(0, scroll.scrollHeight));
  await expect(slider('Grain Roughness')).toBeInViewport();
  expect(await histogram().boundingBox()).toEqual(histogramBox);

  // Collapsing changes nothing on the Canvas, and keeps the values.
  await openPatches();
  await enter('Exposure', '1');
  const before = await greyPatch();
  await moduleHeader('Basic').click();
  await expect(slider('Exposure')).toBeHidden();
  expect(await greyPatch()).toEqual(before);
  await moduleHeader('Basic').click();
  await expect(box('Exposure')).toHaveValue('+1.00');
});

const headings = () => page.getByRole('heading', { level: 2 });
const searchBox = () => page.getByRole('searchbox', { name: 'Search Modules' });
const libraryRows = () => page.locator('.library li:visible');

test('the Main and Modules tabs switch the list, start on Main, and move with the arrow keys', async () => {
  await expect(inspectorTab('Main')).toHaveText('MAIN');
  await expect(inspectorTab('Modules')).toHaveText('MODULES');
  await expect(inspectorTab('Main')).toHaveAttribute('aria-selected', 'true');
  await expect(searchBox()).toBeHidden();

  await inspectorTab('Modules').click();
  await expect(inspectorTab('Modules')).toHaveAttribute('aria-selected', 'true');
  await expect(headings()).toHaveCount(0);
  await expect(searchBox()).toBeVisible();
  await expect(libraryRows()).toHaveText(['BasicRemove', 'Tone CurveRemove', 'Color MixerAdd', 'Local contrastAdd', 'DetailAdd', 'EffectsAdd']);

  await inspectorTab('Modules').press('ArrowLeft');
  await expect(inspectorTab('Main')).toBeFocused();
  await expect(headings()).toHaveText(['Basic', 'Tone Curve']);
  await expect(searchBox()).toBeHidden();
  await inspectorTab('Main').press('ArrowRight');
  await expect(inspectorTab('Modules')).toBeFocused();
  await expect(searchBox()).toBeVisible();
});

test('before a photo opens, Modules are removed, and added back in their place', async () => {
  await showAllModules();
  await removeButton('Detail').click();
  await expect(headings()).toHaveText(['Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Effects']);
  await removeButton('Basic').press('Enter');
  await expect(headings()).toHaveText(['Tone Curve', 'Color Mixer', 'Local contrast', 'Effects']);
  await page.keyboard.press('Tab'); // the keyboard carries on from where the removed Module was
  await expect(moduleHeader('Tone Curve')).toBeFocused();
  for (const name of ['Effects', 'Local contrast', 'Color Mixer', 'Tone Curve']) await removeButton(name).click();
  await expect(headings()).toHaveCount(0);

  await expect(page.getByText('No Modules added')).toBeVisible();
  await page.getByRole('button', { name: 'Add Modules' }).click();
  await expect(inspectorTab('Modules')).toHaveAttribute('aria-selected', 'true');
  await expect(inspectorTab('Modules')).toBeFocused();

  await addButton('Detail').click();
  await expect(removeButton('Detail')).toHaveText('Remove');
  await expect(removeButton('Detail')).toBeFocused();
  await addButton('Basic').click();
  await expect(addButton('Effects')).toHaveText('Add');
  await expect(searchBox()).toBeVisible(); // still on Modules
  await inspectorTab('Main').click();
  await expect(headings()).toHaveText(['Basic', 'Detail']);
  await expect(page.getByText('No Modules added')).toBeHidden();
  await expect(slider('Exposure')).toBeDisabled();
  await expect(undoButton()).toBeDisabled();

  // Opening photos keeps Main as it is.
  await openPatches();
  await expect(headings()).toHaveText(['Basic', 'Detail']);
  await expect(slider('Exposure')).toBeEnabled();
  await stubOpenDialog(fixture('opaque.jpg'));
  await clickFileOpen();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(headings()).toHaveText(['Basic', 'Detail']);
});

test('removing a changed Module resets it on the Canvas, and one Undo restores its values and its place in Main', async () => {
  await showAllModules();
  await openPatches();
  const before = await greyPatch();
  await enter('Exposure', '1');
  await enter('Contrast', '20');
  await enter('Sharpening Radius', '2');
  const edited = await greyPatch();
  expect(edited).not.toEqual(before);

  await removeButton('Basic').click();
  await expect(headings()).toHaveText(moduleNames.slice(1));
  await expect.poll(greyPatch).toEqual(before);

  await undoButton().click();
  await expect(headings()).toHaveText(moduleNames);
  await expect(box('Exposure')).toHaveValue('+1.00');
  await expect(box('Contrast')).toHaveValue('+20');
  await expect.poll(greyPatch).toEqual(edited);
  await redoButton().click();
  await expect(headings()).toHaveText(moduleNames.slice(1));
  await expect.poll(greyPatch).toEqual(before);

  // Added back it's at its defaults, and the other Modules kept theirs. Adding is no Step, so Undo takes back the removal.
  await expandModuleOf('Exposure');
  await expect(box('Exposure')).toHaveValue('0.00');
  await expect(box('Sharpening Radius')).toHaveValue('2.0');
  await undoButton().click();
  await expect(headings()).toHaveText(moduleNames);
  await expect(box('Exposure')).toHaveValue('+1.00');
});

test('the Module library removes Modules too, and Undo leaves the Modules added since in Main', async () => {
  await showAllModules();
  await openPatches();
  const before = await greyPatch();
  await enter('Exposure', '1');
  const brighter = await greyPatch();
  expect(brighter).not.toEqual(before);
  await inspectorTab('Modules').click();

  await removeButton('Detail').click(); // at its defaults
  await expect(addButton('Detail')).toBeFocused();
  await removeButton('Basic').click();
  await expect(addButton('Basic')).toHaveText('Add');
  await expect(searchBox()).toBeVisible(); // still on Modules
  await expect.poll(greyPatch).toEqual(before);
  await addButton('Detail').click();
  await inspectorTab('Main').click();
  await expect(headings()).toHaveText(moduleNames.slice(1));

  await undoButton().click();
  await expect(headings()).toHaveText(moduleNames);
  await expect.poll(greyPatch).toEqual(brighter);
});

test('a double-click removes only one Module, in Main and in the Module library', async () => {
  await showAllModules();
  await openPatches();
  await enter('Exposure', '1');
  await removeButton('Basic').dblclick(); // the next Module's cross moves under the cursor after the first click
  await expect(headings()).toHaveText(moduleNames.slice(1));
  await undoButton().click();
  await expect(box('Exposure')).toHaveValue('+1.00');

  await inspectorTab('Modules').click();
  await removeButton('Basic').dblclick();
  await expect(addButton('Basic')).toBeVisible(); // not added again without its values
});

test('Redo puts a Module back in Main when it changes one that was removed and added again', async () => {
  await showAllModules();
  await openPatches();
  await removeButton('Detail').click();
  await enter('Sharpening Amount', '50'); // adds Detail from the Module library first, which is no Step
  await undoButton().click();
  await undoButton().click();
  await expect(undoButton()).toBeDisabled();

  await redoButton().click();
  await expect(headings()).toHaveText(moduleNames.filter((name) => name !== 'Detail'));
  await redoButton().click();
  await expect(headings()).toHaveText(moduleNames);
  await expect(box('Sharpening Amount')).toHaveValue('50');
});

test('removing a changed Tone Curve straightens its curves, and Undo bends them again', async () => {
  await showModule('Tone Curve');
  await openPatches();
  const before = await greyPatch();
  await controlPoint(1).press('Shift+ArrowUp');
  await expect.poll(greyPatch).not.toEqual(before);

  await removeButton('Tone Curve').click();
  await expect(headings()).toHaveText(['Basic']);
  await expect.poll(greyPatch).toEqual(before);

  await expandModuleOf('Tone Curve');
  await expect(controlPoint(1)).toHaveAttribute('aria-valuetext', 'Input 0, Output 0');
  await undoButton().click();
  await expect(controlPoint(1)).toHaveAttribute('aria-valuetext', 'Input 0, Output 10');
});

test('the Module layout survives a restart, and the app starts on Main again', async () => {
  await showAllModules();
  // Or this test would change the layout of the user's own Magenta.
  expect(await electronApp.evaluate(({ app }) => app.getPath('userData'))).toBe(await fs.realpath(userData));
  const restart = async () => {
    await electronApp.close();
    await start();
  };

  await removeButton('Detail').click();
  await moduleHeader('Effects').click();
  await inspectorTab('Modules').click();
  await restart();
  await expect(inspectorTab('Main')).toHaveAttribute('aria-selected', 'true');
  await expect(headings()).toHaveText(['Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Effects']);
  await expect(moduleHeader('Effects')).toHaveAttribute('aria-expanded', 'false');
  await expect(slider('Vignette Amount')).toBeHidden();
  await expect(moduleHeader('Basic')).toHaveAttribute('aria-expanded', 'true');

  // Adding and expanding are saved too.
  await expandModuleOf('Sharpening Amount');
  await moduleHeader('Effects').click();
  await restart();
  await expect(headings()).toHaveText(moduleNames);
  for (const name of moduleNames) await expect(moduleHeader(name)).toHaveAttribute('aria-expanded', 'true');

  // An empty Main stays empty.
  for (const name of moduleNames) await removeButton(name).click();
  await restart();
  await expect(page.getByText('No Modules added')).toBeVisible();
  await expect(headings()).toHaveCount(0);
});

const inspectorWidth = async () => (await page.locator('.inspector').boundingBox()).width;
// Drags the line between the Canvas and the Inspector by `dx`, to the left when negative.
async function dragInspectorEdge(dx) {
  const { x } = await page.locator('.inspector').boundingBox();
  await page.mouse.move(x, 300);
  await page.mouse.down();
  await page.mouse.move(x + dx, 300, { steps: 5 });
  await page.mouse.up();
}

test("the gap beside the Inspector's Modules is the same on both sides, with and without a scrollbar", async () => {
  await showAllModules();
  await changeWindow({ size: [1280, 900] }); // a small screen opens a window too short for even the collapsed Modules
  const gaps = () =>
    page.locator('.inspector').evaluate((inspector) => {
      const [outer, box] = [inspector, inspector.querySelector('.module')].map((element) => element.getBoundingClientRect());
      return [box.left - outer.left - inspector.clientLeft, outer.right - box.right];
    });
  const scrolls = () => page.locator('#main-panel').evaluate((panel) => panel.scrollHeight > panel.clientHeight);
  expect(await scrolls()).toBe(true);
  expect(await gaps()).toEqual([8, 8]);

  for (const name of moduleNames) await moduleHeader(name).click();
  expect(await scrolls()).toBe(false);
  expect(await gaps()).toEqual([8, 8]);
});

test("dragging the Inspector's edge resizes it and its sliders, from 280px up to where the Canvas is 400px", async () => {
  await showModule('Basic');
  await openPatches();
  const sliderWidth = async () => (await slider('Exposure').boundingBox()).width;
  const before = await sliderWidth();
  expect(await inspectorWidth()).toBe(330);

  await dragInspectorEdge(-100);
  expect(await inspectorWidth()).toBe(430);
  expect(await sliderWidth()).toBe(before + 100);

  await dragInspectorEdge(400);
  expect(await inspectorWidth()).toBe(280);
  for (const row of await page.locator('.inspector .adjustment:visible').all()) expect((await row.boundingBox()).height).toBeLessThan(26);

  await dragInspectorEdge(-1000);
  expect((await page.locator('.canvas').boundingBox()).width).toBe(400);
  await page.mouse.move(200, 300); // the button is up, so nothing is dragged any more
  expect((await page.locator('.canvas').boundingBox()).width).toBe(400);
});

test("the Inspector's width survives a small window and a restart, and double-clicking its edge resets it", async () => {
  await dragInspectorEdge(-200);
  await changeWindow({ size: [800, 500] });
  // Not the Inspector's own width, as on Windows the window's frame takes some of the 800px.
  await expect.poll(async () => (await page.locator('.canvas').boundingBox()).width).toBe(400);
  expect(await inspectorWidth()).toBeLessThan(530);
  await changeWindow({ size: [1280, 800] });
  await expect.poll(inspectorWidth).toBe(530);

  await electronApp.close();
  await start();
  expect(await inspectorWidth()).toBe(530);

  await page.mouse.dblclick((await page.locator('.inspector').boundingBox()).x, 300);
  expect(await inspectorWidth()).toBe(330);
  await electronApp.close();
  await start();
  expect(await inspectorWidth()).toBe(330);
});

test("searching the Module library finds Modules by their name or their Adjustments' names", async () => {
  await showAllModules();
  await openPatches();
  await inspectorTab('Modules').click();
  for (const [query, names] of [['clarity', ['Local contrast']], ['BASIC', ['Basic']], ['amount', ['Detail', 'Effects']], ['', moduleNames]]) {
    await searchBox().fill(query);
    await expect(libraryRows()).toHaveText(names.map((name) => `${name}Remove`));
    await expect(page.getByText('No Modules match')).toBeHidden();
  }
  await searchBox().pressSequentially('jk'); // not the Clipping overlay's keys here
  await expect(libraryRows()).toHaveCount(0);
  await expect(page.getByText('No Modules match')).toBeVisible();
  for (const end of ['Shadow', 'Highlight']) await expect(triangle(end)).toHaveAttribute('aria-pressed', 'false');
});

// Eight colours in the middles of a 4 × 2 grid of a 400 × 300 photo, near the Color ranges' centres, in their order, in the
// top two thirds, and under them a grey and an almost grey blue.
const RANGE_COLOURS = ['#b04a48', '#c07838', '#b0a040', '#5a9a50', '#3a9c9c', '#4a7ec0', '#8a64c0', '#b85a98'];
const RANGE_NAMES = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
const openRanges = (name = 'ranges.png') =>
  openDrawn(name, [...RANGE_COLOURS.map((colour, i) => [(i % 4) * 100, i < 4 ? 0 : 100, 100, 100, colour]), [0, 200, 300, 100, '#808080'], [300, 200, 100, 100, '#80848a']]);
const rangePoints = [...RANGE_NAMES.map((_, i) => [(i % 4) * 100 - 150, i < 4 ? -100 : 0]), [0, 100], [150, 100]];
// The RGB of each colour on the Canvas, and last the two greys', from one screenshot.
async function rangePixels() {
  await shootCanvas();
  return page.evaluate((points) => points.map(([dx, dy]) => {
    const { width, height } = canvasShot.canvas;
    const at = [width / 2 + dx * devicePixelRatio, height / 2 + dy * devicePixelRatio].map(Math.round);
    return [...canvasShot.getImageData(...at, 1, 1).data.slice(0, 3)];
  }), rangePoints);
}
const rangePixel = async (i) => (await rangePixels())[i];
const saturationOf = (pixel) => (Math.max(...pixel) - Math.min(...pixel)) / Math.max(...pixel);

test('each Color Mixer slider changes its own colour, and neither a far one nor a grey', async () => {
  await openRanges();
  const before = await rangePixels();
  const settled = async (i, check) => {
    let now;
    await expect(async () => check((now = await rangePixels())[i])).toPass();
    expect(now[(i + 4) % 8]).toEqual(before[(i + 4) % 8]);
    expect(now[8]).toEqual(before[8]);
    return now;
  };
  for (const [i, name] of RANGE_NAMES.entries()) {
    await enter(`${name} Hue`, '80');
    await settled(i, (pixel) => expect(pixel).not.toEqual(before[i]));
    await enter(`${name} Hue`, '0');
    await enter(`${name} Saturation`, '-80');
    await settled(i, (pixel) => {
      expect(saturationOf(pixel)).toBeLessThan(saturationOf(before[i]) * 0.65);
      // Less colour keeps its lightness.
      expect(Math.abs(linearLuminance(pixel) - linearLuminance(before[i]))).toBeLessThan(0.05);
    });
    await enter(`${name} Saturation`, '0');
    await enter(`${name} Luminance`, '-80');
    const darker = await settled(i, (pixel) => expect(linearLuminance(pixel)).toBeLessThan(linearLuminance(before[i]) * 0.65));
    expectClose(darker[9], before[9], 5); // or the noise in greys would turn blotchy
    await enter(`${name} Luminance`, '0');
    await expect.poll(rangePixels).toEqual(before);
  }
});

test('Hue at 100 turns red to orange, and Saturation at -100 on neighbours takes all colour out', async () => {
  await openRanges();
  await enter('Red Hue', '100');
  await expect.poll(async () => Math.round(orangeHue(await rangePixel(0)))).toBeGreaterThan(20);
  expect(Math.round(orangeHue(await rangePixel(0)))).toBeLessThan(40);
  await enter('Red Hue', '0');
  for (const name of RANGE_NAMES) await enter(`${name} Saturation`, '-100');
  await expect.poll(async () => Math.max(...(await rangePixels()).map(saturationOf))).toBeLessThan(0.02);
});

test('with Saturation at -100, Luminance still sets how bright each colour becomes', async () => {
  await openRanges();
  await enter('Saturation', '-100');
  await expect.poll(async () => saturationOf(await rangePixel(5))).toBe(0);
  const [blue, yellow] = [await rangePixel(5), await rangePixel(2)];
  await enter('Blue Luminance', '-100');
  await expect.poll(async () => (await rangePixel(5))[0]).toBeLessThan(blue[0] - 30);
  expect(saturationOf(await rangePixel(5))).toBe(0);
  expect(await rangePixel(2)).toEqual(yellow);
});

for (const name of ['ranges.png', 'ranges.jpg', 'ranges.dng']) {
  test(`${name} exported with the Color Mixer changed matches the Canvas`, async () => {
    if (name.endsWith('.dng')) await openFile(await writeRawPatches(name));
    else await openRanges(name);
    for (const [label, value] of [['Red Hue', '60'], ['Blue Luminance', '-50'], ['Blue Saturation', '40'], ['Orange Saturation', '-70']]) await enter(label, value);
    await waitForRedraw();
    const points = name.endsWith('.dng') ? rawPatchPoints : rangePoints;
    const shown = [];
    for (const [dx, dy] of points) shown.push(await canvasPixel(dx, dy));
    await exportTo(inFolder('exported.png'));
    const exported = await readImage(inFolder('exported.png'));
    for (const [i, [dx, dy]] of points.entries()) expectClose(await exported.pixel(200 + dx, 150 + dy), shown[i], 2);
  });
}

test('the Color Mixer tabs show one property each, move with the arrow keys, and their sliders work like the others', async () => {
  await showModule('Color Mixer');
  await openRanges();
  await expect(mixerTabButton('Hue')).toHaveAttribute('aria-selected', 'true');
  await expect(slider('Blue Hue')).toBeVisible();
  await expect(slider('Blue Luminance')).toBeHidden();
  await mixerTabButton('Hue').press('End');
  await expect(mixerTabButton('Luminance')).toBeFocused();
  await expect(slider('Blue Hue')).toBeHidden();
  await expect(page.getByRole('tabpanel', { name: 'Luminance' }).getByRole('slider')).toHaveCount(8);

  await slider('Blue Luminance').press('Shift+ArrowDown');
  await slider('Blue Luminance').press('ArrowDown');
  await expect(box('Blue Luminance')).toHaveValue('-11');
  await undoButton().click();
  await expect(box('Blue Luminance')).toHaveValue('-10');
  await slider('Blue Luminance').dblclick();
  await expect(box('Blue Luminance')).toHaveValue('0');
  await enter('Blue Luminance', '-500');
  await expect(box('Blue Luminance')).toHaveValue('-100');

  const changed = await rangePixels();
  await removeButton('Color Mixer').click();
  await expect.poll(rangePixels).not.toEqual(changed);
  await undoButton().click();
  await expect(box('Blue Luminance')).toHaveValue('-100');
  await expect.poll(rangePixels).toEqual(changed);
});

test('the Color Mixer is saved in the Sidecar as version 3, and back when the photo is reopened', async () => {
  const photo = await copyFixture('patches.png');
  await openFile(photo);
  await enter('Exposure', '1');
  await expect.poll(async () => (await sidecarOf('patches.png').catch(() => null))?.version).toBe(1);
  await enter('Red Saturation', '-60');
  await expect.poll(async () => (await sidecarOf('patches.png')).version).toBe(3);
  await openFile(await copyFixture('opaque.jpg'));
  await expandModuleOf('Red Saturation');
  await expect(box('Red Saturation')).toHaveValue('0');
  await openFile(photo);
  await expect(box('Red Saturation')).toHaveValue('-60');
});

test('a layout from Magenta 0.1.0 stays as it was, and an added Module starts collapsed', async () => {
  await page.evaluate(() => localStorage.setItem('moduleLayout', '{"main":["basic","detail"],"collapsed":["detail"]}'));
  await electronApp.close();
  await start();
  await expect(headings()).toHaveText(['Basic', 'Detail']);
  await expect(moduleHeader('Basic')).toHaveAttribute('aria-expanded', 'true');
  await expect(moduleHeader('Detail')).toHaveAttribute('aria-expanded', 'false');
  await inspectorTab('Modules').click();
  await addButton('Color Mixer').click();
  await inspectorTab('Main').click();
  await expect(headings()).toHaveText(['Basic', 'Color Mixer', 'Detail']);
  await expect(moduleHeader('Color Mixer')).toHaveAttribute('aria-expanded', 'false');
});

const dropLine = () => page.locator('.drop-line');
// Presses on the Module `name`'s header and moves the mouse to `place`, 0 to 1 from the top to the bottom of `target`'s header.
async function dragModule(name, target, place) {
  await moduleHeader(name).hover();
  await page.mouse.down();
  const { x, y, width, height } = await moduleHeader(target).boundingBox();
  await page.mouse.move(x + width / 2, y + height * place, { steps: 5 });
  await page.mouse.move(x + width / 2 + 1, y + height * place); // Playwright sends `dragover` only from a second move over it
}

test('dragging a Module by its header reorders Main, but not the Module library, and a restart keeps the order', async () => {
  await openPatches();
  await enter('Exposure', '1');
  const brighter = await greyPatch();
  await showAllModules();
  for (const name of moduleNames) await moduleHeader(name).click(); // collapsed, so all are in view

  await dragModule('Effects', 'Basic', 0.2);
  await expect(dropLine()).toBeVisible();
  await expect(headings()).toHaveText(moduleNames); // not until it's dropped
  await page.mouse.up();
  await expect(headings()).toHaveText(['Effects', 'Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Detail']);
  await expect(dropLine()).toHaveCount(0);
  await expect(moduleHeader('Effects')).toHaveAttribute('aria-expanded', 'false'); // the drag was no click

  await dragModule('Basic', 'Color Mixer', 0.8);
  await page.mouse.up();
  const order = ['Effects', 'Tone Curve', 'Color Mixer', 'Basic', 'Local contrast', 'Detail'];
  await expect(headings()).toHaveText(order);

  // Dropped where it is, or away from Main, it stays.
  await dragModule('Color Mixer', 'Basic', 0.2);
  await expect(dropLine()).toHaveCount(0);
  await page.mouse.up();
  await dragModule('Detail', 'Effects', 0.2);
  await expect(dropLine()).toBeVisible();
  await page.mouse.move(200, 300, { steps: 5 });
  await expect(dropLine()).toHaveCount(0);
  await page.mouse.up();
  await expect(headings()).toHaveText(order);

  // Not a Step, and the photo looks the same.
  expect(await greyPatch()).toEqual(brighter);
  await undoButton().click();
  await expect(undoButton()).toBeDisabled();
  await expect(headings()).toHaveText(order);

  // A removed Module comes back where it was.
  await removeButton('Color Mixer').click();
  await showModule('Color Mixer');
  await expect(headings()).toHaveText(order);
  await inspectorTab('Modules').click();
  await expect(libraryRows()).toHaveText(moduleNames.map((name) => `${name}Remove`));

  await electronApp.close();
  await start();
  await expect(headings()).toHaveText(order);
});

test('Alt and the up and down arrow keys move the focused Module past the ones that show', async () => {
  await showModule('Detail');
  await expect(headings()).toHaveText(['Basic', 'Tone Curve', 'Detail']);
  await moduleHeader('Detail').press('Alt+ArrowUp');
  await expect(headings()).toHaveText(['Basic', 'Detail', 'Tone Curve']);
  await expect(moduleHeader('Detail')).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp'); // already at the top
  await expect(headings()).toHaveText(['Detail', 'Basic', 'Tone Curve']);
  await page.keyboard.press('Alt+ArrowDown');
  await expect(headings()).toHaveText(['Basic', 'Detail', 'Tone Curve']);
  await expect(moduleHeader('Detail')).toBeFocused();
  await page.keyboard.press('ArrowDown'); // without Alt it only scrolls
  await expect(headings()).toHaveText(['Basic', 'Detail', 'Tone Curve']);
});

test('Exposure typed in the box brightens the Document and moves the slider', async () => {
  await showModule('Basic');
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
  await showModule('Basic');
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
    await enter(label, '3'); // not -3, which the 0…100 Adjustments would clamp to Grain Amount's default
    await expect(slider(label)).not.toHaveValue(defaultValue(label));
  }

  await stubOpenDialog(fixture('opaque.jpg'));
  await clickFileOpen();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');

  for (const [label, text] of Object.entries(defaults)) {
    await expandModuleOf(label);
    await expect(slider(label)).toHaveValue(defaultValue(label));
    await expect(box(label)).toHaveValue(text);
  }
  const [r] = await canvasPixel(-100, 0); // opaque.jpg's orange half, not darkened
  expect(r).toBeGreaterThan(200);
});

test('the Adjustments leave the checkerboard behind transparent pixels alone', async () => {
  await stubOpenDialog(fixture('transparent.png'));
  await page.getByRole('button', { name: 'Open image' }).click();
  await expect(page).toHaveTitle('transparent.png — Magenta');
  const before = await rowRuns(-190, -10);

  // Contrast is lowered because that's what brightens darks, and transparent pixels are black to the Adjustments.
  // +Blacks and +Shadows too, as they lift black.
  for (const [label, text] of [['Temp', '100'], ['Tint', '100'], ['Exposure', '5'], ['Contrast', '-100'], ['Highlights', '-100'], ['Shadows', '100'], ['Whites', '100'], ['Blacks', '100'], ['Vibrance', '100'], ['Saturation', '100'], ['Texture', '100'], ['Sharpening Amount', '150'], ['Sharpening Radius', '3'], ['Noise Reduction Luminance', '100'], ['Noise Reduction Color', '100'], ['Vignette Amount', '100'], ['Vignette Midpoint', '0'], ['Vignette Roundness', '-100'], ['Vignette Feather', '0'], ['Grain Amount', '100'], ['Grain Size', '0'], ['Grain Roughness', '100']]) {
    await enter(label, text);
    await expect(slider(label)).not.toHaveValue(defaultValue(label));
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

test('Whites pushes a light grey towards white, or pulls it down', async () => {
  await openPatches();
  await enter('Exposure', '+1.5'); // makes the grey patch a light grey
  const [grey] = await greyPatch();

  await enter('Whites', '+100');
  await expect(box('Whites')).toHaveValue('+100');
  const [brighter] = await greyPatch();
  expect(brighter).toBeGreaterThan(grey + 10);

  await enter('Whites', '-100');
  const [duller] = await greyPatch();
  expect(duller).toBeLessThan(grey - 10);
});

test('Blacks pushes a dark grey towards black, or lifts it', async () => {
  await openPatches();
  await enter('Exposure', '-1.5'); // makes the grey patch a dark grey
  const [grey] = await greyPatch();

  await enter('Blacks', '-100');
  await expect(box('Blacks')).toHaveValue('-100');
  const [darker] = await greyPatch();
  expect(darker).toBeLessThan(grey - 10);

  await enter('Blacks', '+100');
  const [lifted] = await greyPatch();
  expect(lifted).toBeGreaterThan(grey + 10);
});

test('Blacks lifts a dark colour without turning it bright', async () => {
  await openPatches();
  await enter('Exposure', '-3'); // makes the blue patch a dark navy
  const [, , blue] = await bluePatch();

  await enter('Blacks', '+100');

  const [, , liftedBlue] = await bluePatch();
  expect(liftedBlue).toBeGreaterThan(blue);
  expect(liftedBlue).toBeLessThan(blue + 30); // not turned bright because blue has low luminance
});

test('Shadows lifts a dark area and leaves a bright one nearly unchanged', async () => {
  await openPatches();
  await enter('Exposure', '-1.5'); // makes the grey patch dark, and the white one a light grey
  const [grey] = await greyPatch();
  const [white] = await whitePatch();

  await enter('Shadows', '+100');
  await expect(box('Shadows')).toHaveValue('+100');
  const [liftedGrey] = await greyPatch();
  const [liftedWhite] = await whitePatch();
  expect(liftedGrey).toBeGreaterThan(grey + 10);
  expect(Math.abs(liftedWhite - white)).toBeLessThanOrEqual(3);

  await enter('Shadows', '-100');
  const [darkerGrey] = await greyPatch();
  expect(darkerGrey).toBeLessThan(grey - 10);
});

test('Highlights darkens a bright area and leaves a dark one nearly unchanged', async () => {
  await openPatches();
  await enter('Exposure', '-1'); // makes the grey patch dark, and the white one a light grey
  const [grey] = await greyPatch();
  const [white] = await whitePatch();

  await enter('Highlights', '-100');
  await expect(box('Highlights')).toHaveValue('-100');
  const [duller] = await whitePatch();
  expect(duller).toBeLessThan(white - 10);
  expect(Math.abs((await greyPatch())[0] - grey)).toBeLessThanOrEqual(3);

  await enter('Highlights', '+100');
  const [brighter] = await whitePatch();
  expect(brighter).toBeGreaterThan(white + 10);
});

// Writes a PNG of `rects`, each [x, y, width, height, colour], 400×300 unless `size` says, into this test's folder and
// opens it.
async function openDrawn(name, rects, size = [400, 300]) {
  const base64 = await page.evaluate(async ([rects, size, type]) => {
    const context = new OffscreenCanvas(...size).getContext('2d');
    for (const [x, y, width, height, colour] of rects) {
      context.fillStyle = colour;
      context.fillRect(x, y, width, height);
    }
    const bytes = new Uint8Array(await (await context.canvas.convertToBlob({ type, quality: 1 })).arrayBuffer());
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  }, [rects, size, name.endsWith('.jpg') ? 'image/jpeg' : 'image/png']);
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder(name), Buffer.from(base64, 'base64'));
  await openFile(inFolder(name));
}

test('Shadows brightens a dark square next to a bright one without a band along the edge', async () => {
  await openDrawn('squares.png', [[0, 0, 200, 300, '#464646'], [200, 0, 200, 300, '#c8c8c8']]);
  const [dark] = await canvasPixel(-100, 0);

  await enter('Shadows', '+100');

  const [darkFar] = await canvasPixel(-100, 0);
  expect(darkFar).toBeGreaterThan(dark + 10);
  // Right beside the edge, each side looks like the rest of its square.
  expect(Math.abs((await canvasPixel(-3, 0))[0] - darkFar)).toBeLessThanOrEqual(3);
  expect(Math.abs((await canvasPixel(3, 0))[0] - (await canvasPixel(100, 0))[0])).toBeLessThanOrEqual(3);
});

test('after Exposure clips a bright area, Highlights brings back its detail', async () => {
  // Light grey columns 10 px wide in two shades, beside a dark area.
  const columns = Array.from({ length: 20 }, (_, i) => [200 + i * 10, 0, 10, 300, i % 2 ? '#ebebeb' : '#c8c8c8']);
  await openDrawn('columns.png', [[0, 0, 200, 300, '#202020'], ...columns]);
  const shades = async () => [(await canvasPixel(105, 0))[0], (await canvasPixel(115, 0))[0]];

  await enter('Exposure', '+1.5');
  expect(await shades()).toEqual([255, 255]);

  await enter('Highlights', '-100');

  const [darker, lighter] = await shades();
  expect(lighter).toBeLessThan(250);
  expect(lighter - darker).toBeGreaterThan(20);
});

for (const name of ['transparent.png', 'hidden-white.png']) {
  test(`Highlights and Shadows treat the opaque pixels beside the transparent ones of ${name} like the rest`, async () => {
    await openFile(fixture(name)); // its left half is fully transparent
    const nearEdgeAndFar = async () => [await canvasPixel(3, 0), await canvasPixel(150, 0)];

    await enter('Shadows', '+100');
    const [near, far] = await nearEdgeAndFar();
    expectClose(near, far, 2);

    await enter('Shadows', '0');
    await enter('Exposure', '+3');
    await enter('Highlights', '-100');
    const [nearHighlight, farHighlight] = await nearEdgeAndFar();
    expectClose(nearHighlight, farHighlight, 2);
  });
}

// highlights-shadows.png is this test's export from before the surroundings could be built at other scales (28f6690).
// The tests above only check which way Highlights and Shadows go, so this catches Clarity, Texture or Dehaze moving them.
test('Highlights and Shadows export the same pixels as when they were tuned, to within a level', async () => {
  // Blocks smaller and larger than the blur, in many colours, beside a partly transparent strip. 520 px wide, so the
  // blur works on a reduced mip level.
  const blocks = Array.from({ length: 80 }, (_, i) => [
    (i * 97) % 500, (i * 61) % 680, 4 + ((i * 13) % 90), 4 + ((i * 29) % 120),
    `rgb(${(i * 53) % 256}, ${(i * 101) % 256}, ${(i * 151) % 256})`,
  ]);
  await openDrawn('blocks.png', [[40, 0, 480, 700, '#606060'], ...blocks], [520, 700]);
  await enter('Highlights', '-100');
  await enter('Shadows', '+100');

  await exportTo(inFolder('exported.png'));

  const expected = await readImage(fixture('highlights-shadows.png'));
  expect(await (await readImage(inFolder('exported.png'))).differenceFrom(expected)).toBeLessThanOrEqual(1);
});

test('Dehaze darkens and saturates a hazy grey-blue patch, or lightens it, and leaves a clear black and white area nearly unchanged', async () => {
  // A hazy grey-blue patch on the left; black and white stripes 20 px wide on the right.
  const stripes = Array.from({ length: 10 }, (_, i) => [200 + i * 20, 0, 20, 300, i % 2 ? '#ffffff' : '#000000']);
  await openDrawn('haze.png', [[0, 0, 200, 300, '#9aa8b8'], ...stripes]);
  const hazy = () => canvasPixel(-100, 0);
  const clear = async () => [await canvasPixel(110, 0), await canvasPixel(130, 0)]; // a black and a white stripe
  const saturation = ([r, g, b]) => (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b);
  const before = await hazy();
  const [black, white] = await clear();

  await enter('Dehaze', '+50');
  await expect(box('Dehaze')).toHaveValue('+50');
  const dehazed = await hazy();
  for (const i of [0, 1, 2]) expect(dehazed[i]).toBeLessThan(before[i] - 10);
  expect(saturation(dehazed)).toBeGreaterThan(saturation(before) + 0.05);
  const [dehazedBlack, dehazedWhite] = await clear();
  expectClose(dehazedBlack, black, 3);
  expectClose(dehazedWhite, white, 3);

  await enter('Dehaze', '-50');
  const hazier = await hazy();
  for (const i of [0, 1, 2]) expect(hazier[i]).toBeGreaterThan(before[i] + 10);
});

test('Dehaze under a strongly coloured haze, like a sunset, keeps a grey patch grey', async () => {
  // The orange top half is the haziest area: its darkest channel is brighter than the grey's.
  await openDrawn('sunset.png', [[0, 0, 400, 150, '#ffc890'], [0, 150, 400, 150, '#707070']]);
  const grey = () => canvasPixel(0, 75);
  const [before] = await grey();

  await enter('Dehaze', '+100');

  const [r, g, b] = await grey();
  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(4);
  expect(r).toBeLessThan(before - 10); // still dehazed
});

// How far apart the lightest and darkest red levels are along a row of the Canvas, between two offsets from its centre.
async function redSpread(fromDx, toDx, dy) {
  const reds = (await rowRuns(fromDx, toDx, dy)).runs.map(({ rgba: [r] }) => r);
  return Math.max(...reds) - Math.min(...reds);
}

// The hue of an sRGB colour whose red is highest and blue lowest, like orange, in degrees.
const orangeHue = ([r, g, b]) => (60 * (g - b)) / (r - b);

test('Texture raises the contrast of fine stripes but barely moves a broad gradient, and keeps their hue', async () => {
  // Faint 2 px stripes, grey above and orange below, beside a broad grey gradient.
  const stripes = (y, a, b) => Array.from({ length: 100 }, (_, i) => [i * 2, y, 2, 150, i % 2 ? b : a]);
  const gradient = Array.from({ length: 200 }, (_, i) => {
    const level = Math.round(70 + i * 0.4);
    return [200 + i, 0, 1, 300, `rgb(${level}, ${level}, ${level})`];
  });
  await openDrawn('texture.png', [...stripes(0, '#787878', '#888888'), ...stripes(150, '#b4643c', '#c8703f'), ...gradient]);
  const greyStripes = () => redSpread(-150, -50, -75);
  const orangeStripes = () => redSpread(-150, -50, 75);
  const [before, orangeBefore] = [await greyStripes(), await orangeStripes()];
  const [slope] = await canvasPixel(100, 0);
  const orange = await canvasPixel(-99, 75);

  await enter('Texture', '+100');
  await expect(box('Texture')).toHaveValue('+100');
  expect(await greyStripes()).toBeGreaterThan(before + 4);
  expect(await orangeStripes()).toBeGreaterThan(orangeBefore + 4);
  expect(Math.abs((await canvasPixel(100, 0))[0] - slope)).toBeLessThanOrEqual(2);
  expect(Math.abs(orangeHue(await canvasPixel(-99, 75)) - orangeHue(orange))).toBeLessThanOrEqual(3);

  await enter('Texture', '-100');
  expect(await greyStripes()).toBeLessThan(before - 4);
  expect(Math.abs((await canvasPixel(100, 0))[0] - slope)).toBeLessThanOrEqual(2);
  expect(Math.abs(orangeHue(await canvasPixel(-99, 75)) - orangeHue(orange))).toBeLessThanOrEqual(3);
});

// Columns 8 px wide, narrower than Clarity's surroundings, in mid grey and a lighter grey, or in two shades of one colour.
const columnsOf = (dark, light) => Array.from({ length: 50 }, (_, i) => [i * 8, 0, 8, 300, i % 2 ? light : dark]);
// The centres of the two columns either side of the photo's centre.
const twoColumns = async () => [await canvasPixel(-4, 0), await canvasPixel(4, 0)];

test('+Clarity raises the difference between a mid-grey column and its neighbour, and -Clarity lowers it', async () => {
  await openDrawn('columns.png', columnsOf('#777777', '#8c8c8c'));
  const [[grey], [lighter]] = await twoColumns();

  await enter('Clarity', '+100');
  await expect(box('Clarity')).toHaveValue('+100');
  const [[clearGrey], [clearLighter]] = await twoColumns();
  expect(clearLighter - clearGrey).toBeGreaterThan(lighter - grey + 6);

  await enter('Clarity', '-100');
  const [[softGrey], [softLighter]] = await twoColumns();
  expect(softLighter - softGrey).toBeLessThan(lighter - grey - 6);
});

// Lightroom-like strength leaves a thin band right beside a strong edge (up to about 20 levels at ±100), a trade-off
// the user accepted. This keeps it thin: two blur radii (5 px here) away, each side looks like the rest of its square.
test('Clarity leaves only a thin band along a strong edge', async () => {
  await openDrawn('squares.png', [[0, 0, 200, 300, '#464646'], [200, 0, 200, 300, '#c8c8c8']]);
  for (const text of ['+100', '-100']) {
    await enter('Clarity', text);
    expect(Math.abs((await canvasPixel(-10, 0))[0] - (await canvasPixel(-100, 0))[0])).toBeLessThanOrEqual(3);
    expect(Math.abs((await canvasPixel(10, 0))[0] - (await canvasPixel(100, 0))[0])).toBeLessThanOrEqual(3);
  }
});

test('Clarity changes the brightness of colours but keeps their hue', async () => {
  await openDrawn('columns.png', columnsOf('#9a5a3c', '#b06a48'));
  // The hue of an [r, g, b] in degrees, as a colour picker shows it.
  const hue = ([r, g, b]) => {
    const peak = Math.max(r, g, b);
    const chroma = peak - Math.min(r, g, b);
    const sector = peak === r ? (g - b) / chroma : peak === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    return (60 * sector + 360) % 360;
  };
  const before = await twoColumns();

  for (const text of ['+100', '-100']) {
    await enter('Clarity', text);
    const after = await twoColumns();
    for (const i of [0, 1]) {
      expect(Math.abs(after[i][0] - before[i][0])).toBeGreaterThan(3);
      expect(Math.abs(hue(after[i]) - hue(before[i]))).toBeLessThanOrEqual(2);
    }
  }
});

// The grey patch fills patches.png's top-left quarter, so it reaches from near the photo's centre to its corner.
const nearCentre = () => canvasPixel(-10, -8);
const nearCorner = () => canvasPixel(-196, -146);

test('Vignette Amount darkens or lightens the corners but not the centre', async () => {
  await openPatches();
  const [centre] = await nearCentre();
  const [corner] = await nearCorner();
  expect(Math.abs(corner - centre)).toBeLessThanOrEqual(2);

  await enter('Vignette Amount', '-100');
  await expect(box('Vignette Amount')).toHaveValue('-100');
  expect((await nearCentre())[0]).toBeGreaterThanOrEqual(centre - 2);
  expect((await nearCorner())[0]).toBeLessThan(corner - 60);

  await enter('Vignette Amount', '+100');
  expect((await nearCentre())[0]).toBeLessThanOrEqual(centre + 2);
  expect((await nearCorner())[0]).toBeGreaterThan(corner + 60);
});

test('Vignette Midpoint, Roundness and Feather change nothing while Amount is 0, and shape the vignette when it is not', async () => {
  await openPatches();
  const before = await greyPatch();
  for (const [label, text] of [['Vignette Midpoint', '0'], ['Vignette Roundness', '100'], ['Vignette Feather', '0']]) {
    await enter(label, text);
    await expect(slider(label)).toBeEnabled();
    expect(await greyPatch()).toEqual(before);
  }

  // The grey patch's centre is halfway to the side in each direction, inside the vignette's half-strength edge at the
  // default Midpoint, and outside it at the lowest.
  for (const label of ['Vignette Roundness', 'Vignette Feather']) await enter(label, '0');
  await enter('Vignette Amount', '-100');
  await enter('Vignette Midpoint', '100');
  expectClose(await greyPatch(), before, 2);
  await enter('Vignette Midpoint', '0');
  expect((await greyPatch())[0]).toBeLessThan(10);
});

test('the Vignette follows the photo, not the window', async () => {
  await openPatches();
  await enter('Vignette Amount', '-100');
  const [corner] = await nearCorner();
  const [centre] = await nearCentre();

  // patches.png still shows at 100% in the smallest window, so the same offsets are the same photo pixels.
  await changeWindow({ size: [800, 500] });
  await waitForRedraw();
  expect((await nearCorner())[0]).toBe(corner);
  expect((await nearCentre())[0]).toBe(centre);
});

// A stretch of the grey patch's middle row, across 80 CSS px.
const greyRow = () => rowRuns(-140, -60, -75);

test('Grain makes neighbouring pixels of a flat grey differ, the same each time it is drawn', async () => {
  await openPatches();
  const flat = await greyRow();
  expect(flat.runs).toHaveLength(1);

  for (const [label, text] of [['Grain Size', '100'], ['Grain Roughness', '0']]) {
    await enter(label, text);
    await expect(slider(label)).toBeEnabled();
    expect(await greyRow()).toEqual(flat); // nothing while Amount is 0
  }

  await enter('Grain Amount', '50');
  await expect(box('Grain Amount')).toHaveValue('50');
  const grainy = await greyRow();
  expect(grainy.runs.length).toBeGreaterThan(10);
  const reds = grainy.runs.map((run) => run.rgba[0]);
  expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(10);
  expect(await greyRow()).toEqual(grainy); // drawn again

  await enter('Exposure', '1');
  expect(await greyRow()).not.toEqual(grainy);
  await enter('Exposure', '0');
  expect(await greyRow()).toEqual(grainy); // a slider moved and back

  for (const [label, text] of [['Grain Size', '0'], ['Grain Roughness', '100']]) {
    await enter(label, text);
    expect(await greyRow()).not.toEqual(grainy);
  }
});

// A `width` × `height` patch of 1 px rects at (x, y) for openDrawn(), each the [r, g, b] `colour(random)` gives, with
// `random` the same numbers from 0 to 1 every run (Park and Miller's).
function noisyPatch([x, y, width, height], colour) {
  let state = 1;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: width * height }, (_, i) => [x + (i % width), y + Math.floor(i / width), 1, 1, `rgb(${colour(random)})`]);
}

// The standard deviation of the red levels along a stretch of a row, as rowRuns() takes it.
async function redDeviation(fromDx, toDx, dy) {
  const { runs } = await rowRuns(fromDx, toDx, dy);
  const reds = runs.flatMap(({ rgba, length }) => Array(length).fill(rgba[0]));
  const mean = reds.reduce((sum, red) => sum + red, 0) / reds.length;
  return Math.sqrt(reds.reduce((sum, red) => sum + (red - mean) ** 2, 0) / reds.length);
}

// The [r, g, b], in linear light, of an sRGB pixel.
function linearChannels(pixel) {
  return pixel.slice(0, 3).map((level) => {
    const value = level / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}

// The Rec.709 luminance, in linear light, of an sRGB pixel.
function linearLuminance(pixel) {
  const [r, g, b] = linearChannels(pixel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('Noise Reduction Luminance makes noisy flat grey flatter and keeps a sharp edge sharp', async () => {
  // Grey noise from 104 to 152 left of the centre, and a dark and a light grey meeting 100 px right of it.
  const noise = noisyPatch([40, 130, 120, 40], (random) => Array(3).fill(Math.round(104 + 48 * random())));
  await openDrawn('noisy.png', [[0, 0, 400, 300, '#808080'], ...noise, [200, 0, 100, 300, '#404040'], [300, 0, 100, 300, '#c0c0c0']]);
  const noisy = await redDeviation(-150, -50, 0);
  const edge = async () => [await canvasPixel(99, 0), await canvasPixel(101, 0)];
  const [dark, light] = await edge();

  await enter('Noise Reduction Luminance', '100');

  await expect(box('Noise Reduction Luminance')).toHaveValue('100');
  expect(await redDeviation(-150, -50, 0)).toBeLessThan(noisy / 2);
  const [darkAfter, lightAfter] = await edge();
  expectClose(darkAfter, dark, 2);
  expectClose(lightAfter, light, 2);
});

test('Noise Reduction Color removes coloured speckles without changing brightness', async () => {
  // 4 px speckles of red, green and blue every 16 px over mid grey. A red one is under the point read.
  const colours = ['#d05050', '#50b050', '#6060e0'];
  const speckles = Array.from({ length: 25 * 19 }, (_, i) => [2 + 16 * (i % 25), 4 + 16 * Math.floor(i / 25), 4, 4, colours[i % 3]]);
  await openDrawn('speckles.png', [[0, 0, 400, 300, '#808080'], ...speckles]);
  const colourfulness = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);
  const speckle = await canvasPixel(-100, 0);

  await enter('Noise Reduction Color', '100');

  const after = await canvasPixel(-100, 0);
  expect(colourfulness(after)).toBeLessThan(colourfulness(speckle) / 3);
  expect(Math.abs(linearLuminance(after) / linearLuminance(speckle) - 1)).toBeLessThan(0.03);
});

test('Noise Reduction Color keeps a bright colour from bleeding across an edge into a darker one', async () => {
  // A strong red meeting a light tan at the centre; the points read are 3 px either side of the edge.
  await openDrawn('edge.png', [[0, 0, 200, 300, '#c23b2e'], [200, 0, 200, 300, '#d9b38c']]);
  const sides = async () => [await canvasPixel(-3, 0), await canvasPixel(3, 0)];
  const [red, tan] = await sides();

  await enter('Noise Reduction Color', '100');

  const [redAfter, tanAfter] = await sides();
  expectClose(redAfter, red, 6);
  expectClose(tanAfter, tan, 6);
});

// A dark and a light grey meeting at the centre.
const openEdge = () => openDrawn('edge.png', [[0, 0, 200, 300, '#404040'], [200, 0, 200, 300, '#c0c0c0']]);

test('Sharpening Amount raises the contrast across an edge, and a larger Radius widens it', async () => {
  await openEdge();
  // The red levels 1 and 4 px either side of the edge, and far from it.
  const levels = () => Promise.all([-4, -1, 1, 4, -100].map(async (dx) => (await canvasPixel(dx, 0))[0]));
  const [dark4, dark1, light1, light4, far] = await levels();

  await enter('Sharpening Amount', '100');

  const sharpened = await levels();
  expect(sharpened[1]).toBeLessThan(dark1 - 10);
  expect(sharpened[2]).toBeGreaterThan(light1 + 10);
  expectClose([sharpened[0], sharpened[3], sharpened[4]], [dark4, light4, far], 2); // out of a 1 px Radius's reach

  await enter('Sharpening Radius', '3');

  const wider = await levels();
  expect(wider[0]).toBeLessThan(dark4 - 5);
  expect(wider[3]).toBeGreaterThan(light4 + 5);
  expectClose([wider[4]], [far], 1);
});

test('Sharpening Radius changes nothing while Sharpening Amount is 0', async () => {
  await openEdge();
  const before = await rowRuns(-10, 10);

  await enter('Sharpening Radius', '3');

  await expect(box('Sharpening Radius')).toHaveValue('3.0');
  expect(await rowRuns(-10, 10)).toEqual(before);
});

test('Sharpening changes only brightness, so it adds no colour fringes along an edge', async () => {
  await openDrawn('colour-edge.png', [[0, 0, 200, 300, '#b03030'], [200, 0, 200, 300, '#30a0d0']]);
  const sides = () => Promise.all([-1, 1].map((dx) => canvasPixel(dx, 0)));
  // Each channel's share of the pixel's linear light, which brightening or darkening the pixel leaves alone.
  const shares = (pixel) => linearChannels(pixel).map((channel, _, all) => channel / (all[0] + all[1] + all[2]));
  const before = await sides();

  await enter('Sharpening Amount', '150');

  for (const [i, pixel] of (await sides()).entries()) {
    expect(Math.abs(linearLuminance(pixel) / linearLuminance(before[i]) - 1)).toBeGreaterThan(0.1); // sharpened
    expectClose(shares(pixel), shares(before[i]), 0.03);
  }
});

test('Sharpening works on the pixels Noise reduction already cleaned', async () => {
  const noise = noisyPatch([40, 130, 120, 40], (random) => Array(3).fill(Math.round(104 + 48 * random())));
  await openDrawn('noisy.png', [[0, 0, 400, 300, '#808080'], ...noise]);
  const noisy = await redDeviation(-150, -50, 0);

  await enter('Noise Reduction Luminance', '100');
  await enter('Sharpening Amount', '150');

  // Sharpening the original pixels would make the noise stronger than it was.
  await expect(box('Sharpening Amount')).toHaveValue('150');
  expect(await redDeviation(-150, -50, 0)).toBeLessThan(noisy * 0.75);
});

test('Saturation makes colours more vivid, or turns the Document black and white', async () => {
  await showModule('Basic');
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

test('Vibrance strengthens muted colours more than strong ones, and leaves greys grey', async () => {
  await openPatches();
  const spread = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);

  for (const text of ['+100', '-100']) {
    await enter('Vibrance', text);
    expect(spread(await greyPatch())).toBeLessThanOrEqual(2);
  }

  // Temp turns the grey patch a muted orange, while the red patch stays a strong colour.
  await enter('Vibrance', '0');
  await enter('Temp', '+50');
  const muted = spread(await greyPatch());
  const strong = spread(await redPatch());

  await enter('Vibrance', '+100');
  // Relative to how colourful each already was: the muted one about +80%, the strong one a few percent.
  const mutedGain = spread(await greyPatch()) / muted - 1;
  const strongGain = spread(await redPatch()) / strong - 1;
  expect(mutedGain).toBeGreaterThan(0.4);
  expect(mutedGain).toBeGreaterThan(5 * strongGain);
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

const histogram = () => page.getByRole('img', { name: 'Histogram' });

// The Histogram's bars: for each column of its device pixels, how tall they are, from 0 to 1 (the full height).
function histogramColumns() {
  return page.evaluate(() => {
    const surface = document.getElementById('histogram');
    const { data, width, height } = surface.getContext('2d').getImageData(0, 0, surface.width, surface.height);
    return Array.from({ length: width }, (_, x) => {
      let y = 0;
      while (y < height && data[(y * width + x) * 4 + 3] === 0) y++;
      return (height - y) / height;
    });
  });
}

// Waits for the Histogram to show bars, and returns them.
async function countedColumns() {
  await expect.poll(async () => (await histogramColumns()).some((height) => height > 0)).toBe(true);
  return histogramColumns();
}

// The bars at the black and white ends, and whether any show in between.
function ends(columns) {
  const between = columns.slice(Math.ceil(columns.length / 128), -Math.ceil(columns.length / 128));
  return { black: columns[0], white: columns.at(-1), between: between.some((height) => height > 0) };
}

// Where the tallest bar is, from 0 (black) to 1 (white).
function peak(columns) {
  return columns.indexOf(Math.max(...columns)) / columns.length;
}

test('the Histogram is an empty frame until a photo opens, and the Inspector does not move when one does', async () => {
  await expect(histogram()).toBeVisible();
  expect((await histogramColumns()).every((height) => height === 0)).toBe(true);
  const modules = page.locator('#main-panel');
  const before = await modules.boundingBox();

  await openPatches();
  await countedColumns();

  expect(await modules.boundingBox()).toEqual(before);
});

test('a half-black, half-white photo shows bars only at the two ends', async () => {
  await openDrawn('black-and-white.png', [[0, 0, 200, 300, '#000000'], [200, 0, 200, 300, '#ffffff']]);

  expect(ends(await countedColumns())).toEqual({ black: 1, white: 1, between: false });
});

test('fully transparent pixels are not counted in the Histogram', async () => {
  // The rest is transparent black, which would show at the black end.
  await openDrawn('white-half.png', [[200, 0, 200, 300, '#ffffff']]);

  expect(ends(await countedColumns())).toEqual({ black: 0, white: 1, between: false });
});

test('+Exposure moves the Histogram bars to the right', async () => {
  await openDrawn('grey.png', [[0, 0, 400, 300, '#404040']]);
  const before = peak(await countedColumns());
  expect(before).toBeCloseTo(0x40 / 255, 1);

  await enter('Exposure', '+1.00');

  await expect.poll(async () => peak(await histogramColumns())).toBeGreaterThan(before + 0.1);
});

test('after a fast series of slider changes the Histogram matches a fresh open with the same settings', async () => {
  await openPatches();
  const atDefaults = await countedColumns();
  await enter('Exposure', '+0.20');
  await expect.poll(histogramColumns).not.toEqual(atDefaults);
  const expected = await histogramColumns();

  // Back to the defaults. Under another name, so the new title shows when the open has finished.
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.copyFile(fixture('patches.png'), inFolder('patches-again.png'));
  await openFile(inFolder('patches-again.png'));
  await exposureBox().focus();
  for (let i = 0; i < 20; i++) await exposureBox().press('ArrowUp', { delay: 0 });
  await expect(exposureBox()).toHaveValue('+0.20');

  await expect.poll(histogramColumns).toEqual(expected);
});

// The empty columns between the Histogram's first and last bars, away from the two ends.
function gaps(columns) {
  const inside = columns.slice(Math.ceil(columns.length / 128), -Math.ceil(columns.length / 128));
  const first = inside.findIndex((height) => height > 0);
  const last = inside.findLastIndex((height) => height > 0);
  return inside.slice(first, last + 1).filter((height) => height === 0).length;
}

test('a strong Exposure on an 8-bit photo leaves no gaps between the Histogram bars', async () => {
  // A smooth ramp of every grey level from 40 to 119, 5 px each.
  const ramp = Array.from({ length: 80 }, (_, i) => [i * 5, 0, 5, 300, `rgb(${40 + i}, ${40 + i}, ${40 + i})`]);
  await openDrawn('ramp.png', ramp);
  expect(gaps(await countedColumns())).toBe(0);
  const before = await histogramColumns();

  await enter('Exposure', '+2.17');
  await expect.poll(histogramColumns).not.toEqual(before);

  expect(gaps(await histogramColumns())).toBe(0);
});

test("opening another photo never shows the previous photo's Histogram", async () => {
  // Every count's result arrives a second late, so the first photo's lands after the second has opened.
  await page.evaluate(() => {
    const mapAsync = GPUBuffer.prototype.mapAsync;
    GPUBuffer.prototype.mapAsync = function (...args) {
      return mapAsync.apply(this, args).then(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    };
  });
  await openDrawn('black-and-white.png', [[0, 0, 200, 300, '#000000'], [200, 0, 200, 300, '#ffffff']]);
  await openDrawn('mid-grey.png', [[0, 0, 400, 300, '#808080']]);

  // Empty until the grey photo's own count lands, and never the first photo's bars at the ends.
  for (let i = 0; i < 30; i++) {
    const { black, white } = ends(await histogramColumns());
    expect([black, white]).toEqual([0, 0]);
    await page.waitForTimeout(50);
  }
  expect(peak(await countedColumns())).toBeCloseTo(0.5, 1);
});

const triangle = (end) => page.getByRole('button', { name: `${end} clipping` });
// The colour a Clipping triangle shows.
function triangleColour(end) {
  return triangle(end).evaluate((button) => getComputedStyle(button).color);
}
// Both triangles' colours, once the Histogram has counted.
async function triangleColours() {
  await countedColumns();
  return { shadow: await triangleColour('Shadow'), highlight: await triangleColour('Highlight') };
}
const WHITE = 'rgb(255, 255, 255)';
const RED = 'rgb(255, 0, 0)';

test('the Clipping triangles are disabled and dim until a photo opens', async () => {
  await expect(triangle('Shadow')).toBeDisabled();
  await expect(triangle('Highlight')).toBeDisabled();
  await expect(triangle('Highlight')).toHaveAccessibleDescription('No clipping');
  const dim = await triangleColour('Shadow');
  expect(await triangleColour('Highlight')).toBe(dim);

  await openDrawn('grey.png', [[0, 0, 400, 300, '#808080']]);

  await expect(triangle('Shadow')).toBeEnabled();
  await expect(triangle('Highlight')).toBeEnabled();
  // No pure black or white, so both stay dim.
  expect(await triangleColours()).toEqual({ shadow: dim, highlight: dim });
});

test('a half-black, half-white photo lights both Clipping triangles white', async () => {
  await openDrawn('black-and-white.png', [[0, 0, 200, 300, '#000000'], [200, 0, 200, 300, '#ffffff']]);

  expect(await triangleColours()).toEqual({ shadow: WHITE, highlight: WHITE });
  await expect(triangle('Shadow')).toHaveAccessibleDescription('Clipping in red, green and blue');
});

test('a photo clipping only in red lights the highlight triangle red', async () => {
  await openDrawn('red.png', [[0, 0, 400, 300, '#ff4040']]);

  const colours = await triangleColours();
  expect(colours.highlight).toBe(RED);
  expect(colours.shadow).not.toBe(RED);
  await expect(triangle('Highlight')).toHaveAccessibleDescription('Clipping in red');
  await expect(triangle('Shadow')).toHaveAccessibleDescription('No clipping');
});

test('+Exposure until a bright area clips lights the highlight triangle, and resetting dims it again', async () => {
  await openDrawn('light-grey.png', [[0, 0, 400, 300, '#c0c0c0']]);
  const { highlight: dim } = await triangleColours();
  expect(dim).not.toBe(WHITE);

  await enter('Exposure', '+1.00');
  await expect.poll(() => triangleColour('Highlight')).toBe(WHITE);

  await enter('Exposure', '0');
  await expect.poll(() => triangleColour('Highlight')).toBe(dim);
});

test('a Clipping triangle lights only for what the selected Histogram tab graphs', async () => {
  await openDrawn('red.png', [[0, 0, 400, 300, '#ff4040']]);
  const { shadow: dim } = await triangleColours();

  await histogramTab('Red').click();
  await expect.poll(() => triangleColour('Highlight')).toBe(RED);
  for (const tab of ['Green', 'Blue', 'Luminance']) {
    await histogramTab(tab).click();
    await expect.poll(() => triangleColour('Highlight')).toBe(dim);
  }
  await expect(triangle('Highlight')).toHaveAccessibleDescription('No clipping');

  // Luminance itself at pure black and white lights both, in white.
  await openDrawn('black-and-white.png', [[0, 0, 200, 300, '#000000'], [200, 0, 200, 300, '#ffffff']]);
  await expect(histogramTab('Luminance')).toHaveAttribute('aria-selected', 'true');
  expect(await triangleColours()).toEqual({ shadow: WHITE, highlight: WHITE });
  await expect(triangle('Shadow')).toHaveAccessibleDescription('Clipping in luminance');
});

test('Clipping on 0.01% of the photo or less leaves a triangle dim', async () => {
  // 400 × 300 is 120 000 pixels, so 0.01% is 12.
  await openDrawn('twelve-white.png', [[0, 0, 400, 300, '#808080'], [0, 0, 3, 4, '#ffffff']]);
  const { highlight } = await triangleColours();
  expect(highlight).not.toBe(WHITE);

  await openDrawn('sixteen-white.png', [[0, 0, 400, 300, '#808080'], [0, 0, 4, 4, '#ffffff']]);
  await expect.poll(() => triangleColour('Highlight')).toBe(WHITE);
});

test('fully transparent pixels never light a Clipping triangle', async () => {
  // The rest is transparent black, which would clip at the black end.
  await openDrawn('white-half.png', [[200, 0, 200, 300, '#ffffff']]);

  expect((await triangleColours()).highlight).toBe(WHITE);
  await expect(triangle('Shadow')).toHaveAccessibleDescription('No clipping');
});

// Clipping overlay

// 400×300 at 100%: black, mid grey and white quarters from the left, and a transparent quarter on the right.
async function openQuarters(name = 'quarters.png') {
  await openDrawn(name, [[0, 0, 100, 300, '#000000'], [100, 0, 100, 300, '#808080'], [200, 0, 100, 300, '#ffffff']]);
}
const QUARTERS = { black: -150, grey: -50, white: 50, transparent: 150 };
// Each quarter's Canvas pixel, taken a little off the middle row so the checkerboard has both its greys nearby.
async function quarterPixels() {
  const pixels = {};
  for (const [quarter, dx] of Object.entries(QUARTERS)) pixels[quarter] = await canvasPixel(dx, -4);
  return pixels;
}
// What the overlay marks a Canvas pixel as, going by its colour: 'red', 'blue' or null.
const mark = ([r, g, b]) => (r > 240 && g < 15 && b < 15 ? 'red' : b > 240 && r < 15 && g < 15 ? 'blue' : null);
async function quarterMarks() {
  return Object.fromEntries(Object.entries(await quarterPixels()).map(([quarter, pixel]) => [quarter, mark(pixel)]));
}
const pressed = (end) => triangle(end).getAttribute('aria-pressed');

test('the highlight overlay marks pixels clipped to white red, the shadow overlay those clipped to black blue, and leaves the rest', async () => {
  await openQuarters();
  const before = await quarterPixels();
  expect(await quarterMarks()).toEqual({ black: null, grey: null, white: null, transparent: null });

  await triangle('Highlight').click();
  await expect(triangle('Highlight')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(quarterMarks).toEqual({ black: null, grey: null, white: 'red', transparent: null });
  const highlights = await quarterPixels();
  expect([highlights.black, highlights.grey, highlights.transparent]).toEqual([before.black, before.grey, before.transparent]);

  await triangle('Shadow').click();
  await expect(triangle('Shadow')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(quarterMarks).toEqual({ black: 'blue', grey: null, white: 'red', transparent: null });

  await triangle('Highlight').click();
  await expect(triangle('Highlight')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(quarterMarks).toEqual({ black: 'blue', grey: null, white: null, transparent: null });
  expect((await quarterPixels()).white).toEqual(before.white);
});

test('the Clipping overlay marks a few clipped pixels even while the triangle stays dim', async () => {
  // 12 pixels are 0.01% of the photo, too few to light the triangle.
  await openDrawn('twelve-white.png', [[0, 0, 400, 300, '#808080'], [196, 148, 3, 4, '#ffffff']]);
  await triangleColours();
  await expect(triangle('Highlight')).toHaveAccessibleDescription('No clipping');

  await triangle('Highlight').click();
  await expect.poll(async () => mark(await canvasPixel(-2, 0))).toBe('red');
});

test('the Clipping overlay marks clipped pixels too fine to see when a large photo is shrunk to fit', async () => {
  // 1 px columns of pure black between near-black ones: shrunk, each Canvas pixel averages them to just above black.
  const columns = Array.from({ length: 1600 }, (_, i) => [2 * i, 0, 1, 2400, '#000000']);
  await openDrawn('fine-black.png', [[0, 0, 3200, 2400, '#060606'], ...columns], [3200, 2400]);
  await page.keyboard.press('j');
  await expect(triangle('Shadow')).toHaveAttribute('aria-pressed', 'true');

  await expect
    .poll(async () => {
      const { runs } = await rowRuns(-100, 100);
      return runs.filter((run) => mark(run.rgba) === 'blue').reduce((sum, run) => sum + run.length, 0);
    })
    .toBeGreaterThan(0);
});

test('changing Exposure moves the area the overlay marks, live', async () => {
  await openDrawn('greys.png', [[0, 0, 200, 300, '#808080'], [200, 0, 200, 300, '#c0c0c0']]);
  await triangle('Highlight').click();
  const marks = async () => [mark(await canvasPixel(-100, 0)), mark(await canvasPixel(100, 0))];
  await expect.poll(marks).toEqual([null, null]);

  await enter('Exposure', '+1.00'); // the light grey clips, the mid grey doesn't
  await expect.poll(marks).toEqual([null, 'red']);

  await enter('Exposure', '+3.00');
  await expect.poll(marks).toEqual(['red', 'red']);

  await enter('Exposure', '0');
  await expect.poll(marks).toEqual([null, null]);
});

test('J turns the shadow overlay on or off and K the highlight one, but typing j or k in a number box does not', async () => {
  await showModule('Basic');
  await openQuarters();
  const both = async () => [await pressed('Shadow'), await pressed('Highlight')];

  await page.keyboard.press('j');
  expect(await both()).toEqual(['true', 'false']);
  await expect.poll(quarterMarks).toEqual({ black: 'blue', grey: null, white: null, transparent: null });

  await page.keyboard.press('k');
  expect(await both()).toEqual(['true', 'true']);
  await expect.poll(quarterMarks).toEqual({ black: 'blue', grey: null, white: 'red', transparent: null });

  await page.keyboard.press('J');
  expect(await both()).toEqual(['false', 'true']);
  await page.keyboard.press('K');
  expect(await both()).toEqual(['false', 'false']);
  await expect.poll(quarterMarks).toEqual({ black: null, grey: null, white: null, transparent: null });

  // Holding a key toggles once: its repeats are ignored.
  for (const key of ['j', 'k']) {
    await page.keyboard.down(key);
    await page.keyboard.down(key); // a repeat, as the key is still down
    await page.keyboard.up(key);
  }
  expect(await both()).toEqual(['true', 'true']);
  await page.keyboard.press('j');
  await page.keyboard.press('k');

  await exposureBox().click();
  for (const key of ['j', 'Shift+J', 'k', 'Shift+K']) await exposureBox().press(key);
  await expect(exposureBox()).toHaveValue(/jJkK/);
  expect(await both()).toEqual(['false', 'false']);
});

test('the Clipping overlays are off at start and J and K do nothing until a photo opens', async () => {
  expect([await pressed('Shadow'), await pressed('Highlight')]).toEqual(['false', 'false']);
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  expect([await pressed('Shadow'), await pressed('Highlight')]).toEqual(['false', 'false']);
});

test('the Clipping overlay stays on after opening another photo', async () => {
  await openDrawn('grey.png', [[0, 0, 400, 300, '#808080']]);
  await triangle('Highlight').click();

  await openQuarters();

  await expect(triangle('Highlight')).toHaveAttribute('aria-pressed', 'true');
  await expect(triangle('Shadow')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(quarterMarks).toEqual({ black: null, grey: null, white: 'red', transparent: null });
});

test('the Clipping overlay never marks transparent areas or the checkerboard', async () => {
  // The left half is fully transparent: black to the Adjustments, so clipped like the black right half.
  await openDrawn('black-half.png', [[200, 0, 200, 300, '#000000']]);
  const before = await rowRuns(-190, -10);

  await page.keyboard.press('j');
  await expect(triangle('Shadow')).toHaveAttribute('aria-pressed', 'true');

  await expect.poll(async () => mark(await canvasPixel(100, 0))).toBe('blue');
  expect(await rowRuns(-190, -10)).toEqual(before);
});

test('a typed value outside the range is clamped to the nearest limit', async () => {
  await openPatches();

  for (const [label, text, shown, value] of [
    ['Contrast', '999', '+100', '100'],
    ['Contrast', '-999', '-100', '-100'],
    ['Exposure', '999', '+5.00', '500'],
    ['Whites', '999', '+100', '100'],
    ['Blacks', '-999', '-100', '-100'],
    ['Highlights', '-999', '-100', '-100'],
    ['Shadows', '999', '+100', '100'],
    ['Vignette Amount', '-999', '-100', '-100'],
    ['Vignette Midpoint', '999', '100', '100'],
    ['Vignette Roundness', '999', '+100', '100'],
    ['Vignette Feather', '-999', '0', '0'],
    ['Grain Amount', '999', '100', '100'],
    ['Grain Size', '-999', '0', '0'],
    ['Grain Roughness', '999', '100', '100'],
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
    // Steps up from the default; the 0…100 Adjustments show no sign.
    await expandModuleOf(label);
    const start = Number(defaultValue(label));
    const sign = Number(await slider(label).getAttribute('min')) < 0 ? '+' : '';
    const shown = (step) => sign + ((start + step) / 10 ** decimalsOf(label)).toFixed(decimalsOf(label));
    await box(label).press('Shift+ArrowUp');
    await expect(box(label)).toHaveValue(shown(10));
    await box(label).press('ArrowUp');
    await box(label).press('ArrowUp');
    await expect(box(label)).toHaveValue(shown(12));
    await expect(slider(label)).toHaveValue(String(start + 12));
    await box(label).press('ArrowDown');
    await expect(box(label)).toHaveValue(shown(11));
    await box(label).press('Shift+ArrowDown');
    await expect(slider(label)).toHaveValue(String(start + 1));
    await box(label).press('ArrowDown');
    await expect(box(label)).toHaveValue(defaults[label]);
  }

  await expandModuleOf('Exposure');
  for (let i = 0; i < 10; i++) await box('Exposure').press('Shift+ArrowUp');
  await expect(box('Exposure')).toHaveValue('+1.00');
  const [after] = await greyPatch();
  expect(after).toBeGreaterThan(before + 30);
});

test('arrow keys step from what is typed in the box, and stop at the limit', async () => {
  await showModule('Basic');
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
  await showModule('Basic');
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
  for (const name of ['Highlights', 'Shadows', 'Whites', 'Blacks', 'Texture', 'Vignette Amount', 'Vignette Midpoint', 'Vignette Roundness', 'Vignette Feather', 'Grain Amount', 'Grain Size', 'Grain Roughness']) {
    const nameLabel = page.locator('.adjustment', { has: slider(name) }).locator('label');
    await expandModuleOf(name);
    for (const doubleClick of [() => nameLabel.dblclick(), () => slider(name).dblclick({ position: { x: 20, y: 8 } })]) {
      await enter(name, '20');
      // Clicking a label focuses its slider, which scrolls the Inspector between the two clicks if it's out of view.
      await slider(name).scrollIntoViewIfNeeded();
      await doubleClick();
      await expect(box(name)).toHaveValue(defaults[name]);
      await expect(slider(name)).toHaveValue(defaultValue(name));
    }
  }
  expect(pageErrors).toEqual([]); // checked last because page errors arrive a moment late
});

// Export

// The native save dialog can't be driven either, so make it return each of `filePaths` in turn (null = cancel).
// The options it was called with are recorded for saveDialogCalls().
async function stubSaveDialog(...filePaths) {
  await electronApp.evaluate(({ dialog }, filePaths) => {
    globalThis.saveDialogCalls = [];
    dialog.showSaveDialog = async (_win, options) => {
      globalThis.saveDialogCalls.push(options);
      const filePath = filePaths.shift();
      return filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' };
    };
  }, filePaths);
}

function saveDialogCalls() {
  return electronApp.evaluate(() => globalThis.saveDialogCalls);
}

async function clickFileExport() {
  await electronApp.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu().getMenuItemById('file-export').click(null, BrowserWindow.getAllWindows()[0]);
  });
}

function fileExportEnabled() {
  return electronApp.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('file-export').enabled);
}

// A path in this test's own empty folder.
const inFolder = (name) => test.info().outputPath(name);

async function openFile(filePath) {
  await stubOpenDialog(filePath);
  await clickFileOpen();
  await expect(page).toHaveTitle(`${path.basename(filePath)} — Magenta`);
}

// Exports the open Document to `filePath` and waits until it's finished.
async function exportTo(filePath) {
  await stubSaveDialog(filePath);
  await clickFileExport();
  await expect.poll(async () => (await saveDialogCalls()).length).toBe(1);
  await expect.poll(fileExportEnabled).toBe(true);
}

// Decodes an image file in the page. Gives its size, its format going by its first bytes, its RGBA pixel at (x, y),
// and the largest difference in any channel from another image of the same size.
async function readImage(filePath) {
  const bytes = await fs.readFile(filePath);
  const image = await page.evaluateHandle(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  }, bytes.toString('base64'));
  const isPng = bytes.toString('latin1', 1, 4) === 'PNG';
  const isJpeg = bytes.readUInt16BE(0) === 0xffd8;
  return {
    image,
    format: isPng ? 'PNG' : isJpeg ? 'JPEG' : 'unknown',
    size: await image.evaluate(({ width, height }) => [width, height]),
    pixel: (x, y) =>
      image.evaluate(({ data, width }, at) => [...data.slice((at.y * width + at.x) * 4, (at.y * width + at.x + 1) * 4)], { x, y }),
    differenceFrom: (other) =>
      image.evaluate(({ data }, other) => {
        let largest = 0;
        for (let i = 0; i < data.length; i++) largest = Math.max(largest, Math.abs(data[i] - other.data[i]));
        return largest;
      }, other.image),
  };
}

function expectClose(actual, expected, tolerance) {
  for (const [i, value] of expected.entries()) {
    expect(Math.abs(actual[i] - value), `${actual} should be close to ${expected}`).toBeLessThanOrEqual(tolerance);
  }
}

// patches.png has flat colours, and the 1 px columns of stripes.png would show any blending between pixels, also in the
// detail pre-pass, which reads the photo again. At 1, neither of its Adjustments here changes black or white.
for (const [name, label] of [['patches.png'], ['stripes.png'], ['stripes.png', 'Noise Reduction Luminance'], ['stripes.png', 'Sharpening Amount']]) {
  test(`${name} exported to PNG with ${label ? `${label} at 1` : 'nothing changed'} keeps its pixels`, async () => {
    await openFile(fixture(name));
    if (label) await enter(label, '1');

    await exportTo(inFolder('exported.png'));

    const original = await readImage(fixture(name));
    const exported = await readImage(inFolder('exported.png'));
    expect(exported.format).toBe('PNG');
    expect(exported.size).toEqual(original.size);
    expect(await exported.differenceFrom(original)).toBeLessThanOrEqual(1);
  });
}

test('a photo bigger than the Canvas exports at full resolution', async () => {
  await openFile(fixture('large.jpg'));

  await exportTo(inFolder('exported.jpg'));

  const exported = await readImage(inFolder('exported.jpg'));
  expect(exported.format).toBe('JPEG');
  expect(exported.size).toEqual([1600, 1200]);
});

test('the exported file matches the Canvas, with every Adjustment changed', async () => {
  await openPatches();
  const changes = [['Temp', '40'], ['Tint', '-30'], ['Exposure', '-0.7'], ['Contrast', '25'], ['Highlights', '-30'], ['Shadows', '40'], ['Whites', '30'], ['Blacks', '-20'], ['Vibrance', '50'], ['Saturation', '-40'], ['Texture', '60'], ['Clarity', '40'], ['Dehaze', '30'], ['Sharpening Amount', '80'], ['Sharpening Radius', '2.0'], ['Noise Reduction Luminance', '60'], ['Noise Reduction Color', '50'], ['Vignette Amount', '-60'], ['Vignette Midpoint', '30'], ['Vignette Roundness', '40'], ['Vignette Feather', '70'], ['Grain Amount', '30'], ['Grain Size', '100'], ['Grain Roughness', '70']];
  for (const [label, text] of changes) {
    await enter(label, text);
  }
  await changePointCurve();
  await changeChannelCurves();

  await exportTo(inFolder('exported.png'));
  await exportTo(inFolder('exported.jpg'));

  const png = await readImage(inFolder('exported.png'));
  const jpeg = await readImage(inFolder('exported.jpg'));
  for (const [dx, dy] of [[-100, -75], [100, -75], [-100, 75], [100, 75]]) {
    const onCanvas = await canvasPixel(dx, dy);
    expectClose(await png.pixel(200 + dx, 150 + dy), onCanvas, 2);
    expectClose(await jpeg.pixel(200 + dx, 150 + dy), onCanvas, 4);
  }
});

test('transparent areas stay transparent in a PNG and turn white in a JPEG', async () => {
  await openFile(fixture('transparent.png')); // its left half is fully transparent

  await exportTo(inFolder('exported.png'));
  await exportTo(inFolder('exported.jpg'));

  const original = await readImage(fixture('transparent.png'));
  const png = await readImage(inFolder('exported.png'));
  const jpeg = await readImage(inFolder('exported.jpg'));
  expect(await png.differenceFrom(original)).toBeLessThanOrEqual(1);
  // Two points a checkerboard square apart, so one of them would be grey if the checkerboard were drawn.
  expectClose(await jpeg.pixel(50, 50), [255, 255, 255, 255], 1);
  expectClose(await jpeg.pixel(58, 50), [255, 255, 255, 255], 1);
  expectClose(await jpeg.pixel(300, 50), await original.pixel(300, 50), 4);
});

test('an exported file has no Clipping overlay colours, with both overlays on', async () => {
  await openQuarters();
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await expect.poll(quarterMarks).toEqual({ black: 'blue', grey: null, white: 'red', transparent: null });

  await exportTo(inFolder('exported.png'));
  await exportTo(inFolder('exported.jpg'));

  const png = await readImage(inFolder('exported.png'));
  expectClose(await png.pixel(50, 150), [0, 0, 0, 255], 1);
  expectClose(await png.pixel(250, 150), [255, 255, 255, 255], 1);
  const jpeg = await readImage(inFolder('exported.jpg'));
  expectClose(await jpeg.pixel(50, 150), [0, 0, 0, 255], 4);
  expectClose(await jpeg.pixel(250, 150), [255, 255, 255, 255], 4);
});

test('semi-transparent colours stay correct in a PNG', async () => {
  await openFile(fixture('half-transparent.png')); // rgb(204, 102, 51), at 50% alpha on the left half

  await exportTo(inFolder('exported.png'));

  const exported = await readImage(inFolder('exported.png'));
  expectClose(await exported.pixel(50, 50), [204, 102, 51, 128], 3);
  expectClose(await exported.pixel(300, 50), [204, 102, 51, 255], 1);
});

// The WebP, AVIF and JPEG XL fixtures are lossless copies of the PNG of the same name, made with
// `cwebp -lossless -exact patches.png -o patches.webp` (libwebp 1.6.0), `heif-enc -L -A patches.png -o patches.avif`
// (libheif 1.21.2) and `cjxl -d 0 patches.png patches.jxl` (libjxl 0.13.0); half-transparent.webp the same way as patches.webp.
// animated.webp has two frames, patches.png and then opaque.jpg: `img2webp -loop 0 -lossless -d 500 patches.png opaque.jpg`.
for (const format of ['webp', 'avif', 'jxl']) {
  test(`patches.${format} opens like patches.png, with no camera details, and exports`, async () => {
    await openPatches();
    const asPng = [await greyPatch(), await whitePatch(), await redPatch(), await bluePatch()];

    await openFile(fixture(`patches.${format}`));

    for (const [i, read] of [await greyPatch(), await whitePatch(), await redPatch(), await bluePatch()].entries()) {
      expectClose(read, asPng[i], 1);
    }
    await expect(cameraInfo()).toBeEmpty();
    await exportTo(inFolder('exported.jpg'));
    expect((await readImage(inFolder('exported.jpg'))).format).toBe('JPEG');
  });
}

test('a WebP with transparency shows and exports as the same PNG would', async () => {
  await openFile(fixture('half-transparent.png')); // rgb(204, 102, 51), at 50% alpha on the left half
  const shown = [await canvasPixel(-100, 0), await canvasPixel(100, 0)];
  await exportTo(inFolder('from-png.png'));

  await openFile(fixture('half-transparent.webp'));
  expectClose(await canvasPixel(-100, 0), shown[0], 1);
  expectClose(await canvasPixel(100, 0), shown[1], 1);
  await exportTo(inFolder('from-webp.png'));

  const fromPng = await readImage(inFolder('from-png.png'));
  expect(await (await readImage(inFolder('from-webp.png'))).differenceFrom(fromPng)).toBeLessThanOrEqual(1);
});

test('an animated WebP opens at its first frame', async () => {
  await openPatches();
  const grey = await greyPatch();

  await openFile(fixture('animated.webp'));

  expectClose(await greyPatch(), grey, 1);
});

// TIFFs, which the tests write themselves

async function writeTiff(name, options, pixelAt) {
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder(name), buildTiff(options, pixelAt));
  return inFolder(name);
}

// The page's own decoder and pipeline: the RGBA levels of `file` exported to PNG, 4 per pixel, with `changes` to its defaults.
// Without `camera`, a raw's Temp and Tint work as a Rendered photo's.
const exportedLevels = (file, changes = {}, name = 'photo.tif', camera = true) => page.evaluate(async ([base64, changes, name, camera]) => {
  const { decode } = await import('./decode.js');
  const { createPipeline } = await import('./pipeline.js');
  const { defaultDevelopSettings } = await import('./adjustments.js');
  const { wholePhoto } = await import('./crop.js');
  globalThis.testPipeline ??= await createPipeline();
  const decoded = await decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), name);
  if (!camera) delete decoded.camera;
  const photo = await testPipeline.load(decoded);
  const png = await testPipeline.export(photo, wholePhoto(photo), { ...defaultDevelopSettings(photo), ...changes }, 'image/png');
  photo.destroy();
  const bitmap = await createImageBitmap(new Blob([png]));
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
  context.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, levels: [...context.getImageData(0, 0, bitmap.width, bitmap.height).data] };
}, [file.toString('base64'), changes, name, camera]);

// Four patches, from the top left: a grey, white, a pure red and a dull blue.
const tiffPatches = [[119, 119, 119], [255, 255, 255], [255, 0, 0], [60, 90, 140]];
const tiffPatchAt = (width, height, bits = 8) => (x, y) =>
  tiffPatches[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)].map((level) => level * (bits === 16 ? 257 : 1));

for (const compression of ['none', 'lzw', 'deflate', 'packbits']) {
  test(`8- and 16-bit TIFFs with ${compression} compression show their colours, in every layout and byte order`, async () => {
    const [width, height] = [50, 40];
    const expected = Array.from({ length: width * height }, (_, i) => [...tiffPatchAt(width, height)(i % width, Math.floor(i / width)), 255]).flat();
    for (const bits of [8, 16]) {
      for (const layout of [{ rowsPerStrip: 16 }, { tile: [16, 32] }]) {
        for (const planar of [false, true]) {
          for (const littleEndian of [false, true]) {
            for (const predictor of ['lzw', 'deflate'].includes(compression) ? [false, true] : [false]) {
              const options = { width, height, bits, compression, planar, littleEndian, predictor, ...layout };
              const { levels } = await exportedLevels(buildTiff(options, tiffPatchAt(width, height, bits)));
              const farthest = levels.reduce((most, level, i) => Math.max(most, Math.abs(level - expected[i])), 0);
              expect(farthest, JSON.stringify(options)).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    }
  });
}

test('a TIFF opens like the same PNG, with its Histogram, RGB readout, Clipping, Before, Crop and Export', async () => {
  await openPatches();
  const asPng = [await greyPatch(), await whitePatch(), await redPatch(), await bluePatch()];
  const patches = await readImage(fixture('patches.png'));
  const colours = [];
  for (const [x, y] of [[100, 75], [300, 75], [100, 225], [300, 225]]) colours.push((await patches.pixel(x, y)).slice(0, 3));
  const options = { width: 400, height: 300, bits: 16, compression: 'lzw', predictor: true, rowsPerStrip: 10 };
  const file = await writeTiff('patches.TIF', options, (x, y) => colours[(y < 150 ? 0 : 2) + (x < 200 ? 0 : 1)].map((level) => level * 257));

  await openFile(file);

  await expect(openingNote()).toBeEmpty();
  await expect(photoSize()).toHaveText('400\u202f×\u202f300 px');
  await expect(cameraInfo()).toBeEmpty();
  for (const [i, read] of [await greyPatch(), await whitePatch(), await redPatch(), await bluePatch()].entries()) expectClose(read, asPng[i], 1);
  await expect(page.locator('#clipping-highlights')).not.toHaveAccessibleDescription('No clipping'); // the white patch

  await enter('Exposure', '-1');
  await expect(page.locator('#clipping-highlights')).toHaveAccessibleDescription('No clipping');
  await beforeButton().click();
  await expectBefore(true);
  expectClose(await greyPatch(), asPng[0], 1);
  await beforeButton().click();
  await expectBefore(false);

  await page.getByRole('button', { name: 'Crop', exact: true }).click();
  await page.getByRole('button', { name: 'Rotate right' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(photoSize()).toHaveText('300\u202f×\u202f400 px');
  await exportTo(inFolder('exported.png'));
  const exported = await readImage(inFolder('exported.png'));
  expect(exported.size).toEqual([300, 400]);
  for (const [dx, dy] of [[-75, -100], [75, -100], [-75, 100], [75, 100]]) {
    await hover(dx, dy);
    await expect.poll(readoutValues, `at ${dx}, ${dy}`).toEqual(percentages(await exported.pixel(150 + dx, 200 + dy)));
  }
});

test('with many Adjustments an 8-bit TIFF exports as the same PNG', async () => {
  const png = await fs.readFile(fixture('patches.png'));
  const original = await exportedLevels(png, {}, 'photo.png');
  const pixelAt = (x, y) => original.levels.slice((y * original.width + x) * 4, (y * original.width + x) * 4 + 3);
  const tiff = buildTiff({ width: original.width, height: original.height, rowsPerStrip: 50 }, pixelAt);
  const changes = { temp: 20, exposure: 30, highlights: -40, shadows: 50, clarity: 30, dehaze: 50, texture: 20, sharpeningAmount: 60, noiseReductionLuminance: 40, noiseReductionColor: 40 };

  const [fromPng, fromTiff] = [await exportedLevels(png, changes, 'photo.png'), await exportedLevels(tiff, changes)];

  const farthest = fromTiff.levels.reduce((most, level, i) => Math.max(most, Math.abs(level - fromPng.levels[i])), 0);
  expect(farthest).toBeLessThanOrEqual(1);
});

test('a TIFF with transparency shows and exports as the same PNG would, and a grey one is grey', async () => {
  await openFile(fixture('half-transparent.png')); // rgb(204, 102, 51), at 50% alpha on the left half
  const shown = [await canvasPixel(-100, 0), await canvasPixel(100, 0)];
  await exportTo(inFolder('from-png.png'));
  const fromPng = await readImage(inFolder('from-png.png'));
  const [width, height] = fromPng.size;
  const alphaAt = (x) => (x < width / 2 ? 128 : 255);

  const straight = await writeTiff('straight.tif', { width, height, extraSamples: [2] }, (x) => [204, 102, 51, alphaAt(x)]);
  const multiplied = await writeTiff('multiplied.tif', { width, height, bits: 16, extraSamples: [1] }, (x) => (
    [...[204, 102, 51].map((level) => Math.round((level * alphaAt(x) * 257) / 255)), alphaAt(x) * 257]));
  for (const file of [straight, multiplied]) {
    await openFile(file);
    expectClose(await canvasPixel(-100, 0), shown[0], 1);
    expectClose(await canvasPixel(100, 0), shown[1], 1);
    await exportTo(inFolder('from-tiff.png'));
    const fromTiff = await readImage(inFolder('from-tiff.png'));
    expectClose(await fromTiff.pixel(50, 50), [204, 102, 51, 128], 1);
    expect(await fromTiff.pixel(300, 50)).toEqual([204, 102, 51, 255]);
    // A PNG's photo is 8-bit and multiplied by its alpha, so at 50% it can be a level off what the TIFF shows, the other way.
    expect(await fromTiff.differenceFrom(fromPng)).toBeLessThanOrEqual(2);
    await fs.rm(inFolder('from-tiff.png'));
  }

  const { levels } = await exportedLevels(buildTiff({ width: 2, height: 1, extraSamples: [2] }, (x) => [90, x ? 255 : 0]));
  expect(levels).toEqual([0, 0, 0, 0, 90, 90, 90, 255]);
});

test('a TIFF of every orientation opens the same way up as a PNG with that orientation', async () => {
  const [width, height] = [6, 4];
  const pixelAt = (x, y) => [x * 40, y * 60, 128];
  const base64 = await page.evaluate(async (pixels) => {
    const context = new OffscreenCanvas(6, 4).getContext('2d');
    context.putImageData(new ImageData(Uint8ClampedArray.from(pixels), 6, 4), 0, 0);
    return btoa(String.fromCharCode(...new Uint8Array(await (await context.canvas.convertToBlob()).arrayBuffer())));
  }, Array.from({ length: width * height }, (_, i) => [...pixelAt(i % width, Math.floor(i / width)), 255]).flat());
  for (let orientation = 1; orientation <= 8; orientation++) {
    const png = pngWithExif(Buffer.from(base64, 'base64'), buildExif({ orientation, width, height }));
    const expected = await exportedLevels(png, {}, 'photo.png');
    const read = await exportedLevels(buildTiff({ width, height, orientation }, pixelAt));
    expect(read, `orientation ${orientation}`).toEqual(expected);
  }
});

// sRGB colours, and what ImageMagick 7 and Apple's profiles make of them in Adobe RGB and ProPhoto RGB, at 16 bits.
const srgbColours = [[180, 120, 90], [90, 130, 180], [60, 100, 70], [128, 128, 128]];
const wideColours = {
  adobeRgb: [[42205, 30635, 23598], [26517, 33137, 45440], [19383, 25682, 18776], [32639, 32635, 32641]],
  proPhotoRgb: [[34676, 27669, 20017], [26199, 28106, 40631], [15497, 19942, 14810], [27963, 27960, 27960]],
};
const wideCurves = { adobeRgb: { gamma: 563 / 256 }, proPhotoRgb: { type: 3, values: [1.8, 1, 0, 1 / 16, 1 / 32] } };

test('Adobe RGB and ProPhoto RGB TIFFs show their colours as the right sRGB levels', async () => {
  const expected = srgbColours.flatMap((colour) => [...colour, 255]);
  for (const [name, colours] of Object.entries(wideColours)) {
    const icc = buildIcc({ primaries: PRIMARIES[name], curve: wideCurves[name] });
    const { levels } = await exportedLevels(buildTiff({ width: 4, height: 1, bits: 16, icc }, (x) => colours[x]));
    expectClose(levels, expected, 1);
  }
});

test('a TIFF tagged sRGB matches the same TIFF without a profile, its purest colours too', async () => {
  const pixelAt = (x, y) => [x * 17, y * 17, 255 - x * 17];
  const table = Array.from({ length: 1024 }, (_, i) => {
    const level = i / 1023;
    return Math.round((level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4) * 65535);
  });
  const icc = buildIcc({ primaries: PRIMARIES.sRgb, curve: { table } });
  const plain = await exportedLevels(buildTiff({ width: 16, height: 16 }, pixelAt));
  const tagged = await exportedLevels(buildTiff({ width: 16, height: 16, icc }, pixelAt));
  expectClose(tagged.levels, plain.levels, 1);
  expectClose(plain.levels, Array.from({ length: 256 }, (_, i) => [...pixelAt(i % 16, Math.floor(i / 16)), 255]).flat(), 1);
});

test('more and more saturated ProPhoto RGB greens stay in order, each different from the next', async () => {
  const icc = buildIcc({ primaries: PRIMARIES.proPhotoRgb, curve: wideCurves.proPhotoRgb });
  const width = 33; // from a grey to ProPhoto's own green, which is far outside Rec.709
  const greens = (x) => [1 - x / 32, 1, 1 - x / 32].map((light) => Math.round((light * 0.6) ** (1 / 1.8) * 65535));
  const { levels } = await exportedLevels(buildTiff({ width, height: 1, bits: 16, icc }, greens));
  const reds = Array.from({ length: width }, (_, x) => levels[x * 4]);
  for (let x = 1; x < width; x++) expect(reds[x], `${reds}`).toBeLessThan(reds[x - 1]);
  expect(reds.at(-1)).toBeGreaterThan(0); // inside Rec.709, not cut off at its edge
});

test('a gentle 16-bit ramp pushed up 4 stops keeps more levels than the same ramp at 8 bits', async () => {
  const width = 1024;
  const levelsAt = async (bits) => {
    const white = 2 ** bits - 1;
    const ramp = (x) => new Array(3).fill(Math.round((0.1 + (0.1 * x) / width) * white));
    const { levels } = await exportedLevels(buildTiff({ width, height: 1, bits }, ramp), { exposure: 400 });
    return new Set(levels.filter((_, i) => i % 4 === 0)).size;
  };
  const [at8, at16] = [await levelsAt(8), await levelsAt(16)];
  expect(at8).toBeLessThan(30);
  expect(at16).toBeGreaterThan(80);
});

test('a float photo too big for one write to the GPU shows whole', async () => {
  const levels = await withPipeline(async ({ pipeline, defaults, wholePhoto }) => {
    const [width, height] = [7000, 5000]; // 280 MB
    const photo = await pipeline.load({ width, height, pixels: new Float16Array(width * height * 4).fill(1), matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], orientation: 1 });
    const rows = [0, 1023, 1024, 4999];
    const read = await Promise.all(rows.map((y) => pipeline.pixel(photo, wholePhoto(photo), defaults, 6999, y)));
    photo.destroy();
    return read;
  });
  expect(levels).toEqual(new Array(4).fill([255, 255, 255, 255]));
});

test('a raw too big for one write to the GPU shows whole', async () => {
  const levels = await withPipeline(async ({ pipeline, defaults, wholePhoto }) => {
    const [width, height] = [8064, 6048]; // a 48 MP ProRAW, 390 MB
    const values = new Uint16Array(width * height * 4).fill(1000);
    const raw = { layout: 'linear', values, pattern: [], blackSize: [1, 1], black: [0, 0, 0, 0], white: 1000, multipliers: [1, 1, 1, 1], gainMaps: [] };
    const photo = await pipeline.load({ width, height, ...raw, matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    const rows = [0, 1023, 1024, 6047];
    const read = await Promise.all(rows.map((y) => pipeline.pixel(photo, wholePhoto(photo), defaults, 8063, y)));
    photo.destroy();
    return read;
  });
  expect(levels).toEqual(new Array(4).fill([255, 255, 255, 255]));
});

test('a TIFF that cannot be read says which kind it is and keeps the current Document', async () => {
  await recordErrorBoxes();
  await openFile(fixture('opaque.jpg'));
  await enter('Exposure', '1');
  const limit = await page.evaluate(async () => (await navigator.gpu.requestAdapter()).limits.maxTextureDimension2D);
  const kind = (name) => `this kind of TIFF isn't supported (${name}).`;
  const refused = [
    [{ tags: { 262: [SHORT, [5]] } }, [0, 0, 0, 0], kind('CMYK')],
    [{ tags: { 259: [SHORT, [7]] } }, [0, 0, 0], kind('JPEG-compressed')],
    [{ bits: 16, tags: { 339: [SHORT, [3, 3, 3]] } }, [0, 0, 0], kind('floating point')],
    [{ tags: { 262: [SHORT, [3]] } }, [0], kind('palette')],
    [{ tags: { 258: [SHORT, [1]] } }, [0], kind('1-bit')],
    [{ tags: { 259: [SHORT, [50000]] } }, [0, 0, 0], undefined], // a compression this doesn't know
    [{ tags: { 256: [LONG, [40000]] } }, [0, 0, 0], `the photo is larger than this computer's graphics card (GPU) can show. The limit is ${limit} pixels per side.`],
  ];
  for (const [i, [options, pixel]] of refused.entries()) {
    await stubOpenDialog(await writeTiff(`${i}.tif`, { width: 8, height: 8, ...options }, () => pixel));
    await clickFileOpen();
    await expect.poll(async () => (await errorBoxes()).length).toBe(i + 1);
  }

  expect(await errorBoxes()).toEqual(refused.map(([, , reason], i) => openFailedError(`${i}.tif`, reason)));
  await expect(openingNote()).toBeEmpty();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(exposureBox()).toHaveValue('+1.00');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(100);
});

test('opening another photo ends a TIFF or a raw that is still opening, which never shows and reports nothing', async () => {
  await recordErrorBoxes();
  // Holds a TIFF's decoding until finishLoading(), and counts the Workers that were ended.
  await page.evaluate(() => {
    globalThis.ended = 0;
    globalThis.Worker = class extends Worker {
      postMessage(...args) {
        globalThis.finishDecoding = () => super.postMessage(...args);
      }
      terminate() {
        ended++;
        super.terminate();
      }
    };
  });
  const whole = await writeTiff('whole.tif', { width: 8, height: 8 }, () => [255, 255, 255]);
  const damaged = await writeTiff('damaged.tif', { width: 8, height: 8, tags: { 279: [LONG, [5]] } }, () => [0, 0, 0]);
  const raw = await writeDng('raw.dng', { width: 64, height: 64 }, () => [500]);
  const refused = await writeDng('refused.dng', { width: 64, height: 64, tags: { 50721: null } }, () => [500, 500, 500]);
  for (const [i, file] of [whole, damaged, raw, refused].entries()) {
    await stubOpenDialog(file);
    await clickFileOpen();
    await expect(openingNote()).toHaveText(`Opening ${path.basename(file)}…`);
    await page.waitForFunction(() => globalThis.finishDecoding);
    await openFile(fixture('opaque.jpg'));
    expect(await page.evaluate(() => ended)).toBe(i + 1);

    await finishLoading();

    await expect(page).toHaveTitle('opaque.jpg — Magenta');
    await expect(openingNote()).toBeEmpty();
    expect(await errorBoxes()).toEqual([]);
    await page.evaluate(() => (globalThis.finishDecoding = null));
  }
  await stubOpenDialog(whole); // and the next one opens
  await clickFileOpen();
  await page.waitForFunction(() => globalThis.finishDecoding);
  await finishLoading();
  await expect(page).toHaveTitle('whole.tif — Magenta');
});

// Raws, which the tests write themselves as DNGs

async function writeDng(name, options, pixelAt) {
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder(name), buildDng(options, pixelAt));
  return inFolder(name);
}

// What the camera of tiff-file.js records of an sRGB colour, between these black and white levels.
const rawLevels = { black: [500, 520, 480], white: 16000 };
const toLinear = (level) => (level <= 10.31475 ? level / 255 / 12.92 : ((level / 255 + 0.055) / 1.055) ** 2.4);
const sensorValues = (colour) =>
  recorded(colour.map(toLinear)).map((value, c) => Math.round(rawLevels.black[c] + value * (rawLevels.white - rawLevels.black[c])));

// Where patches.png's are, none so pure that it leaves sRGB on its way through the camera: a grey, white, a red and a blue.
const rawPatches = [[119, 119, 119], [255, 255, 255], [150, 90, 80], [60, 90, 140]];
const rawPatchPoints = [[-100, -75], [100, -75], [-100, 75], [100, 75]];
const rawPatchAt = (x, y) => sensorValues(rawPatches[(y < 150 ? 0 : 2) + (x < 200 ? 0 : 1)]);
const writeRawPatches = (name = 'patches.dng') => writeDng(name, { width: 400, height: 300, ...rawLevels }, rawPatchAt);
const undetailed = { sharpeningAmount: 0, noiseReductionColor: 0 };

test('a raw opens with its colours, and its Histogram, RGB readout, Clipping, Before, Crop, Undo and Export work', async () => {
  await openFile(await writeRawPatches('patches.DNG'));

  await expect(openingNote()).toBeEmpty();
  await expectSize(400, 300);
  await countedColumns();
  await exportTo(inFolder('unedited.png'));
  const unedited = await readImage(inFolder('unedited.png'));
  for (const [i, [dx, dy]] of rawPatchPoints.entries()) {
    expectClose(await unedited.pixel(200 + dx, 150 + dy), [...rawPatches[i], 255], 1);
    await hover(dx, dy);
    await expect.poll(readoutValues, `at ${dx}, ${dy}`).toEqual(percentages(await unedited.pixel(200 + dx, 150 + dy)));
  }
  await expect(triangle('Highlight')).not.toHaveAccessibleDescription('No clipping'); // the white patch

  const grey = await greyPatch();
  await enter('Exposure', '-1');
  await expect(triangle('Highlight')).toHaveAccessibleDescription('No clipping');
  const darker = await greyPatch();
  expect(darker[0]).toBeLessThan(grey[0] - 20);
  await beforeButton().click();
  await expectBefore(true);
  await expect.poll(greyPatch).toEqual(grey);
  await beforeButton().click();
  await expect.poll(greyPatch).toEqual(darker);
  await undoButton().click();
  await expect.poll(greyPatch).toEqual(grey);

  await cropButton().click();
  await page.getByRole('button', { name: 'Rotate right' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expectSize(300, 400);
  await exportTo(inFolder('turned.jpg'));
  const turned = await readImage(inFolder('turned.jpg'));
  expect(turned.size).toEqual([300, 400]);
  expectClose(await turned.pixel(75, 100), [...rawPatches[2], 255], 4); // the bottom left is now at the top left
});

test('a monochrome raw opens grey, at the levels its sensor recorded', async () => {
  const levelAt = (x) => 5 + x * 3;
  const file = buildDng({ width: 80, height: 40, black: [500], white: 16000 }, (x) => [Math.round(500 + toLinear(levelAt(x)) * 15500)]);
  const { width, levels } = await exportedLevels(file, undetailed, 'photo.dng');
  expectClose(levels.slice(0, width * 4), Array.from({ length: width }, (_, x) => [levelAt(x), levelAt(x), levelAt(x), 255]).flat(), 1);
  expect(levels.every((level, i) => i % 4 === 3 || level === levels[i - (i % 4)])).toBe(true);
});

test('an area where the sensor was full comes back white, not pink', async () => {
  const file = buildDng({ width: 64, height: 64, ...rawLevels }, (x) => (x < 32 ? [16000, 16000, 16000] : [12000, 16000, 14000]));
  const { levels } = await exportedLevels(file, undetailed, 'photo.dng');
  expect(new Set(levels)).toEqual(new Set([255]));
});

// Exports the open Document as a JPEG and as a PNG, and gives the EXIF block of each.
async function exportedExif() {
  const blocks = [];
  for (const name of ['exported.jpg', 'exported.png']) {
    await exportTo(inFolder(name));
    blocks.push(extractExif(await fs.readFile(inFolder(name))));
  }
  return blocks;
}

for (const kind of ['raw', 'TIFF']) {
  test(`a ${kind} shows its camera info, and its Exports carry its camera details without the maker note`, async () => {
    const size = { width: 80, height: 60 };
    const file = kind === 'raw' ? await writeDng('photo.dng', size, () => [9000]) : await writeTiff('photo.tif', { ...size, tags: DETAILS_TAGS }, () => [90]);
    expect((await fs.readFile(file)).includes('serial number')).toBe(true);
    await openFile(file);
    await expect(cameraInfo()).toHaveText('ISO 400   35 mm   ƒ/2.8   1/250 sec');

    for (const exif of await exportedExif()) {
      expect(readCameraDetails(exif)).toEqual(DETAILS);
      expect(exif.includes(Buffer.from([0x7c, 0x92]))).toBe(false); // MakerNote's tag
      expect(exif.includes('serial number')).toBe(false);
    }
  });
}

test('a raw without GPS exports without a GPS block, and one without any details shows none', async () => {
  const { latitude, longitude, altitude, ...rest } = DETAILS;
  await openFile(await writeDng('no-gps.dng', { width: 80, height: 60, tags: { 34853: null } }, () => [9000]));
  for (const exif of await exportedExif()) {
    expect(readCameraDetails(exif)).toEqual(rest);
    expect(exif.includes(Buffer.from([0x25, 0x88]))).toBe(false); // the GPS directory's tag
  }

  await openFile(await writeDng('bare.dng', { width: 80, height: 60, tags: { 34665: null, 34853: null } }, () => [9000]));
  await expect(cameraInfo()).toBeEmpty();
});

test('a raw of every orientation opens the same way up as a PNG with that orientation', async () => {
  const [width, height] = [48, 32];
  const greyAt = (x, y) => new Array(3).fill(40 + x * 2 + y * 3);
  const base64 = await page.evaluate(async ([pixels, width, height]) => {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.putImageData(new ImageData(Uint8ClampedArray.from(pixels), width, height), 0, 0);
    return btoa(String.fromCharCode(...new Uint8Array(await (await context.canvas.convertToBlob()).arrayBuffer())));
  }, [Array.from({ length: width * height }, (_, i) => [...greyAt(i % width, Math.floor(i / width)), 255]).flat(), width, height]);
  for (let orientation = 1; orientation <= 8; orientation++) {
    const png = pngWithExif(Buffer.from(base64, 'base64'), buildExif({ orientation, width, height }));
    const expected = await exportedLevels(png, {}, 'photo.png');
    const dng = buildDng({ width, height, ...rawLevels, orientation }, (x, y) => sensorValues(greyAt(x, y)));
    const read = await exportedLevels(dng, undetailed, 'photo.dng');
    expect([read.width, read.height], `orientation ${orientation}`).toEqual([expected.width, expected.height]);
    const farthest = read.levels.reduce((most, level, i) => Math.max(most, Math.abs(level - expected.levels[i])), 0);
    expect(farthest, `orientation ${orientation}`).toBeLessThanOrEqual(1);
  }
});

test('a raw starts with some Sharpening and colour noise reduction, which every way back returns to', async () => {
  await showModule('Detail');
  await openFile(await writeRawPatches());
  const expectDetail = async (sharpening, noiseReduction) => {
    await expect(box('Sharpening Amount')).toHaveValue(sharpening);
    await expect(box('Noise Reduction Color')).toHaveValue(noiseReduction);
  };
  await expectDetail('40', '25');
  await expect(undoButton()).toBeDisabled();

  // An edit and back: its Sidecar goes again.
  await enter('Sharpening Amount', '90');
  await expect.poll(async () => (await sidecarOf('patches.dng').catch(() => null))?.developSettings.sharpeningAmount).toBe(90);
  await slider('Sharpening Amount').dblclick({ position: { x: 20, y: 8 } });
  await expectDetail('40', '25');
  await expect.poll(filesInFolder).toEqual(['patches.dng']);

  await enter('Sharpening Amount', '0');
  await enter('Noise Reduction Color', '0');
  await removeButton('Detail').click(); // which resets it
  await expandModuleOf('Sharpening Amount');
  await expectDetail('40', '25');

  // 0 is an edit, which is still there after another photo, which starts at 0.
  await enter('Sharpening Amount', '0');
  await expect.poll(async () => (await sidecarOf('patches.dng').catch(() => null))?.developSettings.sharpeningAmount).toBe(0);
  await openFile(fixture('opaque.jpg'));
  await expectDetail('0', '0');
  await openFile(inFolder('patches.dng'));
  await expectDetail('0', '25');
});

test('a raw is sharpened without Detail in Main too, and Before shows it so', async () => {
  // Fine stripes, whose contrast Sharpening raises.
  const file = await writeDng('stripes.dng', { width: 400, height: 300, ...rawLevels }, (x) => sensorValues(x % 8 < 4 ? [100, 100, 100] : [140, 140, 140]));
  await openFile(file);
  await showModule('Detail');
  await exportTo(inFolder('with.png'));
  const withDetail = await readImage(inFolder('with.png'));

  await removeButton('Detail').click();
  await exportTo(inFolder('without.png'));
  expect(await (await readImage(inFolder('without.png'))).differenceFrom(withDetail)).toBe(0);

  await expandModuleOf('Sharpening Amount');
  const sharpened = await rowRuns(-50, 50);
  await enter('Sharpening Amount', '0');
  await expect.poll(() => rowRuns(-50, 50)).not.toEqual(sharpened);
  await exportTo(inFolder('soft.png'));
  expect(await (await readImage(inFolder('soft.png'))).differenceFrom(withDetail)).toBeGreaterThan(3);
  await beforeButton().click();
  await expect.poll(() => rowRuns(-50, 50)).toEqual(sharpened);
});

// Bayer sensors, whose pixels each recorded one colour of a 2 × 2 pattern: 0 red, 1 green, 2 blue
const bayerPatterns = { RGGB: [0, 1, 1, 2], BGGR: [2, 1, 1, 0], GRBG: [1, 0, 2, 1], GBRG: [1, 2, 0, 1] };
// Fujifilm's X-Trans, 6 × 6, starting from three places of it, as its greens repeat every 3 pixels.
const xTransFrom = (start) => X_TRANS.map((_, i) => X_TRANS[((Math.floor(i / 6) + start) % 6) * 6 + ((i + start) % 6)]);
const xTransPatterns = { 'X-Trans': X_TRANS, 'X-Trans from (1, 1)': xTransFrom(1), 'X-Trans from (2, 2)': xTransFrom(2) };
const cfaPatterns = { ...bayerPatterns, ...xTransPatterns };
// `sensorAt(x, y)` through a filter of `cfa`: only that pixel's own colour. `black` is each place's, instead of each colour's.
const cfaPlace = (cfa, x, y) => (y % Math.sqrt(cfa.length)) * Math.sqrt(cfa.length) + (x % Math.sqrt(cfa.length));
const throughCfa = (cfa, sensorAt) => (x, y) => [sensorAt(x, y)[cfa[cfaPlace(cfa, x, y)]]];
const cfaBlack = (cfa) => ({ black: cfa.map((colour) => rawLevels.black[colour]), blackRepeat: new Array(2).fill(Math.sqrt(cfa.length)), white: rawLevels.white });
const cfaLevels = (cfa, size, sensorAt, options) =>
  exportedLevels(buildDng({ ...size, cfa, ...cfaBlack(cfa), ...options }, throughCfa(cfa, sensorAt)), undetailed, 'photo.dng');
// How far apart the red, green and blue levels of the most coloured pixel are.
const mostColoured = (levels) => {
  let most = 0;
  for (let i = 0; i < levels.length; i += 4) {
    const colour = levels.slice(i, i + 3);
    most = Math.max(most, Math.max(...colour) - Math.min(...colour));
  }
  return most;
};

for (const [name, cfa] of Object.entries(cfaPatterns)) {
  test(`flat patches of a raw with ${name} colours come back as those of a linear one, up to the photo's edges`, async () => {
    const size = { width: 80, height: 64 };
    const patch = (x, y) => (y < 32 ? 0 : 2) + (x < 40 ? 0 : 1);
    const sensorAt = (x, y) => sensorValues(rawPatches[patch(x, y)]);
    const linear = await exportedLevels(buildDng({ ...size, ...rawLevels }, sensorAt), undetailed, 'photo.dng');
    const mosaic = await cfaLevels(cfa, size, sensorAt);
    expect([mosaic.width, mosaic.height]).toEqual([80, 64]);
    // Within 6 pixels of another patch, the colours in between are guesses.
    const isFlat = (x, y) => Math.abs(x - 39.5) > 6 && Math.abs(y - 31.5) > 6;
    let farthest = 0;
    mosaic.levels.forEach((level, i) => {
      if (isFlat(Math.floor(i / 4) % 80, Math.floor(i / 320))) farthest = Math.max(farthest, Math.abs(level - linear.levels[i]));
    });
    expect(farthest).toBeLessThanOrEqual(1);
  });

  test(`a sharp grey edge in a raw with ${name} colours stays grey, and as sharp as it was`, async () => {
    const size = { width: 64, height: 64 };
    const greys = [40, 200].map((level) => sensorValues([level, level, level]));
    for (const [edge, isDark] of Object.entries({ upright: (x) => x < 31, level: (x, y) => y < 32 })) {
      const { levels } = await cfaLevels(cfa, size, (x, y) => greys[isDark(x, y) ? 0 : 1]);
      const farthest = levels.reduce((most, level, i) => {
        const expected = isDark(Math.floor(i / 4) % 64, Math.floor(i / 256)) ? 40 : 200;
        return i % 4 === 3 ? most : Math.max(most, Math.abs(level - expected));
      }, 0);
      expect(farthest, edge).toBeLessThanOrEqual(1);
    }
    // Slanted and 1.5 pixels wide, as a lens makes them. Beside the photo's border, which mirrors it, the edge bends.
    const isInside = (_, i) => [Math.floor(i / 4) % 64, Math.floor(i / 256)].every((at) => at >= 4 && at < 60);
    for (const [edge, [across, down, at]] of Object.entries({ steep: [1, 1 / 3, 40], diagonal: [1, -1, 0.5], shallow: [1 / 8, 1, 36] })) {
      const { levels } = await cfaLevels(cfa, size, (x, y) => {
        const distance = (across * x + down * y - at) / Math.hypot(across, down);
        const light = Math.min(Math.max(distance / 1.5 + 0.5, 0), 1);
        return greys[0].map((dark, c) => Math.round(dark + light * (greys[1][c] - dark)));
      });
      expect(mostColoured(levels.filter(isInside)), edge).toBeLessThanOrEqual(name in xTransPatterns ? 55 : 20);
    }
  });
}

for (const [name, cfa, black] of [['Bayer', bayerPatterns.RGGB, [400, 700, 900, 550]], ['X-Trans', X_TRANS, X_TRANS.map((_, i) => 400 + ((i * 7) % 36) * 15)]]) {
  test(`black levels that differ at each place of the ${name} pattern leave no checkerboard on a flat patch`, async () => {
    const grey = recorded([0.05, 0.05, 0.05]);
    const greyAt = (x, y) => {
      const place = cfaPlace(cfa, x, y);
      return [Math.round(black[place] + grey[cfa[place]] * (16000 - black[place]))];
    };
    const { levels } = await exportedLevels(buildDng({ width: 64, height: 64, cfa, ...cfaBlack(cfa), black }, greyAt), undetailed, 'photo.dng');
    const colours = levels.filter((_, i) => i % 4 < 3);
    expect(Math.max(...colours) - Math.min(...colours)).toBeLessThanOrEqual(1);
  });
}

test('a clipped patch of a Bayer or X-Trans raw is white up to its edges, not pink', async () => {
  const size = { width: 64, height: 64 };
  const [left, top, right, bottom] = [17, 20, 43, 46];
  const grey = sensorValues([119, 119, 119]);
  for (const [name, cfa] of Object.entries(cfaPatterns)) {
    const isClipped = (x, y) => x >= left && x <= right && y >= top && y <= bottom;
    const { levels } = await cfaLevels(cfa, size, (x, y) => (isClipped(x, y) ? [16000, 16000, 16000] : grey));
    let [darkest, darkestCorner] = [255, 255];
    levels.forEach((level, i) => {
      const [x, y] = [Math.floor(i / 4) % 64, Math.floor(i / 256)];
      if (!isClipped(x, y)) return;
      // The edge turns within 5 pixels of a corner, so there neither direction runs along it.
      if (Math.min(x - left, right - x) < 5 && Math.min(y - top, bottom - y) < 5) darkestCorner = Math.min(darkestCorner, level);
      else darkest = Math.min(darkest, level);
    });
    expect(darkest, name).toBeGreaterThanOrEqual(254);
    expect(darkestCorner, name).toBeGreaterThanOrEqual(name in xTransPatterns ? 210 : 230);
  }
});

for (const [name, cfa] of [['a Bayer', bayerPatterns.GRBG], ['an X-Trans', X_TRANS]]) {
  test(`${name} raw opens, turned upright`, async () => {
    const options = { width: 400, height: 300, cfa, ...cfaBlack(cfa), orientation: 6, margins: [2, 4, 0, 0] };
    await openFile(await writeDng('patches.dng', options, throughCfa(cfa, rawPatchAt)));
    await expectSize(300, 400);
    await exportTo(inFolder('exported.png'));
    const exported = await readImage(inFolder('exported.png'));
    expectClose(await exported.pixel(75, 100), [...rawPatches[2], 255], 1); // the bottom left is now at the top left
    expectClose(await exported.pixel(225, 300), [...rawPatches[1], 255], 1);
  });
}

// Lens-shading maps, which phones store as a DNG's GainMap opcodes instead of correcting their pixels

const OPCODE_LISTS = { 2: 51009, 3: 51022 };
const opcodeTags = (list, opcodes) => ({ tags: { [OPCODE_LISTS[list]]: [UNDEFINED, buildOpcodes(opcodes)] } });

// A lens that darkens and tints the corners of a flat grey: what its map says of each colour, at 5 × 7 points.
const shaded = { width: 96, height: 72 };
const shadedAll = [0, 0, shaded.height, shaded.width];
const shadingPoints = [5, 7];
const shadingAt = (row, column, c) => 1 + ((row - 2) ** 2 / 4 + (column - 3) ** 2 / 9) * [1.2, 0.8, 0.5][c];
const shadingGains = (colours) => Array.from({ length: 35 }, (_, i) => colours.map((c) => shadingAt(Math.floor(i / 7), i % 7, c))).flat();
const shadingMap = { area: shadedAll, points: shadingPoints, spacing: [1 / 4, 1 / 6] };
// The same between the points, at the middle of a pixel.
function shadingOf(x, y, c) {
  const [down, across] = [((y + 0.5) / shaded.height) * 4, ((x + 0.5) / shaded.width) * 6];
  const [row, column] = [Math.floor(down), Math.floor(across)];
  const along = (row) => shadingAt(row, column, c) + (across - column) * (shadingAt(row, column + 1, c) - shadingAt(row, column, c));
  return along(row) + (down - row) * (along(row + 1) - along(row));
}
const shadedGreyAt = (x, y) =>
  sensorValues([119, 119, 119]).map((value, c) => Math.round(rawLevels.black[c] + (value - rawLevels.black[c]) / shadingOf(x, y, c)));
const spread = (levels) => {
  const colours = levels.filter((_, i) => i % 4 < 3);
  return Math.max(...colours) - Math.min(...colours);
};

for (const [name, cfa] of Object.entries(bayerPatterns)) {
  test(`the lens-shading maps in a ${name} raw's OpcodeList2 undo its dark, tinted corners`, async () => {
    const maps = cfa.map((c, place) => {
      const [top, left] = [place >> 1, place % 2];
      return { ...shadingMap, area: [top, left, shaded.height, shaded.width], pitch: [2, 2], gains: shadingGains([c]) };
    });
    const unknown = { id: 99, bytes: Buffer.alloc(7, 255) };
    const flat = await cfaLevels(cfa, shaded, shadedGreyAt, { margins: [2, 4, 6, 8], ...opcodeTags(2, [unknown, ...maps]) });
    expect(flat.width).toBe(shaded.width);
    expectClose(flat.levels.slice(0, 4), [119, 119, 119, 255], 1);
    expect(spread(flat.levels)).toBeLessThanOrEqual(1);

    const { levels } = await cfaLevels(cfa, shaded, shadedGreyAt, { margins: [2, 4, 6, 8] });
    const [r, g, b] = levels;
    expect(g).toBeLessThan(85);
    expect(b - r).toBeGreaterThan(15);
  });
}

test("the lens-shading map in an X-Trans raw's OpcodeList2 undoes its dark corners", async () => {
  const map = { ...shadingMap, gains: shadingGains([0]) }; // the same for every colour
  const darkAt = (x, y) => sensorValues([119, 119, 119]).map((value, c) => Math.round(rawLevels.black[c] + (value - rawLevels.black[c]) / shadingOf(x, y, 0)));
  const { levels } = await cfaLevels(X_TRANS, shaded, darkAt, opcodeTags(2, [map]));
  expectClose(levels.slice(0, 4), [119, 119, 119, 255], 1);
  expect(spread(levels)).toBeLessThanOrEqual(1);
  expect(spread((await cfaLevels(X_TRANS, shaded, darkAt)).levels)).toBeGreaterThan(30);
});

test("the lens-shading map in a linear raw's OpcodeList2 or OpcodeList3 undoes its dark, tinted corners", async () => {
  const map = { ...shadingMap, planes: 3, mapPlanes: 3, gains: shadingGains([0, 1, 2]) };
  const opened = (options) => exportedLevels(buildDng({ ...shaded, ...rawLevels, ...options }, shadedGreyAt), undetailed, 'photo.dng');
  for (const list of [2, 3]) {
    const { levels } = await opened(opcodeTags(list, [map]));
    expectClose(levels.slice(0, 4), [119, 119, 119, 255], 1);
    expect(spread(levels), `OpcodeList${list}`).toBeLessThanOrEqual(1);
  }
  expect(spread((await opened()).levels)).toBeGreaterThan(30);
});

test('a lens-shading map changes only the pixels of its own area and pitch', async () => {
  const size = { width: 32, height: 24 };
  const [top, left, bottom, right] = [5, 6, 16, 21];
  const map = { area: [top, left, bottom, right], points: [1, 1], gains: [2] };
  const kinds = { linear: [rawLevels, () => sensorValues([90, 90, 90])], monochrome: [{}, () => [6000]] };
  for (const [kind, [options, pixelAt]] of Object.entries(kinds)) {
    const opened = (more) => exportedLevels(buildDng({ ...size, ...options, ...more }, pixelAt), undetailed, 'photo.dng');
    const plain = (await opened()).levels;
    for (const list of [2, 3]) {
      for (const pitch of [[1, 1], [2, 2], [3, 1]]) {
        const { levels } = await opened(opcodeTags(list, [{ ...map, pitch, planes: 3 }]));
        const isOwn = (x, y) => y >= top && y < bottom && x >= left && x < right && (y - top) % pitch[0] === 0 && (x - left) % pitch[1] === 0;
        const wrong = Array.from({ length: 32 * 24 }, (_, i) => i).filter((i) => {
          const changes = [0, 1, 2].map((c) => levels[i * 4 + c] - plain[i * 4 + c]);
          return isOwn(i % 32, Math.floor(i / 32)) ? !changes.every((change) => change > 20) : changes.some(Boolean);
        });
        expect(wrong, `${kind}, OpcodeList${list}, pitch ${pitch}`).toEqual([]);
      }
    }
  }
});

test('past the edge of its grid, a lens-shading map keeps the gain it has there', async () => {
  // Down the middle from a quarter to three quarters of the way across, its gain falls from 1 to a half.
  const map = { area: [0, 0, 24, 64], points: [1, 2], spacing: [1, 0.5], origin: [0, 0.25], gains: [1, 0.5] };
  const file = buildDng({ width: 64, height: 24, ...opcodeTags(2, [map]) }, () => [40000]);
  const { levels } = await exportedLevels(file, undetailed, 'photo.dng');
  const gainAt = (x) => 1 - Math.min(Math.max((x + 0.5) / 64 - 0.25, 0), 0.5);
  const farthest = levels.reduce((most, level, i) => {
    const linear = (40000 / 65535) * gainAt(Math.floor(i / 4) % 64);
    return i % 4 === 3 ? most : Math.max(most, Math.abs(level - (1.055 * linear ** (1 / 2.4) - 0.055) * 255));
  }, 0);
  expect(farthest).toBeLessThanOrEqual(1);
});

for (const [name, cfa] of [['a Bayer', bayerPatterns.RGGB], ['an X-Trans', X_TRANS]]) {
  test(`${name} raw's OpcodeList3 applies to the colours it was developed into, one plane at a time`, async () => {
    const size = { width: 32, height: 24 };
    const map = { area: [0, 16, 24, 32], plane: 1, points: [1, 1], gains: [0.5] }; // less green on the right half
    const { levels } = await cfaLevels(cfa, size, () => sensorValues([119, 119, 119]), opcodeTags(3, [map]));
    for (let i = 0; i < levels.length; i += 4) {
      const [r, g, b] = levels.slice(i, i + 3);
      if ((i / 4) % 32 < 16) expectClose([r, g, b], [119, 119, 119], 1);
      else expect(Math.min(r, b) - g).toBeGreaterThan(20);
    }
  });
}

test('a raw whose lens-shading maps are damaged opens without them', async () => {
  const pixelAt = () => sensorValues([119, 119, 119]);
  const map = { area: [0, 0, 24, 32], planes: 3, points: [1, 1], gains: [2] };
  const whole = buildOpcodes([map]);
  const lists = [whole.slice(0, 60), whole.with(16, 255), buildOpcodes([{ ...map, points: [0xffffffff, 0xffffffff] }]), [255, 255, 255, 255], [0]];
  for (const list of lists) {
    const { levels } = await exportedLevels(buildDng({ width: 32, height: 24, ...rawLevels, tags: { 51009: [UNDEFINED, list] } }, pixelAt), undetailed, 'photo.dng');
    expectClose(levels.slice(0, 4), [119, 119, 119, 255], 1);
    expect(spread(levels)).toBeLessThanOrEqual(1);
  }
});

// A flat grey in D55 light, 5,500 K, which the camera's As Shot is right for.
const D55_NEUTRAL = neutralIn([0.3324, 0.3474]);
const d55Dng = [
  { width: 400, height: 300, white: 60000, tags: { 50728: [RATIONAL, D55_NEUTRAL] } },
  () => D55_NEUTRAL.map((value) => Math.round(value * toLinear(119) * 60000)),
];
const kelvin = (temp) => `${temp}\u202fK`;
const expectWhiteBalance = async (temp, tint) => {
  await expect(box('Temp')).toHaveValue(temp);
  await expect(box('Tint')).toHaveValue(tint);
};
// Where along its track Temp's thumb is, from 0 to 1.
const tempPlace = () => slider('Temp').evaluate(({ min, max, valueAsNumber }) => (valueAsNumber - min) / (max - min));

test('a raw starts at its As Shot Temp and Tint, which turn it blue or amber, and green or magenta', async () => {
  await showModule('Basic');
  await openFile(await writeDng('d55.dng', ...d55Dng));
  await expectWhiteBalance(kelvin(5502), '+10');
  const asShot = await greyPatch();
  expectClose(asShot, [119, 119, 119, 255], 1);

  await enter('Temp', '4000');
  const [coolR, , coolB] = await greyPatch();
  expect(coolB).toBeGreaterThan(coolR + 15);
  await enter('Temp', '9000');
  const [warmR, , warmB] = await greyPatch();
  expect(warmR).toBeGreaterThan(warmB + 15);
  await enter('Temp', '5502');
  expect(await greyPatch()).toEqual(asShot);
  await enter('Tint', '+60');
  const [magentaR, magentaG, magentaB] = await greyPatch();
  expect(magentaG).toBeLessThan(Math.min(magentaR, magentaB) - 10);
  await enter('Tint', '-60');
  const [greenR, greenG, greenB] = await greyPatch();
  expect(greenG).toBeGreaterThan(Math.max(greenR, greenB) + 10);

  // Every way back: a double-click, Before, and the Module's removal.
  await slider('Tint').dblclick({ position: { x: 20, y: 8 } });
  await enter('Temp', '3000');
  await slider('Temp').dblclick({ position: { x: 20, y: 8 } });
  await expectWhiteBalance(kelvin(5502), '+10');
  expect(await greyPatch()).toEqual(asShot);
  await enter('Temp', '3000');
  await expect.poll(greyPatch).not.toEqual(asShot);
  await beforeButton().click();
  await expect.poll(greyPatch).toEqual(asShot);
  await removeButton('Basic').click();
  await expandModuleOf('Temp');
  await expectWhiteBalance(kelvin(5502), '+10');
  await expect.poll(greyPatch).toEqual(asShot);
});

test("a raw's Temp takes typed Kelvin, steps by 50 or 500, is spaced in mireds, and a drag is one Step", async () => {
  await openFile(await writeDng('d55.dng', ...d55Dng));
  for (const [text, shown, place] of [['5200', '5200', 0.641], ['60000', '50000', 1], ['0', '2000', 0], ['10000', '10000', 0.833]]) {
    await enter('Temp', text);
    await expect(box('Temp')).toHaveValue(kelvin(shown));
    expect(await tempPlace()).toBeCloseTo(place, 2);
  }
  await enter('Tint', '999');
  await expect(box('Tint')).toHaveValue('+150');
  await enter('Tint', '20');
  await enter('Temp', '5200');
  for (const target of [box, slider]) {
    for (const [label, key, shown] of [
      ['Temp', 'ArrowUp', kelvin(5250)], ['Temp', 'Shift+ArrowUp', kelvin(5750)], ['Temp', 'Shift+ArrowDown', kelvin(5250)], ['Temp', 'ArrowDown', kelvin(5200)],
      ['Tint', 'ArrowUp', '+21'], ['Tint', 'Shift+ArrowUp', '+31'], ['Tint', 'Shift+ArrowDown', '+21'], ['Tint', 'ArrowDown', '+20'],
    ]) {
      await target(label).press(key);
      await expect(box(label)).toHaveValue(shown);
    }
  }
  await slider('Temp').press('ArrowRight');
  await slider('Temp').press('Shift+ArrowLeft');
  await expect(box('Temp')).toHaveValue(kelvin(4750));
  await expect(slider('Temp')).toHaveAttribute('aria-valuetext', kelvin(4750));

  const { x, y, width, height } = await slider('Temp').boundingBox();
  await page.mouse.move(x + width * 0.5, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.7, y + height / 2, { steps: 3 });
  await page.mouse.move(x + width * 0.9, y + height / 2, { steps: 3 });
  await page.mouse.up();
  const dragged = await box('Temp').inputValue();
  expect(dragged).toMatch(/^1\d{4}\u202fK$/);
  await undoButton().click();
  await expect(box('Temp')).toHaveValue(kelvin(4750));
  await redoButton().click();
  await expect(box('Temp')).toHaveValue(dragged);

  await undoButton().click();
  await slider('Temp').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowUp'); // held: all but the first are repeats
  await page.keyboard.up('ArrowUp');
  await expect(box('Temp')).toHaveValue(kelvin(4950));
  await undoButton().click();
  await expect(box('Temp')).toHaveValue(kelvin(4750));
});

test('Temp and Tint change their ranges and spacing as a raw, a monochrome raw and a Rendered photo replace each other', async () => {
  await showModule('Basic');
  await openFile(await writeDng('d55.dng', ...d55Dng));
  const grey = await writeDng('grey.dng', { width: 400, height: 300 }, () => [20000]);
  for (const other of [fixture('opaque.jpg'), grey]) {
    await openFile(other);
    await expectWhiteBalance('0', '0');
    expect(await tempPlace()).toBe(0.5);
    for (const label of ['Temp', 'Tint']) {
      for (const [text, shown] of [['999', '+100'], ['-999', '-100'], ['25', '+25']]) {
        await enter(label, text);
        await expect(box(label)).toHaveValue(shown);
        await expect(slider(label)).toHaveValue(String(Number(shown)));
      }
    }
    await box('Temp').press('ArrowUp');
    await expect(box('Temp')).toHaveValue('+26');

    await openFile(inFolder('d55.dng'));
    await expectWhiteBalance(kelvin(5502), '+10');
    expect(await tempPlace()).toBeCloseTo((500 - 1e6 / 5502) / 480, 3);
  }
});

test("a raw's Sidecar keeps Kelvin but leaves out As Shot, reads back, and is clamped to a raw's range", async () => {
  const file = await writeDng('d55.dng', ...d55Dng);
  const savedSettings = async () => (await sidecarOf('d55.dng').catch(() => null))?.developSettings;
  await openFile(file);
  await enter('Temp', '7200');
  await expect.poll(async () => (await savedSettings())?.temp).toBe(7200);
  expect(await savedSettings()).not.toHaveProperty('tint');
  await openFile(fixture('opaque.jpg'));
  await openFile(file);
  await expectWhiteBalance(kelvin(7200), '+10');

  await enter('Exposure', '1');
  await slider('Temp').dblclick({ position: { x: 20, y: 8 } });
  await expect.poll(async () => 'temp' in ((await savedSettings()) ?? { temp: 0 })).toBe(false);
  await openFile(fixture('opaque.jpg'));
  await writeSidecar('d55.dng', { temp: 0, tint: 400 });
  await openFile(file);
  await expectWhiteBalance(kelvin(2000), '+150');
});

const lightMenu = () => page.getByRole('combobox', { name: 'White balance' });
const expectLight = (name) => expect(lightMenu().locator('option:checked')).toHaveText(name);

test('picking a light source sets Temp and Tint as one Step, and the menu follows them', async () => {
  await showModule('Basic');
  const file = await writeDng('d55.dng', ...d55Dng);
  await openFile(file);
  await expectLight('As Shot');
  await expect(lightMenu().locator('option')).toHaveText(['As Shot', 'Daylight', 'Cloudy', 'Shade', 'Tungsten', 'Fluorescent', 'Flash', 'Custom']);
  await expect(lightMenu().locator('option:disabled')).toHaveText(['Custom']);
  const asShot = await greyPatch();

  await lightMenu().selectOption('Tungsten');
  await expectWhiteBalance(kelvin(2850), '0');
  await expect.poll(greyPatch).not.toEqual(asShot);
  await undoButton().click();
  await expectWhiteBalance(kelvin(5502), '+10');
  await expectLight('As Shot');
  await expect.poll(greyPatch).toEqual(asShot);
  await expect(undoButton()).toBeDisabled();
  await redoButton().click();
  await expectWhiteBalance(kelvin(2850), '0');
  await expectLight('Tungsten');

  for (const label of ['Temp', 'Tint']) {
    await slider(label).press('ArrowUp');
    await expectLight('Custom');
    await slider(label).press('ArrowDown');
    await expectLight('Tungsten');
  }
  // By the keyboard: letters pick the entry that starts with them, without its R entering Crop mode as an R by itself does.
  await removeButton('Basic').focus();
  await page.keyboard.press('Tab');
  await expect(eyedropper()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(lightMenu()).toBeFocused();
  const cropButton = page.getByRole('button', { name: 'Crop', exact: true });
  await page.keyboard.type('fluor');
  await expectWhiteBalance(kelvin(3800), '+21');
  await expect(cropButton).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(1100); // by then it's a new word
  for (const pressed of ['true', 'false']) {
    await page.keyboard.press('r');
    await expect(cropButton).toHaveAttribute('aria-pressed', pressed);
  }
  await undoButton().click();
  await expectLight('Tungsten');
  await enter('Tint', '3');
  await expectLight('Custom');
  await lightMenu().selectOption('As Shot');
  await expectWhiteBalance(kelvin(5502), '+10');
  await expect.poll(greyPatch).toEqual(asShot);

  // The Sidecar is the same as when the values are typed.
  const saved = async () => (await sidecarOf('d55.dng').catch(() => null))?.developSettings;
  await enter('Temp', '7500');
  await expectLight('Shade');
  await expect.poll(async () => (await saved())?.temp).toBe(7500);
  const typed = await saved();
  await lightMenu().selectOption('Tungsten');
  await expect.poll(async () => (await saved())?.temp).toBe(2850);
  await lightMenu().selectOption('Shade');
  await expect.poll(saved).toEqual(typed);
  await openFile(fixture('opaque.jpg'));
  await openFile(file);
  await expectLight('Shade');
  await removeButton('Basic').click();
  await expandModuleOf('Temp');
  await expectLight('As Shot');
});

test('only a raw with colours has the menu of light sources, which fits the narrowest Inspector', async () => {
  await showModule('Basic');
  await expect(lightMenu()).toHaveCount(0);
  const raw = await writeDng('d55.dng', ...d55Dng);
  const grey = await writeDng('grey.dng', { width: 400, height: 300 }, () => [20000]);
  for (const other of [fixture('opaque.jpg'), grey]) {
    await openFile(raw);
    await expect(lightMenu()).toBeVisible();
    await openFile(other);
    await expect(lightMenu()).toHaveCount(0);
  }

  await openFile(raw);
  await dragInspectorEdge(500);
  expect(await inspectorWidth()).toBe(280);
  const [menu, row] = [await lightMenu().boundingBox(), await page.locator('.adjustment').filter({ has: slider('Temp') }).boundingBox()];
  expect([menu.x, menu.width]).toEqual([row.x, row.width]);
  expect(menu.y + menu.height).toBeLessThanOrEqual(row.y);
});

test('at As Shot every Adjustment, Dehaze included, gives the pixels it gave before raws had Kelvin', async () => {
  // Smooth colours with some noise, from black to past white.
  const file = buildDng({ width: 64, height: 48, ...rawLevels }, (x, y) =>
    sensorValues([x * 4, y * 5, 250 - x * 2 - y].map((level, c) => level + ((x * 7 + y * 13 + c * 5) % 11))).map((value) => Math.min(value, 16000)));
  const changes = {
    exposure: 30, contrast: 25, highlights: -40, shadows: 50, whites: 20, blacks: -15, vibrance: 40, saturation: -20, texture: 20, clarity: 30, dehaze: 50,
    sharpeningAmount: 60, sharpeningRadius: 15, noiseReductionLuminance: 40, noiseReductionColor: 40, vignetteAmount: -30, grainAmount: 20,
  };
  for (const settings of [{}, { dehaze: 100 }, { dehaze: -60 }, changes]) {
    const now = await exportedLevels(file, settings, 'photo.dng');
    const before = await exportedLevels(file, { ...settings, temp: 0, tint: 0 }, 'photo.dng', false);
    expect(now.levels.findIndex((level, i) => level !== before.levels[i])).toBe(-1);
  }
});

test("Dehaze takes the haze to have a raw's new white balance too, so a flat haze keeps its colour", async () => {
  const file = buildDng(...d55Dng);
  const warm = { ...undetailed, temp: 8000, tint: 30 };
  const { levels: plain } = await exportedLevels(file, warm, 'photo.dng');
  const { levels: dehazed } = await exportedLevels(file, { ...warm, dehaze: 100 }, 'photo.dng');
  expect(plain[0]).toBeGreaterThan(plain[2] + 15);
  expectClose(dehazed.slice(0, 4), plain.slice(0, 4), 1);
});

test('a raw that cannot be read says why and keeps the current Document', async () => {
  await recordErrorBoxes();
  await openFile(fixture('opaque.jpg'));
  await enter('Exposure', '1');
  const jpegXl = "it's a DNG compressed with JPEG XL, which Magenta can't read yet.";
  const layout = "its camera's sensor layout isn't supported.";
  const refused = [
    [{ tags: { 259: [SHORT, [52546]] } }, [0, 0, 0], jpegXl],
    [{ tags: { 259: [SHORT, [52546]], 271: [ASCII, 'Apple'] } }, [0, 0, 0], `${jpegXl} On iPhone, set Settings → Camera → Formats → Pro Default to JPEG Lossless.`],
    [{ tags: { 50721: null, 50728: null } }, [0, 0, 0, 0], layout], // four colours
    [{ tags: { 50721: null } }, [0, 0, 0], "Magenta doesn't know this camera's colours yet. Converting it to DNG with Adobe DNG Converter may help."],
    [{ tags: { 273: [LONG, [1e6]] } }, [0, 0, 0], undefined], // its strip is past the end of the file
  ];
  for (const [i, [options, pixel]] of refused.entries()) {
    await stubOpenDialog(await writeDng(`${i}.dng`, { width: 64, height: 64, ...options }, () => pixel));
    await clickFileOpen();
    await expect.poll(async () => (await errorBoxes()).length).toBe(i + 1);
  }

  expect(await errorBoxes()).toEqual(refused.map(([, , reason], i) => openFailedError(`${i}.dng`, reason)));
  await expect(openingNote()).toBeEmpty();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(exposureBox()).toHaveValue('+1.00');
  const [r, , b] = await canvasPixel(-100, 0); // still opaque.jpg's orange half
  expect(r).toBeGreaterThan(200);
  expect(b).toBeLessThan(100);
});

// Copies a fixture into this test's folder, for tests that could damage it or look for files next to it.
async function copyFixture(name, newName = name) {
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.copyFile(fixture(name), inFolder(newName));
  return inFolder(newName);
}

const filesInFolder = async () => (await fs.readdir(test.info().outputDir)).sort();

test('File → Export… is enabled only while a Document is open', async () => {
  expect(await fileExportEnabled()).toBe(false);

  await openPatches();
  await expect.poll(fileExportEnabled).toBe(true);

  await page.reload();
  expect(await fileExportEnabled()).toBe(false);
  await stubSaveDialog(inFolder('exported.png'));
  await clickFileExport(); // the page ignores it too
  await page.waitForTimeout(500); // long enough for the dialog to have been asked for
  expect(await saveDialogCalls()).toEqual([]);
});

test("the save dialog starts in the original's folder, with the next free name and the original's format first", async () => {
  const jpeg = { name: 'JPEG', extensions: ['jpg', 'jpeg'] };
  const png = { name: 'PNG', extensions: ['png'] };
  await openFile(await copyFixture('opaque.jpg', 'beach.jpg'));
  await fs.writeFile(inFolder('beach-edited.jpg'), 'taken');

  await stubSaveDialog(null);
  await clickFileExport();

  await expect.poll(async () => (await saveDialogCalls())[0]).toEqual({
    defaultPath: inFolder('beach-edited-2.jpg'),
    filters: [jpeg, png],
    properties: ['showOverwriteConfirmation'], // or Linux replaces files without asking
  });

  await openFile(await copyFixture('patches.png'));
  await stubSaveDialog(null);
  await clickFileExport();
  await expect.poll(async () => (await saveDialogCalls())[0]?.filters).toEqual([png, jpeg]);
});

test('cancelling the save dialog writes nothing, and Export can be started again', async () => {
  await recordErrorBoxes();
  await openFile(await copyFixture('opaque.jpg'));

  await exportTo(null);

  expect(await filesInFolder()).toEqual(['opaque.jpg']);
  expect(await errorBoxes()).toEqual([]);
  await exportTo(inFolder('exported.jpg'));
  expect(await filesInFolder()).toEqual(['exported.jpg', 'opaque.jpg']);
});

test("the final name's extension decides the format, and an unknown one gets the original's added", async () => {
  await openFile(await copyFixture('opaque.jpg'));

  await exportTo(inFolder('a.PNG'));
  await exportTo(inFolder('b.webp'));
  await exportTo(inFolder('c'));

  expect(await filesInFolder()).toEqual(['a.PNG', 'b.webp.jpg', 'c.jpg', 'opaque.jpg']);
  expect((await readImage(inFolder('a.PNG'))).format).toBe('PNG');
  expect((await readImage(inFolder('b.webp.jpg'))).format).toBe('JPEG');
  expect((await readImage(inFolder('c.jpg'))).format).toBe('JPEG');
});

test('after a damaged file fails to open, Export still uses the Document that stayed open', async () => {
  await recordErrorBoxes();
  await openFile(await copyFixture('opaque.jpg', 'beach.jpg'));
  await stubOpenDialog(fixture('corrupt.png'));
  await clickFileOpen();
  await expect.poll(errorBoxes).toHaveLength(1);

  await exportTo(inFolder('exported.jpg'));

  expect((await saveDialogCalls())[0].defaultPath).toBe(inFolder('beach-edited.jpg'));
  expect((await readImage(inFolder('exported.jpg'))).size).toEqual([400, 300]);
});

const originalRefused = { title: 'Choose another name', content: "Export can't replace the original photo." };

test("choosing the original photo is refused, even through a link, and the dialog reopens", async () => {
  await recordErrorBoxes();
  const original = await copyFixture('opaque.jpg', 'beach.jpg');
  const bytes = await fs.readFile(original);
  // Windows lets only administrators, or anyone in Developer Mode, make symbolic links.
  const symlinked = await fs.symlink(original, inFolder('link.jpg')).then(
    () => true,
    (error) => {
      if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      return false;
    },
  );
  await fs.link(original, inFolder('hard-link.jpg'));
  await openFile(original);
  // 'beach' becomes beach.jpg. BEACH.JPG is the same file where the disk ignores case, as on macOS and Windows.
  const ignoresCase = await fs.stat(inFolder('BEACH.JPG')).then(() => true, () => false);
  const names = ['beach.jpg', ...(symlinked ? ['link.jpg'] : []), 'hard-link.jpg', 'beach', ...(ignoresCase ? ['BEACH.JPG'] : [])];

  await stubSaveDialog(...names.map(inFolder), inFolder('exported.jpg'));
  await clickFileExport();

  await expect.poll(async () => (await saveDialogCalls()).length).toBe(names.length + 1);
  await expect.poll(fileExportEnabled).toBe(true);
  expect(await errorBoxes()).toEqual(names.map(() => originalRefused));
  expect(await fs.readFile(original)).toEqual(bytes);
  expect(await filesInFolder()).toEqual(['beach.jpg', 'exported.jpg', 'hard-link.jpg', ...(symlinked ? ['link.jpg'] : [])]);
});

test('an added extension that leads to a taken name asks before replacing it', async () => {
  await openFile(await copyFixture('opaque.jpg'));
  await fs.writeFile(inFolder('taken.webp.jpg'), 'someone else');
  // Answers "Cancel" the first time and "Replace" the second.
  await electronApp.evaluate(({ dialog }) => {
    globalThis.questions = [];
    dialog.showMessageBox = async (_win, options) => {
      globalThis.questions.push(options);
      return { response: options.buttons.indexOf(globalThis.questions.length === 1 ? 'Cancel' : 'Replace') };
    };
  });

  await stubSaveDialog(inFolder('taken.webp'), null);
  await clickFileExport();
  await expect.poll(async () => (await saveDialogCalls()).length).toBe(2); // reopened after "Cancel"
  expect(await fs.readFile(inFolder('taken.webp.jpg'), 'utf8')).toBe('someone else');

  await exportTo(inFolder('taken.webp'));
  expect((await readImage(inFolder('taken.webp.jpg'))).format).toBe('JPEG');
  const questions = await electronApp.evaluate(() => globalThis.questions);
  expect(questions).toHaveLength(2);
  expect(questions[0].message).toContain('taken.webp.jpg');

  // The system has already asked about a name that was chosen as it is.
  await exportTo(inFolder('taken.webp.jpg'));
  expect(await electronApp.evaluate(() => globalThis.questions.length)).toBe(2);
});

const exportFailedError = (name, reason) => ({
  title: "Couldn't export photo",
  content: `Couldn't export ${name}: ${reason}`,
});

test('a failed write shows the reason, keeps the file that was there and leaves no temporary file', async () => {
  test.skip(process.platform === 'win32', 'folders have no read-only mode there');
  await recordErrorBoxes();
  await openPatches();
  await fs.mkdir(inFolder('locked'), { recursive: true });
  await fs.writeFile(inFolder('locked/exported.png'), 'earlier export');
  await fs.chmod(inFolder('locked'), 0o555);

  try {
    await exportTo(inFolder('locked/exported.png'));

    const reason = "you don't have permission to save in that folder.";
    expect(await errorBoxes()).toEqual([exportFailedError('patches.png', reason)]);
    expect(await fs.readdir(inFolder('locked'))).toEqual(['exported.png']);
    expect(await fs.readFile(inFolder('locked/exported.png'), 'utf8')).toBe('earlier export');
  } finally {
    await fs.chmod(inFolder('locked'), 0o755);
  }

  await exportTo(inFolder('exported.png')); // exporting still works
  expect((await readImage(inFolder('exported.png'))).format).toBe('PNG');
});

test('running out of graphics memory during an Export shows the reason and writes nothing', async () => {
  await recordErrorBoxes();
  await openFile(await copyFixture('patches.png'));
  // A real shortage can't be caused reliably, so fake the GPU's report of one.
  await page.evaluate(() => {
    GPUDevice.prototype.popErrorScope = async () => new GPUOutOfMemoryError('faked by the test');
  });

  await exportTo(inFolder('exported.png'));

  const reason = "there isn't enough graphics memory (VRAM) to export this photo.";
  expect(await errorBoxes()).toEqual([exportFailedError('patches.png', reason)]);
  expect(await filesInFolder()).toEqual(['patches.png']);
});

// Holds the next Export at `stage` until finishExport(): while the save dialog is open, or while encoding.
async function holdExport(stage) {
  if (stage === 'the save dialog is open') {
    await electronApp.evaluate(({ dialog }) => {
      const show = dialog.showSaveDialog;
      dialog.showSaveDialog = async (...args) => {
        await new Promise((resolve) => (globalThis.finishExport = resolve));
        return show(...args);
      };
    });
  } else {
    await page.evaluate(() => {
      const encode = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = async function (...args) {
        OffscreenCanvas.prototype.convertToBlob = encode;
        const blob = await encode.apply(this, args);
        await new Promise((resolve) => (globalThis.finishExport = resolve));
        return blob;
      };
    });
  }
}

// Whichever process is holding it.
async function finishExport() {
  const release = () => globalThis.finishExport?.();
  await expect
    .poll(async () => {
      const held = () => Boolean(globalThis.finishExport);
      return (await electronApp.evaluate(held)) || (await page.evaluate(held));
    })
    .toBe(true);
  await electronApp.evaluate(release);
  await page.evaluate(release);
}

const exportButton = () => page.getByRole('button', { name: /^Export(ing…)?$/ });
const exportStatus = () => page.locator('#export-status'); // the Toolbar note is a status too
const revealButton = () => page.getByRole('button', { name: /^Show in/ });

for (const stage of ['the save dialog is open', 'it is being encoded']) {
  test(`opening another photo while ${stage} exports the first one`, async () => {
    await openPatches();
    await enter('Exposure', '-1');
    const grey = await greyPatch();
    await stubSaveDialog(inFolder('exported.png'));
    await holdExport(stage);
    await exportButton().click();
    await expect(exportButton()).toBeDisabled();

    await openFile(fixture('large.jpg'));
    await enter('Exposure', '3');
    await expect(exportButton()).toBeDisabled();
    if (stage === 'it is being encoded') await expect(exportButton()).toHaveText('Exporting…');
    await finishExport();

    await expect(exportStatus()).toHaveText('Exported exported.png');
    const exported = await readImage(inFolder('exported.png'));
    expect(exported.size).toEqual([400, 300]);
    expectClose(await exported.pixel(100, 75), grey, 2);
    // The photo that was opened meanwhile can be exported too.
    await exportTo(inFolder('second.jpg'));
    expect((await readImage(inFolder('second.jpg'))).size).toEqual([1600, 1200]);
  });
}

test('moving a slider during an Export does not change the exported file', async () => {
  await openPatches();
  const grey = await greyPatch();
  await stubSaveDialog(inFolder('exported.png'));
  await holdExport('it is being encoded');
  await exportButton().click();
  await expect(exportButton()).toHaveText('Exporting…');

  await enter('Exposure', '3');
  await finishExport();

  await expect(exportStatus()).toHaveText('Exported exported.png');
  expectClose(await (await readImage(inFolder('exported.png'))).pixel(100, 75), grey, 2);
});

test('the Export button is disabled without a Document and while an Export runs, then says what was exported', async () => {
  await electronApp.evaluate(({ shell }) => {
    globalThis.revealed = [];
    shell.showItemInFolder = (filePath) => globalThis.revealed.push(filePath);
  });
  await expect(exportButton()).toBeDisabled();
  await openPatches();
  await expect(exportButton()).toBeEnabled();
  await expect(revealButton()).toBeHidden();

  await stubSaveDialog(inFolder('exported.png'));
  await holdExport('it is being encoded');
  await exportButton().click();

  await expect(exportButton()).toHaveText('Exporting…');
  await expect(exportButton()).toBeDisabled();
  expect(await fileExportEnabled()).toBe(false);
  await finishExport();
  await expect(exportStatus()).toHaveText('Exported exported.png');
  await expect(exportButton()).toHaveText('Export');
  await expect(exportButton()).toBeEnabled();
  expect(await fileExportEnabled()).toBe(true);

  await expect(revealButton()).toHaveText(process.platform === 'darwin' ? 'Show in Finder' : 'Show in folder');
  await revealButton().click();
  await expect.poll(() => electronApp.evaluate(() => globalThis.revealed)).toEqual([inFolder('exported.png')]);

  await page.reload();
  await expect(exportButton()).toBeDisabled();
  await expect(revealButton()).toBeHidden();
});

test('the exported line stays until the next Export starts or another photo opens', async () => {
  await openPatches();
  await exportTo(inFolder('exported.png'));
  await enter('Exposure', '1');
  await exportTo(null); // cancelled
  await expect(exportStatus()).toHaveText('Exported exported.png');

  await stubSaveDialog(inFolder('second.png'));
  await holdExport('it is being encoded');
  await exportButton().click();
  await expect(exportButton()).toHaveText('Exporting…');
  await expect(exportStatus()).toHaveText('');
  await expect(revealButton()).toBeHidden();
  await finishExport();
  await expect(exportStatus()).toHaveText('Exported second.png');

  await openFile(fixture('opaque.jpg'));
  await expect(exportStatus()).toHaveText('');
  await expect(revealButton()).toBeHidden();
});

const histogramTab = (name) => page.getByRole('tablist', { name: 'Histogram channels' }).getByRole('tab', { name, exact: true });
const histogramTabs = ['All channels', 'Luminance', 'Red', 'Green', 'Blue'];

// The colour the Histogram is drawn in at its bottom row, in the column of its tallest bar.
function peakColour() {
  return page.evaluate(() => {
    const surface = document.getElementById('histogram');
    const context = surface.getContext('2d');
    const { data, width, height } = context.getImageData(0, 0, surface.width, surface.height);
    let best = 0;
    let bestTop = height;
    for (let x = 0; x < width; x++) {
      let y = 0;
      while (y < height && data[(y * width + x) * 4 + 3] === 0) y++;
      if (y < bestTop) [best, bestTop] = [x, y];
    }
    return Array.from(context.getImageData(best, height - 1, 1, 1).data.slice(0, 3));
  });
}

test('the Histogram tabs are disabled until a photo opens, start on All, and move with the arrow keys', async () => {
  for (const name of histogramTabs) await expect(histogramTab(name)).toBeDisabled();
  await expect(histogramTab('All channels')).toHaveAttribute('aria-selected', 'true');

  await openPatches();
  for (const name of histogramTabs) await expect(histogramTab(name)).toBeEnabled();

  await histogramTab('All channels').focus();
  await page.keyboard.press('ArrowRight');
  await expect(histogramTab('Luminance')).toBeFocused();
  await expect(histogramTab('Luminance')).toHaveAttribute('aria-selected', 'true');
  await expect(histogramTab('All channels')).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft'); // wraps round to the last
  await expect(histogramTab('Blue')).toBeFocused();
  await expect(histogramTab('Blue')).toHaveAttribute('aria-selected', 'true');
});

for (const [colour, fill] of [['Red', '#ff0000'], ['Green', '#00ff00'], ['Blue', '#0000ff']]) {
  test(`for a pure ${colour.toLowerCase()} photo, the ${colour} tab shows a bar at the white end and the others at the black end`, async () => {
    await openDrawn(`${colour}.png`, [[0, 0, 400, 300, fill]]);
    await countedColumns();
    for (const channel of ['Red', 'Green', 'Blue']) {
      await histogramTab(channel).click();
      const expected = channel === colour ? { black: 0, white: 1, between: false } : { black: 1, white: 0, between: false };
      expect(ends(await histogramColumns())).toEqual(expected);
    }
  });
}

test('the Lum tab shows one grey graph of the luminance', async () => {
  await openDrawn('grey.png', [[0, 0, 400, 300, '#404040']]);
  await countedColumns();
  await histogramTab('Luminance').click();

  expect(peak(await histogramColumns())).toBeCloseTo(0x40 / 255, 1);
  const [r, g, b] = await peakColour();
  expect(r).toBeGreaterThan(0);
  expect([g, b]).toEqual([r, r]);
});

test('an Adjustment updates the selected tab, and another tab then shows its up-to-date graph', async () => {
  await openDrawn('grey.png', [[0, 0, 400, 300, '#404040']]);
  await countedColumns();
  await histogramTab('Red').click();
  const before = peak(await histogramColumns());

  await enter('Exposure', '+1.00');
  await expect.poll(async () => peak(await histogramColumns())).toBeGreaterThan(before + 0.1);
  const red = await histogramColumns();

  await histogramTab('Green').click();
  expect(await histogramColumns()).toEqual(red); // a grey photo's channels are all the same
});

test('the chosen Histogram tab stays after opening another photo', async () => {
  await openPatches();
  await histogramTab('Luminance').click();
  await openFile(fixture('opaque.jpg'));

  await expect(histogramTab('Luminance')).toHaveAttribute('aria-selected', 'true');
});

test('in the smallest window the Histogram fits, the Adjustments scroll, and Export stays visible', async () => {
  await showAllModules();
  await openPatches();
  await exportTo(inFolder(`${'a-very-long-name-'.repeat(10)}.png`));
  await changeWindow({ size: [800, 500] }); // the minimum size set in src/main/main.js

  // Scrolled to the top of the list, the whole Tone Curve can be seen at once.
  await page.getByRole('heading', { name: 'Tone Curve' }).evaluate((heading) => heading.scrollIntoView());
  await expect(curveGraph()).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('heading', { name: 'Tone Curve' })).toBeInViewport({ ratio: 1 });
  for (const name of curveTabs) await expect(curveTab(name)).toBeInViewport({ ratio: 1 });
  await slider('Saturation').scrollIntoViewIfNeeded();
  // Every Adjustment is one line of text, with its label, slider and number box side by side.
  for (const row of await page.locator('.inspector .adjustment:visible').all()) expect((await row.boundingBox()).height).toBeLessThan(26);

  await expect(histogram()).toBeInViewport({ ratio: 1 });
  for (const name of histogramTabs) await expect(histogramTab(name)).toBeInViewport({ ratio: 1 });
  await expect(slider('Saturation')).toBeInViewport({ ratio: 1 });
  await expect(exportButton()).toBeInViewport({ ratio: 1 });
  await expect(revealButton()).toBeInViewport({ ratio: 1 }); // not pushed out by the long name
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);

  // The Inspector's tabs stay put, and nothing in the Module library is cut off at the side.
  await inspectorTab('Modules').click();
  for (const name of ['Main', 'Modules']) await expect(inspectorTab(name)).toBeInViewport({ ratio: 1 });
  expect(await page.locator('#modules-panel').evaluate((panel) => panel.scrollWidth - panel.clientWidth)).toBe(0);
});

// Both are stored as 400×300 and turned a quarter clockwise by their EXIF, like a photo taken in portrait.
async function writeRotated(name) {
  const [source, withExif] = name.endsWith('.png') ? ['patches.png', pngWithExif] : ['opaque.jpg', jpegWithExif];
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder(name), withExif(await fs.readFile(fixture(source)), buildExif({ width: 400, height: 300 })));
  return inFolder(name);
}

for (const original of ['portrait.jpg', 'portrait.png']) {
  for (const exportedName of ['exported.jpg', 'exported.png']) {
    test(`${original} exported to ${exportedName} is upright and keeps its EXIF`, async () => {
      await openFile(await writeRotated(original));
      const upright = await readImage(inFolder(original));
      await fs.rm(inFolder(original)); // its EXIF was read along with it

      await exportTo(inFolder(exportedName));

      const exported = await readImage(inFolder(exportedName));
      expect(exported.size).toEqual([300, 400]);
      for (const [x, y] of [[75, 100], [225, 100], [75, 300], [225, 300]]) {
        expectClose(await exported.pixel(x, y), await upright.pixel(x, y), 4);
      }
      // The whole block, with its date, camera, lens and GPS, but describing the new file and without the thumbnail.
      const exif = buildExif({ orientation: 1, width: 300, height: 400, colorSpace: 1, thumbnail: false });
      expect((await fs.readFile(inFolder(exportedName))).includes(exif)).toBe(true);
    });
  }
}

test('a photo with malformed EXIF still exports, without it', async () => {
  const malformed = buildExif({ orientation: 1 });
  malformed.writeUInt32LE(5000, 4); // its first directory is outside the block
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder('photo.jpg'), jpegWithExif(await fs.readFile(fixture('opaque.jpg')), malformed));
  await openFile(inFolder('photo.jpg'));

  await exportTo(inFolder('exported.jpg'));

  expect((await readImage(inFolder('exported.jpg'))).size).toEqual([400, 300]);
  expect((await fs.readFile(inFolder('exported.jpg'))).includes('Exif')).toBe(false);
});

const cameraInfo = () => page.locator('#camera-info');
const photoSize = () => page.locator('#photo-size');

test('the camera info and upright size show under the Histogram, and only the size without camera EXIF', async () => {
  await expect(cameraInfo()).toHaveText('');
  await expect(photoSize()).toHaveText('');

  await openFile(await writeRotated('portrait.jpg'));
  await expect(cameraInfo()).toHaveText('ISO 100   35 mm   ƒ/2.8   1/250 sec');
  await expect(photoSize()).toHaveText('300\u202f×\u202f400 px'); // upright

  await openFile(fixture('patches.png')); // a PNG
  await expect(cameraInfo()).toHaveText('');
  await expect(photoSize()).toHaveText('400\u202f×\u202f300 px');

  const malformed = buildExif({ orientation: 1 });
  malformed.writeUInt32LE(5000, 4); // its first directory is outside the block
  await fs.writeFile(inFolder('malformed.jpg'), jpegWithExif(await fs.readFile(fixture('opaque.jpg')), malformed));
  await openFile(inFolder('malformed.jpg'));
  await expect(cameraInfo()).toHaveText('');
  await expect(photoSize()).toHaveText('400\u202f×\u202f300 px');
});

// RGB readout

const rgbReadout = () => page.locator('#rgb-readout');

// Moves the cursor to an offset (in CSS px) from the Canvas's centre. A 400×300 photo shows at 100%, so it's over
// photo pixel (200 + dx, 150 + dy).
async function hover(dx, dy) {
  const { x, y, width, height } = await page.locator('#document-canvas').boundingBox();
  await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy);
}

// The readout's three percentages, as written.
async function readoutValues() {
  return (await rgbReadout().textContent()).match(/\d+\.\d/g);
}

// The percentages an exported file's RGBA `pixel` gives, as the readout writes them.
const percentages = (pixel) => pixel.slice(0, 3).map((level) => ((level / 255) * 100).toFixed(1));

test('hovering a patch of known colour shows its RGB percentages beside the size, and the camera info stays', async () => {
  await openFile(await writeRotated('portrait.jpg'));
  await expect(rgbReadout()).toBeHidden();
  await hover(0, 0);
  await expect(rgbReadout()).toBeVisible();
  await expect(cameraInfo()).toHaveText('ISO 100   35 mm   ƒ/2.8   1/250 sec');
  await expect(cameraInfo()).toBeVisible();

  await openDrawn('known.png', [[0, 0, 400, 300, '#73665f']]); // 115, 102, 95
  await hover(0, 0);
  await expect(rgbReadout()).toHaveText('R \u200745.1 %  G \u200740.0 %  B \u200737.3 %');
  await expect(photoSize()).toHaveText('400\u202f×\u202f300 px');
});

test('a long size and the RGB values fit side by side in the narrowest Inspector, and a longer size is cut before them', async () => {
  await dragInspectorEdge(2000);
  expect(await inspectorWidth()).toBe(280);
  await openDrawn('wide.png', [[0, 0, 11656, 1000, '#ffffff']], [11656, 1000]);
  await hover(0, 0);
  await expect(rgbReadout()).toHaveText('R 100.0 %  G 100.0 %  B 100.0 %');
  const isCut = (line) => line.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect([await isCut(photoSize()), await isCut(rgbReadout())]).toEqual([false, false]);
  const [size, readout, info] = [await photoSize().boundingBox(), await rgbReadout().boundingBox(), await page.locator('.histogram-info').boundingBox()];
  expect(readout.x).toBeGreaterThan(size.x + size.width);
  expect(readout.x + readout.width).toBeLessThanOrEqual(info.x + info.width);

  await photoSize().evaluate((line) => (line.textContent = '123456\u202f×\u202f123456 px')); // longer than any photo that opens
  expect([await isCut(photoSize()), await isCut(rgbReadout())]).toEqual([true, false]);
  expect(await rgbReadout().boundingBox()).toEqual(readout);
});

test('leaving the photo, or hovering a fully transparent pixel, hides the RGB values', async () => {
  // portrait.jpg is 300×400 upright, so it shows at 100% with its centre over the Canvas's centre.
  await openFile(await writeRotated('portrait.jpg'));
  await hover(0, 0);
  await expect(rgbReadout()).toBeVisible();

  await hover(-250, 0); // the empty Canvas beside the photo
  await expect(rgbReadout()).toBeHidden();
  await expect(photoSize()).toBeVisible();

  await hover(0, 0);
  await expect(rgbReadout()).toBeVisible();
  await page.mouse.move(5, 5); // off the Canvas
  await expect(rgbReadout()).toBeHidden();

  await openDrawn('half.png', [[200, 0, 200, 300, '#3050a0']]); // the left half fully transparent
  await hover(100, 0);
  await expect(rgbReadout()).toBeVisible();
  await hover(-100, 0);
  await expect(rgbReadout()).toBeHidden();
});

test('changing an Adjustment while hovering updates the values', async () => {
  await showModule('Basic'); // before hovering, as clicking its header moves the mouse
  await openPatches();
  await hover(-100, -75); // the grey patch
  await expect(rgbReadout()).toBeVisible();
  const before = await readoutValues();

  await enter('Exposure', '1');
  await expect.poll(readoutValues).not.toEqual(before);
  const [r] = await readoutValues();
  expect(Number(r)).toBeGreaterThan(Number(before[0]));
});

test('the values match the same pixel in an exported PNG, with every Adjustment changed', async () => {
  await openPatches();
  const changes = [['Temp', '40'], ['Tint', '-30'], ['Exposure', '-0.7'], ['Contrast', '25'], ['Highlights', '-30'], ['Shadows', '40'], ['Whites', '30'], ['Blacks', '-20'], ['Vibrance', '50'], ['Saturation', '-40'], ['Texture', '60'], ['Clarity', '40'], ['Dehaze', '30'], ['Sharpening Amount', '80'], ['Sharpening Radius', '2.0'], ['Noise Reduction Luminance', '60'], ['Noise Reduction Color', '50'], ['Vignette Amount', '-60'], ['Vignette Midpoint', '30'], ['Vignette Roundness', '40'], ['Vignette Feather', '70'], ['Grain Amount', '30'], ['Grain Size', '100'], ['Grain Roughness', '70']];
  for (const [label, text] of changes) {
    await enter(label, text);
  }
  await changePointCurve();
  await changeChannelCurves();
  await exportTo(inFolder('exported.png'));
  const png = await readImage(inFolder('exported.png'));

  // One point in each patch, and a corner the Vignette darkens.
  for (const [dx, dy] of [[-100, -75], [100, -75], [-100, 75], [100, 75], [-195, -145]]) {
    await hover(dx, dy);
    const expected = percentages(await png.pixel(200 + dx, 150 + dy));
    await expect.poll(readoutValues, `at ${dx}, ${dy}`).toEqual(expected);
  }
});

test('the Histogram counts every pixel at the level an exported PNG has it', async () => {
  // Straight from the pipeline, as the drawn bars don't show one pixel in thousands. The Vignette and Grain give nearly
  // every pixel its own value, by its place in the photo.
  const photo = (await fs.readFile(fixture('large.jpg'))).toString('base64');
  const [counted, exported] = await page.evaluate(async (base64) => {
    const { createPipeline } = await import('./pipeline.js');
    const { decode } = await import('./decode.js');
    const { defaultDevelopSettings } = await import('./adjustments.js');
    const pipeline = await createPipeline();
    const photo = await pipeline.load(await decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), 'photo.jpg'));
    const whole = { x: 0, y: 0, width: photo.width, height: photo.height };
    const developSettings = { ...defaultDevelopSettings(), vignetteAmount: -60, grainAmount: 30 };
    const { red, green, blue } = await pipeline.histogram(photo, whole, developSettings);

    const bitmap = await createImageBitmap(new Blob([await pipeline.export(photo, whole, developSettings, 'image/png')]));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const levels = [0, 1, 2].map(() => new Array(256).fill(0));
    context.getImageData(0, 0, bitmap.width, bitmap.height).data.forEach((level, i) => i % 4 < 3 && levels[i % 4][level]++);
    return [[red, green, blue].map((counts) => [...counts]), levels];
  }, photo);
  expect(counted).toEqual(exported);
});

// The page's own pipeline with every Adjustment changed, on a noisy photo with see-through pixels, for `inPage` to use.
const withPipeline = (inPage) => page.evaluate(`(async () => {
  const { createPipeline } = await import('./pipeline.js');
  const { decode } = await import('./decode.js');
  const { adjustmentsFor, defaultDevelopSettings } = await import('./adjustments.js');
  const { flip, straighten, turn, wholePhoto } = await import('./crop.js');
  const pipeline = await createPipeline();
  // As a PNG, or as the float pixels of a ProPhoto RGB TIFF.
  const load = async (width, height, isFloat = false) => {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    const image = context.createImageData(width, height);
    let seed = 1;
    for (let i = 0; i < image.data.length; i++) {
      seed = (seed * 48271) % 2147483647;
      image.data[i] = i % 4 < 3 || seed % 3 === 0 ? seed >> 8 : 255; // a third of the pixels are see-through
    }
    if (isFloat) {
      const matrix = [2.0341, -0.7273, -0.3066, -0.2288, 1.2317, -0.0029, -0.0086, -0.1533, 1.1614];
      return pipeline.load({ width, height, pixels: Float16Array.from(image.data, (level) => level / 255), matrix, orientation: 1 });
    }
    context.putImageData(image, 0, 0);
    return pipeline.load(await decode(await context.canvas.convertToBlob(), 'photo.png'));
  };
  const changed = Object.fromEntries(adjustmentsFor().map(({ key, min, max }) => [key, Math.round((min + 2 * max) / 3)]));
  const everything = { ...defaultDevelopSettings(), ...changed, redCurve: [[0, 10], [128, 178], [250, 255]] };
  const exported = async (photo, crop, settings) => {
    const bitmap = await createImageBitmap(new Blob([await pipeline.export(photo, crop, settings, 'image/png')]), { premultiplyAlpha: 'none' });
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  };
  return (${inPage})({ pipeline, load, everything, defaults: defaultDevelopSettings(), exported, decode, flip, straighten, turn, wholePhoto });
})()`);

test('a straightened, turned and flipped photo has the same pixels in an exported PNG, the Histogram and the RGB readout', async () => {
  const differences = await withPipeline(async ({ pipeline, load, everything, defaults, exported, flip, straighten, turn, wholePhoto }) => {
    const found = [];
    for (const [width, height, readEach, isFloat] of [[33, 24, true], [900, 601, false], [33, 24, true, true], [900, 601, false, true]]) {
      const photo = await load(width, height, isFloat);
      for (const angle of [-450, 7, 123]) {
        for (const settings of [defaults, everything]) {
          const crop = straighten(flip(turn(wholePhoto(photo), photo), photo), angle, null, photo);
          const { data } = await exported(photo, crop, settings);
          const counted = await pipeline.histogram(photo, crop, settings);
          // By alpha, as the Histogram counts. An opaque pixel's levels are exact in a PNG; a see-through one's can be one off.
          const opaque = [0, 1, 2].map(() => new Array(256).fill(0));
          let alpha = 0;
          for (let i = 0; i < data.length; i += 4) {
            alpha += data[i + 3];
            if (data[i + 3] === 255) for (let c = 0; c < 3; c++) opaque[c][data[i + c]]++;
          }
          const what = `${isFloat ? 'float ' : ''}${width} × ${height} at ${angle}, ${settings === defaults ? 'defaults' : 'everything'}`;
          const total = Math.round(counted.red.reduce((sum, count) => sum + count, 0) * 255);
          if (total !== alpha) found.push(`${what}: ${total} counted, ${alpha} exported`);
          [counted.red, counted.green, counted.blue].forEach((counts, c) => counts.forEach((count, level) => {
            if (count < opaque[c][level] - 1e-6) found.push(`${what}: channel ${c} level ${level}, ${count} counted of ${opaque[c][level]}`);
          }));
          if (!readEach) continue;
          const read = await Promise.all(Array.from({ length: crop.width * crop.height }, (_, i) => (
            pipeline.pixel(photo, crop, settings, crop.x + (i % crop.width), crop.y + Math.floor(i / crop.width)))));
          read.forEach((levels, i) => {
            const file = [...data.slice(i * 4, i * 4 + 4)];
            const same = levels[3] === file[3] && (file[3] < 255 || levels.every((level, c) => level === file[c]));
            if (!same) found.push(`${what}: pixel ${i} is ${levels}, exported ${file}`);
          });
        }
      }
    }
    return found.slice(0, 5);
  });
  expect(differences).toEqual([]);
});

test('a turn or a flip only moves the exact pixels, and four turns or two flips give them back', async () => {
  const differences = await withPipeline(async ({ load, everything, defaults, exported, flip, turn, wholePhoto }) => {
    const found = [];
    const photo = await load(61, 40);
    const [turnIt, flipIt] = [(crop) => turn(crop, photo), (crop) => flip(crop, photo)];
    // Where the pixel at (x, y) of a photo of this size goes.
    const turnedTo = (x, y, width, height) => [height - 1 - y, x];
    const flippedTo = (x, y, width) => [width - 1 - x, y];
    // Without the noise's see-through pixels, Dehaze and the like would still round alike; with them, a file can be a level off.
    for (const settings of [defaults, everything]) {
      for (const [what, ways, places] of [
        ['a turn', [turnIt], [turnedTo]],
        ['a flip', [flipIt], [flippedTo]],
        ['two turns and a flip', [turnIt, turnIt, flipIt], [turnedTo, turnedTo, flippedTo]],
        ['four turns', [turnIt, turnIt, turnIt, turnIt], []],
        ['two flips', [flipIt, flipIt], []],
      ]) {
        const original = await exported(photo, wholePhoto(photo), settings);
        const moved = await exported(photo, ways.reduce((crop, way) => way(crop), wholePhoto(photo)), settings);
        for (let i = 0; i < original.width * original.height; i++) {
          let [x, y, width, height] = [i % original.width, Math.floor(i / original.width), original.width, original.height];
          for (const place of places) {
            [x, y] = place(x, y, width, height);
            if (place === turnedTo) [width, height] = [height, width];
          }
          const levels = (image, at) => [...image.data.slice(at * 4, at * 4 + 4)].join();
          if (moved.width !== width || moved.height !== height) found.push(`${what}: ${moved.width} × ${moved.height}`);
          else if (levels(original, i) !== levels(moved, y * width + x)) found.push(`${what}: ${levels(original, i)} became ${levels(moved, y * width + x)}`);
        }
      }
    }
    return found.slice(0, 5);
  });
  expect(differences).toEqual([]);
});

test('with Noise reduction, the Clipping overlay, the RGB values and the Histogram match the exported PNG', async () => {
  // Light grey noise, each channel on its own from 230 up to 255, where 15% of each channel clips.
  const noise = noisyPatch([100, 120, 100, 60], (random) => [0, 0, 0].map(() => Math.min(255, Math.round(230 + 30 * random()))));
  await openDrawn('light-noise.png', [[0, 0, 400, 300, '#e0e0e0'], ...noise]);
  await triangle('Highlight').click();
  const marked = async () => (await rowRuns(-95, -5, 0)).runs.filter((run) => mark(run.rgba) === 'red').length;
  await expect.poll(marked).toBeGreaterThan(0);

  await enter('Noise Reduction Luminance', '100');
  await enter('Noise Reduction Color', '100');
  await exportTo(inFolder('exported.png'));
  const png = await readImage(inFolder('exported.png'));

  // The smoothed noise no longer reaches white, in the PNG or under the overlay.
  for (let x = 105; x < 195; x++) expect(Math.max(...(await png.pixel(x, 150)).slice(0, 3))).toBeLessThan(255);
  await expect.poll(marked).toBe(0);
  for (const [dx, dy] of [[-90, -20], [-50, 0], [-51, 1], [-10, 25]]) {
    await hover(dx, dy);
    await expect.poll(readoutValues, `at ${dx}, ${dy}`).toEqual(percentages(await png.pixel(200 + dx, 150 + dy)));
  }
  const reduced = await histogramColumns();

  await openFile(inFolder('exported.png')); // at the defaults
  await expect.poll(histogramColumns).toEqual(reduced);
});

test('with Sharpening, the Clipping overlay, the RGB values and the Histogram match the exported PNG', async () => {
  // A light grey with a darker bar 10 px wide left of the centre; Sharpening pushes the grey beside it to white.
  await openDrawn('light-bar.png', [[0, 0, 400, 300, '#f0f0f0'], [140, 0, 10, 300, '#a0a0a0']]);
  await triangle('Highlight').click();
  const marked = async () => (await rowRuns(-70, -40, 0)).runs.filter((run) => mark(run.rgba) === 'red').length;
  expect(await marked()).toBe(0);

  await enter('Sharpening Amount', '150');
  await enter('Sharpening Radius', '2');
  await exportTo(inFolder('exported.png'));
  const png = await readImage(inFolder('exported.png'));

  expect(Math.max(...(await png.pixel(138, 150)).slice(0, 3))).toBe(255);
  await expect.poll(marked).toBeGreaterThan(0);
  for (const [dx, dy] of [[-63, 0], [-61, 5], [-55, -10], [-49, 0], [-48, 20], [-30, 0]]) {
    await hover(dx, dy);
    await expect.poll(readoutValues, `at ${dx}, ${dy}`).toEqual(percentages(await png.pixel(200 + dx, 150 + dy)));
  }
  const sharpened = await histogramColumns();

  await openFile(inFolder('exported.png')); // at the defaults
  await expect.poll(histogramColumns).toEqual(sharpened);
});

test('moving the cursor quickly never leaves values for an earlier position on screen', async () => {
  await openPatches();
  await hover(-100, 75); // red
  await expect(rgbReadout()).toBeVisible();
  const red = await readoutValues();
  await hover(100, 75); // blue
  await expect.poll(readoutValues).not.toEqual(red);
  const blue = await readoutValues();
  await page.mouse.move(5, 5);
  await expect(rgbReadout()).toBeHidden();

  // Every read now lands a second late, so the ones for earlier positions land after the cursor has moved on.
  await page.evaluate(() => {
    const mapAsync = GPUBuffer.prototype.mapAsync;
    GPUBuffer.prototype.mapAsync = function (...args) {
      return mapAsync.apply(this, args).then(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    };
  });
  await hover(-100, 75);
  await hover(-100, -75);
  await hover(100, -75);
  await hover(100, 75);
  for (let i = 0; i < 30; i++) {
    const values = (await rgbReadout().isVisible()) ? await readoutValues() : null;
    expect([null, blue]).toContainEqual(values);
    await page.waitForTimeout(100);
  }
  await expect.poll(readoutValues).toEqual(blue);

  // Leaving while a read is still on its way keeps the camera info.
  await hover(-100, 75);
  await page.mouse.move(5, 5);
  for (let i = 0; i < 25; i++) {
    await expect(rgbReadout()).toBeHidden();
    await page.waitForTimeout(100);
  }
});

// At 150%, a common scale on Windows, a 1px border is narrower than 1px, so it can't be made up for with a 1px margin.
// Macs keep their own scale (see launch()), so there it would only repeat the first one.
for (const scale of process.platform === 'darwin' ? [2] : [2, 1.5]) {
  test(`the readout keeps its size and place as the numbers change, and does not move the size line, at ${scale * 100}%`, async () => {
    if (scale !== 2) {
      await electronApp.close();
      await start({ scale });
    }
    await openDrawn('levels.png', [[0, 0, 100, 300, '#000000'], [100, 0, 100, 300, '#0a0a0a'], [200, 0, 100, 300, '#7f3a05'], [300, 0, 100, 300, '#ffffff']]);
    await expect(photoSize()).toBeVisible();
    const sizeBefore = await photoSize().boundingBox();

    const boxes = [];
    for (const dx of [-150, -50, 50, 150]) {
      const before = await rgbReadout().isVisible() ? await rgbReadout().textContent() : null;
      await hover(dx, 0);
      await expect(rgbReadout()).not.toHaveText(before ?? '');
      boxes.push(await rgbReadout().boundingBox());
      expect(await photoSize().boundingBox()).toEqual(sizeBefore);
    }
    for (const box of boxes) expect(box).toEqual(boxes[0]);
  });
}

test('opening another photo while the cursor rests on the Canvas hides the RGB values', async () => {
  await openPatches();
  await hover(150, 100); // photo pixel (350, 250), outside the next photo
  await expect(rgbReadout()).toBeVisible();

  await openFile(await writeRotated('portrait.jpg')); // 300×400
  await expect(rgbReadout()).toBeHidden();
  await expect(cameraInfo()).toHaveText('ISO 100   35 mm   ƒ/2.8   1/250 sec');
});

test('resizing the window under a still cursor never leaves the values of the pixel that was under it', async () => {
  await openPatches();
  await hover(100, -75); // white
  await expect(rgbReadout()).toBeVisible();
  const white = await readoutValues();
  await hover(-100, -75); // grey
  await expect.poll(readoutValues).not.toEqual(white);
  const grey = await readoutValues();

  // The Canvas narrows by 300 px, so the photo moves 150 px left and the white patch comes under the cursor.
  const [width, height] = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  await changeWindow({ size: [width - 300, height] });
  await page.waitForTimeout(500);
  const shown = (await rgbReadout().isVisible()) ? await readoutValues() : null;
  expect([null, white]).toContainEqual(shown);
  expect(shown).not.toEqual(grey);
});

// The Tone Curve, at the bottom of Basic.
const curveGraph = () => page.getByRole('group', { name: /^(Point|Red|Green|Blue) Curve$/ });
const controlPoints = () => curveGraph().getByRole('slider');
const controlPoint = (n) => page.getByRole('slider', { name: `Control point ${n}`, exact: true });
const curveReadout = () => page.locator('.tone-curve-readout');
const curveTab = (name) => page.getByRole('tab', { name: `${name} Curve` });
const curveTabs = ['Point', 'Red', 'Green', 'Blue'];

// The page position of the levels (input, output) on the Point Curve's graph, scrolled into view.
async function onGraph(input, output) {
  await expandModuleOf('Tone Curve');
  await curveGraph().scrollIntoViewIfNeeded();
  const { x, y, width, height } = await curveGraph().locator('canvas').boundingBox();
  return [x + (input / 255) * width, y + (1 - output / 255) * height];
}

// A control point's [input, output], from its accessible value.
async function pointLevels(n) {
  return (await controlPoint(n).getAttribute('aria-valuetext')).match(/\d+/g).map(Number);
}

// Bends the Point Curve: a control point added in its middle and raised 50 levels.
async function changePointCurve() {
  await page.mouse.click(...(await onGraph(128, 128)));
  await expect(controlPoints()).toHaveCount(3);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowUp');
}

// Bends the `name` Curve (Point, Red, Green or Blue): its middle moved up by `tens` × 10 levels, or down for a negative
// `tens`, with a control point added there if there isn't one.
async function bendCurve(name, tens) {
  await expandModuleOf('Tone Curve');
  await curveTab(name).click();
  await page.mouse.click(...(await onGraph(128, 128)));
  await expect(controlPoints()).toHaveCount(3);
  for (let i = 0; i < Math.abs(tens); i++) await page.keyboard.press(tens > 0 ? 'Shift+ArrowUp' : 'Shift+ArrowDown');
}

// Bends the Red, Green and Blue Curves, each a different way.
async function changeChannelCurves() {
  await bendCurve('Red', 3);
  await bendCurve('Green', -2);
  await bendCurve('Blue', 2);
}

test('the Tone Curve is disabled until a Document is open, and opening another photo resets it', async () => {
  await showModule('Tone Curve');
  await expect(controlPoints()).toHaveCount(2);
  await expect(controlPoint(1)).toHaveAttribute('tabindex', '-1');
  await page.mouse.click(...(await onGraph(128, 128)));
  await expect(controlPoints()).toHaveCount(2);

  await openPatches();
  await expect(controlPoint(1)).toHaveAttribute('tabindex', '0');
  await changePointCurve();
  await changeChannelCurves();

  await openFile(fixture('opaque.jpg'));
  for (const name of curveTabs) {
    await curveTab(name).click();
    await expect(controlPoints()).toHaveCount(2);
    await expect(controlPoint(2)).toHaveAttribute('aria-valuetext', 'Input 255, Output 255');
  }
  const [r] = await canvasPixel(-100, 0); // opaque.jpg's orange half, as it is
  expect(r).toBeGreaterThan(200);
});

test('dragging the middle of the Point Curve down darkens a mid grey, and up lightens it, showing its Input and Output', async () => {
  await openDrawn('grey.png', [[0, 0, 400, 300, '#808080']]);
  const [before] = await canvasPixel(0, 0);
  await page.mouse.move(...(await onGraph(128, 128)));
  await expect(curveReadout()).toHaveText(/^Input 12[789] {3}Output 12[789]$/);

  await page.mouse.down();
  await page.mouse.move(...(await onGraph(128, 90)), { steps: 5 });
  await expect(controlPoints()).toHaveCount(3);
  const [input, output] = await pointLevels(2);
  expect(Math.abs(input - 128)).toBeLessThanOrEqual(1);
  expect(Math.abs(output - 90)).toBeLessThanOrEqual(1);
  await expect(curveReadout()).toHaveText(`Input ${input}   Output ${output}`);
  const [darker] = await canvasPixel(0, 0);
  expect(Math.abs(darker - output)).toBeLessThanOrEqual(2);

  await page.mouse.move(...(await onGraph(128, 170)), { steps: 5 });
  const [lighter] = await canvasPixel(0, 0);
  expect(lighter).toBeGreaterThan(before + 30);
  await page.mouse.up();
});

test("a strongly bent Point Curve keeps a colour's hue, and keeps a grey grey", async () => {
  await openDrawn('colours.png', [[0, 0, 200, 300, 'rgb(200, 120, 60)'], [200, 0, 200, 300, '#404040']]);
  const before = await canvasPixel(-100, 0);
  const [greyBefore] = await canvasPixel(100, 0);

  await changePointCurve();

  const after = await canvasPixel(-100, 0);
  expect(after[2]).toBeGreaterThan(before[2] + 20);
  expect(Math.abs(orangeHue(after) - orangeHue(before))).toBeLessThanOrEqual(1);
  const grey = await canvasPixel(100, 0);
  expect(grey[0]).toBeGreaterThan(greyBefore + 20);
  expectClose(grey, [grey[0], grey[0], grey[0]], 1);
});

test('control points are added by clicking the curve, moved with the keyboard, and removed, up to 16', async () => {
  await openPatches();
  await page.mouse.click(...(await onGraph(100, 200))); // off the curve: nothing
  await expect(controlPoints()).toHaveCount(2);
  await page.mouse.click(...(await onGraph(64, 64)));
  await expect(controlPoints()).toHaveCount(3);
  await expect(controlPoint(2)).toBeFocused();
  const [input, output] = await pointLevels(2);

  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('ArrowRight');
  await expect(controlPoint(2)).toHaveAttribute('aria-valuetext', `Input ${input + 1}, Output ${output + 11}`);
  await page.keyboard.press('Tab');
  await expect(controlPoint(3)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Delete');
  await expect(controlPoints()).toHaveCount(2);
  await expect(controlPoint(1)).toBeFocused();
  await page.keyboard.press('Delete'); // an end point stays
  await expect(controlPoints()).toHaveCount(2);

  for (let input = 15; input < 255; input += 15) await page.mouse.click(...(await onGraph(input, input)));
  await expect(controlPoints()).toHaveCount(16); // 14 of the 16 clicks added one

  await controlPoint(5).dblclick();
  await expect(controlPoints()).toHaveCount(15);
  // Dragged off the graph, a point is removed, but an end point only moves, sideways as well as up and down.
  await controlPoint(5).hover();
  await page.mouse.down();
  const [right] = await onGraph(300, 0);
  await page.mouse.move(right, (await controlPoint(5).boundingBox()).y, { steps: 5 });
  await page.mouse.up();
  await expect(controlPoints()).toHaveCount(14);
  await controlPoint(1).hover();
  await page.mouse.down();
  await page.mouse.move(...(await onGraph(10, 20)), { steps: 3 });
  await page.mouse.move(...(await onGraph(-60, 20)), { steps: 3 });
  await page.mouse.up();
  await expect(controlPoints()).toHaveCount(14);
  expect((await pointLevels(1))[0]).toBe(0);
  expect(Math.abs((await pointLevels(1))[1] - 20)).toBeLessThanOrEqual(1);
});

const curveCursor = (locator) => locator.evaluate((element) => getComputedStyle(element).cursor);

for (const { key, axis, cursor } of [{ key: 'Shift', axis: 1, cursor: 'ns-resize' }, { key: 'Control', axis: 0, cursor: 'ew-resize' }]) {
  test(`holding ${key} locks a control point to ${axis ? 'up and down' : 'left and right'}, from before or during a drag, and shows it in the cursor`, async () => {
    await openPatches();
    const graph = page.locator('.tone-curve-graph');
    await page.mouse.move(...(await onGraph(100, 100)));
    expect(await curveCursor(graph)).toBe('crosshair');
    await page.keyboard.down(key); // without moving the mouse
    expect(await curveCursor(graph)).toBe(cursor);
    expect(await curveCursor(controlPoint(1))).toBe(cursor);

    // Held from before the press, which adds the control point.
    await page.mouse.down();
    await expect(controlPoints()).toHaveCount(3);
    const added = await pointLevels(2);
    await page.mouse.move(...(await onGraph(140, 160)), { steps: 5 });
    const moved = await pointLevels(2);
    expect(moved[1 - axis]).toBe(added[1 - axis]);
    expect(Math.abs(moved[axis] - [140, 160][axis])).toBeLessThanOrEqual(1);
    await expect(curveReadout()).toHaveText(`Input ${moved[0]}   Output ${moved[1]}`);

    // Released, the control point is back under the mouse once that moves.
    await page.keyboard.up(key);
    expect(await curveCursor(graph)).toBe('crosshair');
    expect(await pointLevels(2)).toEqual(moved);
    await page.mouse.move(...(await onGraph(150, 170)));
    const free = await pointLevels(2);
    expect(Math.abs(free[0] - 150)).toBeLessThanOrEqual(1);
    expect(Math.abs(free[1] - 170)).toBeLessThanOrEqual(1);

    // Pressed during the drag, it locks where the control point is, and far off the graph that stays, at the edge.
    await page.keyboard.down(key);
    expect(await pointLevels(2)).toEqual(free);
    await page.mouse.move(...(await onGraph(400, 400)), { steps: 5 });
    await expect(controlPoints()).toHaveCount(3);
    expect(await pointLevels(2)).toEqual(axis ? [free[0], 255] : [254, free[1]]);
    await page.mouse.up();
    await page.keyboard.up(key);

    await undoButton().click(); // the whole drag is one Step
    await expect(controlPoints()).toHaveCount(2);
    await expect(undoButton()).toBeDisabled();
  });
}

test('Shift wins over Control on a curve, an end point locks too, and a control point dragged off comes back locked', async () => {
  await showModule('Tone Curve');
  await openPatches();
  await curveTab('Red').click();
  await controlPoint(1).hover();
  await page.mouse.down();
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.mouse.move(...(await onGraph(60, 40)), { steps: 5 });
  const [input, output] = await pointLevels(1);
  expect(input).toBe(0);
  expect(Math.abs(output - 40)).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');

  await bendCurve('Green', 1);
  await controlPoint(2).hover();
  await page.mouse.down();
  await page.mouse.move(...(await onGraph(128, 400)), { steps: 5 });
  await expect(controlPoints()).toHaveCount(2);
  await page.keyboard.down('Shift');
  await page.mouse.move(...(await onGraph(160, 390)));
  await expect(controlPoints()).toHaveCount(3);
  const back = await pointLevels(2);
  expect(Math.abs(back[0] - 128)).toBeLessThanOrEqual(1);
  expect(back[1]).toBe(255);
  await page.mouse.up();
  await page.keyboard.up('Shift');
});

test('the Histogram, the RGB values and the Clipping overlay follow the Point Curve', async () => {
  await showModule('Tone Curve');
  await openDrawn('greys.png', [[0, 0, 200, 300, '#404040'], [200, 0, 200, 300, '#d0d0d0']]);
  expect(ends(await countedColumns()).white).toBe(0);
  await hover(-100, 0);
  await expect(rgbReadout()).toHaveText('R \u200725.1 %  G \u200725.1 %  B \u200725.1 %');

  // The white end point moved left to 200: dark grey 64 becomes 82, and light grey 208 clips.
  await controlPoint(2).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(controlPoint(2)).toHaveAttribute('aria-valuetext', 'Input 205, Output 255');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');

  await expect(rgbReadout()).toHaveText('R \u200732.2 %  G \u200732.2 %  B \u200732.2 %');
  await expect.poll(async () => ends(await histogramColumns()).white).toBeGreaterThan(0);
  await expect.poll(() => triangleColour('Highlight')).toBe(WHITE);
  await page.keyboard.press('k'); // works with a control point focused, as it isn't a text box
  await expect(triangle('Highlight')).toHaveAttribute('aria-pressed', 'true');
  expect(mark(await canvasPixel(100, 0))).toBe('red');
  expect(mark(await canvasPixel(-100, 0))).toBe(null);
});

test('the Tone Curve tabs pick which curve the graph edits, move with the arrow keys, Home and End, and change nothing on the Canvas', async () => {
  await showModule('Tone Curve');
  for (const name of curveTabs) await expect(curveTab(name)).toBeDisabled();
  await expect(curveTab('Point')).toHaveAttribute('aria-selected', 'true');

  await openPatches();
  await changePointCurve();
  const before = await Promise.all([greyPatch(), whitePatch(), redPatch(), bluePatch()]);
  await curveTab('Point').focus();
  await page.keyboard.press('ArrowRight');
  await expect(curveTab('Red')).toBeFocused();
  await expect(curveTab('Red')).toHaveAttribute('aria-selected', 'true');
  await expect(curveTab('Point')).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByRole('group', { name: 'Red Curve' })).toBeVisible();
  await expect(controlPoints()).toHaveCount(2); // the Red Curve's own, still straight

  await page.keyboard.press('End');
  await expect(curveTab('Blue')).toBeFocused();
  await page.keyboard.press('ArrowRight'); // wraps round to the first
  await expect(curveTab('Point')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(curveTab('Blue')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(curveTab('Point')).toBeFocused();
  await expect(controlPoints()).toHaveCount(3);
  expect(await Promise.all([greyPatch(), whitePatch(), redPatch(), bluePatch()])).toEqual(before);
});

for (const [name, channel, raised, lowered] of [['Red', 0, 'red', 'cyan'], ['Green', 1, 'green', 'magenta'], ['Blue', 2, 'blue', 'yellow']]) {
  test(`raising the ${name} Curve's middle tints a grey ${raised}, lowering it tints it ${lowered}, and the other channels stay`, async () => {
    await openDrawn('grey.png', [[0, 0, 400, 300, '#808080']]);
    const grey = await canvasPixel(0, 0);
    const others = [0, 1, 2].filter((i) => i !== channel);

    await bendCurve(name, 3);
    const up = await canvasPixel(0, 0);
    expect(up[channel]).toBeGreaterThan(grey[channel] + 20);
    for (const i of others) expect(Math.abs(up[i] - grey[i])).toBeLessThanOrEqual(1);

    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowDown');
    const down = await canvasPixel(0, 0);
    expect(down[channel]).toBeLessThan(grey[channel] - 20);
    for (const i of others) expect(Math.abs(down[i] - grey[i])).toBeLessThanOrEqual(1);
  });
}

test('the Histogram, the RGB values and the Clipping overlay follow the Red Curve', async () => {
  await openDrawn('greys.png', [[0, 0, 200, 300, '#404040'], [200, 0, 200, 300, '#d0d0d0']]);
  await expandModuleOf('Tone Curve');
  await curveTab('Red').click();
  await hover(-100, 0);
  await expect(rgbReadout()).toHaveText('R \u200725.1 %  G \u200725.1 %  B \u200725.1 %');

  // The Red Curve's white end point moved left to 200: red 64 becomes 82, and the light grey's red clips.
  await controlPoint(2).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect(controlPoint(2)).toHaveAttribute('aria-valuetext', 'Input 200, Output 255');

  await expect(rgbReadout()).toHaveText('R \u200732.2 %  G \u200725.1 %  B \u200725.1 %');
  await expect.poll(() => triangleColour('Highlight')).toBe(RED);
  await histogramTab('Red').click();
  await expect.poll(async () => ends(await histogramColumns()).white).toBeGreaterThan(0);
  await histogramTab('Green').click();
  expect(ends(await histogramColumns()).white).toBe(0);
  await page.keyboard.press('k');
  expect(mark(await canvasPixel(100, 0))).toBe('red');
  expect(mark(await canvasPixel(-100, 0))).toBe(null);
});

// Toolbar
const toolbar = () => page.getByRole('region', { name: 'Toolbar' });
const undoButton = () => toolbar().getByRole('button', { name: 'Undo' });
const redoButton = () => toolbar().getByRole('button', { name: 'Redo' });
const openingNote = () => toolbar().getByRole('status');

// Native menus can't be clicked by Playwright, so click Edit → Undo or Redo from the main process.
async function clickEdit(id) {
  await electronApp.evaluate(({ Menu, BrowserWindow }, id) => {
    Menu.getApplicationMenu().getMenuItemById(id).click(null, BrowserWindow.getAllWindows()[0]);
  }, id);
}

test('the Toolbar is a thin row under the Canvas only, and fits it at 400px wide', async () => {
  await changeWindow({ size: [800, 500] });
  await dragInspectorEdge(-1000);
  const row = await toolbar().boundingBox();
  const canvas = await page.locator('.canvas').boundingBox();
  const inspector = await page.locator('.inspector').boundingBox();
  expect(row).toEqual({ x: 0, y: canvas.height, width: 400, height: 28 });
  expect(canvas.width).toBe(400);
  expect(inspector.height).toBe(await page.evaluate(() => innerHeight));
  expect(await toolbar().evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  const mac = process.platform === 'darwin';
  await expect(undoButton()).toHaveAttribute('title', mac ? 'Undo (⌘Z)' : 'Undo (Ctrl+Z)');
  await expect(redoButton()).toHaveAttribute('title', mac ? 'Redo (⇧⌘Z)' : 'Redo (Ctrl+Shift+Z)');
  await expect(beforeButton()).toHaveAttribute('title', 'Before (\\)');
  await expect(cropButton()).toHaveAttribute('title', 'Crop (R)');
  const [crop, before] = [await cropButton().boundingBox(), await beforeButton().boundingBox()];
  expect((crop.x + before.x + before.width) / 2).toBe(200); // together in the middle
});

test('the Toolbar says which photo is opening until it shows or fails, and opening another replaces it', async () => {
  await recordErrorBoxes();
  await expect(openingNote()).toBeEmpty();

  await openSlowly(fixture('large.jpg'));
  await expect(openingNote()).toHaveText('Opening large.jpg…');
  await finishLoading();
  await expect(page).toHaveTitle('large.jpg — Magenta');
  await expect(openingNote()).toBeEmpty();

  await openSlowly(fixture('corrupt.png'));
  await expect(openingNote()).toHaveText('Opening corrupt.png…');
  await finishLoading();
  await expect.poll(errorBoxes).toEqual([openFailedError('corrupt.png')]);
  await expect(openingNote()).toBeEmpty();
  await expect(page).toHaveTitle('large.jpg — Magenta');

  await openSlowly(fixture('patches.png'));
  await expect(openingNote()).toHaveText('Opening patches.png…');
  await stubOpenDialog(fixture('opaque.jpg'));
  await clickFileOpen();
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(openingNote()).toBeEmpty();
  await finishLoading(); // patches.png's result is dropped
  await expect(page).toHaveTitle('opaque.jpg — Magenta');
  await expect(openingNote()).toBeEmpty();
});

test('a long opening name ends in an ellipsis, and the Toolbar still fits, also in Crop mode and at 400px', async () => {
  await openPatches();
  const name = `${'a long photo name '.repeat(5)}.webp`;
  const longPhoto = await copyFixture('patches.webp', name);
  const fits = () => toolbar().evaluate((element) => element.scrollWidth <= element.clientWidth);
  const cut = () => openingNote().evaluate((element) => element.scrollWidth > element.clientWidth);
  async function expectBesideUndoAndRedo() {
    const [note, redo, crop] = [await openingNote().boundingBox(), await redoButton().boundingBox(), await cropButton().boundingBox()];
    expect(note.x).toBeGreaterThanOrEqual(redo.x + redo.width);
    expect(note.x + note.width).toBeLessThanOrEqual(crop.x);
    expect(await fits()).toBe(true);
    expect(await cut()).toBe(true);
  }

  // In Crop mode on a wide Canvas, Straighten has the room beside Undo and Redo, so the Crop box goes above meanwhile.
  await page.keyboard.press('r');
  await openSlowly(longPhoto);
  await expect(openingNote()).toHaveText(`Opening ${name}…`);
  await expectBesideUndoAndRedo();
  const above = await cropBox().boundingBox();
  expect(above.y + above.height).toBeLessThanOrEqual((await openingNote().boundingBox()).y);
  await finishLoading();
  await expect(page).toHaveTitle(`${name} — Magenta`);

  await changeWindow({ size: [800, 500] });
  await dragInspectorEdge(-1000);
  for (const cropMode of [false, true]) {
    if (cropMode) await page.keyboard.press('r');
    await expectCropMode(cropMode);
    await openSlowly(longPhoto);
    await expect(openingNote()).toHaveText(`Opening ${name}…`);
    await expectBesideUndoAndRedo();
    const [crop, before] = [await cropButton().boundingBox(), await beforeButton().boundingBox()];
    expect((crop.x + before.x + before.width) / 2).toBe(200); // still together in the middle
    if (!cropMode) expect((await toolbar().boundingBox()).height).toBe(28);
    await finishLoading();
    await expect(openingNote()).toBeEmpty();
  }
});

test('Undo takes back a whole slider drag, on the Canvas and in the Histogram too, and Redo brings it back', async () => {
  await openPatches();
  await expect(undoButton()).toBeDisabled();
  await expect(redoButton()).toBeDisabled();
  const atDefaults = await countedColumns();
  await enter('Exposure', '-0.5');
  await expect.poll(histogramColumns).not.toEqual(atDefaults);
  const before = { grey: await greyPatch(), bars: await histogramColumns() };

  const { x, y, width, height } = await exposureSlider().boundingBox();
  await page.mouse.move(x + width * 0.45, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.6, y + height / 2, { steps: 3 });
  for (let i = 0; i < 2; i++) await page.keyboard.press('j'); // the Clipping overlay on and off, still in the same drag
  await page.mouse.move(x + width * 0.75, y + height / 2, { steps: 3 });
  await page.mouse.up();
  const dragged = await exposureBox().inputValue();
  expect(dragged).toMatch(/^\+2/);
  await expect.poll(greyPatch).not.toEqual(before.grey);
  await expect.poll(histogramColumns).not.toEqual(before.bars);

  await undoButton().click();
  await expect(exposureBox()).toHaveValue('-0.50');
  await expect(exposureSlider()).toHaveValue('-50');
  await expect.poll(greyPatch).toEqual(before.grey);
  await expect.poll(histogramColumns).toEqual(before.bars);
  await redoButton().click();
  await expect(exposureBox()).toHaveValue(dragged);
  await expect(redoButton()).toBeDisabled();

  // Edit → Undo and Redo do the same.
  await clickEdit('edit-undo');
  await expect(exposureBox()).toHaveValue('-0.50');
  await clickEdit('edit-undo');
  await expect(exposureBox()).toHaveValue('0.00');
  await expect(undoButton()).toBeDisabled();
  await clickEdit('edit-redo');
  await expect(exposureBox()).toHaveValue('-0.50');
});

test('a typed value, a double-click reset and a held arrow key are one Step each', async () => {
  await openPatches();
  await enter('Exposure', '1');
  // Clicks on the slider move it first, and are part of the reset.
  await exposureSlider().dblclick({ position: { x: 20, y: 8 } });
  await expect(exposureBox()).toHaveValue('0.00');
  for (const target of [exposureSlider(), exposureBox()]) {
    await target.focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowUp'); // held: all but the first are repeats
    await page.keyboard.up('ArrowUp');
  }
  await expect(exposureBox()).toHaveValue('+0.08');
  await page.keyboard.press('ArrowUp');

  for (const value of ['+0.08', '+0.04', '0.00', '+1.00', '0.00']) {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(exposureBox()).toHaveValue(value);
  }
  await expect(undoButton()).toBeDisabled();
  for (const value of ['+1.00', '0.00', '+0.04']) {
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(exposureBox()).toHaveValue(value);
  }
  if (process.platform !== 'darwin') {
    await page.keyboard.press('Control+y');
    await expect(exposureBox()).toHaveValue('+0.08');
  }
});

test('a value typed in a box and the slider drag that leaves the box are two Steps', async () => {
  await showModule('Basic');
  await openPatches();
  for (const name of ['Exposure', 'Contrast']) {
    await exposureBox().fill('1');
    await slider(name).hover({ position: { x: 20, y: 8 } });
    await page.mouse.down();
    await slider(name).hover({ position: { x: 40, y: 8 } });
    await page.mouse.up();
    await expect(box(name)).toHaveValue(/^-/);

    await undoButton().click();
    await expect(box('Contrast')).toHaveValue('0');
    await expect(exposureBox()).toHaveValue('+1.00');
    await undoButton().click();
    await expect(exposureBox()).toHaveValue('0.00');
    await expect(undoButton()).toBeDisabled();
  }
});

test('a whole drag on a curve and a held arrow key on a control point are one Step each', async () => {
  await openPatches();
  const straight = await greyPatch();
  await page.mouse.move(...(await onGraph(128, 128)));
  await page.mouse.down(); // adds the control point that is dragged
  await page.mouse.move(...(await onGraph(128, 180)), { steps: 5 });
  await page.mouse.up();
  const dragged = await pointLevels(2);
  await expect.poll(greyPatch).not.toEqual(straight);
  const bent = await greyPatch();
  for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  expect(await pointLevels(2)).toEqual([dragged[0] + 4, dragged[1]]);
  await controlPoint(2).dblclick();
  await expect(controlPoints()).toHaveCount(2);

  await undoButton().click();
  expect(await pointLevels(2)).toEqual([dragged[0] + 4, dragged[1]]);
  await undoButton().click();
  expect(await pointLevels(2)).toEqual(dragged);
  await expect.poll(greyPatch).toEqual(bent);
  await undoButton().click();
  await expect(controlPoints()).toHaveCount(2);
  await expect.poll(greyPatch).toEqual(straight);
  await expect(undoButton()).toBeDisabled();
});

test('a new change after Undo disables Redo, and opening another photo disables both', async () => {
  await openPatches();
  await enter('Exposure', '1');
  await enter('Contrast', '20');
  await undoButton().click();
  await expect(redoButton()).toBeEnabled();
  await enter('Tint', '5');
  await expect(redoButton()).toBeDisabled();

  await undoButton().click();
  await expect(undoButton()).toBeEnabled();
  await expect(redoButton()).toBeEnabled();
  await openFile(fixture('opaque.jpg'));
  await expect(undoButton()).toBeDisabled();
  await expect(redoButton()).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(exposureBox()).toHaveValue('0.00');
});

test('while the user types in a text box, Undo and Redo work on the typing', async () => {
  await openPatches();
  await enter('Exposure', '1');
  await enter('Contrast', '20');

  await box('Contrast').selectText();
  await box('Contrast').pressSequentially('7');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box('Contrast')).toHaveValue('+20');
  await expect(slider('Contrast')).toHaveValue('20');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(box('Contrast')).toHaveValue('7');
  await clickEdit('edit-undo');
  await expect(box('Contrast')).toHaveValue('+20');
  await expect(exposureBox()).toHaveValue('+1.00');
  await expect(redoButton()).toBeDisabled();

  // Applied, it's a Step like any other, though its box still has focus.
  await enter('Contrast', '7');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box('Contrast')).toHaveValue('+20');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box('Contrast')).toHaveValue('0');

  await inspectorTab('Modules').click();
  await searchBox().pressSequentially('zz');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(searchBox()).not.toHaveValue('zz');
  await inspectorTab('Main').click();
  await expect(exposureBox()).toHaveValue('+1.00');
});

// Before
const beforeButton = () => toolbar().getByRole('button', { name: 'Before' });
const beforeLabel = () => page.locator('.canvas').getByText('Before', { exact: true });

async function clickViewBefore() {
  await electronApp.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu().getMenuItemById('view-before').click(null, BrowserWindow.getAllWindows()[0]);
  });
}

async function expectBefore(on) {
  await expect(beforeButton()).toHaveAttribute('aria-pressed', String(on));
  await expect(beforeLabel()).toBeVisible({ visible: on });
}

test('Before shows the unedited photo on the Canvas, in the Histogram and in the RGB values, and then the edits again', async () => {
  await expect(beforeButton()).toBeDisabled();
  await page.keyboard.press('\\');
  await expectBefore(false);

  await openDrawn('grey.png', [[0, 0, 400, 300, '#606060']]);
  await countedColumns();
  await hover(0, 0);
  await expect(rgbReadout()).toBeVisible();
  // The bar's place only, as a graph read back several times is drawn with slightly different edges.
  const look = async () => ({ grey: await canvasPixel(0, 0), bar: peak(await histogramColumns()).toFixed(1), rgb: await readoutValues() });
  const unedited = await look();
  expect(unedited.bar).toBe('0.4');
  await enter('Exposure', '1');
  await changePointCurve();
  await hover(0, 0);
  await expect.poll(async () => (await look()).bar).toBe('0.7');
  await expect.poll(async () => Number((await readoutValues())[0])).toBeGreaterThan(60);
  const edited = await look();
  expect(edited.grey[0]).toBeGreaterThan(unedited.grey[0] + 50);
  await expectBefore(false);

  const ways = [
    () => page.keyboard.press('\\'),
    () => clickViewBefore(),
    // Without moving the cursor off the photo.
    () => beforeButton().press('Enter'),
  ];
  for (const toggle of ways) {
    await toggle();
    await expectBefore(true);
    await expect.poll(look).toEqual(unedited);
    await expect(exposureBox()).toHaveValue('+1.00');
    await toggle();
    await expectBefore(false);
    await expect.poll(look).toEqual(edited);
  }
});

test('a change, Undo, Redo and opening another photo switch Before off, and the Clipping overlay follows it', async () => {
  await showModule('Effects');
  await openPatches();
  await enter('Exposure', '4'); // the grey patch turns white
  await page.keyboard.press('Tab'); // out of the box
  await page.keyboard.press('k');
  const greyMark = async () => mark(await greyPatch());
  await expect.poll(greyMark).toBe('red');

  const switchesOff = async (change, exposure) => {
    await beforeButton().click();
    await expectBefore(true);
    await expect.poll(greyMark).toBe(null);
    await change();
    await expectBefore(false);
    await expect(exposureBox()).toHaveValue(exposure);
    await expect.poll(greyMark).toBe('red');
  };
  await switchesOff(() => exposureSlider().press('ArrowRight'), '+4.01');
  await switchesOff(() => undoButton().click(), '+4.00');
  await switchesOff(() => redoButton().click(), '+4.01');
  await switchesOff(() => removeButton('Effects').click(), '+4.01');

  await beforeButton().click();
  await openFile(fixture('opaque.jpg'));
  await expectBefore(false);
  await expect(undoButton()).toBeDisabled(); // Before was not a Step
});

test('exporting during Before writes the edited photo', async () => {
  await openPatches();
  await enter('Exposure', '1');
  await expect.poll(async () => (await greyPatch())[0]).toBeGreaterThan(150);
  const edited = await greyPatch();
  await beforeButton().click();
  await expect.poll(async () => (await greyPatch())[0]).toBeLessThan(140);
  await exportTo(inFolder('exported.png'));
  await expectBefore(true);
  expectClose(await (await readImage(inFolder('exported.png'))).pixel(100, 75), edited, 2);
});

test('the \\ key switches Before by the character it types, once when held, and not in a text box or with Ctrl or Cmd', async () => {
  await showModule('Basic');
  await openPatches();
  for (let i = 0; i < 3; i++) await page.keyboard.down('\\'); // held: all but the first are repeats
  await page.keyboard.up('\\');
  await expectBefore(true);
  await page.keyboard.press('ControlOrMeta+\\');
  await expectBefore(true);

  // Option+Shift+7 on a German Mac.
  const press = (options) => page.evaluate((options) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options });
    document.body.dispatchEvent(event);
    return event.defaultPrevented; // or a Mac's menu switches it as well
  }, options);
  expect(await press({ key: '\\', code: 'Digit7', altKey: true, shiftKey: true })).toBe(true);
  await expectBefore(false);
  expect(await press({ key: '#', code: 'Backslash' })).toBe(false);
  await expectBefore(false);

  await exposureBox().selectText();
  await exposureBox().press('\\');
  await expect(exposureBox()).toHaveValue('\\');
  await inspectorTab('Modules').click();
  await searchBox().press('\\');
  await expect(searchBox()).toHaveValue('\\');
  await expectBefore(false);
});

// Zoom and pan

const zoomButton = () => toolbar().getByRole('button', { name: /^(Fit|\d+%)$/ });

// Where photo pixel (x, y) of a photo of `size` is at Fit, as an offset in CSS px from the Canvas's centre.
async function atFit([x, y], size) {
  const box = await page.locator('#document-canvas').boundingBox();
  const scale = Math.min(box.width / size[0], box.height / size[1], 1);
  return [(x - size[0] / 2) * scale, (y - size[1] / 2) * scale];
}

// The bounds, in device px from the Canvas's top left, of what shows in pure red, or null: { x, y, width, height, count }.
async function redArea() {
  await shootCanvas();
  return page.evaluate(() => {
    const { width, height } = canvasShot.canvas;
    const { data } = canvasShot.getImageData(0, 0, width, height);
    let [left, top, right, bottom, count] = [Infinity, Infinity, -1, -1, 0];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== 255 || data[i + 1] !== 0 || data[i + 2] !== 0) continue;
      const [x, y] = [(i / 4) % width, Math.floor(i / 4 / width)];
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
      count++;
    }
    return count === 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1, count };
  });
}

// A 3000×2000 grey photo with one red square, 40×40 with its top left at (700, 500).
const SPOT_SIZE = [3000, 2000];
const SPOT = [720, 520]; // the square's middle
async function openSpot(name = 'spot.png') {
  await openDrawn(name, [[0, 0, ...SPOT_SIZE, '#808080'], [700, 500, 40, 40, '#ff0000']], SPOT_SIZE);
}

// `point`, an offset in CSS px from the Canvas's centre, in device px from its top left.
async function devicePoint([dx, dy]) {
  const { width, height } = await page.locator('#document-canvas').boundingBox();
  const dpr = await page.evaluate(() => devicePixelRatio);
  return [(width / 2 + dx) * dpr, (height / 2 + dy) * dpr];
}

// The red square is drawn `size` device px big, with its middle at `point` (see devicePoint()).
async function expectSpotAt(point, size) {
  const [x, y] = await devicePoint(point);
  await expect.poll(async () => (await redArea())?.width).toBe(size);
  const area = await redArea();
  expect(area).toMatchObject({ width: size, height: size, count: size * size });
  expect(Math.abs(area.x + size / 2 - x)).toBeLessThanOrEqual(size / 40 + 1); // a photo pixel, and rounding
  expect(Math.abs(area.y + size / 2 - y)).toBeLessThanOrEqual(size / 40 + 1);
}

test('a click on the photo zooms to 100% there, one photo pixel per screen pixel, and another click goes back to Fit', async () => {
  await expect(zoomButton()).toBeDisabled();
  await openSpot();
  await expect(zoomButton()).toHaveText('Fit');
  const fitted = await redArea();

  const spot = await atFit(SPOT, SPOT_SIZE);
  await hover(...spot);
  await page.mouse.down();
  await page.mouse.up();
  await expect(zoomButton()).toHaveText('100%');
  await expectSpotAt(spot, 40);

  await page.mouse.down();
  await page.mouse.up();
  await expect(zoomButton()).toHaveText('Fit');
  await expect.poll(redArea).toEqual(fitted);

  // Beside the photo a click does nothing.
  await openFile(fixture('patches.png'));
  await hover(-250, 0);
  await page.mouse.down();
  await page.mouse.up();
  await expect(zoomButton()).toHaveText('Fit');
});

test('at 100% the 1 px columns of a photo each cover exactly one screen pixel', async () => {
  await openFile(fixture('stripes.png'));
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('100%');

  await expect.poll(async () => (await rowRuns(-190, 190)).runs[1].length).toBe(1);
  const { dpr, runs } = await rowRuns(-190, 190);
  expect(runs.length).toBe(380 * dpr);
  expect(new Set(runs.map(({ rgba }) => rgba.join()))).toEqual(new Set(['0,0,0,255', '255,255,255,255']));
});

// Presses the mouse at `from`, offsets in CSS px from the Canvas's centre, and lets go at `to`.
async function drag(from, to) {
  const box = await page.locator('#document-canvas').boundingBox();
  await hover(...from);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + to[0], box.y + box.height / 2 + to[1], { steps: 5 });
  await page.mouse.up();
}

test('a drag pans the photo, no further than its edge, and is not a click', async () => {
  await openSpot();
  const spot = await atFit(SPOT, SPOT_SIZE);
  await drag(spot, [spot[0] + 50, spot[1] + 30]);
  await expect(zoomButton()).toHaveText('Fit');

  await hover(...spot);
  await page.keyboard.press('z');
  await expectSpotAt(spot, 40);
  const [dx, dy] = [spot[0] + 60, spot[1] - 40];
  await drag(spot, [dx, dy]);
  await expectSpotAt([dx, dy], 40);
  await expect(zoomButton()).toHaveText('100%');

  // Past the window's edge, the photo's top left corner stops at the Canvas's.
  await drag([dx, dy], [dx + 3000, dy + 3000]);
  await expect.poll(redArea).toEqual({ x: 700, y: 500, width: 40, height: 40, count: 1600 });
  await expect(zoomButton()).toHaveText('100%');
});

// Scrolls over the point under the cursor with Ctrl held, as a pinch arrives, until the zoom level reads `level`.
async function pinchTo(level, deltaY) {
  await page.keyboard.down('Control');
  for (let i = 0; i < 100 && (await zoomButton().textContent()) !== level; i++) await page.mouse.wheel(0, deltaY);
  await page.keyboard.up('Control');
  await expect(zoomButton()).toHaveText(level);
}

test('pinching or Ctrl+scrolling zooms up to 400% and back to Fit around the cursor, and plain scrolling pans', async () => {
  await showModule('Basic');
  await openSpot();
  const fitted = await redArea();
  const spot = await atFit(SPOT, SPOT_SIZE);
  await hover(...spot);

  // Not from Fit: there the photo's height still fits the Canvas, so it stays centred rather than under the cursor.
  await page.keyboard.press('z');
  await expectSpotAt(spot, 40);
  await pinchTo('400%', -7);
  await expectSpotAt(spot, 160);

  await page.mouse.wheel(30, 50);
  await expectSpotAt([spot[0] - 30, spot[1] - 50], 160);
  await page.mouse.wheel(-30, -50);
  await expectSpotAt(spot, 160);

  await pinchTo('Fit', 7);
  await expect.poll(redArea).toEqual(fitted);

  // Over the Inspector, scrolling still scrolls it.
  await changeWindow({ size: [1000, 500] });
  const panel = await page.locator('#main-panel').boundingBox();
  await page.mouse.move(panel.x + 50, panel.y + 50);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.locator('#main-panel').evaluate((element) => element.scrollTop)).toBe(100);
  await expect(zoomButton()).toHaveText('Fit');
});

test('scrolling over the zoom button zooms at the centre, up to go in and down to go out, and it still clicks', async () => {
  await openDrawn('middle.png', [[0, 0, ...SPOT_SIZE, '#808080'], [1480, 980, 40, 40, '#ff0000']], SPOT_SIZE);
  await zoomButton().hover();
  const scrollTo = async (level, deltaY) => {
    for (let i = 0; i < 100 && (await zoomButton().textContent()) !== level; i++) await page.mouse.wheel(0, deltaY);
    await expect(zoomButton()).toHaveText(level);
  };
  await scrollTo('400%', -100);
  await expectSpotAt([0, 0], 160);
  await scrollTo('Fit', 100);
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('100%');
  await expectSpotAt([0, 0], 40);
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('Fit');
});

test('Z zooms at the cursor, or at the centre like the button and the menu item, but only types in a text box', async () => {
  await openSpot();
  const spot = await atFit(SPOT, SPOT_SIZE);
  await hover(...spot);
  await page.keyboard.press('z');
  await expectSpotAt(spot, 40);
  await page.keyboard.press('z');
  await expect(zoomButton()).toHaveText('Fit');

  // The photo's middle, (1500, 1000), in the Canvas's.
  const dpr = await page.evaluate(() => devicePixelRatio);
  const centred = [(SPOT[0] - 1500) / dpr, (SPOT[1] - 1000) / dpr];
  await undoButton().hover({ force: true }); // off the Canvas
  await page.keyboard.press('z');
  await expectSpotAt(centred, 40);
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('Fit');
  await zoomButton().click();
  await expectSpotAt(centred, 40);
  await clickEdit('view-zoom');
  await expect(zoomButton()).toHaveText('Fit');
  await clickEdit('view-zoom');
  await expectSpotAt(centred, 40);

  await enter('Exposure', '1');
  await box('Exposure').selectText();
  await box('Exposure').pressSequentially('z');
  await expect(box('Exposure')).toHaveValue('z');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(zoomButton()).toHaveText('100%');

  await openSpot('another.png');
  await expect(zoomButton()).toHaveText('Fit');
});

test('resizing the window while zoomed keeps the middle in the middle, and goes to Fit once the photo would fall short of it', async () => {
  await openDrawn('middle.png', [[0, 0, ...SPOT_SIZE, '#808080'], [1480, 980, 40, 40, '#ff0000']], SPOT_SIZE);
  await zoomButton().click();
  await expectSpotAt([0, 0], 40);
  await changeWindow({ size: [900, 550] });
  await expectSpotAt([0, 0], 40);

  await zoomButton().click();
  await expect(zoomButton()).toHaveText('Fit');
  await hover(0, 0);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -5);
  await page.keyboard.up('Control');
  await expect(zoomButton()).toHaveText(/%/);
  await changeWindow({ size: [1200, 800] });
  await expect(zoomButton()).toHaveText('Fit');
});

test('at 400% the far end of a 6000 px wide photo is drawn, read out and marked at the right pixel', async () => {
  // One white pixel at (5990, 200) on grey.
  const size = [6000, 400];
  await openDrawn('wide.png', [[0, 0, ...size, '#808080'], [5990, 200, 1, 1, '#ffffff']], size);
  await page.keyboard.press('k');
  await hover(0, 0);
  await pinchTo('400%', -20);
  await page.mouse.wheel(15000, 0); // to the photo's right edge

  const canvas = await page.evaluate(() => {
    const { width, height } = document.getElementById('document-canvas');
    return { width, height, dpr: devicePixelRatio };
  });
  await expect.poll(async () => (await redArea())?.x).toBe(canvas.width - 40);
  const area = await redArea();
  expect(area).toMatchObject({ width: 4, height: 4, count: 16 });
  // Its corners, and just outside each.
  const at = (x, y) => hover((x + 0.5 - canvas.width / 2) / canvas.dpr, (y + 0.5 - canvas.height / 2) / canvas.dpr);
  for (const [x, y, value] of [[0, 0, '100.0'], [-1, 0, '50.2'], [0, -1, '50.2'], [3, 3, '100.0'], [4, 3, '50.2'], [3, 4, '50.2']]) {
    await at(area.x + x, area.y + y);
    await expect.poll(readoutValues, `at ${x}, ${y}`).toEqual([value, value, value]);
  }
});

test('zoomed in, every pixel looks as it does in an Export, with the Adjustments that depend on its place', async () => {
  // Straight from the pipeline, as a screenshot shifts some colours by a few levels.
  const photo = (await fs.readFile(fixture('large.jpg'))).toString('base64');
  const differences = await page.evaluate(async (base64) => {
    const { createPipeline } = await import('./pipeline.js');
    const { decode } = await import('./decode.js');
    const { defaultDevelopSettings } = await import('./adjustments.js');
    const pipeline = await createPipeline();
    const photo = await pipeline.load(await decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), 'photo.jpg'));
    const whole = { x: 0, y: 0, width: photo.width, height: photo.height };
    const developSettings = { ...defaultDevelopSettings(), shadows: 40, texture: 60, clarity: 40, dehaze: 30, vignetteAmount: -60, grainAmount: 30, noiseReductionLuminance: 60, sharpeningAmount: 80 };
    const read = (image) => {
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    };
    // The part of the photo, enlarged by `level`, that a `width` × `height` Canvas shows from (x, y) on.
    const shown = (level, x, y, width, height) => {
      const surface = new OffscreenCanvas(width, height);
      const rect = { x: -x, y: -y, w: 1600 * level, h: 1200 * level };
      const checker = { light: '#565656', dark: '#303030', size: 16 };
      pipeline.draw(pipeline.configure(surface), photo, whole, developSettings, whole, rect, level >= 1, checker, { shadows: false, highlights: false });
      return read(surface);
    };
    // The largest between `part` and what `pixelAt` says is at each of its pixels in `whole`.
    const largestDifference = (part, whole, pixelAt) => {
      let largest = 0;
      for (let i = 0; i < part.data.length; i += 4) {
        const [x, y] = pixelAt((i / 4) % part.width, Math.floor(i / 4 / part.width));
        for (let c = 0; c < 3; c++) largest = Math.max(largest, Math.abs(part.data[i + c] - whole.data[(y * whole.width + x) * 4 + c]));
      }
      return largest;
    };
    const exported = read(await createImageBitmap(new Blob([await pipeline.export(photo, whole, developSettings, 'image/png')])));
    return {
      '60%, against all of it at 60%': largestDifference(shown(0.6, 300, 200, 500, 400), shown(0.6, 0, 0, 960, 720), (x, y) => [x + 300, y + 200]),
      '100%, against the Export': largestDifference(shown(1, 700, 500, 900, 700), exported, (x, y) => [x + 700, y + 500]),
      '400%, against the Export': largestDifference(shown(4, 5500, 4100, 900, 700), exported, (x, y) => [Math.floor((x + 5500) / 4), Math.floor((y + 4100) / 4)]),
    };
  }, photo);
  for (const [name, difference] of Object.entries(differences)) expect(difference, name).toBeLessThanOrEqual(1); // rounding
});

// The detail pre-pass's copies

// Records the detail pre-pass's copies from now on, for detailCopies(). The photo must be open already, as opening one makes
// textures of the same format. To open another after it, give the `width` of the copies to record.
async function recordDetailCopies(width) {
  await page.evaluate((width) => {
    globalThis.detailCopies = [];
    const createTexture = GPUDevice.prototype.createTexture;
    GPUDevice.prototype.createTexture = function (descriptor) {
      const texture = createTexture.call(this, descriptor);
      if (descriptor.format !== 'rgba16float' || (width && texture.width !== width)) return texture;
      const copy = { live: true };
      detailCopies.push(copy);
      texture.destroy = () => {
        copy.live = false;
        GPUTexture.prototype.destroy.call(texture);
      };
      return texture;
    };
  }, width);
}

// Waits until what was asked for so far is on its way to the GPU.
const drawn = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

// How many copies were made, and how many of them still take up memory.
const detailCopies = () => page.evaluate(() => ({ made: detailCopies.length, live: detailCopies.filter(({ live }) => live).length }));

test('with Detail on, the photo is cleaned again only when a Detail setting changes, and the copy goes with the photo', async () => {
  await showModule('Basic');
  await openFile(fixture('large.jpg'));
  await zoomButton().click();
  await recordDetailCopies(1600);
  await enter('Noise Reduction Luminance', '60');
  await enter('Sharpening Amount', '80');
  await drawn();
  const { made, live } = await detailCopies();
  expect(made).toBeGreaterThan(0);
  expect(live).toBe(1);

  const { x, y, width, height } = await exposureSlider().boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.7, y + height / 2, { steps: 10 });
  await page.mouse.up();
  await hover(0, 0);
  await expect(rgbReadout()).toBeVisible();
  await exportTo(inFolder('exported.png'));
  expect(await detailCopies()).toEqual({ made, live: 1 });

  await enter('Sharpening Amount', '0');
  await expect.poll(detailCopies).toEqual({ made: made + 1, live: 1 });
  await enter('Noise Reduction Luminance', '0');
  await expect.poll(detailCopies).toEqual({ made: made + 1, live: 0 });
  await enter('Sharpening Amount', '80');
  await expect.poll(detailCopies).toEqual({ made: made + 2, live: 1 });
  await openFile(fixture('patches.png'));
  await expect.poll(detailCopies).toEqual({ made: made + 2, live: 0 });
});

test('with Detail on, a pinch cleans the photo again only once it stops, and 100% keeps no copy for a smaller size', async () => {
  await openSpot(); // larger than the Canvas
  await recordDetailCopies();
  await enter('Sharpening Amount', '80');
  await countedColumns();
  await expect.poll(detailCopies).toEqual({ made: 2, live: 2 }); // for the Histogram, and for the Canvas at Fit

  await hover(0, 0);
  await page.keyboard.down('Control');
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, i % 2 ? 1 : -2);
    await drawn();
  }
  await page.keyboard.up('Control');
  await expect(zoomButton()).toHaveText(/%/);
  await expect.poll(async () => (await detailCopies()).live).toBe(2);
  const { made } = await detailCopies();
  expect(made).toBeLessThan(7); // 3, but a slow computer may take a gap between two events for the end

  await zoomButton().click(); // to Fit
  await expect.poll(detailCopies).toEqual({ made: made + 1, live: 2 });
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('100%');
  await expect.poll(detailCopies).toEqual({ made: made + 1, live: 1 });
});

test('an Export with Detail on keeps to its own photo while another of the same size opens', async () => {
  await openEdge();
  await enter('Sharpening Amount', '150');
  await exportTo(inFolder('alone.png'));
  await stubSaveDialog(inFolder('exported.png'));
  await holdExport('the save dialog is open');
  await exportButton().click();

  await openFile(fixture('patches.png'));
  await enter('Sharpening Amount', '150');
  await countedColumns();
  await finishExport();

  await expect(exportStatus()).toHaveText('Exported exported.png');
  const exported = await readImage(inFolder('exported.png'));
  expect(await exported.differenceFrom(await readImage(inFolder('alone.png')))).toBe(0);
});

test('a copy that ran out of graphics memory is made again, not kept', async () => {
  await openEdge();
  await recordDetailCopies();
  // A real shortage can't be caused reliably, so fake the GPU's report of one.
  await page.evaluate(() => {
    globalThis.popErrorScope = GPUDevice.prototype.popErrorScope;
    GPUDevice.prototype.popErrorScope = async () => new GPUOutOfMemoryError('faked by the test');
  });
  await enter('Sharpening Amount', '80');
  await expect.poll(async () => (await detailCopies()).made).toBeGreaterThan(0);
  await expect.poll(async () => (await detailCopies()).live).toBe(0);
  const { made } = await detailCopies();

  await page.evaluate(() => (GPUDevice.prototype.popErrorScope = globalThis.popErrorScope));
  await exportTo(inFolder('exported.png'));
  expect(await detailCopies()).toEqual({ made: made + 1, live: 1 });
});

// Sidecar
const sidecarOf = async (name) => JSON.parse(await fs.readFile(inFolder(`${name}.magenta`), 'utf8'));
const exposureIn = async (name) => (await sidecarOf(name).catch(() => null))?.developSettings.exposure;

// Writes a Sidecar for the photo `name` in this test's folder: `content` as it is if it's text, or else as Develop settings.
async function writeSidecar(name, content) {
  const text = typeof content === 'string' ? content : JSON.stringify({ version: 1, developSettings: content });
  await fs.writeFile(inFolder(`${name}.magenta`), text);
}

// Replaces the native question dialogs with one that records each question in `questions` and picks the button `answer`.
async function stubQuestions(answer) {
  await electronApp.evaluate(({ dialog }, answer) => {
    globalThis.questions = [];
    dialog.showMessageBox = async (_win, options) => {
      globalThis.questions.push(options.message);
      return { response: options.buttons.indexOf(answer) };
    };
  }, answer);
}
const questions = () => electronApp.evaluate(() => globalThis.questions);

const clickClose = () => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
const clickQuit = () => electronApp.evaluate(({ app }) => void setImmediate(() => app.quit()));

test('edits, curves included, save by themselves and are back after opening another photo and after a restart', async () => {
  const photo = await copyFixture('patches.png');
  const bytes = await fs.readFile(photo);
  await openFile(photo);
  const straight = await greyPatch();
  await enter('Exposure', '-1');
  await changePointCurve();
  const [point, grey] = [await pointLevels(2), await greyPatch()];
  expect(grey).not.toEqual(straight);
  await expect.poll(async () => (await sidecarOf('patches.png').catch(() => null))?.developSettings.pointCurve[1]).toEqual(point);

  const expectEdits = async () => {
    await expect(exposureBox()).toHaveValue('-1.00');
    expect(await pointLevels(2)).toEqual(point);
    await expect.poll(greyPatch).toEqual(grey);
  };
  await openFile(await copyFixture('opaque.jpg'));
  await expect(exposureBox()).toHaveValue('0.00');
  await openFile(photo);
  await expectEdits();
  await expect(undoButton()).toBeDisabled();

  await electronApp.close();
  await start();
  await openFile(photo);
  await expectEdits();
  expect(await fs.readFile(photo)).toEqual(bytes);
  expect(await filesInFolder()).toEqual(['opaque.jpg', 'patches.png', 'patches.png.magenta']);
});

for (const [how, leave] of [['closing the window', clickClose], ['quitting', clickQuit]]) {
  test(`${how} straight after a change saves it, also while an earlier save is still running`, async () => {
    await openFile(await copyFixture('patches.png'));
    // Every save now takes a while.
    await electronApp.evaluate(() => {
      const fs = process.getBuiltinModule('node:fs/promises');
      const { rename } = fs;
      fs.rename = async (...args) => {
        globalThis.saving = true;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return rename(...args);
      };
    });
    await enter('Exposure', '1');
    await expect.poll(() => electronApp.evaluate(() => globalThis.saving)).toBe(true);
    await exposureBox().press('ArrowUp');
    const closed = electronApp.waitForEvent('close');
    await leave();
    await closed;

    expect(await exposureIn('patches.png')).toBe(101);
    expect(await filesInFolder()).toEqual(['patches.png', 'patches.png.magenta']); // no temporary file either
  });
}

test('quitting while the page is still busy saves the key press it has not handled yet', async () => {
  await showModule('Basic');
  await openFile(await copyFixture('patches.png'));
  await exposureSlider().focus();
  await page.evaluate(() => {
    const block = () => {
      const end = performance.now() + 800;
      while (performance.now() < end);
    };
    setTimeout(block, 50);
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  page.keyboard.press('ArrowUp').catch(() => {}); // not awaited, as the page answers only once it's free, if it still can
  await new Promise((resolve) => setTimeout(resolve, 50));
  const closed = electronApp.waitForEvent('close');
  await clickQuit();
  await closed;

  expect(await exposureIn('patches.png')).toBe(1);
});

test('quitting works even if the page is frozen for good', async () => {
  await page.evaluate(() => {
    const freeze = () => {
      for (;;);
    };
    setTimeout(freeze, 50);
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const closed = electronApp.waitForEvent('close', { timeout: 10_000 });
  await clickQuit();
  await closed;
});

test('opening the same photo again, or reloading, straight after a change keeps it', async () => {
  const photo = await copyFixture('patches.png');
  await openFile(photo);
  await enter('Exposure', '1');
  await clickFileOpen();
  await expect(undoButton()).toBeDisabled(); // it has opened again
  await expect(exposureBox()).toHaveValue('+1.00');

  await enter('Exposure', '2');
  await page.reload();
  await openFile(photo);
  await expect(exposureBox()).toHaveValue('+2.00');
});

test('there is no Sidecar at the defaults, and undoing everything deletes it', async () => {
  await openFile(await copyFixture('patches.png'));
  await enter('Exposure', '1');
  await enter('Contrast', '20');
  await expect.poll(async () => (await sidecarOf('patches.png').catch(() => null))?.developSettings.contrast).toBe(20);

  await undoButton().click();
  await expect.poll(async () => (await sidecarOf('patches.png')).developSettings.contrast).toBe(0);
  await undoButton().click();
  await expect.poll(filesInFolder).toEqual(['patches.png']);
  await redoButton().click();
  await expect.poll(() => exposureIn('patches.png')).toBe(100);
});

test('a damaged or newer Sidecar is reported and renamed, and the photo opens without edits', async () => {
  await showModule('Basic');
  await recordErrorBoxes();
  const photo = await copyFixture('patches.png');
  const newer = '{"version": 4, "developSettings": {"exposure": 100}}';
  const opened = (why, kept) => ({
    title: "Couldn't read edits",
    content: `The edits saved for patches.png ${why}, so it opened without them. They were kept as ${kept}.`,
  });
  await writeSidecar('patches.png', '{"version": 1, "devel');
  await openFile(photo);
  await expect.poll(errorBoxes).toEqual([opened('are damaged', 'patches.png.magenta.bak')]);
  await expect(exposureBox()).toHaveValue('0.00');
  await enter('Exposure', '1');
  await expect.poll(() => exposureIn('patches.png')).toBe(100);

  await writeSidecar('patches.png', newer);
  await openFile(await copyFixture('opaque.jpg'));
  await openFile(photo);
  await expect.poll(async () => (await errorBoxes())[1]).toEqual(opened('were saved by a newer version of Magenta', 'patches.png.magenta-2.bak'));
  await expect(exposureBox()).toHaveValue('0.00');
  expect(await filesInFolder()).toEqual(['opaque.jpg', 'patches.png', 'patches.png.magenta-2.bak', 'patches.png.magenta.bak']);
  expect(await fs.readFile(inFolder('patches.png.magenta.bak'), 'utf8')).toBe('{"version": 1, "devel');
  expect(await fs.readFile(inFolder('patches.png.magenta-2.bak'), 'utf8')).toBe(newer);
});

test('a Sidecar with values out of range opens at the limit, and brings a removed Module back to Main', async () => {
  await showAllModules();
  await removeButton('Effects').click();
  await removeButton('Detail').click();
  const photo = await copyFixture('patches.png');
  await writeSidecar('patches.png', { grainAmount: 700 });

  await openFile(photo);

  await expect(headings()).toHaveText(['Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Effects']);
  await expect(box('Grain Amount')).toHaveValue('100');
  await expect(exposureBox()).toHaveValue('0.00');
});

test('in a read-only folder the user is told once, can keep editing, and is asked before the edits are lost', async () => {
  test.skip(process.platform === 'win32', 'folders have no read-only mode there');
  await recordErrorBoxes();
  await stubQuestions('Cancel');
  const opaque = await copyFixture('opaque.jpg');
  await fs.mkdir(inFolder('locked'), { recursive: true });
  await fs.copyFile(fixture('patches.png'), inFolder('locked/patches.png'));
  await fs.chmod(inFolder('locked'), 0o555);
  try {
    await openFile(inFolder('locked/patches.png'));
    await enter('Exposure', '1');
    const told = {
      title: "Couldn't save edits",
      content: "Couldn't save your edits to patches.png: you don't have permission to save in that folder. You can keep editing.",
    };
    await expect.poll(errorBoxes).toEqual([told]);
    await enter('Exposure', '2');
    await page.waitForTimeout(600); // long enough for the next save to fail too
    expect(await errorBoxes()).toEqual([told]);

    const question = 'Your edits to “patches.png” couldn\'t be saved. Do you want to discard them?';
    await stubOpenDialog(opaque);
    for (const [i, leave] of [clickFileOpen, clickClose, clickQuit].entries()) {
      await leave();
      await expect.poll(questions).toEqual(Array(i + 1).fill(question));
      await page.waitForTimeout(300); // long enough for it to have closed all the same
      await expect(page).toHaveTitle('patches.png — Magenta');
      await expect(exposureBox()).toHaveValue('+2.00');
    }

    // Back at the defaults there is nothing to lose.
    await undoButton().click();
    await undoButton().click();
    await openFile(opaque);
    expect(await questions()).toHaveLength(3);

    await openFile(inFolder('locked/patches.png'));
    await enter('Exposure', '1');
    await stubQuestions('Discard edits');
    await openFile(opaque);
    await openFile(inFolder('locked/patches.png'));
    await expect(exposureBox()).toHaveValue('0.00');
    await enter('Exposure', '1');
    const closed = electronApp.waitForEvent('close');
    await clickQuit();
    await closed;
    expect(await fs.readdir(inFolder('locked'))).toEqual(['patches.png']);
  } finally {
    await fs.chmod(inFolder('locked'), 0o755);
  }
});

const exportEditsButton = () => page.getByRole('button', { name: 'Export edits' });
const downloads = () => electronApp.evaluate(({ app }) => app.getPath('downloads'));

test('Export edits writes a Sidecar that gives a copy of the photo the same look, and says what was exported', async () => {
  await expect(exportEditsButton()).toBeDisabled();
  await openFile(await copyFixture('patches.png'));
  await enter('Exposure', '-1');
  await changePointCurve();
  const [point, grey] = [await pointLevels(2), await greyPatch()];
  const exportedPath = inFolder('copy.png.magenta');

  await stubSaveDialog(exportedPath);
  await exportEditsButton().click();

  await expect(exportStatus()).toHaveText('Exported copy.png.magenta');
  expect(await saveDialogCalls()).toEqual([{
    defaultPath: path.join(await downloads(), 'patches.png.magenta'),
    filters: [{ name: 'Magenta edits', extensions: ['magenta'] }],
    properties: ['showOverwriteConfirmation'],
  }]);
  await electronApp.evaluate(({ shell }) => (shell.showItemInFolder = (filePath) => (globalThis.revealed = filePath)));
  await revealButton().click();
  await expect.poll(() => electronApp.evaluate(() => globalThis.revealed)).toBe(exportedPath);

  await openFile(await copyFixture('patches.png', 'copy.png'));
  await expect(exportStatus()).toHaveText('');
  await expect(exposureBox()).toHaveValue('-1.00');
  expect(await pointLevels(2)).toEqual(point);
  await expect.poll(greyPatch).toEqual(grey);
});

test('File → Export Edits… works with nothing changed, adds a missing extension, and tells when it fails', async () => {
  const item = (use) => electronApp.evaluate(({ Menu, BrowserWindow }, use) => {
    const { enabled, click } = Menu.getApplicationMenu().getMenuItemById('file-export-edits');
    if (use) click(null, BrowserWindow.getAllWindows()[0]);
    return enabled;
  }, use);
  expect(await item(false)).toBe(false);
  await recordErrorBoxes();
  await stubQuestions('Replace');
  await openFile(await copyFixture('patches.png'));
  expect(await item(false)).toBe(true);
  await fs.writeFile(inFolder('taken.magenta'), 'someone else');

  await stubSaveDialog(inFolder('taken'));
  await item(true);
  await expect(exportStatus()).toHaveText('Exported taken.magenta');
  expect(await questions()).toEqual(['“taken.magenta” already exists. Do you want to replace it?']);
  expect((await sidecarOf('taken')).developSettings.exposure).toBe(0);
  expect(await filesInFolder()).toEqual(['patches.png', 'taken.magenta']);

  await stubSaveDialog(null);
  await item(true);
  await expect.poll(async () => (await saveDialogCalls()).length).toBe(1);
  await expect(exportEditsButton()).toBeEnabled();
  await expect(exportStatus()).toHaveText('Exported taken.magenta'); // cancelled

  await stubSaveDialog(inFolder('missing/edits.magenta'));
  await exportEditsButton().click();
  await expect.poll(errorBoxes).toEqual([
    { title: "Couldn't export edits", content: "Couldn't export the edits to patches.png: something went wrong while writing the file." },
  ]);
  await expect(exportEditsButton()).toBeEnabled();
});

test('the Export and Export edits buttons share one line and fit the narrowest Inspector', async () => {
  await openPatches();
  await dragInspectorEdge(1000);
  expect(await inspectorWidth()).toBe(280);
  const [first, second] = [await exportButton().boundingBox(), await exportEditsButton().boundingBox()];
  expect(second.y).toBe(first.y);
  expect(second.height).toBe(first.height);
  await stubSaveDialog(inFolder('exported.png'));
  await holdExport('it is being encoded');
  await exportButton().click();
  await expect(exportButton()).toHaveText('Exporting…');
  expect(await exportButton().boundingBox()).toEqual(first); // the longer text doesn't move anything
  for (const button of [exportButton(), exportEditsButton()]) {
    expect(await button.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await finishExport();
  await expect(exportStatus()).toHaveText('Exported exported.png');
});

test('a damaged Sidecar in a read-only folder stays as it is, and nothing is asked once a change is undone', async () => {
  test.skip(process.platform === 'win32', 'folders have no read-only mode there');
  await recordErrorBoxes();
  await stubQuestions('Cancel');
  const opaque = await copyFixture('opaque.jpg');
  await fs.mkdir(inFolder('locked'), { recursive: true });
  await fs.copyFile(fixture('patches.png'), inFolder('locked/patches.png'));
  await writeSidecar('locked/patches.png', 'damaged');
  await fs.chmod(inFolder('locked'), 0o555);
  try {
    await openFile(inFolder('locked/patches.png'));
    await expect.poll(errorBoxes).toEqual([
      { title: "Couldn't read edits", content: 'The edits saved for patches.png are damaged, so it opened without them.' },
    ]);
    await enter('Exposure', '1');
    await expect.poll(async () => (await errorBoxes())[1]?.title).toBe("Couldn't save edits");
    await undoButton().click();
    await openFile(opaque);
    expect(await questions()).toEqual([]);
    expect(await fs.readFile(inFolder('locked/patches.png.magenta'), 'utf8')).toBe('damaged');
  } finally {
    await fs.chmod(inFolder('locked'), 0o755);
  }
});

test('Before keeps the zoom level and place, and leaves the Sidecar as it is', async () => {
  await openSpot();
  await enter('Exposure', '-1');
  await expect.poll(() => exposureIn('spot.png')).toBe(-100);
  await page.keyboard.press('Tab'); // out of the box
  const spot = await atFit(SPOT, SPOT_SIZE);
  await hover(...spot);
  await page.mouse.down();
  await page.mouse.up();
  await expect(zoomButton()).toHaveText('100%');

  await page.keyboard.press('\\');
  await expectBefore(true);
  await expectSpotAt(spot, 40); // in its unedited red
  await expect(zoomButton()).toHaveText('100%');
  await page.waitForTimeout(600); // long enough for a save
  expect(await exposureIn('spot.png')).toBe(-100);

  await page.keyboard.press('\\');
  await expectBefore(false);
  await expect.poll(redArea).toBe(null); // darkened again
  await expect(zoomButton()).toHaveText('100%');
});

// Crop

test('a cropped Export has the pixels the Histogram counts, and only the Vignette depends on the Crop', async () => {
  // Straight from the pipeline, as the drawn bars don't show one pixel in thousands.
  const base64 = (await fs.readFile(fixture('large.jpg'))).toString('base64');
  const result = await page.evaluate(async (base64) => {
    const { createPipeline } = await import('./pipeline.js');
    const { decode } = await import('./decode.js');
    const { defaultDevelopSettings } = await import('./adjustments.js');
    const pipeline = await createPipeline();
    const photo = await pipeline.load(await decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), 'photo.jpg'));
    const whole = { x: 0, y: 0, width: photo.width, height: photo.height };
    const crop = { x: 333, y: 217, width: 701, height: 453 };
    const exported = async (crop, changes) => {
      const settings = { ...defaultDevelopSettings(), ...changes };
      const bitmap = await createImageBitmap(new Blob([await pipeline.export(photo, crop, settings, 'image/png')]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const at = ({ data, width }, x, y) => [...data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];

    // What measures the whole photo or a pixel's neighbours, beyond the Crop too.
    const measured = { shadows: 40, highlights: -30, texture: 60, clarity: 40, dehaze: 30, sharpeningAmount: 80, noiseReductionLuminance: 60, grainAmount: 60 };
    const [all, part] = [await exported(whole, measured), await exported(crop, measured)];
    let different = 0;
    for (let y = 0; y < crop.height; y++) {
      for (let x = 0; x < crop.width; x++) different += at(part, x, y).join() !== at(all, x + crop.x, y + crop.y).join();
    }

    const vignetted = { ...measured, vignetteAmount: -60 };
    const settings = { ...defaultDevelopSettings(), ...vignetted };
    const image = await exported(crop, vignetted);
    const levels = [0, 1, 2].map(() => new Array(256).fill(0));
    image.data.forEach((level, i) => i % 4 < 3 && levels[i % 4][level]++);
    const { red, green, blue } = await pipeline.histogram(photo, crop, settings);
    const pixels = [];
    for (const [x, y] of [[0, 0], [700, 452], [350, 226], [13, 440]]) {
      const read = await pipeline.pixel(photo, crop, settings, x + crop.x, y + crop.y);
      pixels.push([read.slice(0, 3), at(image, x, y)]);
    }
    // On a white photo, the Vignette alone.
    const white = new OffscreenCanvas(300, 200);
    white.getContext('2d').fillStyle = '#fff';
    white.getContext('2d').fillRect(0, 0, 300, 200);
    const whitePhoto = await pipeline.load(await decode(await white.convertToBlob(), 'photo.png'));
    const png = await pipeline.export(whitePhoto, { x: 0, y: 0, width: 101, height: 81 }, { ...defaultDevelopSettings(), vignetteAmount: -100 }, 'image/png');
    const context = new OffscreenCanvas(101, 81).getContext('2d');
    context.drawImage(await createImageBitmap(new Blob([png])), 0, 0);
    const corners = [[0, 0], [100, 0], [0, 80], [100, 80]].map(([x, y]) => context.getImageData(x, y, 1, 1).data[0]);
    return { size: [image.width, image.height], different, levels, counted: [red, green, blue].map((counts) => [...counts]), pixels, corners, middle: context.getImageData(50, 40, 1, 1).data[0] };
  }, base64);

  expect(result.size).toEqual([701, 453]);
  expect(result.different).toBe(0);
  expect(result.counted).toEqual(result.levels);
  for (const [read, exported] of result.pixels) expect(read).toEqual(exported);
  expect(result.middle).toBe(255);
  expect(new Set(result.corners).size).toBe(1);
  expect(result.corners[0]).toBeLessThan(100);
});

const cropButton = () => toolbar().getByRole('button', { name: 'Crop' });
const cropBox = () => page.getByRole('group', { name: 'Crop' });
const shape = (name) => cropBox().getByRole('radio', { name, exact: true });
const cropFrame = () => page.locator('.crop-frame');

async function expectCropMode(on) {
  await expect(cropButton()).toHaveAttribute('aria-pressed', String(on));
  await expect(cropBox()).toBeVisible({ visible: on });
  await expect(cropFrame()).toBeVisible({ visible: on });
}

// The Crop's size, from the line under the Histogram.
const expectSize = (width, height) => expect(photoSize()).toHaveText(`${width}\u202f×\u202f${height} px`);
const cropSize = async () => (await photoSize().textContent()).match(/\d+/g).map(Number);

// Presses the frame's edge or corner `handle` ('n', 'ne' and so on) and moves it by (dx, dy) CSS px. A 400×300 photo shows
// at 100%, so that's as many photo pixels. Lets go unless `hold`.
async function dragFrame(handle, dx, dy, { hold = false } = {}) {
  await drawn(); // so the frame is where the Crop is
  const { x, y, width, height } = await cropFrame().boundingBox();
  // 8px inside the frame, as the Inspector's edge lies over the Canvas's.
  const along = (start, side, before, after) => (handle.includes(before) ? start + 8 : handle.includes(after) ? start + side - 8 : start + side / 2);
  const [fromX, fromY] = [along(x, width, 'w', 'e'), along(y, height, 'n', 's')];
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + dx, fromY + dy, { steps: 5 });
  if (!hold) await page.mouse.up();
}

// Where the frame is, as offsets in CSS px from the Canvas's centre: [left, top, right, bottom].
async function frameEdges() {
  const canvas = await page.locator('#document-canvas').boundingBox();
  const { x, y, width, height } = await cropFrame().boundingBox();
  const [left, top] = [x - canvas.x - canvas.width / 2, y - canvas.y - canvas.height / 2];
  return [left, top, left + width, top + height].map(Math.round);
}

test('Crop mode shows the whole photo, darkened outside the frame, and leaving it shows only the Crop', async () => {
  await expect(cropButton()).toBeDisabled();
  await page.keyboard.press('r');
  await expectCropMode(false);
  await openPatches();
  await page.keyboard.press('z');
  await expect(zoomButton()).toHaveText('100%');

  await page.keyboard.press('r');
  await expectCropMode(true);
  await expect(zoomButton()).toHaveText('Fit');
  await expect(zoomButton()).toBeDisabled();
  await expect(shape('Free')).toBeChecked();
  await expect.poll(frameEdges).toEqual([-200, -150, 200, 150]);
  const blue = await bluePatch();

  await dragFrame('se', -140, -100);
  await expectSize(260, 200);
  await expect.poll(frameEdges).toEqual([-200, -150, 60, 50]);
  await expect.poll(async () => (await bluePatch())[2]).toBeLessThan(blue[2] - 80);
  expectClose(await canvasPixel(30, 30), blue, 2); // inside the frame
  // Only what the Crop keeps is read out and marked.
  await hover(30, 30);
  await expect(rgbReadout()).toBeVisible();
  await hover(100, 75);
  await expect(rgbReadout()).toBeHidden();
  await page.keyboard.press('k');
  await expect.poll(async () => mark(await canvasPixel(30, -30))).toBe('red'); // the white patch
  expect(mark(await whitePatch())).toBe(null);
  await page.keyboard.press('k');

  await page.keyboard.press('Enter');
  await expectCropMode(false);
  await expect(zoomButton()).toBeEnabled();
  await expectSize(260, 200);
  await expect.poll(async () => { const { drawn, dpr } = await documentLayout(); return [drawn.width / dpr, drawn.height / dpr]; }).toEqual([260, 200]);
  expectClose(await canvasPixel(100, 80), blue, 2); // photo pixel (230, 180)
});

test('each shape holds its proportions while the frame is dragged, in both orientations', async () => {
  await openFile(fixture('large.jpg')); // 1600×1200, in a landscape Canvas
  await page.keyboard.press('r');
  const longByShort = { Original: 4 / 3, '1:1': 1, '4:5': 5 / 4, '3:2': 3 / 2, '16:9': 16 / 9 };
  for (const [name, expected] of Object.entries(longByShort)) {
    await shape(name).click();
    await expect(shape(name)).toBeChecked();
    for (const portrait of [false, true]) {
      if (portrait) await cropBox().getByRole('button', { name: 'Swap portrait and landscape' }).click();
      const ratio = portrait ? 1 / expected : expected;
      const expectShape = async () => {
        const [width, height] = await cropSize();
        expect(Math.abs(width - height * ratio), `${name}: ${width} × ${height}`).toBeLessThanOrEqual(0.51 + 0.5 * ratio);
      };
      await expectShape();
      for (const [handle, dx, dy] of [['se', -130, -20], ['w', 40, 0], ['n', 10, -25], ['nw', -500, -500]]) {
        await dragFrame(handle, dx, dy, { hold: true });
        await expectShape();
        await page.mouse.up();
        await expectShape();
      }
    }
    await cropBox().getByRole('button', { name: 'Swap portrait and landscape' }).click();
    await cropBox().getByRole('button', { name: 'Reset' }).click();
    await expectSize(1600, 1200);
  }

  // Free again: one side moves without the other.
  await shape('Free').click();
  await dragFrame('e', -100, 0);
  expect((await cropSize())[1]).toBe(1200);
});

test('Enter, R and Done keep the Crop, Esc puts back the earlier one, and Reset shows the whole photo', async () => {
  await openPatches();
  const ways = [() => page.keyboard.press('Enter'), () => page.keyboard.press('r'), () => cropBox().getByRole('button', { name: 'Done' }).click(), () => cropButton().click()];
  let width = 400;
  for (const keep of ways) {
    await page.keyboard.press('r');
    await expectCropMode(true);
    await dragFrame('e', -20, 0);
    await keep();
    await expectCropMode(false);
    width -= 20;
    await expectSize(width, 300);
  }

  await clickEdit('view-crop');
  await expectCropMode(true);
  await dragFrame('e', -100, 0);
  await shape('1:1').click();
  await expectSize(300, 300);
  await page.keyboard.press('Escape');
  await expectCropMode(false);
  await expectSize(320, 300);
  await undoButton().click(); // Esc can be taken back
  await expectSize(300, 300);
  await redoButton().click();
  await expectSize(320, 300);

  await cropButton().click();
  await cropBox().getByRole('button', { name: 'Reset' }).click();
  await expectSize(400, 300);
  await expect.poll(frameEdges).toEqual([-200, -150, 200, 150]);
  // A shape picked with the mouse doesn't keep Enter for itself, but a button reached with the keyboard does.
  await shape('1:1').click();
  await page.keyboard.press('Enter');
  await expectCropMode(false);
  await expectSize(300, 300);
  await undoButton().click();
  await expectSize(400, 300);
  await page.keyboard.press('r');
  await undoButton().click();
  await expectSize(320, 300);
  await page.keyboard.press('Enter');
  await expectCropMode(false);
  await expectSize(320, 300);
  await page.keyboard.press('r');
  await shape('Free').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expectCropMode(true);
  await expectSize(281, 300); // as tall as the photo
});

test('in a text box R, Enter and Esc leave Crop mode alone, and so does R with Ctrl or Cmd', async () => {
  await showModule('Basic');
  await openPatches();
  await exposureBox().click();
  await exposureBox().pressSequentially('r');
  await expectCropMode(false);
  await exposureBox().fill('');
  await page.keyboard.press('Tab');
  await page.keyboard.press('r');
  await expectCropMode(true);

  await enter('Exposure', '1');
  await expect(exposureBox()).toHaveValue('+1.00');
  await exposureBox().press('Escape');
  await exposureBox().press('r');
  await expectCropMode(true);
  const prevented = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expectCropMode(true);
});

test('each drag of the frame is one Step, undone and redone in and out of Crop mode, with the Adjustments between', async () => {
  await openPatches();
  await page.keyboard.press('r');
  await dragFrame('e', -40, 0);
  await enter('Exposure', '1');
  await dragFrame('s', 0, -30);
  await expectSize(360, 270);

  await undoButton().click();
  await expectSize(360, 300);
  await expect.poll(frameEdges).toEqual([-200, -150, 160, 150]);
  await undoButton().click();
  await expect(exposureBox()).toHaveValue('0.00');
  await expectSize(360, 300);
  await cropBox().getByRole('button', { name: 'Done' }).click();
  await expectCropMode(false);

  await undoButton().click();
  await expectSize(400, 300);
  await expect(undoButton()).toBeDisabled();
  await redoButton().click();
  await expectSize(360, 300);
  await redoButton().click();
  await redoButton().click();
  await expectSize(360, 270);
  await expect(exposureBox()).toHaveValue('+1.00');
  await expect(redoButton()).toBeDisabled();
  await expect.poll(async () => { const { drawn, dpr } = await documentLayout(); return [drawn.width / dpr, drawn.height / dpr]; }).toEqual([360, 270]);
});

test('dragging the photo moves it behind the frame, which stays where it is until the whole photo is back in place', async () => {
  await openPatches();
  const red = await redPatch();
  await page.keyboard.press('r');
  await dragFrame('nw', 100, 80);
  await dragFrame('se', -100, -80);
  await expect.poll(frameEdges).toEqual([-100, -70, 100, 70]);
  const canvas = await page.locator('#document-canvas').boundingBox();
  const [x, y] = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y - 40, { steps: 5 });
  await drawn();
  await expect.poll(frameEdges).toEqual([-100, -70, 100, 70]);
  expectClose(await canvasPixel(50, 10), red, 3); // moved in from the bottom left
  await page.mouse.move(x + 900, y - 40, { steps: 5 }); // no further than the photo's edge
  await page.mouse.move(x + 60, y - 40, { steps: 5 });
  await page.mouse.up();

  await expect.poll(frameEdges).toEqual([-160, -30, 40, 110]);
  await expectSize(200, 140);
  // The pixel now under the cursor, 60 px right of and 40 px above the photo's middle, is outside the frame.
  await expect(rgbReadout()).toBeHidden();
  await undoButton().click();
  await expect.poll(frameEdges).toEqual([-100, -70, 100, 70]);
});

test('an exported Crop has its size, its EXIF says so, and its pixels match the RGB values and the Histogram', async () => {
  await fs.mkdir(test.info().outputDir, { recursive: true });
  await fs.writeFile(inFolder('photo.png'), pngWithExif(await fs.readFile(fixture('patches.png')), buildExif({ width: 400, height: 300 })));
  await openFile(inFolder('photo.png')); // 300×400, as its EXIF turns it
  await enter('Vignette Amount', '-70');
  await enter('Grain Amount', '40');
  await enter('Dehaze', '40');
  await page.keyboard.press('Tab');
  await cropButton().click();
  await dragFrame('nw', 61, 83);
  await dragFrame('se', -30, -55);
  await cropButton().click();
  await expectSize(209, 262);
  await exportTo(inFolder('exported.png'));

  const png = await readImage(inFolder('exported.png'));
  expect(png.size).toEqual([209, 262]);
  const exif = buildExif({ orientation: 1, width: 209, height: 262, colorSpace: 1, thumbnail: false });
  expect((await fs.readFile(inFolder('exported.png'))).includes(exif)).toBe(true);
  // Photo pixel (dx, dy) from the Crop's middle, which is between pixels across an odd side.
  for (const [x, y] of [[0, 0], [208, 261], [104, 131], [20, 200], [180, 40]]) {
    await hover(x - 104.5 + 0.5, y - 131 + 0.5);
    await expect.poll(readoutValues, `at ${x}, ${y}`).toEqual(percentages(await png.pixel(x, y)));
  }
  await page.mouse.move(5, 5);
  const counted = await countedColumns();
  await openFile(inFolder('exported.png'));
  // The middle of each bar, to a pixel, as Chromium can round its edges the other way. A test above compares the exact counts.
  const bars = (columns) => Array.from({ length: 256 }, (_, bin) => columns[Math.floor(((bin + 0.5) / 256) * columns.length)]);
  const furthest = async () => Math.max(...bars(await histogramColumns()).map((height, bin) => Math.abs(height - bars(counted)[bin])));
  await expect.poll(furthest).toBeLessThan(0.005);
});

test('the Crop is back after a restart, Before keeps it, and only a changed photo has a Sidecar', async () => {
  const photo = await copyFixture('patches.png');
  await openFile(photo);
  await page.keyboard.press('r');
  await shape('1:1').click();
  await dragFrame('se', -100, -100);
  await page.keyboard.press('r');
  await expectSize(200, 200);
  await expect.poll(async () => (await sidecarOf('patches.png').catch(() => null))?.crop).toEqual({ x: 50, y: 0, width: 200, height: 200, angle: 0, turns: 0, flipped: false });

  await enter('Exposure', '1');
  await page.keyboard.press('Tab');
  await beforeButton().click();
  await expectBefore(true);
  await expectSize(200, 200);
  await expect.poll(async () => (await documentLayout()).drawn.width / (await documentLayout()).dpr).toBe(200);
  await cropButton().click();
  await expectBefore(true);
  await page.keyboard.press('Escape'); // with nothing to put back
  await expectCropMode(false);
  await expectBefore(true);

  await electronApp.close();
  await start();
  await openFile(photo);
  await expectSize(200, 200);
  await page.keyboard.press('r');
  await expect(shape('1:1')).toBeChecked();
  await expect.poll(frameEdges).toEqual([-150, -150, 50, 50]);
  await openFile(await copyFixture('opaque.jpg'));
  await expectCropMode(false);
  await expectSize(400, 300);

  await openFile(photo);
  await enter('Exposure', '0');
  await page.keyboard.press('Tab');
  await cropButton().click();
  await cropBox().getByRole('button', { name: 'Reset' }).click();
  await expect.poll(filesInFolder).toEqual(['opaque.jpg', 'patches.png']);
});

test('zooming and panning a cropped photo stay inside the Crop, and Crop mode has neither', async () => {
  await openSpot();
  // The red square is just inside the Crop's top left corner.
  await writeSidecar('spot.png', JSON.stringify({ version: 2, developSettings: {}, crop: { x: 700, y: 500, width: 2100, height: 1500 } }));
  await openFile(inFolder('spot.png'));
  await expect.poll(cropSize).toEqual([2100, 1500]);
  await page.keyboard.press('z');
  await expect(zoomButton()).toHaveText('100%');
  await drag([-300, -200], [2000, 2000]);
  await expect.poll(redArea).toEqual({ x: 0, y: 0, width: 40, height: 40, count: 1600 });
  // The readout follows the photo's own pixels.
  const { width, height } = await page.locator('#document-canvas').boundingBox();
  await hover(-width / 2 + 10, -height / 2 + 10);
  await expect.poll(readoutValues).toEqual(['100.0', '0.0', '0.0']);
  await hover(-width / 2 + 30, -height / 2 + 10);
  await expect.poll(readoutValues).toEqual(['50.2', '50.2', '50.2']);

  await page.keyboard.press('r');
  await expectCropMode(true);
  const edges = await frameEdges();
  await page.keyboard.press('z');
  await clickEdit('view-zoom');
  await hover(0, 0);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -50);
  await page.keyboard.up('Control');
  await page.mouse.wheel(30, 50);
  await drawn();
  await expect(zoomButton()).toHaveText('Fit');
  await expect.poll(frameEdges).toEqual(edges);
  await expect(undoButton()).toBeDisabled();
});

test('with Detail on, dragging the frame does not clean the photo again', async () => {
  await openSpot(); // larger than the Canvas
  await enter('Sharpening Amount', '80');
  await page.keyboard.press('Tab');
  await cropButton().click();
  await countedColumns();
  await drawn();
  await recordDetailCopies();
  await dragFrame('se', -150, -100);
  await dragFrame('w', 50, 0);
  await drag([0, 0], [40, 20]);
  await countedColumns();
  await drawn();
  expect(await detailCopies()).toEqual({ made: 0, live: 0 });
});

test('the Crop box is on both sides of Crop and Before, or above them in a narrow Toolbar, which stay in place', async () => {
  await openPatches();
  const buttons = async () => [await cropButton().boundingBox(), await beforeButton().boundingBox(), await zoomButton().boundingBox()];
  const fits = () => toolbar().evaluate((element) => element.scrollWidth <= element.clientWidth);
  const outside = await buttons();
  await page.keyboard.press('r');
  expect(await buttons()).toEqual(outside);
  const [, before, zoom] = outside;
  const [turns, frame] = [await page.locator('.crop-turns').boundingBox(), await page.locator('.crop-frame-tools').boundingBox()];
  const redo = await redoButton().boundingBox();
  expect(turns.x).toBeGreaterThanOrEqual(redo.x + redo.width);
  expect(turns.x + turns.width).toBeLessThanOrEqual(outside[0].x);
  expect(frame.x).toBeGreaterThan(before.x + before.width);
  expect(frame.x + frame.width).toBeLessThanOrEqual(zoom.x);
  expect((await toolbar().boundingBox()).height).toBe(28);
  await page.keyboard.press('r');

  await changeWindow({ size: [800, 500] });
  await dragInspectorEdge(-1000);
  const narrow = await buttons();
  await page.keyboard.press('r');
  expect(await buttons()).toEqual(narrow);
  expect(await fits()).toBe(true);
  const above = await cropBox().boundingBox();
  expect(above.y + above.height).toBeLessThanOrEqual(narrow[0].y);
  expect(above.width).toBe(400);
  // The Canvas makes room for it, and the frame moves with the photo.
  await expect.poll(async () => (await frameEdges()).map(Math.abs)).toEqual([200, 150, 200, 150]);
});

const cropTool = (name) => cropBox().getByRole('button', { name });

async function straighten(degrees) {
  await box('Straighten').fill(degrees);
  await box('Straighten').press('Enter');
}

test('Straighten turns the photo under a frame that shrinks to stay inside it and grows back, one Step per drag', async () => {
  await openPatches();
  await page.keyboard.press('r');
  await straighten('10');
  await expect(box('Straighten')).toHaveValue('+10.0');
  // The largest 4:3 frame: 300 / (400 × sin 10° + 300 × cos 10°) = 0.822 of the photo's sides.
  const [width, height] = await cropSize();
  expect(width).toBeGreaterThanOrEqual(328);
  expect(width).toBeLessThanOrEqual(329);
  expect(height).toBeGreaterThanOrEqual(246);
  expect(height).toBeLessThanOrEqual(247);
  await expect.poll(async () => { const [left, top, right, bottom] = await frameEdges(); return [right - left, bottom - top]; }).toEqual([width, height]);
  // Turned clockwise, the photo's top edge is lower on the right: 150 px above its middle, 60 px to the side is 10.6 px down.
  const canvas = await canvasPixel(-215, -165);
  expectClose(await canvasPixel(60, -149), canvas, 0); // beside the photo is the Canvas's own grey
  expect(await canvasPixel(-60, -149)).not.toEqual(canvas);

  // Back and forth in one drag: the frame follows the slider, whatever it was on the way.
  const { x, y, width: length, height: thick } = await slider('Straighten').boundingBox();
  const at = (degrees) => x + 4 + ((degrees + 45) / 90) * (length - 8); // the thumb is 8 px wide
  const lines = () => page.locator('.crop-frame').evaluate((frame) => getComputedStyle(frame, '::before').backgroundImage);
  expect(await lines()).toBe('none');
  await page.mouse.move(at(10), y + thick / 2);
  await page.mouse.down();
  await page.mouse.move(at(-45), y + thick / 2, { steps: 5 });
  await expect(box('Straighten')).toHaveValue('-45.0');
  expect(await lines()).toContain('gradient');
  expect((await cropSize())[0]).toBeLessThan(250);
  await page.mouse.move(at(0), y + thick / 2, { steps: 5 });
  await page.mouse.up();
  expect(await lines()).toBe('none');
  await expect(box('Straighten')).toHaveValue('0.0');
  await expectSize(400, 300);

  await undoButton().click();
  await expectSize(width, height);
  await expect(box('Straighten')).toHaveValue('+10.0');
  await undoButton().click();
  await expectSize(400, 300);
  await expect(box('Straighten')).toHaveValue('0.0');
  await expect(undoButton()).toBeDisabled();
  await redoButton().click();
  await expectSize(width, height);
  await slider('Straighten').dblclick({ position: { x: 20, y: 8 } }); // back to its default
  await expect(box('Straighten')).toHaveValue('0.0');
  await page.keyboard.press('Escape'); // from before Crop mode was entered
  await expectSize(400, 300);
});

test('what is typed for Straighten leaves Crop mode, Before and zoom alone, and Undo takes back typing or a Step', async () => {
  await openPatches();
  await page.keyboard.press('r');
  await box('Straighten').click();
  await box('Straighten').press('ControlOrMeta+a');
  await box('Straighten').pressSequentially('7rz\\');
  await expect(box('Straighten')).toHaveValue('7rz\\');
  await expectCropMode(true);
  await expectBefore(false);
  await box('Straighten').press('Enter'); // no number, so it's put back
  await expect(box('Straighten')).toHaveValue('0.0');
  await expect(undoButton()).toBeDisabled();
  await straighten('7');
  await expectCropMode(true);
  await expect(undoButton()).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+z'); // the Step, as nothing is being typed any more
  await expect(box('Straighten')).toHaveValue('0.0');
  await expectSize(400, 300);
  await straighten('90');
  await expect(box('Straighten')).toHaveValue('+45.0');
});

test('leaving Crop mode from the menu applies what is typed for Straighten, and opening a photo drops it', async () => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await openPatches();
  await page.keyboard.press('r');
  await box('Straighten').fill('7');
  await clickEdit('view-crop');
  await expectCropMode(false);
  await expect(undoButton()).toBeEnabled();
  await clickEdit('view-crop');
  await expect(box('Straighten')).toHaveValue('+7.0');
  await page.keyboard.press('ControlOrMeta+z');

  await box('Straighten').fill('20');
  await openFile(fixture('patches.png'));
  await expectCropMode(false);
  await page.keyboard.press('r');
  await expect(box('Straighten')).toHaveValue('0.0');
  await expectSize(400, 300);
  expect(pageErrors).toEqual([]);
});

test('the photo turns and flips with its frame, one Step each, and Reset and Esc undo them', async () => {
  await openPatches(); // grey and white on top, red and blue below
  const [grey, white, red, blue] = [await greyPatch(), await whitePatch(), await redPatch(), await bluePatch()];
  // The colours at the top left, top right, bottom left and bottom right.
  const expectPatches = async (expected) => {
    await drawn();
    for (const [i, [dx, dy]] of [[-60, -60], [60, -60], [-60, 60], [60, 60]].entries()) expectClose(await canvasPixel(dx, dy), expected[i], 2);
  };
  await page.keyboard.press('r');
  await expectPatches([grey, white, red, blue]);
  await cropTool('Rotate right').click();
  await expectSize(300, 400);
  await expect.poll(frameEdges).toEqual([-150, -200, 150, 200]);
  await expectPatches([red, grey, blue, white]);
  await cropTool('Rotate left').click();
  await cropTool('Rotate left').click();
  await expectSize(300, 400);
  await expectPatches([white, blue, grey, red]);
  await cropTool('Flip across').click();
  await expectPatches([blue, white, red, grey]);
  await cropTool('Flip down').click();
  await expectPatches([red, grey, blue, white]);
  for (let i = 0; i < 4; i++) await undoButton().click();
  await expectPatches([red, grey, blue, white]);
  await undoButton().click();
  await expectPatches([grey, white, red, blue]);
  await expect(undoButton()).toBeDisabled();

  // The frame goes with the part of the photo it keeps.
  await dragFrame('se', -240, -190); // keeps 160 × 110 of the grey and red
  await cropTool('Rotate right').click();
  await expect.poll(frameEdges).toEqual([40, -200, 150, -40]);
  await cropTool('Flip across').click();
  await expect.poll(frameEdges).toEqual([-150, -200, -40, -40]);
  await expectSize(110, 160);
  await page.keyboard.press('Enter');
  await expectSize(110, 160);

  await page.keyboard.press('r');
  await straighten('5');
  await cropTool('Reset').click();
  await expectSize(400, 300);
  await expect(box('Straighten')).toHaveValue('0.0');
  await expectPatches([grey, white, red, blue]);
  await page.keyboard.press('Escape');
  await expectSize(110, 160);
});

test('a straightened, turned Crop looks the same on the Canvas, in the RGB values and in an Export, and after a restart', async () => {
  const photo = await writeRotated('portrait.png'); // 300 × 400, as its EXIF turns it
  await openFile(photo);
  await enter('Vignette Amount', '-70');
  await enter('Grain Amount', '40');
  await enter('Clarity', '40');
  await page.keyboard.press('Tab');
  await page.keyboard.press('r');
  await cropTool('Rotate right').click();
  await cropTool('Flip down').click();
  await straighten('-12.3');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expectCropMode(true); // the button that Tab went to was pressed, and turned the photo again
  await cropTool('Rotate right').click();
  await cropTool('Done').click();
  const [width, height] = await cropSize();
  expect(width).toBeGreaterThan(height);
  await exportTo(inFolder('exported.png'));
  const png = await readImage(inFolder('exported.png'));
  expect(png.size).toEqual([width, height]);
  const exif = buildExif({ orientation: 1, width, height, colorSpace: 1, thumbnail: false });
  expect((await fs.readFile(inFolder('exported.png'))).includes(exif)).toBe(true);
  await zoomButton().click();
  await expect(zoomButton()).toHaveText('100%');

  // Pixels of the file, corners and photo edges included, and where they are on the Canvas from its middle, in device px.
  const places = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1], [90, 101], [170, 60], [Math.floor(width / 2), 40]];
  const file = await Promise.all(places.map(([x, y]) => png.pixel(x, y)));
  const check = async () => {
    const { drawn: rect, dpr } = await documentLayout();
    const scale = rect.width / width;
    for (const [i, [x, y]] of places.entries()) {
      const [dx, dy] = [((x + 0.5 - width / 2) * scale) / dpr, ((y + 0.5 - height / 2) * scale) / dpr];
      expectClose(await canvasPixel(dx, dy), file[i], 1);
      await hover(dx, dy);
      await expect.poll(readoutValues, `at ${x}, ${y}`).toEqual(percentages(file[i]));
    }
  };
  await check();

  await expect.poll(async () => (await sidecarOf('portrait.png')).crop.angle).toBe(-123);
  await electronApp.close();
  await start();
  await openFile(photo);
  await expectSize(width, height);
  await zoomButton().click();
  await check();
  await beforeButton().click();
  await expectBefore(true);
  await expectSize(width, height);
});

for (const [original, exported] of [['portrait.jpg', 'exported.jpg'], ['portrait.png', 'exported.png']]) {
  test(`${original} turned back on its side exports to ${exported} that way, with an EXIF that says so`, async () => {
    await openFile(await writeRotated(original)); // 300 × 400
    await page.keyboard.press('r');
    await cropTool('Rotate left').click();
    await expectSize(400, 300);
    await exportTo(inFolder(exported));
    const file = await readImage(inFolder(exported));
    expect(file.size).toEqual([400, 300]);
    const exif = buildExif({ orientation: 1, width: 400, height: 300, colorSpace: 1, thumbnail: false });
    expect((await fs.readFile(inFolder(exported))).includes(exif)).toBe(true);
    // Its EXIF turned it clockwise, so this gives back the file it was made from.
    const upright = await readImage(fixture(original.endsWith('.png') ? 'patches.png' : 'opaque.jpg'));
    for (const [x, y] of [[50, 50], [350, 50], [50, 250], [350, 250]]) expectClose(await file.pixel(x, y), await upright.pixel(x, y), 3);
  });
}

test('with Detail on, dragging Straighten does not clean the photo again until it settles', async () => {
  await openSpot(); // larger than the Canvas
  await enter('Sharpening Amount', '80');
  await page.keyboard.press('Tab');
  await cropButton().click();
  await countedColumns();
  await drawn();
  await recordDetailCopies();
  const { x, y, width, height } = await slider('Straighten').boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(x + width / 2 + i, y + height / 2);
    await drawn();
  }
  expect((await detailCopies()).made).toBe(0);
  await page.mouse.up();
  await expect.poll(async () => (await detailCopies()).made).toBe(1);
});

// White balance eyedropper

const eyedropper = () => page.getByRole('button', { name: 'Pick a neutral colour' });
const canvasCursor = () => page.locator('#document-canvas').evaluate((element) => getComputedStyle(element).cursor);
const TOO_BRIGHT = 'That spot is too bright to judge';

async function clickAt(dx, dy) {
  await hover(dx, dy);
  await page.mouse.down();
  await page.mouse.up();
}

async function expectPicking(on) {
  await expect(eyedropper()).toHaveAttribute('aria-pressed', String(on));
}

// Exports the open Document and expects its pixel (x, y) to be grey, its channels at most `tolerance` levels apart.
async function expectNeutral([x, y], tolerance) {
  const file = inFolder('neutral.png');
  await fs.rm(file, { force: true });
  await exportTo(file);
  const levels = (await (await readImage(file)).pixel(x, y)).slice(0, 3);
  expect(Math.max(...levels) - Math.min(...levels), String(levels)).toBeLessThanOrEqual(tolerance);
}

test('on a raw the eyedropper makes a tinted grey neutral, as one Step', async () => {
  await showModule('Basic');
  // Grey in the light its As Shot is right for on the left, and in about 4,000 K on the right.
  const lights = [D55_NEUTRAL, neutralIn([0.3804, 0.3768])];
  const greyAt = (x) => lights[x < 200 ? 0 : 1].map((value) => Math.round(value * toLinear(119) * 60000));
  await openFile(await writeDng('two-lights.dng', d55Dng[0], greyAt));
  await expectWhiteBalance(kelvin(5502), '+10');
  const [r, , b] = await canvasPixel(100, 0);
  expect(r).toBeGreaterThan(b + 20);

  await eyedropper().click();
  await expectPicking(true);
  await clickAt(100, 0);
  await expectPicking(false);
  await expect(box('Temp')).toHaveValue(/^(39|40)\d\d\u202fK$/);
  await expectLight('Custom');
  await expect(zoomButton()).toHaveText('Fit');
  await expectNeutral([300, 150], 1);

  await undoButton().click();
  await expectWhiteBalance(kelvin(5502), '+10');
  await expectLight('As Shot');
  await expect(undoButton()).toBeDisabled();
});

test('on a JPEG the eyedropper makes a tinted grey neutral, and stops at the limits for a colour beyond them', async () => {
  await showModule('Basic');
  await openDrawn('tinted.jpg', [[0, 0, 200, 300, 'rgb(142 132 122)'], [200, 0, 200, 300, 'rgb(240 120 60)']]);
  await eyedropper().click();
  await clickAt(-100, 0);
  await expectPicking(false);
  await expect(box('Temp')).not.toHaveValue('0');
  await expectNeutral([100, 150], 2);
  await undoButton().click();
  await expectWhiteBalance('0', '0');

  await eyedropper().click();
  await clickAt(100, 0);
  await expect(box('Temp')).toHaveValue('-100');
  await expectPicking(false);

  // Without Basic in Main the W key still starts it, and the change brings Basic back.
  await removeButton('Basic').click();
  await page.keyboard.press('w');
  await clickAt(100, 0);
  await expect(box('Temp')).toHaveValue('-100');
});

test('a monochrome raw is neutral already, so the eyedropper puts its Temp and Tint back to 0', async () => {
  await openFile(await writeDng('grey.dng', { width: 400, height: 300 }, () => [20000]));
  await enter('Temp', '40');
  await enter('Tint', '-20');
  await eyedropper().click();
  await clickAt(0, 0);
  await expectWhiteBalance('0', '0');
});

test('a spot too bright to judge changes nothing, says so until the next click, and lets the user pick another', async () => {
  await showModule('Basic');
  await openDrawn('bright.png', [[0, 0, 200, 300, 'rgb(142 132 122)'], [200, 0, 200, 300, 'rgb(255 200 200)']]);
  await eyedropper().click();
  await clickAt(100, 0);
  await expect(openingNote()).toHaveText(TOO_BRIGHT);
  await expectPicking(true);
  await expectWhiteBalance('0', '0');
  await expect(undoButton()).toBeDisabled();
  await clickAt(-100, 0);
  await expectPicking(false);
  await expect(openingNote()).toBeEmpty();
  await expect(box('Temp')).toHaveValue('-65');

  // It goes when the mode ends too.
  await page.keyboard.press('w');
  await clickAt(100, 0);
  await expect(openingNote()).toHaveText(TOO_BRIGHT);
  await page.keyboard.press('Escape');
  await expect(openingNote()).toBeEmpty();

  // Which photo is opening is said again once it has gone.
  await openSlowly(fixture('opaque.jpg'));
  await page.keyboard.press('w');
  await clickAt(100, 0);
  await expect(openingNote()).toHaveText(TOO_BRIGHT);
  await page.keyboard.press('Escape');
  await expect(openingNote()).toHaveText('Opening opaque.jpg…');
  await finishLoading();
  await expect(openingNote()).toBeEmpty();
});

test('Esc, the button again and a click off the photo end the eyedropper with nothing changed', async () => {
  await showModule('Basic');
  await openPatches();
  const ends = [
    () => page.keyboard.press('Escape'),
    () => page.keyboard.press('w'),
    () => eyedropper().click(),
    () => clickAt(-250, 0), // on the empty Canvas
    () => photoSize().click(),
    () => page.locator('.export').click({ position: { x: 100, y: 4 } }),
  ];
  for (const end of ends) {
    await eyedropper().click();
    await expectPicking(true);
    await hover(-100, 75);
    expect(await canvasCursor()).toBe('crosshair');
    await hover(-250, 0);
    expect(await canvasCursor()).toBe('auto');
    await end();
    await expectPicking(false);
    await hover(-100, 75);
    expect(await canvasCursor()).toBe('auto');
  }
  await expectWhiteBalance('0', '0');
  await expect(undoButton()).toBeDisabled();

  // A drag pans instead of picking, and a click zooms again once the mode has ended.
  await eyedropper().click();
  await drag([-100, 75], [-60, 75]);
  await expectPicking(true);
  await page.keyboard.press('Escape');
  await clickAt(-100, 75);
  await expect(zoomButton()).toHaveText('100%');
});

test('W switches the eyedropper, but not in a text box, with a modifier, in Crop mode or without a photo, and it ends Before', async () => {
  await showModule('Basic');
  await expect(eyedropper()).toBeDisabled();
  await expect(eyedropper()).toHaveAttribute('title', 'Pick a neutral colour (W)');
  await page.keyboard.press('w');
  await expectPicking(false);

  await openPatches();
  await beforeButton().click();
  await expectBefore(true);
  await page.keyboard.press('W');
  await expectPicking(true);
  await expectBefore(false);
  await page.keyboard.press('r');
  await expectCropMode(true);
  await expectPicking(false);
  await expect(eyedropper()).toBeDisabled();
  await page.keyboard.press('w');
  await expectPicking(false);
  await page.keyboard.press('r');
  await expect(eyedropper()).toBeEnabled();

  await page.keyboard.press('Alt+w');
  await expectPicking(false);
  await exposureBox().selectText();
  await exposureBox().press('w');
  await expect(exposureBox()).toHaveValue('w');
  await expectPicking(false);

  await eyedropper().click();
  await expectPicking(true);
  await openFile(fixture('opaque.jpg'));
  await expectPicking(false);
});

// A 20×20 square around SPOT in a tint of its own, inside a larger one in another, so a pick a little off it shows.
const openTintedSpot = () =>
  openDrawn('spot.png', [[0, 0, ...SPOT_SIZE, '#808080'], [680, 480, 80, 80, 'rgb(120 128 136)'], [710, 510, 20, 20, 'rgb(142 132 122)']], SPOT_SIZE);

test('the eyedropper picks the spot that was clicked at Fit, 100% and 400%, and in a turned and straightened Crop', async () => {
  await showModule('Basic');
  await openTintedSpot();
  const pick = async (dx, dy) => {
    await page.keyboard.press('w');
    await expectPicking(true);
    await clickAt(dx, dy);
    await expectPicking(false);
    await expectWhiteBalance('-65', '+6');
    await undoButton().click();
    await expectWhiteBalance('0', '0');
  };
  const spot = await atFit(SPOT, SPOT_SIZE);
  await pick(...spot);
  await hover(...spot);
  await page.keyboard.press('z');
  await expect(zoomButton()).toHaveText('100%');
  await pick(...spot);
  await hover(...spot);
  await pinchTo('400%', -7);
  // The patch, 2 pixels to each side, still inside the square.
  const reach = (7 * 4) / (await page.evaluate(() => devicePixelRatio));
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) await pick(spot[0] + dx * reach, spot[1] + dy * reach);

  await page.keyboard.press('r');
  await cropTool('Rotate right').click();
  await straighten('10');
  await cropTool('Done').click();
  const size = await cropSize();
  // Where the spot is from the middle, turned a quarter and then by 10°.
  const [x, y] = [1000 - SPOT[1], SPOT[0] - 1500];
  const [cos, sin] = [Math.cos(Math.PI / 18), Math.sin(Math.PI / 18)];
  const inCrop = [size[0] / 2 + x * cos - y * sin, size[1] / 2 + x * sin + y * cos];
  await pick(...(await atFit(inCrop, size)));
});

test("the eyedropper's patch is 5 × 5 of the photo's own pixels, kept inside its edges, in 8 bits or float", async () => {
  const places = await withPipeline(async ({ pipeline, decode }) => {
    const found = [];
    for (const [width, height] of [[40, 30], [3, 2]]) {
      const levels = Array.from({ length: width * height }, (_, i) => [(i % width) * 6, Math.floor(i / width) * 6, 0, 255]).flat();
      const context = new OffscreenCanvas(width, height).getContext('2d');
      context.putImageData(new ImageData(Uint8ClampedArray.from(levels), width, height), 0, 0);
      const matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const decoded = [
        await decode(await context.canvas.convertToBlob(), 'photo.png'),
        { width, height, matrix, pixels: Float16Array.from(levels, (level) => level / 255) },
      ];
      for (const [i, each] of decoded.entries()) {
        const photo = await pipeline.load(each);
        const crop = { x: 0, y: 0, width, height, angle: 0, turns: 0, flipped: false };
        const toLevel = (value) => Math.round((i ? value : value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055) * 255);
        for (const [x, y] of [[0, 0], [20, 10], [width - 1, height - 1]].filter(([x]) => x < width)) {
          const pixels = (await pipeline.patch(photo, crop, x, y)).map(([r, g]) => [toLevel(r) / 6, toLevel(g) / 6].map(Math.round));
          found.push([pixels.length, pixels[0], pixels.at(-1)]);
        }
      }
    }
    return found;
  });
  const large = [[25, [0, 0], [4, 4]], [25, [18, 8], [22, 12]], [25, [35, 25], [39, 29]]];
  const small = [[6, [0, 0], [2, 1]], [6, [0, 0], [2, 1]]];
  expect(places).toEqual([...large, ...large, ...small, ...small]);
});

// Color drag

const colorDragButton = () => page.getByRole('button', { name: 'Color drag' });
const colorBar = () => page.locator('.color-bar');
const colorBarLabel = () => page.locator('.color-bar-label');
const NO_COLOR = 'That spot has no color to change';
const BLUE = rangePoints[5]; // openRanges()'s
const GREY = rangePoints[8];

async function expectColorDrag(on) {
  await expect(colorDragButton()).toHaveAttribute('aria-pressed', String(on));
}

// An Adjustment's value, once it is within 2 of `expected`: a drawn colour isn't exactly on a Color range's centre.
const expectAbout = (label, expected) => expect.poll(async () => Math.abs(Number(await box(label).inputValue()) - expected)).toBeLessThanOrEqual(2);

// Where the bar is, its level's top, and the middle of the Canvas, all in the window's CSS px.
async function barPlace() {
  await expect(colorBar()).toBeVisible();
  const bar = await colorBar().boundingBox();
  const level = await page.locator('.color-bar-level').boundingBox();
  const canvas = await page.locator('#document-canvas').boundingBox();
  return { ...bar, level: level.y, middle: { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 }, canvas };
}

for (const property of ['Hue', 'Saturation', 'Luminance']) {
  test(`dragging up on blue raises Blue ${property}, down lowers it, and each drag is one Step`, async () => {
    await showModule('Color Mixer');
    await openRanges();
    await mixerTabButton(property).click();
    const before = await rangePixels();
    await colorDragButton().click();
    await drag(BLUE, [BLUE[0], BLUE[1] - 40]);
    await expectAbout(`Blue ${property}`, 40);
    await expect.poll(() => rangePixel(5)).not.toEqual(before[5]);
    const raised = await rangePixels();
    for (const far of [0, 1, 2, 8]) expect(raised[far]).toEqual(before[far]);
    await drag(BLUE, [BLUE[0], BLUE[1] + 70]);
    await expectAbout(`Blue ${property}`, -30);
    await undoButton().click();
    await expectAbout(`Blue ${property}`, 40);
    await undoButton().click();
    await expect(box(`Blue ${property}`)).toHaveValue('0');
    await expect(undoButton()).toBeDisabled();
    await expectColorDrag(true);
  });
}

test('a drag on a colour between two ranges moves both as one Step, up to 100, whatever the Color Mixer and Saturation make of it', async () => {
  await showModule('Color Mixer');
  await openDrawn('teal.png', [[0, 0, 400, 300, '#2f8fa6']]); // between Aqua and Blue
  await enter('Saturation', '-100'); // it looks grey now
  await mixerTabButton('Luminance').click();
  await page.keyboard.press('m');
  await drag([0, 0], [0, -30]);
  await expect.poll(async () => Number(await box('Aqua Luminance').inputValue())).toBeGreaterThan(15);
  await expect.poll(async () => Number(await box('Blue Luminance').inputValue())).toBeGreaterThan(15);
  await expect(box('Green Luminance')).toHaveValue('0');
  await undoButton().click();
  for (const name of ['Aqua', 'Blue']) await expect(box(`${name} Luminance`)).toHaveValue('0');
  await expect(box('Saturation')).toHaveValue('-100');

  await drag([0, 100], [0, -200]);
  for (const name of ['Aqua', 'Blue']) await expect(box(`${name} Luminance`)).toHaveValue('+100');
});

test('a drag on a colour brighter than the screen can show moves its own range, not the one it clips to', async () => {
  await showModule('Color Mixer');
  await openDrawn('sunset.png', [[0, 0, 400, 300, '#d07c3c']]);
  await enter('Exposure', '2'); // red clips, so the orange looks yellow
  await expect.poll(async () => (await canvasPixel(0, 0))[1]).toBeGreaterThan(200);
  await mixerTabButton('Saturation').click();
  await colorDragButton().click();
  await drag([0, 0], [0, -40]);
  await expectAbout('Orange Saturation', 40);
  await expect(box('Yellow Saturation')).toHaveValue('0');
});

test('the bar is half full at 0 beside the cursor, follows its height alone, and goes away on release', async () => {
  await showModule('Color Mixer');
  await openRanges();
  await colorDragButton().click();
  await expect(colorBar()).toBeHidden();
  await hover(...BLUE);
  await page.mouse.down();
  const { middle, ...opened } = await barPlace();
  const cursor = [middle.x + BLUE[0], middle.y + BLUE[1]];
  expect([opened.width, opened.height]).toEqual([6, 200]);
  expect(opened.level - opened.y).toBeCloseTo(100, 0);
  expect(Math.abs(opened.level - cursor[1])).toBeLessThanOrEqual(1);
  expect(opened.x).toBeGreaterThan(cursor[0]);
  await expect(colorBarLabel()).toHaveText('Blue 0');

  await page.mouse.move(cursor[0] + 60, cursor[1]); // sideways
  await expect(colorBarLabel()).toHaveText('Blue 0');
  await page.mouse.move(cursor[0] + 90, cursor[1] - 50, { steps: 4 }); // and up
  await expect(colorBarLabel()).toHaveText(/^Blue \+(49|50|51|52)$/);
  await expect(colorBarLabel()).toHaveText(`Blue ${await box('Blue Hue').inputValue()}`);
  const raised = await barPlace();
  expect([raised.x, raised.y]).toEqual([opened.x, opened.y]);
  expect(Math.abs(raised.level - (cursor[1] - 50))).toBeLessThanOrEqual(2);
  await page.mouse.move(cursor[0], cursor[1] + 300, { steps: 4 });
  await expect(colorBarLabel()).toHaveText('Blue -100');
  await page.mouse.up();
  await expect(colorBar()).toBeHidden();
});

test("near the Canvas's edges the bar and its label stay inside it", async () => {
  await showModule('Color Mixer');
  await openDrawn('blue.png', [[0, 0, 3000, 2000, '#4a7ec0']], [3000, 2000]);
  await colorDragButton().click();
  await page.keyboard.press('z'); // the photo now fills the Canvas
  await expect(zoomButton()).toHaveText('100%');
  const { width, height } = await page.locator('#document-canvas').boundingBox();
  for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    await hover(x * (width / 2 - 6), y * (height / 2 - 6));
    await page.mouse.down();
    const { canvas, ...bar } = await barPlace();
    for (const part of [bar, await colorBarLabel().boundingBox()]) {
      expect(part.x).toBeGreaterThanOrEqual(canvas.x);
      expect(part.y).toBeGreaterThanOrEqual(canvas.y);
      expect(part.x + part.width).toBeLessThanOrEqual(canvas.x + canvas.width);
      expect(part.y + part.height).toBeLessThanOrEqual(canvas.y + canvas.height);
    }
    await page.mouse.up();
  }
});

test('a press on a grey changes nothing and says so, and the next press takes that back', async () => {
  await showModule('Color Mixer');
  await openRanges();
  await colorDragButton().click();
  await hover(...GREY);
  await page.mouse.down();
  await expect(openingNote()).toHaveText(NO_COLOR);
  await expect(colorBar()).toBeHidden();
  await hover(GREY[0], GREY[1] - 60);
  await page.mouse.up();
  await expect(undoButton()).toBeDisabled();
  await drag(BLUE, [BLUE[0], BLUE[1] - 20]);
  await expect(openingNote()).toBeEmpty();
  await expectAbout('Blue Hue', 20);
  await clickAt(...GREY);
  await expect(openingNote()).toHaveText(NO_COLOR);
  await page.keyboard.press('Escape');
  await expect(openingNote()).toBeEmpty();
});

test('a drag that ends before its colour has been read still counts, without a bar', async () => {
  await showModule('Color Mixer');
  await openRanges();
  await colorDragButton().click();
  await page.evaluate(() => {
    const { mapAsync } = GPUBuffer.prototype;
    GPUBuffer.prototype.mapAsync = async function (...args) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return mapAsync.apply(this, args);
    };
  });
  await drag(BLUE, [BLUE[0], BLUE[1] - 40]);
  await expect(box('Blue Hue')).toHaveValue('0');
  await expectAbout('Blue Hue', 40);
  await expect(colorBar()).toBeHidden();
  await hover(BLUE[0], BLUE[1] - 90);
  await expectAbout('Blue Hue', 40);
});

test('during Color drag a click changes nothing, scrolling pans, and pinching and Z zoom', async () => {
  await showModule('Color Mixer');
  await openDrawn('blue.png', [[0, 0, 3000, 2000, '#4a7ec0'], [1480, 980, 40, 40, '#ff0000']], [3000, 2000]);
  await colorDragButton().click();
  await hover(100, 50);
  expect(await canvasCursor()).toBe('ns-resize');
  await clickAt(100, 50);
  await clickAt(100, 50);
  await expect(zoomButton()).toHaveText('Fit');
  await expect(undoButton()).toBeDisabled();
  await page.keyboard.press('z');
  await expect(zoomButton()).toHaveText('100%');
  await waitForRedraw();
  const before = await redArea();
  await page.mouse.wheel(0, 50);
  const dpr = await page.evaluate(() => devicePixelRatio);
  await expect.poll(async () => (await redArea()).y).toBe(before.y - 50 * dpr);
  await pinchTo('400%', -7);
  await expectColorDrag(true);
});

for (const name of ['ranges.jpg', 'patches.dng']) {
  test(`Color drag changes the pressed colour of ${name} at Fit, 100%, 400% and in a straightened Crop`, async () => {
    await showModule('Color Mixer');
    const isRaw = name.endsWith('.dng');
    if (isRaw) await openFile(await writeRawPatches(name));
    else await openRanges(name);
    // Which sliders move tells which colour was read.
    const point = isRaw ? rawPatchPoints[3] : BLUE;
    const changed = async () => {
      await colorDragButton().press('Escape');
      const values = {};
      for (const range of RANGE_NAMES) values[range] = Number(await box(`${range} Hue`).inputValue());
      await undoButton().click();
      return values;
    };
    const dragAt = async (at) => {
      await page.keyboard.press('m');
      await expectColorDrag(true);
      await drag(at, [at[0], at[1] - 25]);
      await expect(undoButton()).toBeEnabled();
      return changed();
    };
    const atFirst = await dragAt(point);
    expect(atFirst.Blue).toBeGreaterThan(20);
    await hover(0, 0);
    await page.keyboard.press('z');
    await expect(zoomButton()).toHaveText('100%');
    const dpr = await page.evaluate(() => devicePixelRatio);
    expect(await dragAt([point[0] / dpr, point[1] / dpr])).toEqual(atFirst);
    await hover(point[0] / dpr, point[1] / dpr);
    await pinchTo('400%', -7);
    expect(await dragAt([point[0] / dpr, point[1] / dpr])).toEqual(atFirst);
    await page.keyboard.press('r');
    await straighten('5');
    await cropTool('Done').click();
    await waitForRedraw();
    expect(await dragAt(point)).toEqual(atFirst);
  });
}

test('the button, M, Esc and everything that takes the mouse or the Module away end Color drag', async () => {
  await showModule('Basic');
  await showModule('Color Mixer');
  await openRanges();
  await expect(colorDragButton()).toHaveAttribute('title', 'Color drag (M)');
  const reopen = async () => expandModuleOf('Red Hue');
  const ends = [
    () => colorDragButton().click(),
    () => page.keyboard.press('m'),
    () => page.keyboard.press('Escape'),
    () => eyedropper().click(),
    () => page.keyboard.press('w'),
    () => moduleHeader('Color Mixer').click(),
    () => removeButton('Color Mixer').click(),
    async () => {
      await cropButton().click();
      await expect(colorDragButton()).toBeDisabled();
      await page.keyboard.press('m');
      await expectColorDrag(false);
      await cropButton().click();
    },
    () => openFile(fixture('opaque.jpg')),
  ];
  for (const end of ends) {
    await colorDragButton().click();
    await expectColorDrag(true);
    await expectPicking(false);
    await end();
    await expect(page.locator('#color-drag')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape'); // the eyedropper
    await hover(-50, -50);
    expect(await canvasCursor()).toBe('auto');
    await reopen();
  }

  // Not just collapsed or removed by hand: Undo and Redo can take the Module away too.
  await removeButton('Color Mixer').click();
  await undoButton().click();
  await page.keyboard.press('m');
  await expectColorDrag(true);
  await redoButton().click();
  await expect(page.locator('#color-drag')).toHaveAttribute('aria-pressed', 'false');
});

test('M does nothing without a photo, in a text box, or while the Color Mixer is collapsed or removed, and it ends Before', async () => {
  await showModule('Basic');
  await showModule('Color Mixer');
  const off = () => expect(page.locator('#color-drag')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('m');
  await off();
  await openRanges();
  await exposureBox().selectText();
  await exposureBox().press('m');
  await off();
  await page.keyboard.press('Escape');
  await moduleHeader('Color Mixer').click();
  await page.keyboard.press('m');
  await off();
  await moduleHeader('Color Mixer').click();
  await removeButton('Color Mixer').click();
  await page.keyboard.press('m');
  await off();
  await expandModuleOf('Red Hue');
  await beforeButton().click();
  await expectBefore(true);
  await page.keyboard.press('m');
  await expectColorDrag(true);
  await expectBefore(false);
});
