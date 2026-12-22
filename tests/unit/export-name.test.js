const test = require('node:test');
const assert = require('node:assert/strict');
const { formatsFor, suggestName, resolveName } = require('../../src/main/export-name.js');

const suggest = (name, ...taken) => suggestName(name, (candidate) => taken.includes(candidate));

test('the suggested name is the first free one ending in -edited', () => {
  assert.equal(suggest('beach.jpg', 'beach.jpg'), 'beach-edited.jpg');
  assert.equal(suggest('beach.jpg', 'beach.jpg', 'beach-edited.jpg'), 'beach-edited-2.jpg');
  assert.equal(suggest('beach.jpg', 'beach.jpg', 'beach-edited.jpg', 'beach-edited-2.jpg'), 'beach-edited-3.jpg');
});

test('-edited is not added twice', () => {
  assert.equal(suggest('beach-edited.jpg', 'beach-edited.jpg'), 'beach-edited-2.jpg');
  assert.equal(suggest('beach-edited-2.jpg', 'beach-edited.jpg', 'beach-edited-2.jpg'), 'beach-edited-3.jpg');
  assert.equal(suggest('beach-edited-by-me.jpg'), 'beach-edited-by-me-edited.jpg');
});

test('the suggested name keeps other dots and the extension as it was written', () => {
  assert.equal(suggest('my.best.beach.png'), 'my.best.beach-edited.png');
  assert.equal(suggest('BEACH.JPG'), 'BEACH-edited.JPG');
});

test('a photo that is not JPEG or PNG suggests a JPEG, offered first', () => {
  for (const name of ['beach.webp', 'beach.avif', 'beach.jxl', 'beach.WEBP']) {
    const suggested = suggest(name);
    assert.equal(suggested, 'beach-edited.jpg');
    assert.equal(resolveName(suggested, name).name, 'beach-edited.jpg');
    assert.deepEqual(formatsFor(name).map(({ type }) => type), ['image/jpeg', 'image/png']);
  }
  assert.equal(suggest('beach.webp', 'beach-edited.jpg'), 'beach-edited-2.jpg');
  assert.equal(suggest('beach.png'), 'beach-edited.png');
  assert.deepEqual(formatsFor('beach.png').map(({ type }) => type), ['image/png', 'image/jpeg']);
});

test('the extension decides the format, in upper or lower case', () => {
  for (const [name, type] of [
    ['beach.jpg', 'image/jpeg'],
    ['beach.JPEG', 'image/jpeg'],
    ['beach.PNG', 'image/png'],
    ['beach.jpg.png', 'image/png'],
  ]) {
    const resolved = resolveName(name, 'original.jpg');
    assert.equal(resolved.name, name);
    assert.equal(resolved.format.type, type);
  }
});

test("an unknown or missing extension gets the original format's extension added", () => {
  for (const [name, original, expected, type] of [
    ['beach.webp', 'original.jpeg', 'beach.webp.jpg', 'image/jpeg'],
    ['beach.webp', 'original.PNG', 'beach.webp.png', 'image/png'],
    ['beach', 'original.png', 'beach.png', 'image/png'],
    ['beach', 'original', 'beach.jpg', 'image/jpeg'],
  ]) {
    const resolved = resolveName(name, original);
    assert.equal(resolved.name, expected);
    assert.equal(resolved.format.type, type);
  }
});
