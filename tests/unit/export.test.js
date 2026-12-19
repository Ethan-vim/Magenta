const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createExporter } = require('../../src/main/export.js');

// An exporter for beach.jpg in a temporary folder, with beach-edited.jpg already there and chosen in the save dialog.
// Every error box shown is recorded in `errors`.
async function setUp(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'magenta-'));
  t.after(() => fs.rm(folder, { recursive: true }));
  await fs.writeFile(path.join(folder, 'beach.jpg'), 'original');
  await fs.writeFile(path.join(folder, 'beach-edited.jpg'), 'earlier export');

  const errors = [];
  const exporter = createExporter({
    showSaveDialog: async () => ({ canceled: false, filePath: path.join(folder, 'beach-edited.jpg') }),
    showErrorBox: (title, content) => errors.push({ title, content }),
    onRunningChange: () => {},
  });
  return {
    exporter,
    errors,
    choose: () => exporter.choose({}, { name: 'beach.jpg', path: path.join(folder, 'beach.jpg') }),
    files: async () => (await fs.readdir(folder)).sort(),
    read: (name) => fs.readFile(path.join(folder, name), 'utf8'),
  };
}

const exportError = (reason) => ({ title: "Couldn't export photo", content: `Couldn't export beach.jpg: ${reason}` });

test('an exported file replaces the one the user chose, and nothing else is left in the folder', async (t) => {
  const { exporter, errors, choose, files, read } = await setUp(t);

  assert.deepEqual(await choose(), { type: 'image/jpeg' });
  assert.deepEqual(await exporter.write(Buffer.from('new export')), { name: 'beach-edited.jpg' });

  assert.equal(await read('beach-edited.jpg'), 'new export');
  assert.equal(await read('beach.jpg'), 'original');
  assert.deepEqual(await files(), ['beach-edited.jpg', 'beach.jpg']);
  assert.deepEqual(errors, []);
  assert.equal(exporter.isRunning(), false);
});

for (const step of ['writeFile', 'rename']) {
  for (const [code, reason] of [
    ['ENOSPC', "there isn't enough space on the disk."],
    ['EACCES', "you don't have permission to save in that folder."],
    ['EPERM', "you don't have permission to save in that folder."],
    ['EROFS', "you don't have permission to save in that folder."],
    ['EIO', 'something went wrong while writing the file.'],
  ]) {
    test(`${code} in ${step} gives the reason and leaves the existing file as it was`, async (t) => {
      const { exporter, errors, choose, files, read } = await setUp(t);
      const real = fs[step];
      t.mock.method(fs, step, async (file, ...rest) => {
        if (step === 'writeFile') await real(file, 'half a ph'); // stopped in the middle
        throw Object.assign(new Error(code), { code });
      });

      await choose();
      assert.equal(await exporter.write(Buffer.from('new export')), null);

      assert.deepEqual(errors, [exportError(reason)]);
      assert.equal(await read('beach-edited.jpg'), 'earlier export');
      assert.deepEqual(await files(), ['beach-edited.jpg', 'beach.jpg']);
      assert.equal(exporter.isRunning(), false);
    });
  }
}

test('an Export abandoned while its file is being written changes nothing', async (t) => {
  const { exporter, errors, choose, files, read } = await setUp(t);
  await choose();

  const writing = exporter.write(Buffer.from('new export'));
  exporter.abandon();

  assert.equal(await writing, null);
  assert.equal(await read('beach-edited.jpg'), 'earlier export');
  assert.deepEqual(await files(), ['beach-edited.jpg', 'beach.jpg']);
  assert.deepEqual(errors, []);
});

test('an Export abandoned while the save dialog is open stops there', async (t) => {
  const { exporter, choose } = await setUp(t);

  const choosing = choose();
  exporter.abandon();

  assert.equal(await choosing, null);
  assert.equal(await exporter.write(Buffer.from('late')), null);
  assert.equal(exporter.isRunning(), false);
});

test('a photo that could not be rendered gives the reason, unless the cause is not one we know', async (t) => {
  const { exporter, errors, choose, read } = await setUp(t);
  const general = 'something went wrong while writing the file.';
  const causes = [
    [{ reason: 'out-of-memory' }, "there isn't enough graphics memory (VRAM) to export this photo."],
    [{ reason: 'made up by the page' }, general],
    [null, general],
  ];

  for (const [cause] of causes) {
    await choose();
    exporter.failed(cause);
    assert.equal(exporter.isRunning(), false);
  }

  assert.deepEqual(errors, causes.map(([, reason]) => exportError(reason)));
  assert.equal(await read('beach-edited.jpg'), 'earlier export');
});

test('only one Export runs at a time, and it is written once', async (t) => {
  const { exporter, choose, read } = await setUp(t);
  await choose();
  assert.equal(await choose(), null);

  const first = exporter.write(Buffer.from('new export'));
  assert.equal(await exporter.write(Buffer.from('again')), null);

  assert.deepEqual(await first, { name: 'beach-edited.jpg' });
  assert.equal(await read('beach-edited.jpg'), 'new export');
});

test('without a chosen file, nothing is written and nothing is shown', async (t) => {
  const { exporter, errors, files } = await setUp(t);

  assert.equal(await exporter.choose({}, null), null); // no Document is open
  assert.equal(await exporter.write(Buffer.from('from the page')), null);
  exporter.failed({ reason: 'out-of-memory' });

  assert.deepEqual(await files(), ['beach-edited.jpg', 'beach.jpg']);
  assert.deepEqual(errors, []);
});
