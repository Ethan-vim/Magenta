const { test, expect, _electron: electron } = require('@playwright/test');
const path = require('node:path');

test('app opens an empty OpenPS window with Canvas and Inspector', async () => {
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')] });
  try {
    const window = await app.firstWindow();

    await expect(window).toHaveTitle('OpenPS');
    await expect(window.getByRole('button', { name: 'Open image' })).toBeVisible();
    await expect(window.getByText('or press')).toBeVisible();
    await expect(window.getByRole('heading', { name: 'Adjustments' })).toBeVisible();
    await expect(window.getByText('Open an image to start editing')).toBeVisible();
  } finally {
    await app.close();
  }
});
