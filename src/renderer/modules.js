// The Inspector's building blocks: a Slider per Adjustment, and a Module per entry of MODULES. Both kinds of Module,
// SliderModule and ToneCurveModule, have show(settings), defaults(), isDefault(settings), matches(query), expanded, body,
// removeButton and element.
import { MODULES, adjustmentsFor, clamp, defaultDevelopSettings, format, fromSlider, parse, toSlider } from './adjustments.js';
import { selectableTabs } from './histogram.js';
import { CURVES, createToneCurve } from './tone-curve.js';
import { LIGHT_SOURCES, lightSourceOf, lightSources } from './white-balance.js';

const adjustmentByKey = new Map(adjustmentsFor().map((adjustment) => [adjustment.key, adjustment]));

/** A Module's Adjustments, as { key, label }: its sliders', or the Tone Curve's curves. */
function adjustmentsOf(module) {
  if (module.toneCurve) return CURVES.map(({ key, name }) => ({ key, label: name }));
  return module.headings.flatMap(({ keys }) => keys.map((key) => adjustmentByKey.get(key)));
}

/** The default values of a Module's Adjustments for `photo` (see defaultDevelopSettings()), by key. */
export function moduleDefaults(module, photo) {
  const defaults = defaultDevelopSettings(photo);
  return Object.fromEntries(adjustmentsOf(module).map(({ key }) => [key, defaults[key]]));
}

/** Whether every one of a Module's Adjustments is at `photo`'s default in `settings`. */
export function isModuleDefault(module, settings, photo) {
  // A curve's value is its points, so compare by content.
  return Object.entries(moduleDefaults(module, photo)).every(([key, value]) => JSON.stringify(settings[key]) === JSON.stringify(value));
}

/** Whether `query` is in a Module's name or any of its Adjustments' labels, ignoring case. */
export function moduleMatches(module, query) {
  const text = query.trim().toLowerCase();
  return [module.title, ...adjustmentsOf(module).map(({ label }) => label)].some((label) => label.toLowerCase().includes(text));
}

/** `main`, the ids of the Modules in Main, with the Module `id` added in its fixed place. */
export function addToMain(main, id) {
  return MODULES.map((module) => module.id).filter((each) => each === id || main.includes(each));
}

/** `main` without the Module `id`. */
export function removeFromMain(main, id) {
  return main.filter((each) => each !== id);
}

/** The Modules of Magenta 0.1.0, whose saved layouts don't say which Modules it knew. */
const FIRST_MODULES = ['basic', 'toneCurve', 'localContrast', 'detail', 'effects'];

/** The text to save for a Module layout. It says which Modules this Magenta knows, so that a later one can add its new ones. */
export function layoutText(main, collapsed) {
  return JSON.stringify({ main, collapsed, known: MODULES.map(({ id }) => id) });
}

/**
 * The Module layout in `text`, its saved JSON or null: the ids of the Modules in Main and of the collapsed ones. What can't
 * be read is at its default, every Module in Main and expanded, and ids of no Module are left out. A Module that the
 * Magenta that saved it didn't know is in Main.
 */
export function readLayout(text) {
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    // Left undefined, so both lists below are at their defaults.
  }
  const ids = MODULES.map(({ id }) => id);
  const known = Array.isArray(saved?.known) ? saved.known : FIRST_MODULES;
  const read = (list, byDefault) => (Array.isArray(list) ? ids.filter((id) => list.includes(id)) : byDefault);
  const main = Array.isArray(saved?.main) ? [...saved.main, ...ids.filter((id) => !known.includes(id))] : ids;
  return { main: read(main), collapsed: read(saved?.collapsed, []) };
}

/**
 * One Adjustment's label, slider and number box, under `heading` if there is one. Calls `onChange` with the new value
 * whenever the user changes it. A double-click resets it to `defaultValue()`, by default the Adjustment's own.
 */
export class Slider {
  #adjustment;
  #range;
  #box;
  #value;

