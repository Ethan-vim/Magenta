const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDocumentFile } = require('../../src/main/document.js');
const { readCameraDetails } = require('../../src/main/exif.js');
const { buildExif, jpegWithExif } = require('../exif-block.js');
const { buildTiff, DETAILS_TAGS } = require('../tiff-file.js');

// Real files in a temporary folder, and fake dialogs: the user picks `picks` in order (null cancels),
// and every error box shown is recorded in `errors`.
async function setUp(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'magenta-'));
  t.after(() => fs.rm(folder, { recursive: true }));
  for (const name of ['a.jpg', 'b.png', 'c.jpg']) await fs.writeFile(path.join(folder, name), `bytes of ${name}`);

  const picks = [];
  const errors = [];
  const documentFile = createDocumentFile({
    showOpenDialog: async () => {
      const name = picks.shift();
      return name ? { canceled: false, filePaths: [path.join(folder, name)] } : { canceled: true, filePaths: [] };
    },
    showErrorBox: (title, content) => errors.push({ title, content }),
  });
  const choose = (name) => {
    picks.push(name);
    return documentFile.choose();
  };
  return { documentFile, choose, errors, folder };
}

const openError = (name, reason = 'the file is damaged or not a supported image.') => ({
  title: "Couldn't open file",
  content: `Couldn't open ${name}: ${reason}`,
});

test('choosing a file gives its name and bytes', async (t) => {
  const { choose, errors } = await setUp(t);

  const file = await choose('a.jpg');

  assert.equal(file.name, 'a.jpg');
  assert.equal(file.bytes.toString(), 'bytes of a.jpg');
  assert.deepEqual(errors, []);
});

test('cancelling the dialog gives nothing and shows nothing', async (t) => {
  const { choose, errors } = await setUp(t);

  assert.equal(await choose(null), null);
  assert.deepEqual(errors, []);
});

test('a file that cannot be read shows an error and gives nothing', async (t) => {
  const { choose, errors } = await setUp(t);

  assert.equal(await choose('missing.png'), null);
  assert.deepEqual(errors, [openError('missing.png')]);
});

test('the dialog offers photos, in lower and upper case, and is attached to the given window', async () => {
  const raws = '3fr arw cr2 cr3 crw dcr dng erf fff iiq kdc mef mos mrw nef nrw orf pef raf raw rw2 rwl sr2 srf srw x3f'.split(' ');
  const photos = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'jxl', 'tif', 'tiff', ...raws];
  const calls = [];
  const documentFile = createDocumentFile({
    showOpenDialog: async (...args) => {
      calls.push(args);
      return { canceled: true, filePaths: [] };
    },
  });
  const win = {};

  await documentFile.choose(win);

  assert.equal(calls[0][0], win);
  assert.deepEqual(calls[0][1], {
    properties: ['openFile'],
    filters: [{ name: 'Photos', extensions: [...photos, ...photos.map((extension) => extension.toUpperCase())] }],
  });
});

test('a Document counts as open only once it has been shown', async (t) => {
  const { documentFile, choose, folder } = await setUp(t);
  assert.equal(documentFile.current(), null);

  const file = await choose('a.jpg');
  assert.equal(documentFile.current(), null);

  documentFile.opened(file.id);
  assert.deepEqual(documentFile.current(), { name: 'a.jpg', path: path.join(folder, 'a.jpg'), exif: null });
});

test("the open Document keeps its photo's EXIF, which the window isn't given", async (t) => {
  const { documentFile, choose, folder } = await setUp(t);
  const jpeg = await fs.readFile(path.join(__dirname, '..', 'fixtures', 'opaque.jpg'));
  await fs.writeFile(path.join(folder, 'a.jpg'), jpegWithExif(jpeg, buildExif()));

  const file = await choose('a.jpg');
  documentFile.opened(file.id);

  assert.deepEqual(documentFile.current().exif, buildExif());
  assert.deepEqual(Object.keys(file), ['id', 'name', 'bytes']);
});

test('a TIFF gets fresh EXIF of its camera details, and one without any gets none', async (t) => {
  const { documentFile, choose, folder } = await setUp(t);
  await fs.writeFile(path.join(folder, 'a.TIF'), buildTiff({ width: 2, height: 2, tags: DETAILS_TAGS }, () => [0]));
  await fs.writeFile(path.join(folder, 'b.tiff'), buildTiff({ width: 2, height: 2 }, () => [0]));

  documentFile.opened((await choose('a.TIF')).id);
  assert.equal(readCameraDetails(documentFile.current().exif).lens, 'Nifty Thirty-Five');
  assert.equal(documentFile.current().exif.includes('serial number'), false);
  documentFile.opened((await choose('b.tiff')).id);
  assert.equal(documentFile.current().exif, null);
});

test('a failed open shows an error and leaves the open Document as it was', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  documentFile.opened((await choose('a.jpg')).id);

  documentFile.openFailed((await choose('b.png')).id);

  assert.deepEqual(errors, [openError('b.png')]);
  assert.equal(documentFile.current().name, 'a.jpg');
});

