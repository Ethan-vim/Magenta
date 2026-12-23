const test = require('node:test');
const assert = require('node:assert/strict');
const { MODULES, defaultDevelopSettings } = require('../../src/renderer/adjustments.js');
const { addToMain, removeFromMain, layoutText, readLayout, moduleDefaults, isModuleDefault, moduleMatches } = require('../../src/renderer/modules.js');

const titles = (modules) => modules.map((module) => module.title);

test('the Modules come in their fixed order', () => {
  assert.deepEqual(titles(MODULES), ['Basic', 'Tone Curve', 'Color Mixer', 'Local contrast', 'Detail', 'Effects']);
});

test('every Adjustment, curves included, is in exactly one Module', () => {
  const keys = MODULES.flatMap((module) => Object.keys(moduleDefaults(module)));
  assert.deepEqual(keys.toSorted(), Object.keys(defaultDevelopSettings()).toSorted());
  assert.deepEqual(Object.assign({}, ...MODULES.map((module) => moduleDefaults(module))), defaultDevelopSettings());
});

test("matches finds a Module by its name or its Adjustments' labels, ignoring case", () => {
  const matching = (query) => titles(MODULES.filter((module) => moduleMatches(module, query)));
  assert.deepEqual(matching('clarity'), ['Local contrast']);
  assert.deepEqual(matching('BASIC'), ['Basic']);
  assert.deepEqual(matching(' Local '), ['Local contrast']);
  assert.deepEqual(matching('blue'), ['Tone Curve', 'Color Mixer']);
  assert.deepEqual(matching('Blue Luminance'), ['Color Mixer']);
  assert.deepEqual(matching('vignette mid'), ['Effects']);
  assert.deepEqual(matching('color'), ['Color Mixer', 'Detail']); // Noise Reduction Color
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

test("a Module's defaults are its photo's, and at them it counts as unchanged", () => {
  const detail = MODULES.find(({ id }) => id === 'detail');
  const raw = { width: 400, height: 300, defaults: { sharpeningAmount: 40, noiseReductionColor: 25 } };
  assert.deepEqual(moduleDefaults(detail, raw), { ...moduleDefaults(detail), sharpeningAmount: 40, noiseReductionColor: 25 });

  const rawSettings = defaultDevelopSettings(raw);
  assert.ok(MODULES.every((module) => isModuleDefault(module, rawSettings, raw)));
  assert.equal(isModuleDefault(detail, rawSettings), false); // today's defaults
  assert.equal(isModuleDefault(detail, defaultDevelopSettings(), raw), false);
});

test('Main keeps the fixed order whatever order Modules are added in, and can be emptied', () => {
  assert.deepEqual(addToMain(['basic', 'effects'], 'detail'), ['basic', 'detail', 'effects']);
  assert.deepEqual(addToMain(addToMain([], 'effects'), 'basic'), ['basic', 'effects']);
  assert.deepEqual(addToMain(['basic'], 'basic'), ['basic']); // never twice

  assert.deepEqual(removeFromMain(['basic', 'detail', 'effects'], 'detail'), ['basic', 'effects']);
  assert.deepEqual(removeFromMain(['basic'], 'detail'), ['basic']);
  assert.deepEqual(removeFromMain(['basic'], 'basic'), []);
});

test('a saved Module layout is read back, and an empty Main stays empty', () => {
  for (const layout of [{ main: ['basic', 'detail'], collapsed: ['detail'] }, { main: [], collapsed: [] }]) {
    assert.deepEqual(readLayout(layoutText(layout.main, layout.collapsed)), layout);
  }
});

test('a Module new since the layout was saved joins Main, once', () => {
  // As 0.1.0 saved it.
  const { main, collapsed } = readLayout('{"main":["basic","detail"],"collapsed":["detail"]}');
  assert.deepEqual({ main, collapsed }, { main: ['basic', 'colorMixer', 'detail'], collapsed: ['detail'] });
  assert.deepEqual(readLayout('{"main":[],"collapsed":[]}').main, ['colorMixer']);

  const removed = removeFromMain(main, 'colorMixer');
  assert.deepEqual(readLayout(layoutText(removed, collapsed)).main, ['basic', 'detail']);
});

test('a missing or broken Module layout gives the default for what cannot be read', () => {
  const main = ['basic', 'toneCurve', 'colorMixer', 'localContrast', 'detail', 'effects'];
  for (const saved of [null, '', '{"main":["ba', 'null', '7', '"basic"', '[]', '{}', '{"main":"basic","collapsed":{"basic":true}}']) {
    assert.deepEqual(readLayout(saved), { main, collapsed: [] }, `saved as ${saved}`);
  }
  assert.deepEqual(readLayout('{"main":["basic"],"collapsed":7,"known":{}}'), { main: ['basic', 'colorMixer'], collapsed: [] });
  assert.deepEqual(readLayout('{"main":null,"collapsed":["basic"]}'), { main, collapsed: ['basic'] });
});

test('unknown, repeated and misplaced ids in a saved Module layout are put right', () => {
  assert.deepEqual(readLayout('{"main":["effects","gone",null,"basic","basic"],"collapsed":["gone",3,"effects"]}'), {
    main: ['basic', 'colorMixer', 'effects'],
    collapsed: ['effects'],
  });
});
