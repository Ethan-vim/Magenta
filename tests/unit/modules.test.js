const test = require('node:test');
const assert = require('node:assert/strict');
const { MODULES, defaultDevelopSettings } = require('../../src/renderer/adjustments.js');
const { readLayout, moduleDefaults, isModuleDefault, moduleMatches } = require('../../src/renderer/modules.js');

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

const ORDER = ['basic', 'toneCurve', 'colorMixer', 'localContrast', 'detail', 'effects'];

test('without a saved Module layout, Main has Basic and Tone Curve, both collapsed', () => {
  const byDefault = { order: ORDER, main: ['basic', 'toneCurve'], expanded: [] };
  for (const saved of [null, '', '{"main":["ba', 'null', '7', '"basic"', '[]', '{}', '{"order":{},"main":"basic","expanded":{"basic":true}}']) {
    assert.deepEqual(readLayout(saved), byDefault, `saved as ${saved}`);
  }
});

test('a saved Module layout is read back, with its own order, and an empty Main stays empty', () => {
  const order = ['effects', 'toneCurve', 'basic', 'detail', 'localContrast', 'colorMixer'];
  for (const layout of [{ order, main: ['detail', 'effects'], expanded: ['detail'] }, { order, main: [], expanded: [] }]) {
    assert.deepEqual(readLayout(JSON.stringify(layout)), layout);
  }
});

test('a layout from Magenta 0.1.0 keeps its Main and what was expanded, and newer Modules stay out of Main', () => {
  const { order, main, expanded } = readLayout('{"main":["basic","detail","effects"],"collapsed":["detail"]}');
  assert.deepEqual({ order, main, expanded }, { order: ORDER, main: ['basic', 'detail', 'effects'], expanded: ['basic', 'effects'] });
});

test('unknown, repeated and missing ids in a saved Module layout are put right', () => {
  assert.deepEqual(readLayout('{"order":["effects","gone",null,"basic","basic"],"main":["gone",3,"effects","effects"],"expanded":["gone","effects"]}'), {
    order: ['effects', 'toneCurve', 'colorMixer', 'localContrast', 'detail', 'basic'],
    main: ['effects'],
    expanded: ['effects'],
  });
});
