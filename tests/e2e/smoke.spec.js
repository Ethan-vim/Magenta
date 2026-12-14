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

// The RGBA pixel of the Canvas at an offset (in CSS px) from its centre.
function canvasPixel(dx, dy) {
  return page.evaluate(
    ([dx, dy]) => {
      const canvas = document.getElementById('document-canvas');
      const dpr = window.devicePixelRatio;
      const x = Math.round(canvas.width / 2 + dx * dpr);
      const y = Math.round(canvas.height / 2 + dy * dpr);
      return [...canvas.getContext('2d').getImageData(x, y, 1, 1).data];
    },
    [dx, dy],
  );
}

test('app opens an empty OpenPS window with Canvas and Inspector', async () => {
  await expect(page).toHaveTitle('OpenPS');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
  await expect(page.getByText('or press')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Adjustments' })).toBeVisible();
  await expect(page.getByText('Open an image to start editing')).toBeVisible();
});

test('the Open image button opens a JPG as the Document, fitted and centred', async () => {
  await stubOpenDialog(fixture('opaque.jpg'));

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('opaque.jpg — OpenPS');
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

  // Native menus can't be clicked by Playwright; click the item from the main process instead.
  await electronApp.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu().getMenuItemById('file-open').click(null, BrowserWindow.getAllWindows()[0]);
  });

  await expect(page).toHaveTitle('opaque.jpg — OpenPS');
});

test('cancelling the file dialog changes nothing', async () => {
  await stubOpenDialog(null);

  await page.getByRole('button', { name: 'Open image' }).click();

  await expect(page).toHaveTitle('OpenPS');
  await expect(page.getByRole('button', { name: 'Open image' })).toBeVisible();
});