test('the error says why, unless the cause is not one we know', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  const tooLarge = "the photo is larger than this computer's graphics card (GPU) can show. The limit is 16384 pixels per side.";
  const outOfMemory = "there isn't enough graphics memory (VRAM) to show this photo.";
  const jpegXl = "it's a DNG compressed with JPEG XL, which Magenta can't read yet.";
  const onIphone = ' On iPhone, set Settings → Camera → Formats → Pro Default to JPEG Lossless.';
  const unknownColours = "Magenta doesn't know this camera's colours yet. Converting it to DNG with Adobe DNG Converter may help.";
  const causes = [
    [{ reason: 'jpeg-xl-raw', isApple: false }, jpegXl],
    [{ reason: 'jpeg-xl-raw', isApple: true }, jpegXl + onIphone],
    [{ reason: 'raw-layout' }, "its camera's sensor layout isn't supported."],
    [{ reason: 'raw-colours' }, unknownColours],
    [{ reason: 'too-large', limit: 16384 }, tooLarge],
    [{ reason: 'out-of-memory' }, outOfMemory],
    [{ reason: 'unsupported-tiff', kind: 'CMYK' }, "this kind of TIFF isn't supported (CMYK)."],
    [{ reason: 'unsupported-tiff', kind: 5 }, undefined],
    [{ reason: 'too-large', limit: 'lots' }, undefined],
    [{ reason: 'made up by the page' }, undefined],
    [null, undefined],
  ];
  for (const [cause] of causes) documentFile.openFailed((await choose('a.jpg')).id, cause);

  assert.deepEqual(errors, causes.map(([, reason]) => openError('a.jpg', reason)));
});

test('reports about a file that is unknown or already reported on are ignored', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  const a = await choose('a.jpg');
  documentFile.opened(a.id);
  const b = await choose('b.png');
  documentFile.openFailed(b.id);
  errors.length = 0;

  for (const id of [a.id, b.id, 999, undefined, 'a.jpg']) {
    documentFile.opened(id);
    documentFile.openFailed(id);
  }

  assert.equal(documentFile.current().name, 'a.jpg');
  assert.deepEqual(errors, []);
});

test('a report about a newer file settles the older ones, which the window has dropped', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  const a = await choose('a.jpg');
  const b = await choose('b.png');
  documentFile.opened(b.id);

  documentFile.opened(a.id);
  documentFile.openFailed(a.id);

  assert.equal(documentFile.current().name, 'b.png');
  assert.deepEqual(errors, []);
});

test('an older file that opens before the window has the newer one still counts', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  const a = await choose('a.jpg');
  const b = await choose('b.png');

  documentFile.opened(a.id);
  assert.equal(documentFile.current().name, 'a.jpg');

  documentFile.openFailed(b.id);
  assert.equal(documentFile.current().name, 'a.jpg');
  assert.deepEqual(errors, [openError('b.png')]);
});

test('a cancelled or unreadable open leaves the one still loading alone', async (t) => {
  const { documentFile, choose } = await setUp(t);
  const a = await choose('a.jpg');
  await choose(null);
  await choose('missing.png');

  documentFile.opened(a.id);

  assert.equal(documentFile.current().name, 'a.jpg');
});

test('after forget nothing is open, and late reports are ignored', async (t) => {
  const { documentFile, choose, errors } = await setUp(t);
  documentFile.opened((await choose('a.jpg')).id);
  const loading = await choose('b.png');

  documentFile.forget();
  documentFile.opened(loading.id);
  documentFile.openFailed(loading.id);

  assert.equal(documentFile.current(), null);
  assert.deepEqual(errors, []);
  const next = await choose('c.jpg');
  assert.ok(next.id > loading.id); // never reused, so a late report can't match a new file
});

// Reading a named pipe waits until something is written to it, like a very slow disk. Windows has none to test with.
const slowDisk = { skip: process.platform === 'win32' };

async function addSlowFile(folder, name) {
  execFileSync('mkfifo', [path.join(folder, name)]);
  return { finishReading: () => fs.writeFile(path.join(folder, name), `bytes of ${name}`) };
}

test('a file read more slowly than one picked after it is dropped', slowDisk, async (t) => {
  const { documentFile, choose, errors, folder } = await setUp(t);
  const { finishReading } = await addSlowFile(folder, 'slow.jpg');

  const slow = choose('slow.jpg');
  documentFile.opened((await choose('b.png')).id);
  await finishReading();

  assert.equal(await slow, null);
  assert.equal(documentFile.current().name, 'b.png');
  assert.deepEqual(errors, []);
});

test('a file still being read when forget is called is dropped', slowDisk, async (t) => {
  const { documentFile, choose, folder } = await setUp(t);
  const { finishReading } = await addSlowFile(folder, 'slow.jpg');

  const slow = choose('slow.jpg');
  await new Promise(setImmediate); // past the dialog, so the read has started
  documentFile.forget();
  await finishReading();

  assert.equal(await slow, null);
  assert.notEqual(await choose('a.jpg'), null); // opening still works afterwards
});
