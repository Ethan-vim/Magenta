const test = require('node:test');
const assert = require('node:assert/strict');
const { MODULES, defaultDevelopSettings } = require('../../src/renderer/adjustments.js');
const { addToMain, removeFromMain, moduleDefaults, isModuleDefault, moduleMatches } = require('../../src/renderer/modules.js');

const titles = (modules) => modules.map((module) => module.title);

test('the Modules come in their fixed order', () => {
  assert.deepEqual(titles(MODULES), ['Basic', 'Tone Curve', 'Local contrast', 'Detail', 'Effects']);
});

test('every Adjustment, curves included, is in exactly one Module', () => {
  const keys = MODULES.flatMap((module) => Object.keys(moduleDefaults(module)));
  assert.deepEqual(keys.toSorted(), Object.keys(defaultDevelopSettings()).toSorted());
  assert.deepEqual(Object.assign({}, ...MODULES.map(moduleDefaults)), defaultDevelopSettings());
});

test("matches finds a Module by its name or its Adjustments' labels, ignoring case", () => {
  const matching = (query) => titles(MODULES.filter((module) => moduleMatches(module, query)));
  assert.deepEqual(matching('clarity'), ['Local contrast']);
  assert.deepEqual(matching('BASIC'), ['Basic']);
  assert.deepEqual(matching(' Local '), ['Local contrast']);
  assert.deepEqual(matching('blue'), ['Tone Curve']);
  assert.deepEqual(matching('vignette mid'), ['Effects']);
  assert.deepEqual(matching('color'), ['Detail']); // Noise Reduction Color
  assert.deepEqual(matching('nothing like it'), []);
  assert.deepEqual(matching(''), titles(MODULES));
});

test('a Module is at its defaults until one of its Adjustments changes', () => {
  const [basic, toneCurve] = MODULES;
  const settings = defaultDevelopSettings();
  assert.ok(MODULES.every((module) => isModuleDefault(module, settings)));

  const brighter = { ...settings, exposure: 100 };
  assert.equal(isModuleDefault(basic, brighter), false);
  assert.ok(isModuleDefault(toneCurve, brighter));

  // A straight curve with an extra point still has points to lose.
  const extraPoint = { ...settings, pointCurve: [[0, 0], [128, 128], [255, 255]] };
  assert.equal(isModuleDefault(toneCurve, extraPoint), false);
  assert.ok(isModuleDefault(basic, extraPoint));
});

test('Main keeps the fixed order whatever order Modules are added in, and can be emptied', () => {
  assert.deepEqual(addToMain(['basic', 'effects'], 'detail'), ['basic', 'detail', 'effects']);
  assert.deepEqual(addToMain(addToMain([], 'effects'), 'basic'), ['basic', 'effects']);
  assert.deepEqual(addToMain(['basic'], 'basic'), ['basic']); // never twice

  assert.deepEqual(removeFromMain(['basic', 'detail', 'effects'], 'detail'), ['basic', 'effects']);
  assert.deepEqual(removeFromMain(['basic'], 'detail'), ['basic']);
  assert.deepEqual(removeFromMain(['basic'], 'basic'), []);
});