  constructor(adjustment, heading, onChange, defaultValue = () => adjustment.default) {
    const { key, label } = adjustment;
    const id = `adjustment-${key}`;
    const range = (this.#range = element('input', { type: 'range', id, ariaLabel: label }));
    const box = (this.#box = element('input', { type: 'text', inputMode: 'decimal', ariaLabel: `${label} value` }));
    // Without the heading's words, which are just above it: "Amount" under Vignette, "Red" under Hue.
    const name = element('label', { htmlFor: id, textContent: label.replace(heading, '').trim() });
    this.element = element('div', { className: 'adjustment' });
    this.element.append(name, range, box);

    const change = (value) => {
      this.show(value);
      onChange(value);
    };
    const step = (event, direction, from) => {
      if (!direction) return;
      event.preventDefault(); // or the cursor jumps to the start or end of the text, or the slider moves by itself
      change(clamp(this.#adjustment, from + direction * this.#adjustment.step * (event.shiftKey ? 10 : 1)));
    };
    range.addEventListener('input', () => change(fromSlider(this.#adjustment, range.valueAsNumber)));
    range.addEventListener('keydown', (event) => {
      step(event, { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key], this.#value);
    });
    // Fires on Enter, and on leaving the box if its text was edited.
    box.addEventListener('change', () => {
      const value = parse(this.#adjustment, box.value);
      if (value === null) this.show(this.#value);
      else change(clamp(this.#adjustment, value));
    });
    box.addEventListener('keydown', (event) => {
      step(event, { ArrowUp: 1, ArrowDown: -1 }[event.key], parse(this.#adjustment, box.value) ?? this.#value);
    });
    for (const target of [name, range]) {
      target.addEventListener('dblclick', () => {
        // A disabled fieldset doesn't stop clicks on a label, but it does make the slider :disabled.
        if (!range.matches(':disabled')) change(defaultValue());
      });
    }
    this.show(adjustment.default, adjustment);
  }

  get value() {
    return this.#value;
  }

  /** Shows `value`, as `adjustment` has it if the photo now needs another range or spacing. */
  show(value, adjustment = this.#adjustment) {
    this.#adjustment = adjustment;
    this.#value = value;
    const [min, max, place] = [adjustment.min, adjustment.max, value].map((each) => toSlider(adjustment, each));
    // `any`, as whole Kelvin aren't evenly spaced. The value comes last, as the others limit it.
    Object.assign(this.#range, { min, max, step: adjustment.mireds ? 'any' : adjustment.step, value: place });
    this.#box.value = this.#range.ariaValueText = format(this.#adjustment, value);
  }
}

/**
 * What both kinds of Module share: a header button, with a chevron and the Module's name, that collapses it to the header
 * and expands it again, beside it `removeButton`, which does nothing by itself, and below them `body`, the fieldset its
 * Adjustments go in. Starts expanded and disabled. `element` gets a `toggle` event when it collapses or expands. Its defaults
 * are those of `photo()`, the open Document's photo or null.
 */
class Module {
  #module;
  #header;

  constructor(module, photo) {
    this.#module = module;
    this.photo = photo;
    this.#header = element('button', { type: 'button', ariaExpanded: 'true' });
    this.#header.append(element('span', { className: 'module-chevron', ariaHidden: 'true' }), module.title);
    this.#header.addEventListener('click', () => (this.expanded = !this.expanded));
    const title = element('h2', { className: 'module-title' });
    title.append(this.#header);
    this.removeButton = element('button', { type: 'button', className: 'module-remove', ariaLabel: `Remove ${module.title}`, title: 'Remove' });
    const header = element('div', { className: 'module-header' });
    header.append(title, this.removeButton);
    // Its own fieldset, as a disabled one would disable the header too.
    this.body = element('fieldset', { className: 'module-body', disabled: true });
    this.element = element('section', { className: 'module' });
    this.element.append(header, this.body);
  }

  get expanded() {
    return !this.body.hidden;
  }

  set expanded(expanded) {
    this.body.hidden = !expanded;
    this.#header.ariaExpanded = String(expanded);
    this.element.dispatchEvent(new Event('toggle'));
  }

  defaults() {
    return moduleDefaults(this.#module, this.photo());
  }

  isDefault(settings) {
    return isModuleDefault(this.#module, settings, this.photo());
  }

  matches(query) {
    return moduleMatches(this.#module, query);
  }
}

/**
 * A Module of Sliders under its headings, or on its tabs. Calls `onChange` with the new values, by key, of the Adjustments the
 * user changes.
 */
export class SliderModule extends Module {
  #sliders = new Map();
  /** The title of the tab that is open, if this Module has tabs. */
  openTab;
  /** The menu of light sources, if this Module has it. Only a raw with colours shows it. */
  #lightMenu;

  constructor(module, onChange, photo) {
    super(module, photo);
    const change = (changes) => {
      onChange(changes);
      this.#showLight();
    };
    for (const { title, keys, eyedropper, lightSources: hasMenu } of module.headings) {
      const group = element('section', { className: 'adjustment-group' });
      if (title && !module.tabs) group.append(element('h3', { className: 'inspector-title', textContent: title }));
      if (eyedropper) group.append(eyedropperButton());
      if (hasMenu) {
        this.#lightMenu = element('select', { className: 'light-menu', ariaLabel: title, hidden: true });
        this.#lightMenu.addEventListener('change', () => {
          const { temp, tint } = lightSources(this.photo())[this.#lightMenu.selectedIndex];
          this.#sliders.get('temp').show(temp);
          this.#sliders.get('tint').show(tint);
          change({ temp, tint });
        });
        // Typing "Fluor" picks it, so its R isn't the key for Crop mode, as an R by itself is.
        let typedAt = -Infinity;
        this.#lightMenu.addEventListener('keydown', (event) => {
          if (event.key.toLowerCase() !== 'r') typedAt = event.timeStamp;
          else if (event.timeStamp - typedAt < 1000) event.stopPropagation(); // the menu forgets the letters after a second too
        });
        for (const { name } of LIGHT_SOURCES) this.#lightMenu.append(element('option', { textContent: name }));
        this.#lightMenu.append(element('option', { textContent: 'Custom', disabled: true })); // it's shown, never picked
        group.append(this.#lightMenu);
      }
      for (const key of keys) {
        const slider = new Slider(adjustmentByKey.get(key), title, (value) => change({ [key]: value }), () => this.defaults()[key]);
        group.append(slider.element);
        this.#sliders.set(key, slider);
      }
      this.body.append(group);
    }
    if (module.tabs) this.#addTabs(module);
  }

  /**
   * Puts a tab for each heading above the groups of Sliders, which shows only its own, and Color drag's button beside them. A
   * restart is back on the first.
   */
  #addTabs({ id, title, headings }) {
    const groups = [...this.body.children];
    const tabs = headings.map((heading, i) => {
      const tab = element('button', { type: 'button', role: 'tab', id: `${id}-tab-${i}`, textContent: heading.title });
      Object.assign(tab, { ariaSelected: String(i === 0), tabIndex: i ? -1 : 0 });
      tab.setAttribute('aria-controls', (groups[i].id = `${id}-${i}`));
      Object.assign(groups[i], { role: 'tabpanel', hidden: i > 0 }).setAttribute('aria-labelledby', tab.id);
      return tab;
    });
    this.openTab = headings[0].title;
    selectableTabs(tabs, (selected) => {
      this.openTab = selected.textContent;
      groups.forEach((group, i) => (group.hidden = tabs[i] !== selected));
    });
    const row = element('div', { className: 'histogram-tabs module-tabs', role: 'tablist', ariaLabel: title });
    row.append(...tabs);
    this.body.prepend(colorDragButton(), row);
  }

  show(settings) {
    for (const adjustment of adjustmentsFor(this.photo())) this.#sliders.get(adjustment.key)?.show(settings[adjustment.key], adjustment);
    this.#showLight();
  }

  /** Shows the light source that Temp and Tint match. */
  #showLight() {
    if (!this.#lightMenu) return;
    const photo = this.photo();
    this.#lightMenu.hidden = !photo?.camera;
    if (this.#lightMenu.hidden) return;
    this.#lightMenu.value = lightSourceOf(photo, { temp: this.#sliders.get('temp').value, tint: this.#sliders.get('tint').value });
  }
}

/** The Tone Curve Module. Calls `onChange` with a curve's new points, by its key, whenever the user changes them. */
export class ToneCurveModule extends Module {
  #toneCurve;

  constructor(module, onChange, photo) {
    super(module, photo);
    this.#toneCurve = createToneCurve(this.body, this.body, (key, points) => onChange({ [key]: points }));
  }

  /** Shows the curves in `settings`, and lets the user change them if the Module is now enabled. */
  show(settings) {
    this.#toneCurve.show(settings);
  }

  /** Draws the Histogram's counts behind the curve, or nothing for null. */
  showCounts(counts) {
    this.#toneCurve.showCounts(counts);
  }
}

// The buttons of the white balance eyedropper and Color drag, which renderer.js runs.
const eyedropperButton = () =>
  modeButton('eyedropper', 'Pick a neutral colour', 'W', 'M9 4.5l-6 6V13h2.5l6-6M7.5 3L13 8.5M9.25 4.75L11.5 2.5a1.414 1.414 0 0 1 2 2L11.25 6.75');
const colorDragButton = () =>
  modeButton('color-drag', 'Color drag', 'M', 'M5.5 4L8 1.5L10.5 4M5.5 12L8 14.5L10.5 12M8 1.5v3.75M8 10.75v3.75M10.25 8a2.25 2.25 0 1 1-4.5 0a2.25 2.25 0 0 1 4.5 0');

function modeButton(id, name, key, path) {
  const button = element('button', { type: 'button', id, className: 'toolbar-button', ariaLabel: name, ariaPressed: 'false', title: `${name} (${key})` });
  button.innerHTML = `<svg width="16" height="16" aria-hidden="true"><path d="${path}" /></svg>`;
  return button;
}

function element(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}
